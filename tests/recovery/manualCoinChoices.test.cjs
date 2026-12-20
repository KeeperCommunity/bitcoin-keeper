const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { image, makeImage, harness } = require('./helpers.cjs');
const { fixture, enums, encryption, wallet } = require('./sagaHarness.cjs');
const clone = value => JSON.parse(JSON.stringify(value));
const coin = (spendability = 'doNotSpend', extra = {}) => ({
  txId: 'disposable-transaction', vout: 0, value: 10000, address: 'disposable-address',
  spendability, isManualOverride: true, ...extra,
});
const withCoins = (kind = 'Wallet') => ({
  ...wallet('manual-choice', enums.NetworkType.MAINNET),
  entityKind: kind === 'Vault' ? enums.EntityKind.VAULT : enums.EntityKind.WALLET,
  signers: [], scheme: { m: 1, n: 1 },
  specs: { confirmedUTXOs: [coin('spendable', { isManualOverride: false })],
    unconfirmedUTXOs: [], transactions: [], addresses: { external: {}, internal: {} } },
});
function loadFunctions(scope, file, names) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, '../..', file), 'utf8'), ts.ScriptTarget.Latest, true);
  const code = source.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text))
    .map(node => node.getText(source).replace(/^export /, '')).join('\n');
  assert.equal(source.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text)).length, names.length);
  vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, scope);
}
function sagaFixture(options = {}) {
  const f = fixture(options);
  f.scope.getJSONFromRealmObject = clone;
  f.scope.captureError = error => { throw error; };
  f.scope.setManualCoinChoiceResult = payload => ({ type: 'utxos/setManualCoinChoiceResult', payload });
  f.scope.setSyncingUTXOError = payload => ({ type: 'utxos/setSyncingUTXOError', payload });
  f.scope.dbManager.getObjectById = (kind, id) => f.collections[kind].find(row => row.id === id);
  f.scope.dbManager.updateObjectById = (kind, id, update) => {
    if (options.rejectLocalWrite) return false;
    Object.assign(f.scope.dbManager.getObjectById(kind, id), clone(update));
    return true;
  };
  f.scope.dbManager.updateObjectByIdWith = (kind, id, transform) => {
    const object = f.scope.dbManager.getObjectById(kind, id);
    if (!object || options.rejectLocalWrite) return false;
    return f.scope.dbManager.updateObjectById(kind, id, transform(object));
  };
  f.scope.Relay.updateVaultImage = async payload => {
    f.calls.push(['vault', payload]);
    if (options.backupHold) await options.backupHold;
    if (options.incrementalError) throw Error('offline');
    if (options.rejectIncremental) return { updated: false };
    f.remote.vault = payload.vault;
    return { updated: true };
  };
  // Disposable local transaction and cloud adapters exercise the production
  // producer ordering. Transport proof/CAS is covered by its own fixtures.
  f.scope.beginBackupLocalOperation = (appId, originIntent, accountSession) => ({ appId, accountSession, originIntent });
  f.scope.commitBackupLocalOperation = (operation, write) => {
    if (options.rejectLocalWrite) return { committed: false };
    const before = clone(f.collections);
    try {
      if (options.switchNetworkDuringWrite)
        f.state.settings.bitcoinNetworkType = enums.NetworkType.TESTNET;
      write({ objectForPrimaryKey: (kind, id) => kind === f.scope.RealmSchema.KeeperApp
        ? (f.app.id === id ? f.app : undefined)
        : f.collections[kind].find(row => row.id === id) });
      if (options.failAfterWrite) throw Error('post-callback rollback');
    } catch {
      for (const [kind, rows] of Object.entries(before)) f.collections[kind] = rows;
      return { committed: false };
    }
    f.actions.push({ type: 'invalidateBackupRepair', payload: operation.appId });
    return { committed: true, intent: operation };
  };
  f.scope.enqueueAutomaticBackupOperation = async (_commit, mutations) => {
    if (options.online === false)
      return { updated: false, backupConfirmed: false, backupPending: true };
    if (options.backupHold) await options.backupHold;
    for (const mutation of mutations) {
      const response = await f.scope.Relay[mutation.operation](mutation.body);
      if (!response.updated) return { updated: false, backupConfirmed: false, backupPending: true };
    }
    return { updated: true, backupConfirmed: true, backupPending: false };
  };
  loadFunctions(f.scope, 'src/store/sagas/bhr.ts', [
    'buildAutomaticAppMutation', 'buildAutomaticVaultMutation',
    'queueCommittedBackupWorker', 'updateVaultImageWorker',
  ]);
  loadFunctions(f.scope, 'src/store/sagas/utxos.ts', [
    'currentOriginApp', 'persistSpendabilityForOrigin', 'originUiAction',
    'markUTXOSpendabilityWorker',
  ]);
  return f;
}
for (const kind of ['wallets', 'vaults']) test(`${kind}: compare manual choices but ignore chain-derived UTXO fields and confirmation order`, async () => {
  const local = makeImage(), remote = makeImage();
  local[kind].wallet = withCoins(); remote[kind].wallet = clone(local[kind].wallet);
  local[kind].wallet.specs.confirmedUTXOs = [coin()];
  assert.equal(await image.compareImages(local, remote), 'different');
  remote[kind].wallet.specs.confirmedUTXOs = [];
  remote[kind].wallet.specs.unconfirmedUTXOs = [coin('doNotSpend', { value: 20000, height: 0 })];
  assert.equal(await image.compareImages(local, remote), 'matched');
  remote[kind].wallet.specs.unconfirmedUTXOs[0].spendability = 'spendable';
  assert.equal(await image.compareImages(local, remote), 'different');
});

