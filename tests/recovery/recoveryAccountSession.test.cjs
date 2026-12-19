// Run the production recovery saga against disposable records. A paused restore
// must not replace a newer account session's signing key after A -> B -> A.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixture, enums, encryption, signer, wallet, account, loadModule } = require('./sagaHarness.cjs');

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('recovery cannot overwrite a signer after A -> B -> A between recovered records', async () => {
  const f = fixture();
  const oldSigner = signer('AABBCCDD', enums.NetworkType.MAINNET, enums.SignerType.MY_KEEPER);
  oldSigner.id = f.scope.getKeyUID(oldSigner);
  oldSigner.signerXpubs[enums.XpubTypes.P2WPKH][0].xpriv = 'old-disposable-secret';
  f.scope.prepareRecoveryImage = async () => ({
    wallets: { wallet: wallet('old-wallet', enums.NetworkType.MAINNET) },
    signers: { signer: oldSigner },
    vaults: {},
    labels: {},
    nodes: {},
  });

  let session = 1;
  f.scope.currentBackupAccountSession = () => session;
  const paused = deferred();
  const resume = deferred();
  let recordsWritten = 0;
  f.scope.pauseBackup = async () => {
    recordsWritten += 1;
    // KeeperApp and wallet have been written; the stale signer is next.
    if (recordsWritten === 2) {
      paused.resolve();
      await resume.promise;
    }
  };

  const restoring = f.run(
    'recoverApp',
    'disposable mnemonic',
    Buffer.from('ab'.repeat(32), 'hex'),
    'disposable-key',
    f.app.id,
    f.app.subscription,
    f.remote,
    [],
    [],
    '2.5.16',
    session
  );
  await paused.promise;

  const newSigner = JSON.parse(JSON.stringify(oldSigner));
  newSigner.signerXpubs[enums.XpubTypes.P2WPKH][0].xpriv = 'new-disposable-secret';
  f.collections.Signer.push(newSigner);
  f.state.storage.appId = 'another-account';
  session += 1;
  f.state.storage.appId = f.app.id;
  session += 1;
  resume.resolve();

  await assert.rejects(restoring);
  assert.equal(
    f.collections.Signer[0].signerXpubs[enums.XpubTypes.P2WPKH][0].xpriv,
    'new-disposable-secret'
  );
});

test('a stale recovery response cannot write KeeperApp after A -> B -> A', async () => {
  const f = fixture();
  const entered = deferred();
  const resume = deferred();
  f.scope.prepareRecoveryImage = async () => {
    entered.resolve();
    await resume.promise;
    return { wallets: {}, signers: {}, vaults: {}, labels: {}, nodes: {} };
  };
  let session = 1;
  f.scope.currentBackupAccountSession = () => session;
  const restoring = f.run(
    'recoverApp',
    'old disposable mnemonic',
    Buffer.from('ab'.repeat(32), 'hex'),
    'disposable-key',
    f.app.id,
    f.app.subscription,
    f.remote,
    [],
    [],
    '2.5.16',
    session
  );
  await entered.promise;

  session += 1;
  f.state.storage.appId = 'another-account';
  session += 1;
  f.state.storage.appId = f.app.id;
  resume.resolve();

  await assert.rejects(restoring, /Backup account changed/);
  assert.equal(f.app.primaryMnemonic, undefined);
  assert.equal(f.collections.BackupHistory.length, 0);
});

test('successful recovery returns its session before adding the Recovery Key signer', async () => {
  const f = fixture();
  const session = 1;
  f.scope.currentBackupAccountSession = () => session;
  const key = encryption.generateEncryptionKey(f.scope.bip39.mnemonicToSeedSync().toString('hex'));
  const restoredWallet = wallet('disposable-wallet', enums.NetworkType.MAINNET);
  f.remote.wallets[restoredWallet.id] = encryption.encrypt(key, JSON.stringify(restoredWallet));
  const recover = f.scope.recoverApp;
  let returnedSession;
  f.scope.recoverApp = function* (...args) {
    returnedSession = yield* recover(...args);
    return returnedSession;
  };

  await f.run('getAppImageWorker', { payload: { primaryMnemonic: 'disposable mnemonic',
    selection: { source: 'legacy-older', olderCopyConfirmed: true } } });

  assert.equal(returnedSession, session);
  assert.ok(f.collections.Signer.some((row) => row.masterFingerprint === 'RECOVERY'));
  assert.equal(f.state.account.recoveryKeyStatusByAppId[f.app.id], 'confirmed');
  assert.ok(f.actions.some((action) => action.type === 'setAppCreated' && action.payload === true));
});

