const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { runSaga } = require('redux-saga');
const { call, put, select } = require('redux-saga/effects');

const file = path.join(__dirname, '../../src/store/sagas/login.ts');
const source = ts.createSourceFile(
  file,
  fs.readFileSync(file, 'utf8'),
  ts.ScriptTarget.Latest,
  true
);
const worker = source.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'credentialsAuthWorker'
);
assert.ok(worker, 'production authentication worker exists');
const code = ts.transpileModule(worker.getText(source), {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(pauseAt, options = {}) {
  const {
    persistedAppId = 'A',
    keeperApp = { id: 'A' },
    allAccounts = [
      {
        appId: 'A',
        realmId: 'A.realm',
        accountIdentifier: '',
      },
    ],
    appVersion = '2.5.0',
    pendingSetup = !allAccounts.length && !persistedAppId ? { realmId: 'keeper.realm', accountIdentifier: '' } : null,
  } = options;
  const state = {
    storage: { appId: persistedAppId, appVersion, defaultWalletCreated: {} },
    account: {
      allAccounts,
      tempDetails: pendingSetup,
      backupMethodByAppId: {},
    },
  };
  let session = 7;
  let openedRealmActive = true;
  const paused = deferred();
  const resume = deferred();
  const actions = [];
  const realmOpens = [];
  const upgradeCalls = [];
  const migrationCalls = [];
  const gate = (value) => {
    paused.resolve();
    return resume.promise.then(() => value);
  };
  const scope = {
    call,
    put,
    select,
    currentBackupAccountSession: () => session,
    LoginMethod: { PIN: 'PIN' },
    SecureStore: {
      unlockWithPin: () => {
        const result = {
          key: 'a'.repeat(64),
          account: !pendingSetup && allAccounts[0] ? { ...allAccounts[0] } : undefined,
          pending: state.account.tempDetails,
          isCurrent: async () => true,
        };
        return pauseAt === 'credential' ? gate(result) : result;
      },
      migrateCredential: async (_credential, _passcode, stillVerified) => {
        if (pauseAt === 'migration') await gate();
        if (stillVerified()) migrationCalls.push('committed');
      },
    },
    stringToArrayBuffer: () => new Uint8Array([1]),
    dbManager: {
      initializeRealm: (_key, realmId, options) => {
        assert.equal(options.existingOnly, !pendingSetup?.setupId);
        assert.equal(options.isCurrent(), true);
        realmOpens.push(realmId);
        const result = { success: true, isActive: () => openedRealmActive };
        return pauseAt === 'realm' ? gate(result) : result;
      },
      getObjectByIndex: () => pauseAt === 'owner' ? gate(keeperApp) : keeperApp,
      getCollection: () => [{ version: `${appVersion}(2)` }],
    },
    RealmSchema: { KeeperApp: 'KeeperApp', VersionHistory: 'VersionHistory' },
    REALM_FILE: 'keeper.realm',
    store: { getState: () => state },
    DeviceInfo: { getVersion: () => '2.5.16', getBuildNumber: () => '2' },
    semver: require('semver'),
    applyUpgradeSequence: (args) => {
      upgradeCalls.push(args);
      throw Error('fixture stop');
    },
    console: { log() {} },
  };
  for (const name of [
    'credsAuthenticatedError',
    'setRecepitVerificationError',
    'setRecepitVerificationFailed',
    'setupLoading',
    'setKey', 'setAppCreated', 'setPendingSetupResume',
    'migrateLegacyAutomaticCloudBackup',
    'setAppId',
    'setTempDetails',
    'credsAuthenticated',
  ])
    scope[name] = (payload) => ({ type: name, payload });
  vm.runInNewContext('let loginAttempt;\n' + code, scope);
  const run = () =>
    runSaga(
      { getState: () => state, dispatch(action) {
        actions.push(action);
        if (action.type === 'setAppId' && state.storage.appId !== action.payload) {
          state.storage.appId = action.payload;
          session++;
        }
      }, onError: () => {} },
      scope.credentialsAuthWorker,
      { payload: { method: 'PIN', passcode: 'disposable passcode', reLogin: false } }
    ).toPromise();
  const switchRoundTrip = () => {
    state.storage.appId = 'B';
    session += 1;
    state.storage.appId = 'A';
    session += 1;
  };
  return {
    paused, resume, actions, realmOpens, migrationCalls, upgradeCalls, run, state, switchRoundTrip,
    replaceOpenedRealm() { openedRealmActive = false; },
  };
}

test('old login cannot reopen Realm after A -> B -> A while credentials are pending', async () => {
  const f = fixture('credential');
  const pending = f.run();
  await f.paused.promise;
  f.switchRoundTrip();
  f.resume.resolve();
  await pending;
  assert.deepEqual(f.realmOpens, []);
  assert.equal(
    f.actions.some((action) => action.type === 'setKey'),
    false
  );
  assert.equal(f.upgradeCalls.length, 0);
});

test('old login cannot start upgrade after A -> B -> A during Realm open', async () => {
  const f = fixture('realm');
  const pending = f.run();
  await f.paused.promise;
  f.switchRoundTrip();
  f.resume.resolve();
  await pending;
  assert.equal(f.realmOpens.length, 1);
  assert.equal(
    f.actions.some((action) => action.type === 'setAppId'),
    false
  );
  assert.equal(f.upgradeCalls.length, 0);
});

test('fresh account without KeeperApp completes login when persisted app ID is empty', async () => {
  const f = fixture(null, {
    persistedAppId: '',
    keeperApp: null,
    allAccounts: [],
    appVersion: '2.5.16',
  });
  await f.run();
  assert.deepEqual(f.realmOpens, ['keeper.realm']);
  assert.deepEqual(f.state.account.tempDetails, { realmId: 'keeper.realm', accountIdentifier: '' });
  assert.equal(f.actions.some((action) => action.type === 'setAppId'), false);
  assert.equal(
    f.actions.some((action) => action.type === 'credsAuthenticated' && action.payload === true),
    true
  );
  assert.equal(f.upgradeCalls.length, 0);
});

test('fresh account login rejects a stale nonempty persisted app ID', async () => {
  const f = fixture(null, {
    persistedAppId: 'STALE',
    keeperApp: null,
    allAccounts: [],
    appVersion: '2.5.16',
  });
  await f.run();
  assert.equal(f.realmOpens.length, 1);
  assert.equal(
    f.actions.some((action) => action.type === 'setTempDetails'),
    false
  );
  assert.equal(
    f.actions.some((action) => action.type === 'credsAuthenticated' && action.payload === true),
    false
  );
  assert.equal(f.upgradeCalls.length, 0);
});

test('known account with missing KeeperApp fails authentication', async () => {
  const f = fixture(null, {
    persistedAppId: '',
    keeperApp: null,
    appVersion: '2.5.16',
  });
  await f.run();
  assert.equal(f.realmOpens.length, 1);
  assert.equal(
    f.actions.some((action) => action.type === 'credsAuthenticated' && action.payload === true),
    false
  );
  assert.equal(
    f.actions.some((action) => action.type === 'credsAuthenticated' && action.payload === false),
    true
  );
  assert.equal(f.upgradeCalls.length, 0);
});


test('a duplicate login in the same session cannot repeat Realm and terminal side effects', async () => {
  const f = fixture('credential', {
    persistedAppId: '',
    keeperApp: null,
    allAccounts: [],
    appVersion: '2.5.16',
  });
  const pending = f.run();
  await f.paused.promise;
  await f.run();
  f.resume.resolve();
  await pending;
  assert.deepEqual(f.realmOpens, ['keeper.realm']);
  assert.equal(f.actions.filter(a => a.type === 'setKey').length, 1);
  assert.equal(f.actions.filter(a => a.type === 'credsAuthenticated' && a.payload === true).length, 1);
});


for (const boundary of ['owner', 'migration']) {
  test(`same-session Realm replacement during ${boundary} cannot commit migration or login`, async () => {
    const f = fixture(boundary);
    const pending = f.run();
    await f.paused.promise;
    f.replaceOpenedRealm();
    f.resume.resolve();
    await pending;
    assert.deepEqual(f.realmOpens, ['A.realm']);
    assert.equal(f.migrationCalls.length, 0);
    assert.equal(f.upgradeCalls.length, 0);
    assert.equal(f.actions.some(action => action.type === 'setKey' ||
      (action.type === 'credsAuthenticated' && action.payload === true) ||
      (action.type === 'setPendingSetupResume' && action.payload)), false);
  });
}


const pendingNamedSetup = { realmId: 'keeper.realmabc123', accountIdentifier: 'abc123', setupId: 'a'.repeat(32) };
for (const keeperApp of [null, { id: 'B', version: '2.5.16' }]) {
  test(`pending named setup resumes through setup checks ${keeperApp ? 'after' : 'before'} a KeeperApp row`, async () => {
    const f = fixture(null, { pendingSetup: pendingNamedSetup, keeperApp });
    await f.run();
    assert.deepEqual(f.realmOpens, [pendingNamedSetup.realmId]);
    assert.equal(f.state.storage.appId, '');
    assert.equal(f.state.account.allAccounts[0].appId, 'A');
    assert.equal(f.state.account.tempDetails, pendingNamedSetup);
    assert.ok(f.actions.some(a => a.type === 'setPendingSetupResume' && a.payload === 'new'));
    assert.ok(f.actions.some(a => a.type === 'credsAuthenticated' && a.payload === true));
    assert.ok(f.actions.every(a => a.type !== 'setAppCreated' || a.payload === false));
    assert.deepEqual(f.migrationCalls, []);
    assert.deepEqual(f.upgradeCalls, []);
  });
}

test('a staged named Realm cannot replace an indexed owner with the same KeeperApp ID', async () => {
  const f = fixture(null, { pendingSetup: pendingNamedSetup, keeperApp: { id: 'A' } });
  await f.run();
  assert.equal(f.state.storage.appId, 'A');
  assert.equal(f.actions.some(a => a.type === 'setKey' || (a.type === 'credsAuthenticated' && a.payload)), false);
  assert.deepEqual(f.migrationCalls, []);
});


test('early Forgot setup restarts in seed recovery before any KeeperApp row exists', async () => {
  const f = fixture(null, {
    pendingSetup: { ...pendingNamedSetup, startsForgotRecovery: true }, keeperApp: null,
  });
  await f.run();
  assert.ok(f.actions.some(a => a.type === 'setPendingSetupResume' && a.payload === 'forgot'));
  assert.ok(f.actions.some(a => a.type === 'credsAuthenticated' && a.payload === true));
  assert.equal(f.state.account.allAccounts[0].appId, 'A');
  assert.deepEqual(f.migrationCalls, []);
});
