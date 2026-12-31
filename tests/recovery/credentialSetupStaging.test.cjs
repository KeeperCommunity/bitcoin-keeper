const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const ts = require('typescript');
const { runSaga } = require('redux-saga');
const effects = require('redux-saga/effects');
const { functions, loadModule } = require('./sagaHarness.cjs');

function fixture({ open = false, historyFails = false, persists = true, available = true, named = false, startsForgotRecovery = false, outcomes = [], realmExists = false, nativePresent = false } = {}) {
  const accountIdentifier = named ? 'abc123' : '';
  const state = {
    account: { allAccounts: named ? [{ appId: 'A', accountIdentifier: '', realmId: 'keeper.realm' }] : [] },
  };
  let persistedRoot;
  const events = [], messages = [];
  const login = loadModule('src/store/reducers/login.ts');
  state.login = login.initialState;
  let session = 1;
  let nextId = 0;
  const stage = payload => {
    state.account.tempDetails = payload;
    events.push(payload.unwritten ? 'stage' : 'reserve');
  };
  const scope = {
    ...effects,
    store: { getState: () => state, dispatch: action => stage(action.payload) },
    RealmDatabase: { exists: () => realmExists },
    currentBackupAccountSession: () => session,
    REALM_FILE: 'keeper.realm',
    generateAccountIdentifier: () => accountIdentifier,
    persistor: {
      async flush() {
        events.push('flush');
        if (persists) persistedRoot = JSON.stringify({ account: JSON.stringify(state.account) });
      },
    },
    ...loadModule('src/storage/setupIntent.ts', {
      './index': { getString: () => persistedRoot },
      './pinPersistence': { ROOT_PERSIST_KEY: 'persist:root' },
    }),
    SecureStore: {
      generateSetupId: () => (++nextId).toString(16).padStart(32, '0'),
      generateRealmKey: () => 'b'.repeat(64),
      async canStageCredential() {
        events.push('check');
        return available;
      },
      async replaceUnwrittenSetup(intent, replace) {
        if (intent.unwritten !== true || nativePresent ||
            !scope.readPersistedSetupIntent(intent)) return false;
        return replace();
      },
      async createCredential(_pin, _key, expectedIdentifier, reserveWrite) {
        assert.equal(expectedIdentifier, accountIdentifier);
        assert.equal(JSON.parse(JSON.parse(persistedRoot).account).tempDetails.accountIdentifier, accountIdentifier);
        const result = outcomes.shift() ?? 'success';
        if (result === 'duplicate') return 'Duplicate';
        assert.equal(await reserveWrite(), true);
        assert.equal(JSON.parse(JSON.parse(persistedRoot).account).tempDetails.unwritten, undefined);
        events.push('native write');
        return result === 'success';
      },
    },
    stringToArrayBuffer: () => new Uint8Array(64),
    dbManager: {
      async initializeRealm(_key, realmId, options) {
        assert.equal(realmId, 'keeper.realm' + accountIdentifier);
        assert.equal(options.isCurrent(), true);
        events.push('realm open');
        return { success: open };
      },
      createObject() {
        if (historyFails) throw new Error('synthetic history failure');
      },
    },
    ...login,
    setTempDetails: payload => ({ type: 'setTempDetails', payload }),
    DeviceInfo: { getVersion: () => 'test', getBuildNumber: () => 'test' },
    setAppVersion: () => ({ type: 'version' }),
    RealmSchema: {},
    fetchExchangeRates: () => ({ type: 'rates' }),
    uaiType: {},
    uaiChecks: () => ({ type: 'checks' }),
    getApp() {}, getMessaging() {}, getReleaseTopic() {}, subscribeToTopic() {},
    connectToNode: () => ({ type: 'connect' }),
  };
  const definitions = functions('src/store/sagas/login.ts', ['signupInFlight', 'credentialsStorageWorker']);
  vm.runInNewContext(ts.transpileModule(definitions, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText, scope);
  const run = (forgot = startsForgotRecovery) => runSaga({
    getState: () => state,
    dispatch(action) {
      state.login = login.default(state.login, action);
      if (action.type === 'setTempDetails') {
        stage(action.payload);
      }
    },
  }, scope.credentialsStorageWorker, {
    payload: { passcode: 'synthetic', startsForgotRecovery: forgot, callback: message => {
      messages.push(message);
      events.push(state.login.hasCreds ? 'startup warning' : 'setup failed');
    } },
  });
  const start = forgot => run(forgot).toPromise();
  return { start, run, events, messages, state, switchSession: () => { session += 2; } };
}

for (const named of [false, true]) {
  test(`${named ? 'named' : 'default'} setup verifies durable intent before the first credential write`, async () => {
    const f = fixture({ named });
    await f.start();
    assert.deepEqual(f.events, ['check', 'stage', 'flush', 'reserve', 'flush', 'native write', 'realm open', 'setup failed']);
  });
}

test('failed stage readback cannot write a credential or open Realm', async () => {
  const f = fixture({ persists: false });
  await f.start();
  assert.deepEqual(f.events, ['check', 'stage', 'flush', 'setup failed']);
});

test('an occupied service is never staged over its existing owner', async () => {
  const f = fixture({ available: false });
  await f.start();
  assert.deepEqual(f.events, ['check', 'setup failed']);
  assert.equal(f.state.account.tempDetails, undefined);
});


test('explicit Forgot purpose is durable before writing a replacement setup PIN', async () => {
  const f = fixture({ named: true, startsForgotRecovery: true });
  await f.start();
  assert.equal(f.state.account.tempDetails.startsForgotRecovery, true);
  assert.deepEqual(f.events, ['check', 'stage', 'flush', 'reserve', 'flush', 'native write', 'realm open', 'setup failed']);
});

test('a duplicate PIN leaves an exact unwritten intent which can change to Forgot mode', async () => {
  const f = fixture({ named: true, outcomes: ['duplicate'] });
  await f.start();
  const original = f.state.account.tempDetails;
  assert.equal(original.unwritten, true);
  await f.start(true);
  assert.notEqual(f.state.account.tempDetails.setupId, original.setupId);
  assert.equal(f.state.account.tempDetails.accountIdentifier, original.accountIdentifier);
  assert.equal(f.state.account.tempDetails.startsForgotRecovery, true);
  assert.equal(f.events.filter(event => event === 'native write').length, 1);
});

for (const [name, options] of [
  ['unknown native write', { outcomes: ['unknown'] }],
  ['an existing pending Realm', { outcomes: ['duplicate'], realmExists: true }],
  ['an occupied native service', { outcomes: ['duplicate'], nativePresent: true }],
]) {
  test(`mode change retains the original intent after ${name}`, async () => {
    const f = fixture({ named: true, ...options });
    await f.start();
    const original = f.state.account.tempDetails;
    const writes = f.events.filter(event => event === 'native write').length;
    await f.start(true);
    assert.equal(f.state.account.tempDetails, original);
    assert.equal(f.events.filter(event => event === 'native write').length, writes);
  });
}

test('only the active writer owns loading, duplicate failure clears it and retry commits', async () => {
  const f = fixture({ open: true, outcomes: ['duplicate'] });
  const first = f.start();
  assert.equal(f.state.login.loading.storingCreds, true);
  const repeated = f.start();
  assert.equal(f.state.login.loading.storingCreds, true);
  await Promise.all([first, repeated]);
  assert.equal(f.state.login.loading.storingCreds, false);
  assert.equal(f.state.login.hasCreds, false);
  assert.equal(f.events.filter(event => event === 'setup failed').length, 2);
  await f.start();
  assert.equal(f.state.login.loading.storingCreds, false);
  assert.equal(f.state.login.hasCreds, true);
  assert.equal(f.events.filter(event => event === 'native write').length, 1);
  assert.equal(f.events.filter(event => event === 'setup failed').length, 2);
});

for (const reason of ['cancel', 'session', 'account', 'failure']) {
  test(`credential loading ends on ${reason} without publishing credentials`, async () => {
    const f = fixture({ persists: reason !== 'failure' });
    const task = f.run();
    assert.equal(f.state.login.loading.storingCreds, true);
    if (reason === 'cancel') task.cancel();
    if (reason === 'session') f.switchSession();
    if (reason === 'account') f.state.account.allAccounts = [];
    await task.toPromise();
    assert.equal(f.state.login.loading.storingCreds, false);
    assert.equal(f.state.login.hasCreds, false);
    assert.equal(f.events.includes('native write'), false);
    assert.equal(f.events.filter(event => event === 'setup failed').length, reason === 'session' ? 0 : 1);
  });
}

test('late startup errors are reported without clearing committed credentials', async () => {
  const f = fixture({ open: true, historyFails: true });
  await f.start();
  assert.equal(f.state.login.loading.storingCreds, false);
  assert.equal(f.state.login.hasCreds, true);
  assert.equal(f.events.includes('setup failed'), false);
  assert.equal(f.events.filter(event => event === 'startup warning').length, 1);
  assert.deepEqual(f.messages, ['Passcode saved, but some startup tasks could not finish.']);
});