function stagedFixture({ owner, mode, existing = false, acknowledge = true, startsForgotRecovery = false, legacy = false } = {}) {
  const f = fixture();
  if (legacy) f.state.login = { pendingSetupResume: 'restore' };
  const intent = { ...(!legacy && { setupId: 'a'.repeat(32) }), accountIdentifier: 'abcdef', realmId: 'keeper.realmabcdef',
    ...(startsForgotRecovery && { startsForgotRecovery: true }) };
  const details = mode ? { ...intent, recoveryMode: mode, recoveryAppId: f.app.id } : intent;
  f.state.storage.appId = 'previous-account';
  f.state.account = account.default(f.state.account, account.setTempDetails(details));
  if (existing) f.state.account = { ...f.state.account, allAccounts: [{ appId: f.app.id }] };
  let durable = details;
  Object.assign(f.scope, loadModule('src/storage/setupIntent.ts', {
    './index': { getString: () => JSON.stringify({ account: JSON.stringify({ tempDetails: durable }) }) },
    './pinPersistence': { ROOT_PERSIST_KEY: 'persist:root' },
  }));
  f.scope.RealmDatabase = { file: intent.realmId };
  f.scope.setTempDetails = account.setTempDetails;
  f.scope.dbManager.getObjectByIndex = () => owner === 'target' ? { id: f.app.id } : owner === 'other' ? { id: 'other' } : undefined;
  f.scope.persistor = { flush: () => { if (acknowledge) durable = f.state.account.tempDetails; } };
  const recoveryCalls = [];
  f.scope.recoverApp = (...args) => {
    recoveryCalls.push({ appId: args[3], durable, selected: f.state.storage.appId });
    throw new Error('Disposable stop before writing Realm');
  };
  return { ...f, recoveryCalls, runRecovery: (isForgot = false) => f.run('getAppImageWorker', {
    payload: { primaryMnemonic: 'disposable mnemonic', isForgot,
      selection: { source: 'legacy-older', olderCopyConfirmed: true } },
  }) };
}

test('B recovery durably binds method and owner before its first Realm write while A is selected', async () => {
  const f = stagedFixture();
  await f.runRecovery();
  assert.equal(f.recoveryCalls.length, 1);
  const [{ appId, durable, selected }] = f.recoveryCalls;
  assert.equal(selected, 'previous-account');
  assert.equal(durable.recoveryMode, 'restore');
  assert.equal(durable.recoveryAppId, appId);
  assert.equal(f.actions.some(({ type }) => type === 'setAppCreated'), false);
});

test('recovery cannot begin when the staged mode and owner write lacks readback', async () => {
  const f = stagedFixture({ acknowledge: false });
  await f.runRecovery();
  assert.equal(f.recoveryCalls.length, 0);
  assert.equal(f.state.storage.appId, 'previous-account');
  assert.equal(f.state.bhr.recoveryDiscovery.error, 'Could not verify recovery setup');
});

test('an existing pending KeeperApp row permits only the matching explicit recovery retry', async () => {
  const unmarked = stagedFixture({ owner: 'target' });
  await unmarked.runRecovery();
  assert.equal(unmarked.recoveryCalls.length, 0);
  const matching = stagedFixture({ owner: 'target', mode: 'restore' });
  await matching.runRecovery();
  assert.equal(matching.recoveryCalls.length, 1);
  const registered = stagedFixture({ owner: 'target', mode: 'restore', existing: true });
  await registered.runRecovery();
  assert.equal(registered.recoveryCalls.length, 0);
  const explicitForgot = stagedFixture({ owner: 'target', mode: 'forgot', existing: true });
  await explicitForgot.runRecovery(true);
  assert.equal(explicitForgot.recoveryCalls.length, 1);
  assert.equal(explicitForgot.recoveryCalls[0].selected, 'previous-account');
});


test('a durable Forgot PIN intent cannot resume as a normal restore before seed validation', async () => {
  const f = stagedFixture({ startsForgotRecovery: true, existing: true });
  await f.runRecovery();
  assert.equal(f.recoveryCalls.length, 0);
  await f.runRecovery(true);
  assert.equal(f.recoveryCalls.length, 1);
  const [{ durable }] = f.recoveryCalls;
  assert.equal(durable.recoveryMode, 'forgot');
  assert.equal(durable.startsForgotRecovery, true);
});

test('legacy ambiguous continuation requires seed verification for the actual pending Realm owner', async () => {
  const matching = stagedFixture({ legacy: true, owner: 'target' });
  await matching.runRecovery();
  assert.equal(matching.recoveryCalls.length, 1);
  assert.equal(matching.recoveryCalls[0].durable.setupId, undefined);
  const unrelated = stagedFixture({ legacy: true, owner: 'other' });
  await unrelated.runRecovery();
  assert.equal(unrelated.recoveryCalls.length, 0);
  const indexed = stagedFixture({ legacy: true, owner: 'target', existing: true });
  await indexed.runRecovery();
  assert.equal(indexed.recoveryCalls.length, 0);
});
