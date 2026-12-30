const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

// Exercise the production queue, setup worker and cold PIN lookup offline.
// Native storage, record primitives, Redux effects and Realm are synthetic.
function fixture(mode) {
  let session = 1, persisted, writes = 0, opens = 0, errors = 0;
  const notices = [], actions = [];
  const state = { storage: { appId: '' }, account: { allAccounts: [] } };
  const store = { getState: () => state, dispatch(action) {
    actions.push(action.type);
    if (action.type === 'setTempDetails') state.account.tempDetails = action.payload;
  } };
  const records = new Map();
  if (mode === 'named') {
    state.account.allAccounts.push({ appId: 'prior', accountIdentifier: '', realmId: 'keeper.realm' });
    records.set(undefined, { username: 'prior', password: JSON.stringify({ legacy: true }) });
  }
  const native = {
    ACCESSIBLE: {},
    async getGenericPassword({ service }) {
      if (errors > 0) { errors--; throw Error('read failed'); }
      return records.get(service) ?? false;
    },
    async setGenericPassword(username, password, { service }) {
      writes++;
      if (mode === 'absent' && writes === 1) throw Error('rejected');
      if (mode === 'contradictory') return { service };
      records.set(service, { username, password });
      if (mode === 'unknown') errors = 2;
      throw Error('lost acknowledgement');
    },
  };
  const currentBackupAccountSession = () => session;
  const modules = {
    'src/services/backup/transport': { currentBackupAccountSession },
    'src/store/store': { store }, 'react-native-keychain': native,
    './index': { getString: () => persisted }, './pinPersistence': {},
    'node-rsa': {}, buffer: {}, './startup-failure-observer': {},
    '../utils/service-utilities/config': { default: { ENC_KEY_STORAGE_IDENTIFIER: 'fixture' } },
    './credential-record': {
      generateSetupId: () => 'a'.repeat(32), generateRealmKey: () => 'fixture key',
      isAppPin: () => true, isRealmKey: () => true, parseCredential: JSON.parse,
      newCredential: (_, key) => ({ version: 1, key }), isLegacyCredential: record => !!record.legacy,
      matchesPin: (record, pin) => pin === (record.legacy ? 'prior' : 'correct'), realmKey: record => record.key,
    },
  };
  function compile(file) {
    const source = fs.readFileSync(__dirname + '/../../src/' + file, 'utf8');
    const exports = {};
    vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
    } }).outputText, { exports, require: name => modules[name] });
    return exports;
  }
  modules['./setupIntent'] = compile('storage/setupIntent.ts');
  const restart = () => compile('storage/secure-store.ts');
  const SecureStore = restart();
  const scope = {
    ...modules['./setupIntent'], store, SecureStore, currentBackupAccountSession,
    REALM_FILE: 'keeper.realm', generateAccountIdentifier: count => count ? 'abcdef' : '',
    RealmDatabase: { exists: () => mode === 'existing' },
    persistor: { flush() { persisted = JSON.stringify({ account: JSON.stringify(state.account) }); } },
    call: (fn, ...args) => () => (Array.isArray(fn) ? fn[1] : fn)(...args),
    select: fn => () => fn(state), put: action => () => store.dispatch(action),
    stringToArrayBuffer: () => new Uint8Array(64),
    dbManager: { initializeRealm() { opens++; return { success: false }; } },
  };
  for (const type of ['setupLoading', 'setTempDetails', 'finishStoringCreds', 'setKey', 'setCredStored'])
    scope[type] = payload => ({ type, payload });
  const source = fs.readFileSync(__dirname + '/../../src/store/sagas/login.ts', 'utf8');
  const worker = vm.runInNewContext(ts.transpileModule(source.slice(source.indexOf('let signupInFlight'),
    source.indexOf('export const credentialStorageWatcher')), { compilerOptions: {
    target: ts.ScriptTarget.ES2020,
  } }).outputText + '\ncredentialsStorageWorker', scope);
  async function run(interrupt) {
    const task = worker({ payload: { passcode: 'correct', startsForgotRecovery: mode === 'named', callback: (message, recover = false) =>
      notices.push({ message, recover }) } });
    let step = task.next();
    while (!step.done) {
      const result = await step.value();
      if (interrupt && writes && !opens) {
        if (interrupt === 'session') session += 2;
        step = interrupt === 'cancel' ? task.return() : task.next(result);
        interrupt = null;
      } else step = task.next(result);
    }
  }
  async function resume(passcode) {
    const dispatched = [];
    const auth = { ...scope, SecureStore: restart(), LoginMethod: { PIN: 'PIN' },
      RealmSchema: {}, put: action => () => dispatched.push(action),
      dbManager: { initializeRealm: (_, path, options) => ({
        success: path === state.account.tempDetails.realmId && options.isCurrent() && !options.existingOnly,
      }), getObjectByIndex: () => undefined },
    };
    for (const type of ['credsAuthenticatedError', 'setRecepitVerificationError', 'setupLoading',
      'setRecepitVerificationFailed', 'setAppCreated', 'setPendingSetupResume', 'credsAuthenticated'])
      auth[type] = payload => ({ type, payload });
    const login = vm.runInNewContext(ts.transpileModule(source.slice(source.indexOf('let loginAttempt'),
      source.indexOf('async function downgradeToPleb')), { compilerOptions: {
      target: ts.ScriptTarget.ES2020,
    } }).outputText + '\ncredentialsAuthWorker', auth);
    const task = login({ payload: { method: 'PIN', passcode } });
    let step = task.next();
    while (!step.done) {
      try { step = task.next(await step.value()); }
      catch (error) { step = task.throw(error); }
    }
    return dispatched;
  }
  return { run, restart, resume, SecureStore, notices, actions, state, records, counts: () => [writes, opens] };
}