test('upgrade inspection detects a missing manual choice and blocks unconsented replacement', async () => {
  const f = harness(); f.local.Wallet.push(withCoins());
  assert.equal(await f.run(true), 'verified');
  f.local.Wallet[0].specs.confirmedUTXOs[0] = coin();
  assert.equal(await f.run(), 'different');
  assert.equal(await f.run(true), 'conflict');
  const restored = JSON.parse(encryption.decrypt(encryption.generateEncryptionKey(f.app.primarySeed), f.remote.wallets['manual-choice']));
  assert.equal(restored.specs.confirmedUTXOs[0].isManualOverride, false);
});

for (const kind of ['Wallet', 'Vault']) test(`${kind}: manual choice persists before incremental backup and invalidates prior verification`, async () => {
  const f = sagaFixture(); const w = withCoins(kind); f.collections[kind].push(w);
  const relayName = kind === 'Vault' ? 'updateVaultImage' : 'updateAppImage';
  const original = f.scope.Relay[relayName];
  f.scope.Relay[relayName] = payload => {
    assert.equal(f.collections[kind][0].specs.confirmedUTXOs[0].spendability, 'doNotSpend');
    return original(payload);
  };
  await f.run('markUTXOSpendabilityWorker', { originAppId: f.app.id, payload: { wallet: w, txId: coin().txId, vout: 0, spendability: 'doNotSpend' } });
  const encrypted = kind === 'Vault' ? f.remote.vault : f.remote.wallets[w.id];
  const restored = JSON.parse(encryption.decrypt(encryption.generateEncryptionKey(f.app.primarySeed), encrypted));
  assert.equal(restored.specs.confirmedUTXOs[0].spendability, 'doNotSpend');
  assert.ok(f.actions.some(action => action.type === 'invalidateBackupRepair'));
});

test('committed result is emitted exactly once before a held backup completes', async () => {
  let releaseBackup;
  const backupHold = new Promise(resolve => { releaseBackup = resolve; });
  const f = sagaFixture({ backupHold });
  const w = withCoins();
  f.collections.Wallet.push(w);

  const running = f.run('markUTXOSpendabilityWorker', { originAppId: f.app.id,
    payload: { wallet: w, txId: coin().txId, vout: 0, spendability: 'doNotSpend', requestId: 'held-backup' } });
  for (let turn = 0; turn < 20 &&
    !f.actions.some(action => action.type === 'utxos/setManualCoinChoiceResult'); turn += 1)
    await new Promise(resolve => setImmediate(resolve));

  assert.equal(f.collections.Wallet[0].specs.confirmedUTXOs[0].spendability, 'doNotSpend');
  let results = f.actions.filter(action => action.type === 'utxos/setManualCoinChoiceResult');
  assert.deepEqual(results.map(action => [action.payload.requestId, action.payload.status]),
    [['held-backup', 'committed']]);

  releaseBackup();
  await running;
  results = f.actions.filter(action => action.type === 'utxos/setManualCoinChoiceResult');
  assert.deepEqual(results.map(action => [action.payload.requestId, action.payload.status]),
    [['held-backup', 'committed']]);
});

for (const kind of ['Wallet', 'Vault']) for (const options of [
  { bhr: { automaticCloudBackup: false } }, { online: false }, { rejectIncremental: true }, { incrementalError: true },
]) test(`${kind}: local manual choice survives backup unavailability ${JSON.stringify(options)}`, async () => {
  const f = sagaFixture(options); const w = withCoins(kind); f.collections[kind].push(w);
  await f.run('markUTXOSpendabilityWorker', { originAppId: f.app.id, payload: { wallet: w, txId: coin().txId, vout: 0, spendability: 'doNotSpend' } });
  assert.equal(f.collections[kind][0].specs.confirmedUTXOs[0].spendability, 'doNotSpend');
  if (options.bhr || options.online === false) assert.equal(f.calls.length, 0);
  if (!options.bhr) assert.equal(f.state.bhr.pendingAllBackupByAppId[f.app.id], true);
  assert.equal(f.remote.wallets[w.id], undefined);
  assert.equal(f.remote.vault, undefined);
});

test('missing outpoint and repeated identical choice do not upload', async () => {
  const f = sagaFixture(); const w = withCoins(); w.specs.confirmedUTXOs[0] = coin(); f.collections.Wallet.push(w);
  for (const txId of ['missing', coin().txId]) {
    await f.run('markUTXOSpendabilityWorker', { originAppId: f.app.id, payload: { wallet: w, txId, vout: 0, spendability: 'doNotSpend' } });
  }
  assert.equal(f.calls.length, 0);
});

