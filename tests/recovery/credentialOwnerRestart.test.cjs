const { test } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createHash, webcrypto } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const AES = require('crypto-js');
const ts = require('typescript');
const { runSaga } = require('redux-saga');
const effects = require('redux-saga/effects');
const { loadModule } = require('./sagaHarness.cjs');

const root = path.resolve(__dirname, '../..');
function compile(source, scope) {
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText, scope);
}
const loginSource = ts.createSourceFile('login.ts',
  fs.readFileSync(path.join(root, 'src/store/sagas/login.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
const worker = loginSource.statements.find(node =>
  ts.isFunctionDeclaration(node) && node.name?.text === 'credentialsAuthWorker');
assert.ok(worker);

const pinFor = (owner) => owner === 'A' ? '1001' : '2002';
const keyFor = (owner) => owner === 'A' ? 'a'.repeat(64) : 'b'.repeat(64);
const hash512 = (pin) => createHash('sha512').update(pin).digest('hex');
const pubKey = Buffer.from('synthetic public key').toString('base64');
const enrollmentLabel = 'disposable enrollment';

function legacyRecord(owner) {
  const hash = hash512(pinFor(owner));
  return {
    username: 'synthetic',
    password: JSON.stringify({
      hash,
      enc_key: AES.AES.encrypt(keyFor(owner), hash).toString(),
      pubKey,
      enrollmentLabel,
    }),
  };
}

// Run actual credential and login code in a new VM for every cold start. Model
// native I/O and Realm to control fault timing without using device data.
function fixture(options = {}) {
  const owner = options.owner ?? 'B';
  const accounts = [
    { appId: 'A', accountIdentifier: '', realmId: 'keeper.realm', isDefault: true },
    { appId: 'B', accountIdentifier: 'service-B', realmId: 'B.realm', isDefault: false },
  ];
  const state = { storage: { appId: 'A', appVersion: '2.6.5', defaultWalletCreated: {} },
    account: { allAccounts: options.pending ? accounts.slice(0, options.pending.accountIdentifier ? 1 : 0) : options.legacy ? [] : accounts, tempDetails: options.pending ?? null, backupMethodByAppId: {}, biometricEnabledAppId: owner },
    settings: { loginMethod: 'BIOMETRIC' },
    wallet: { retained: 'A-cache' } };
  const actions = [], reads = [], writes = [], opens = [];
  let session = 1;
  const records = options.records ?? new Map(accounts.map(account => [
    account.accountIdentifier || undefined, legacyRecord(account.appId),
  ]));
  if (options.pending?.accountIdentifier)
    records.set(options.pending.accountIdentifier, records.get('service-B'));
  const control = { state, actions, reads, writes, opens, records, changeSession: () => { session += 2; } };
  const native = {
    ACCESSIBLE: { WHEN_UNLOCKED: 'synthetic-when-unlocked' },
    async getGenericPassword({ service }) {
      reads.push(service);
      const value = records.get(service) ?? false;
      await options.onRead?.(control, service);
      return value;
    },
    async setGenericPassword(username, password, attributes) {
      writes.push(attributes);
      if (options.rejectBeforeCommit) throw Error('synthetic native rejection');
      records.set(attributes.service, { username, password });
      if (options.loseAck) return false;
      return true;
    },
  };
  const scope = { ...effects, exports: {}, Buffer, crypto: webcrypto, TextEncoder, Uint8Array, performance,
    console: { log() {} },
    currentBackupAccountSession: () => session, store: { getState: () => state, subscribe: () => () => {} },
    LoginMethod: { PIN: 'PIN', BIOMETRIC: 'BIO' },
    stringToArrayBuffer: key => new Uint8Array(Array.from(key, c => c.charCodeAt(0))),
    RealmSchema: { KeeperApp: 'KeeperApp' }, REALM_FILE: 'keeper.realm',
    dbManager: {
      async initializeRealm(key, realmId, opts) {
        if (options.pending) assert.equal(opts.existingOnly, true);
        opens.push(realmId ?? 'keeper.realm');
        assert.deepEqual(Array.from(key), Array.from(Buffer.from(keyFor(owner))));
        await options.onOpen?.(control);
        return options.openFails ? { success: false, error: 'synthetic open failure' } : { success: true };
      },
      getObjectByIndex: () => ({ id: options.realmOwner ?? owner, version: '2.6.5',
        ...(options.pending && !options.ambiguous ? { appName: '', backup: {} } : {}) }),
    },
    captureBackupWriteIntent: () => undefined,
    DeviceInfo: { getVersion: () => '2.6.5', getBuildNumber: () => '621' },
    semver: require('semver'), observeCurrentVersionHistory() {},
    uaiType: new Proxy({}, { get: (_, name) => name }),
    require(name) {
      if (name === 'react-native-keychain') return native;
      if (name === 'react-native') return { TurboModuleRegistry: { getEnforcing: (module) => {
        assert.equal(module, 'RNGetRandomValues');
        return {
          getRandomBase64: length => Buffer.from(webcrypto.getRandomValues(new Uint8Array(length))).toString('base64'),
        };
      } } };
      if (name === './setupIntent') return loadModule('src/storage/setupIntent.ts', {
        './index': { getString: () => JSON.stringify({ account: JSON.stringify({
          tempDetails: Object.hasOwn(options, 'savedPending') ? options.savedPending : options.pending,
        }) }) },
        './pinPersistence': { ROOT_PERSIST_KEY: 'persist:root' },
      });
      if (name === './credential-record') return recordScope.exports;
      if (name === 'src/store/store') return { store: scope.store };
      if (name === 'src/services/backup/transport') return { currentBackupAccountSession: () => session };
      if (name.includes('service-utilities/encryption')) return {
        hash512,
        decrypt: (hash, encrypted) => AES.AES.decrypt(encrypted, hash).toString(AES.enc.Utf8),
        getRandomBytes: (size) => Buffer.from(webcrypto.getRandomValues(new Uint8Array(size))).toString('hex'),
      };
      if (name.endsWith('service-utilities/config')) return { default: { ENC_KEY_STORAGE_IDENTIFIER: 'synthetic' } };
      if (name === './startup-failure-observer') return {};
      if (name === 'node-rsa') return { default: class {
        importKey() {}
        verify() { return options.signatureAccepted !== false; }
      } };
      if (name === 'react-native-quick-crypto') return { scrypt: options.scrypt ?? require('node:crypto').scrypt };
      if (name === 'buffer' || name.startsWith('@noble/')) return require(name);
      throw Error('Unexpected dependency: ' + name);
    },
  };
  for (const name of ['credsAuthenticatedError', 'setRecepitVerificationError',
    'setRecepitVerificationFailed', 'setupLoading', 'setKey', 'setAppCreated', 'setPendingSetupResume',
    'migrateLegacyAutomaticCloudBackup', 'setAppId', 'setTempDetails', 'credsAuthenticated',
    'connectToNode', 'fetchExchangeRates', 'fetchSignedDelayedTransaction', 'fetchDelayedPolicyUpdate',
    'resetSyncing', 'autoSyncWallets', 'uaiChecks', 'loadConciergeUserOnLogin', 'setLoginMethod'])
    scope[name] = payload => ({ type: name, payload });
  const recordScope = { ...scope, exports: {} };
  compile(fs.readFileSync(path.join(root, 'src/storage/credential-record.ts'), 'utf8'), recordScope);
  const credentialScope = { ...scope, exports: {} };
  compile(fs.readFileSync(path.join(root, 'src/storage/secure-store.ts'), 'utf8'), credentialScope);
  scope.SecureStore = credentialScope.exports;
  compile('let loginAttempt;\n' + worker.getText(loginSource), scope);
  control.api = scope.SecureStore;
  control.credentials = recordScope.exports;
  control.run = async () => {
    const challenge = options.biometric
      ? await control.api.beginBiometricChallenge(owner, 'login') : undefined;
    return runSaga({ getState: () => state, onError() {}, dispatch(action) {
    actions.push(action);
    if (action.type === 'setAppId' && state.storage.appId !== action.payload) {
      state.storage.appId = action.payload;
      session++;
    }
  } }, scope.credentialsAuthWorker, { payload: {
    method: options.biometric ? 'BIO' : 'PIN', reLogin: false, appId: owner, biometricChallenge: challenge,
    passcode: options.biometric ? 'synthetic signature' : options.pin ?? pinFor(owner),
  } }).toPromise();
  };
  return control;
}
const publishesKey = f => f.actions.some(a => a.type === 'setKey');
const succeeded = f => f.actions.some(a => a.type === 'credsAuthenticated' && a.payload === true);
const serviceFor = (owner) => owner === 'A' ? undefined : 'service-B';

for (const owner of ['A', 'B']) test(`${owner} cold login routes by native service after lost write acknowledgement`, async () => {
  const first = fixture({ owner, loseAck: true });
  const initialCatalog = JSON.stringify(first.state.account.allAccounts);
  const other = first.records.get(serviceFor(owner === 'A' ? 'B' : 'A'));
  await first.run();
  assert.equal(succeeded(first), true, String(first.actions.find(a => a.type === 'credsAuthenticatedError' && a.payload)?.payload));
  assert.equal(first.writes.length, 1);
  assert.equal(first.writes[0].service, serviceFor(owner));
  assert.equal(first.writes[0].keeperPreserveExisting, true);
  const migrated = JSON.parse(first.records.get(serviceFor(owner)).password);
  assert.equal(migrated.version, 1);
  assert.equal(migrated.pubKey, pubKey);
  assert.equal(migrated.metadata.enrollmentLabel, enrollmentLabel);

  const cold = fixture({ owner, records: first.records });
  await cold.run();
  assert.deepEqual(cold.opens, [owner === 'A' ? 'keeper.realm' : 'B.realm']);
  assert.equal(succeeded(cold), true);
  assert.equal(cold.writes.length, 0);
  assert.equal(JSON.stringify(cold.state.account.allAccounts), initialCatalog);
  assert.equal(cold.records.get(serviceFor(owner === 'A' ? 'B' : 'A')), other);
  assert.equal(cold.state.wallet.retained, 'A-cache');
});

test('old PIN after native replacement cannot open Realm or update the owner', async () => {
  const first = fixture(); await first.run();
  assert.equal(succeeded(first), true);
  const rotated = '3003';
  assert.equal(await first.api.rotateCredential(pinFor('B'), rotated, 'B', () => true), true);
  const rotatedRecord = JSON.parse(first.records.get('service-B').password);
  assert.equal(rotatedRecord.pubKey, pubKey);
  assert.equal(rotatedRecord.metadata.enrollmentLabel, enrollmentLabel);
  const cold = fixture({ records: first.records }); await cold.run();
  assert.deepEqual(cold.opens, []); assert.deepEqual(cold.writes, []);
  assert.equal(publishesKey(cold), false);
  const newPin = fixture({ records: first.records, pin: rotated }); await newPin.run();
  assert.equal(succeeded(newPin), true);
});

test('failure before commit leaves the legacy credential usable after restart', async () => {
  const first = fixture({ rejectBeforeCommit: true });
  const before = first.records.get('service-B');
  await first.run();
  assert.equal(succeeded(first), true);
  assert.equal(first.writes.length, 1);
  assert.equal(first.records.get('service-B'), before);
  const cold = fixture({ records: first.records }); await cold.run();
  assert.equal(succeeded(cold), true);
  assert.equal(JSON.parse(cold.records.get('service-B').password).version, 1);
});

test('unknown committed write stays intact through unreadable readback and cold restart', async () => {
  let failures = 0;
  const first = fixture({
    loseAck: true,
    onRead(control, service) {
      if (service === 'service-B' && control.writes.length && failures < 2) {
        failures++;
        throw Error('synthetic readback failure');
      }
    },
  });
  await first.run();
  assert.equal(failures, 2);
  assert.equal(first.writes.length, 1);
  assert.equal(publishesKey(first), false);
  assert.equal(succeeded(first), false);
  assert.equal(JSON.parse(first.records.get('service-B').password).version, 1);
  const cold = fixture({ records: first.records }); await cold.run();
  assert.equal(succeeded(cold), true);
  assert.deepEqual(cold.opens, ['B.realm']);
  assert.deepEqual(cold.writes, []);
});

for (const options of [{ openFails: true }, { realmOwner: 'A' }])
  test(`failed or foreign Realm refuses owner migration: ${JSON.stringify(options)}`, async () => {
    const f = fixture(options); await f.run();
    assert.deepEqual(f.writes, []); assert.equal(publishesKey(f), false);
    assert.ok(f.actions.some(a => a.type === 'credsAuthenticated' && a.payload === false));
  });
for (const boundary of ['onRead', 'onOpen']) for (const change of ['session', 'realmId', 'accountIdentifier', 'nativeRecord', 'remove'])
  test(`${change} change during ${boundary} suppresses stale login and credential migration`, async () => {
    let changed = false;
    const f = fixture({ [boundary](c, service) {
      if (changed || (boundary === 'onRead' && service !== 'service-B')) return;
      changed = true;
      if (change === 'session') c.changeSession();
      else if (change === 'remove') c.state.account.allAccounts = c.state.account.allAccounts.filter(a => a.appId !== 'B');
      else if (change === 'nativeRecord') c.records.set('service-B', legacyRecord('B'));
      else c.state.account.allAccounts = c.state.account.allAccounts.map(a => a.appId === 'B' ? { ...a, [change]: 'changed' } : a);
    } });
    await f.run(); assert.deepEqual(f.writes, []); assert.equal(publishesKey(f), false);
    assert.equal(f.actions.some(a => a.type === 'setAppId'), false);
  });
test('ambiguous catalog service identity cannot open a Realm', async () => {
  const f = fixture(); f.state.account.allAccounts.push({ ...f.state.account.allAccounts[1], appId: 'C' });
  await f.run(); assert.deepEqual(f.opens, []); assert.deepEqual(f.writes, []);
});
test('legacy default-service lookup retains absence of catalog owner', async () => {
  const f = fixture({ legacy: true, owner: 'A' });
  const result = await f.api.unlockWithPin(pinFor('A'));
  assert.equal(result.key, keyFor('A')); assert.equal(result.account, undefined);
  assert.ok(f.reads.length > 0 && f.reads.every(service => service === undefined));
});
test('unknown biometric account cannot read the default credential service', async () => {
  const f = fixture();
  assert.equal(await f.api.beginBiometricChallenge('UNKNOWN', 'login'), undefined);
  await assert.rejects(f.api.unlockWithBiometric('synthetic', 'UNKNOWN', undefined));
  assert.deepEqual(f.reads, []);
});
for (const owner of ['A', 'B']) test(`${owner} biometric-only legacy login preserves owner, enrollment and credential`, async () => {
  const f = fixture({ owner, biometric: true });
  const before = f.records.get(serviceFor(owner));
  await f.run();
  assert.deepEqual(f.opens, [owner === 'A' ? 'keeper.realm' : 'B.realm']);
  assert.deepEqual(f.writes, []);
  assert.equal(f.records.get(serviceFor(owner)), before);
  assert.equal(succeeded(f), true);
});
test('rejected biometric signature cannot open Realm or mutate the credential', async () => {
  const f = fixture({ biometric: true, signatureAccepted: false }); await f.run();
  assert.deepEqual(f.opens, []); assert.deepEqual(f.writes, []); assert.equal(publishesKey(f), false);
});

const legacyDefaultPending = { realmId: 'keeper.realm', accountIdentifier: '' };
const legacyNamedPending = { realmId: 'keeper.realmabc123', accountIdentifier: 'abc123' };
for (const [owner, pending] of [['A', legacyDefaultPending], ['B', legacyNamedPending]]) {
  test(`legacy ${owner} pending resumes its existing KeeperApp through setup checks`, async () => {
    const f = fixture({ owner, pending });
    await f.run();
    assert.deepEqual(f.opens, [pending.realmId]);
    assert.equal(f.state.storage.appId, '');
    assert.equal(f.state.account.tempDetails, pending);
    assert.deepEqual(f.state.account.allAccounts.map(account => account.appId), owner === 'B' ? ['A'] : []);
    assert.equal(f.actions.some(action => action.type === 'setPendingSetupResume' && action.payload === 'new'), true);
    assert.equal(f.actions.some(action => action.type === 'setAppCreated' && action.payload === true), false);
    assert.equal(publishesKey(f), true);
    assert.equal(f.writes.length, 0);
  });
}

test('ambiguous legacy pending owner routes to seed verification without publishing the account', async () => {
  const f = fixture({ pending: legacyNamedPending, ambiguous: true });
  await f.run();
  assert.equal(f.actions.some(action => action.type === 'setPendingSetupResume' && action.payload === 'restore'), true);
  assert.deepEqual(f.state.account.allAccounts.map(account => account.appId), ['A']);
  assert.equal(f.writes.length, 0);
});

for (const [reason, options, expectedOpens] of [
  ['incorrect PIN', { pin: '9999' }, []],
  ['missing Realm', { openFails: true }, [legacyNamedPending.realmId]],
  ['indexed owner conflict', { realmOwner: 'A' }, [legacyNamedPending.realmId]],
  ['changed persisted mapping', { savedPending: null }, []],
  ['wrong Realm path', { pending: { ...legacyNamedPending, realmId: 'other.realm' } }, []],
]) {
  test(`legacy pending setup refuses ${reason}`, async () => {
    const f = fixture({ pending: legacyNamedPending, ...options });
    await f.run();
    assert.deepEqual(f.opens, expectedOpens);
    assert.equal(f.state.storage.appId, 'A');
    assert.equal(publishesKey(f), false);
    assert.equal(f.writes.length, 0);
  });
}

test('v1 native contract matches Noble for setup and cold verification', async () => {
  const { scryptAsync } = require('@noble/hashes/scrypt.js');
  const options = { N: 32768, r: 8, p: 3, maxmem: 33 * 1024 * 1024 };
  const current = () => true;
  const credentials = fixture({ scrypt(password, salt, length, params, done) {
    assert.deepEqual([...password], [48, 49, 50, 51]);
    assert.equal(salt.length, 16);
    assert.equal(length, 32);
    assert.deepEqual({ ...params }, options);
    require('node:crypto').scrypt(password, salt, length, params, done);
  } }).credentials;
  const record = await credentials.newCredential('0123', keyFor('A'), current);
  const reference = await scryptAsync('0123', Buffer.from(record.salt, 'hex'), { ...options, dkLen: 32 });
  assert.equal(record.verifier, Buffer.from(reference).toString('hex'));
  const saved = { version: 1, key: keyFor('A'), salt: '00112233445566778899aabbccddeeff',
    verifier: '33697220459b8107ee093ba9dff17e79d0a038e36a6d15a3d57508d54ba103ec' };
  assert.equal(await credentials.matchesPin(saved, '0123', current), true);
  assert.equal(await fixture().credentials.matchesPin(saved, '0124', current), false);
});

test('bridge failures and malformed output cannot create or authenticate a credential', async () => {
  const record = { version: 1, key: keyFor('A'), salt: '00'.repeat(16), verifier: '00'.repeat(32) };
  let response;
  const { credentials } = fixture({ scrypt(...args) { response(args.at(-1)); } });
  for (response of [
    () => { throw Error('synthetic failure'); },
    done => done(Error('synthetic failure'), Buffer.alloc(32)),
    done => done(false, Buffer.alloc(32)),
    ...[undefined, '0'.repeat(32), Array(32).fill(0), new Uint16Array(32),
      Buffer.alloc(31), Buffer.alloc(33)].map(value => done => done(null, value)),
  ]) {
    await assert.rejects(credentials.newCredential('0123', record.key, () => true), /Saved credential is unavailable/);
    await assert.rejects(credentials.matchesPin(record, '0123', () => true), /Saved credential is unavailable/);
  }
});

test('stale requests skip dispatch or discard and clear a late native result', async () => {
  let finish;
  let current = false;
  const { credentials } = fixture({ scrypt(...args) { finish = args.at(-1); } });
  const create = () => credentials.newCredential('0123', keyFor('A'), () => current);
  await assert.rejects(create());
  assert.equal(finish, undefined);
  const record = { version: 1, key: keyFor('A'), salt: '00'.repeat(16), verifier: '11'.repeat(32) };
  for (const request of [create, () => credentials.matchesPin(record, '0123', () => current)]) {
    current = true;
    const pending = request();
    current = false;
    const result = Buffer.alloc(32, 0x11);
    finish(null, result);
    await assert.rejects(pending);
    assert.deepEqual(result, Buffer.alloc(32));
  }
});