for (const mode of ['committed', 'unknown']) {
  test(mode + ' write requires cold unlock and cannot be retried as creation', async () => {
    const f = fixture(mode);
    await f.run();
    assert.deepEqual(f.counts(), [1, mode === 'unknown' ? 0 : 1]);
    assert.equal(f.actions.includes('setKey'), false);
    assert.equal(f.notices[0].recover, true);
    const snapshot = JSON.stringify([...f.records]);
    await f.run();
    assert.equal(f.notices[1].recover, true);
    assert.equal(JSON.stringify([...f.records]), snapshot);
    const cold = f.restart();
    assert.equal(await cold.canRetrySetup(f.state.account.tempDetails), false);
    const denied = await f.resume('wrong');
    assert.equal(denied.some(action => action.type === 'setKey'), false);
    assert.deepEqual(denied.at(-1), { type: 'credsAuthenticated', payload: false });
    const resumed = await f.resume('correct');
    assert.deepEqual(resumed.slice(-3), [
      { type: 'setPendingSetupResume', payload: 'new' },
      { type: 'setKey', payload: 'fixture key' },
      { type: 'credsAuthenticated', payload: true },
    ]);
    assert.equal(await cold.hasPin({ throwOnError: true }), true);
    await assert.rejects(cold.unlockWithPin('wrong'), /Incorrect/);
    const proof = await cold.unlockWithPin('correct');
    assert.equal(proof.pending.setupId, f.state.account.tempDetails.setupId);
    assert.equal(await proof.isCurrent(), true);
    f.state.account.tempDetails.setupId = 'c'.repeat(32);
    assert.equal(await proof.isCurrent(), false);
    await assert.rejects(cold.unlockWithPin('correct'));
  });
}

test('confirmed absence permits a second write', async () => {
  const f = fixture('absent');
  await f.run();
  assert.equal(f.notices[0].recover, false);
  await f.run();
  assert.deepEqual(f.counts(), [2, 1]);
});

for (const reason of ['cancel', 'session']) {
  test(reason + ' after native commit never publishes credentials', async () => {
    const f = fixture();
    await f.run(reason);
    assert.deepEqual(f.counts(), [1, 0]);
    assert.equal(f.actions.includes('setCredStored'), false);
    assert.deepEqual(f.notices.map(n => n.recover), reason === 'cancel' ? [true] : []);
    assert.equal(await f.restart().hasPin({ throwOnError: true }), true);
  });
}

test('acknowledged setter with absent readback stays locked for this process', async () => {
  const f = fixture('contradictory');
  await f.run();
  assert.equal(f.notices[0].recover, true);
  assert.equal(await f.SecureStore.canRetrySetup(f.state.account.tempDetails), false);
  await f.run();
  assert.deepEqual(f.counts(), [1, 0]);
});

test('a pre-existing Realm cannot be paired with a new credential', async () => {
  const f = fixture('existing');
  await f.run();
  assert.deepEqual(f.counts(), [0, 0]);
  assert.equal(f.notices[0].recover, true);
});

test('named Forgot recovery preserves the prior owner and requires the new PIN', async () => {
  const f = fixture('named');
  const prior = JSON.stringify(f.records.get(undefined));
  await f.run();
  assert.deepEqual(f.counts(), [1, 1]);
  assert.equal(f.notices[0].recover, true);
  assert.equal(JSON.stringify(f.records.get(undefined)), prior);
  const cold = f.restart();
  assert.equal((await cold.unlockWithPin('prior')).account.appId, 'prior');
  assert.equal((await cold.unlockWithPin('correct')).pending.accountIdentifier, 'abcdef');
  const actions = await f.resume('correct');
  assert.deepEqual(actions.at(-3), { type: 'setPendingSetupResume', payload: 'forgot' });
  assert.deepEqual(actions.at(-1), { type: 'credsAuthenticated', payload: true });
  assert.equal(JSON.stringify(f.records.get(undefined)), prior);
});