test('rejected local persistence never uploads an unapplied coin choice', async () => {
  const f = sagaFixture({ rejectLocalWrite: true }); const w = withCoins(); f.collections.Wallet.push(w);
  await f.run('markUTXOSpendabilityWorker', { originAppId: f.app.id, payload: { wallet: w, txId: coin().txId, vout: 0, spendability: 'doNotSpend' } });
  assert.equal(f.collections.Wallet[0].specs.confirmedUTXOs[0].spendability, 'spendable');
  assert.equal(f.calls.length, 0);
});

test('post-callback rollback reports local failure and never reports success', async () => {
  const f = sagaFixture({ failAfterWrite: true }); const w = withCoins(); f.collections.Wallet.push(w);
  await f.run('markUTXOSpendabilityWorker', { originAppId: f.app.id,
    payload: { wallet: w, txId: coin().txId, vout: 0, spendability: 'doNotSpend', requestId: 'rollback' } });
  assert.equal(f.collections.Wallet[0].specs.confirmedUTXOs[0].spendability, 'spendable');
  const results = f.actions.filter(action => action.type === 'utxos/setManualCoinChoiceResult');
  assert.deepEqual(results.map(action => action.payload.status), ['localFailure']);
  assert.equal(f.calls.length, 0);
});

test('missing and already-set targets retain proof by avoiding a local operation', async () => {
  const f = sagaFixture(); const w = withCoins(); w.specs.confirmedUTXOs[0] = coin(); f.collections.Wallet.push(w);
  for (const txId of ['missing', coin().txId]) await f.run('markUTXOSpendabilityWorker', {
    originAppId: f.app.id, payload: { wallet: w, txId, vout: 0, spendability: 'doNotSpend' },
  });
  assert.equal(f.actions.filter(action => action.type === 'invalidateBackupRepair').length, 0);
});

test('same-account network switch inside the write rolls back and reports stale scope once', async () => {
  const f = sagaFixture({ switchNetworkDuringWrite: true }); const w = withCoins(); f.collections.Wallet.push(w);
  await f.run('markUTXOSpendabilityWorker', { originAppId: f.app.id,
    payload: { wallet: w, txId: coin().txId, vout: 0, spendability: 'doNotSpend',
      networkType: enums.NetworkType.MAINNET, requestId: 'network-switch' } });
  assert.equal(f.collections.Wallet[0].specs.confirmedUTXOs[0].spendability, 'spendable');
  const results = f.actions.filter(action => action.payload?.requestId === 'network-switch');
  assert.equal(results.length, 1);
  assert.equal(results[0].payload.status, 'staleTarget');
});

for (const kind of ['Wallet', 'Vault']) for (const choice of ['doNotSpend', 'spendable']) test(`${kind}: restored manual ${choice} survives real refresh orchestration`, async () => {
  const f = sagaFixture(); const restored = withCoins(kind); restored.specs.confirmedUTXOs = [coin(choice)];
  f.collections[kind].push(restored);
  f.scope.ELECTRUM_CLIENT = { isClientConnected: true };
  f.scope.WALLET_SYNC_SCOPE_CHANGED = 'WALLET_SYNC_SCOPE_CHANGED';
  f.scope.ElectrumClient = {
    getConnectionGeneration: () => 1,
    assertConnectionGeneration: (_generation, networkType) => {
      assert.equal(networkType, enums.NetworkType.MAINNET);
    },
    resetCurrentPeerIndex: () => {
      throw new Error('Current-network refresh should not reconnect');
    },
  };
  f.scope.WalletUtilities.getNetworkByType = () => ({});
  f.scope.WalletOperations = { syncWalletsViaElectrumClient: async () => {
    const synced = clone(restored);
    synced.specs.confirmedUTXOs = [coin('spendable', { isManualOverride: false })];
    return { synchedWallets: [{ synchedWallet: synced, newUTXOs: [] }] };
  } };
  // Oppose the user's choice to prove the production manual-override branch wins.
  f.scope.classifyDustByAddress = () => ({
    taintedAddresses: new Set(choice === 'spendable' ? [coin().address] : []),
    initialTaintAddresses: new Set(), dustSpendTxids: new Set(),
  });
  f.scope.setSyncing = payload => ({ type: 'syncing', payload });
  f.scope.setElectrumNotConnectedErr = error => { throw Error(error); };
  f.scope.ELECTRUM_NOT_CONNECTED_ERR = 'offline'; f.scope.ELECTRUM_NOT_CONNECTED_ERR_TOR = 'tor-offline';
  loadFunctions(f.scope, 'src/store/sagas/wallets.ts', ['refreshWalletsWorker']);
  await f.run('refreshWalletsWorker', {
    originAppId: f.app.id,
    payload: { wallets: [restored], options: { hardRefresh: true } },
  });
  assert.equal(f.collections[kind][0].specs.confirmedUTXOs[0].spendability, choice);
  assert.equal(f.collections[kind][0].specs.confirmedUTXOs[0].isManualOverride, true);
});
