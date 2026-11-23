// Host contract for #7075. The transaction adapter stores only disposable JSON.
// Production snapshot, transaction wrapper, proof bookkeeping, action and saga run normally.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const ts = require('typescript');
const { call, put } = require('redux-saga/effects');
const { runSaga } = require('redux-saga');
const { loadModule, image, encryption } = require('./helpers.cjs');
const { functions, enums } = require('./sagaHarness.cjs');

const bhr = loadModule('src/store/reducers/bhr.ts', {
  'src/models/enums/BHR': loadModule('src/models/enums/BHR.ts'),
  'src/storage': { reduxStorage: {} },
  'redux-persist': { persistReducer: (_config, reducer) => reducer },
});
const { RealmSchema } = loadModule('src/storage/realm/enum.ts');
const { updateRecoveryVisibility } = loadModule('src/store/sagaActions/wallets.ts', {
  'src/services/wallets/enums': enums,
});
const copy = (value) => JSON.parse(JSON.stringify(value));
const appId = 'disposable-A';
const worker = functions('src/store/sagas/wallets.ts', [
  'currentWalletAccountId', 'assertWalletAccount', 'updateRecoveryVisibilityWorker',
]);
function evaluate(source, scope) {
  return vm.runInNewContext(ts.transpileModule(source, {
    fileName: 'visibility.tsx',
    compilerOptions: { target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React },
  }).outputText, scope);
}

function fixture(t, kind = 'Wallet') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'keeper-visibility-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'synthetic.json');
  const record = (entityKind) => ({
    id: 'same-id', entityKind, type: 'DEFAULT', networkType: 'MAINNET',
    presentationData: { visibility: 'DEFAULT', name: 'Name', description: 'Description' },
    specs: {}, signers: [],
  });
  let rows = {
    KeeperApp: [{ id: appId, primarySeed: 'synthetic', version: '2.6.5' }],
    Wallet: [record('WALLET')], Vault: [record('VAULT')],
  };
  const disk = () => JSON.parse(fs.readFileSync(filename, 'utf8'));
  const save = () => fs.writeFileSync(filename, JSON.stringify(rows));
  save();
  const state = { storage: { appId }, settings: { bitcoinNetworkType: 'MAINNET' },
    bhr: bhr.default(undefined, { type: 'init' }) };
  const faults = {};
  const dispatch = (action) => {
    state.bhr = bhr.default(state.bhr, action);
    faults.afterDispatch?.();
  };
  const calls = { writes: 0, captures: 0, pending: [], uploads: [], callbacks: [] };
  const database = {
    objects: (schema) => rows[schema] || [],
    objectForPrimaryKey: (schema, id) => database.objects(schema).find((row) => row.id === id),
    write(callback) {
      calls.writes++;
      this.isInTransaction = true;
      try {
        callback();
        if (faults.write) throw new Error('Disposable transaction failure');
        if (faults.discard) rows = disk();
        save();
      } catch (error) {
        rows = disk();
        throw error;
      } finally {
        this.isInTransaction = false;
      }
    },
  };
  const transport = loadModule('src/services/backup/transport.ts', { '../rest/RestClient': {} });
  transport.observeBackupAccount(appId);
  transport.setBackupUploadGuard((id, explicit) =>
    (explicit || !!faults.automaticEnabled) && id === state.storage.appId &&
    database.objects('KeeperApp')[0]?.id === id);
  transport.setBackupReconciliationHandler((id) => calls.pending.push(id));
  const bindings = {
    'src/storage/realm/enum': { RealmSchema },
    'src/services/wallets/enums': enums,
    'src/utils/service-utilities/encryption': encryption,
    'src/utils/utilities': { sanitizeVaultSignersForSeedKeyBackup: copy },
    './image': image,
  };
  const snapshot = loadModule('src/services/backup/localSnapshot.ts', bindings);
  const localSnapshot = { ...snapshot, captureLocalRecovery(db) {
    calls.captures++;
    if (faults.captureAt === calls.captures || (faults.afterCommit && calls.writes)) {
      faults.captureFailed = true;
      throw new Error('Disposable capture failure');
    }
    return snapshot.captureLocalRecovery(db);
  } };
  const storage = loadModule('src/storage/realm/realm.ts', {
    realm: {}, './schema': {}, './migrations': {}, './enum': { RealmSchema },
    'src/services/backup/localSnapshot': localSnapshot, 'src/services/sentry': { captureError: () => {} },
  }).default;
  storage.realm = database;
  const automatic = loadModule('src/services/backup/automatic.ts', {
    ...bindings, 'src/storage/realm/realm': storage, 'src/utils/service-utilities/config': {},
    './localSnapshot': localSnapshot, './transport': transport, './protected': {},
  });
  storage.setRecoveryCommitObserver(automatic.noteCommittedBackupRecovery);
  const backupBoundary = (request) => {
    calls.uploads.push(request);
    if (faults.offline) throw new Error('Disposable offline boundary');
    return { backupConfirmed: false };
  };
  const scope = {
    ...automatic, ...enums, ...transport, RealmSchema, call, put, commitBackupInspection: bhr.commitBackupInspection,
    dbManager: { getObjectByIndex: () => rows.KeeperApp[0], getObjectById: database.objectForPrimaryKey },
    store: { getState: () => state }, getJSONFromRealmObject: copy,
    updateVaultImageWorker: backupBoundary, updateAppImageWorker: backupBoundary,
  };
  evaluate(worker, scope);
  const run = (visibility, overrides = {}, onLocalComplete = (value) => calls.callbacks.push(value)) => {
    const action = updateRecoveryVisibility('same-id', kind.toUpperCase(), visibility, onLocalComplete);
    return runSaga({ dispatch }, scope.updateRecoveryVisibilityWorker, {
      ...action, originAppId: state.storage.appId, originBackupAccountSession: transport.currentBackupAccountSession(),
      originBackupWriteIntent: transport.captureBackupWriteIntent(appId), ...overrides,
    }).toPromise();
  };
  const syntheticBaseline = () => {
    faults.automaticEnabled = true;
    const revision = 'd'.repeat(64);
    transport.recordVerifiedRemoteRevision(appId, revision, transport.currentBackupAccountSession(),
      { namespaceId: 'disposable', revision, generation: 0, authEpoch: 0 });
    assert.equal(automatic.isBackupVerificationCurrent(appId), true);
  };
  return {
    kind, rows: () => rows, database, storage, transport, automatic, state, faults, calls, run, scope,
    syntheticBaseline, disk, save, dispatch, reopen: () => { rows = disk(); },
    persisted: () => disk()[kind][0]?.presentationData.visibility,
  };
}

for (const kind of ['Wallet', 'Vault']) {
  test(kind + ' hides and unhides while whole-account capture fails before the write', async (t) => {
    const f = fixture(t, kind);
    // An unrelated legacy record collides in the combined recovery image.
    f.rows().USDTWallet = [copy(f.rows().Wallet[0])];
    assert.throws(() => f.automatic.beginBackupLocalOperation(appId), /unavailable/);
    for (const value of ['HIDDEN', 'DEFAULT']) {
      assert.equal(await f.run(value), true);
      assert.equal(f.persisted(), value);
      f.reopen();
      assert.equal(f.rows()[kind][0].presentationData.visibility, value);
      assert.equal(f.rows()[kind][0].presentationData.description, 'Description');
      assert.equal(f.rows()[kind === 'Vault' ? 'Wallet' : 'Vault'][0].presentationData.visibility, 'DEFAULT');
      assert.equal(f.automatic.isBackupVerificationCurrent(appId), false);
    }
    assert.deepEqual(f.calls.callbacks, [true, true]);
    assert.equal(f.calls.writes, 2);
    assert.equal(f.calls.uploads.length, 0);
    assert.ok(f.calls.pending.includes(appId));
  });

  for (const stage of ['begin', 'pre-write', 'post-commit']) {
    test(kind + ' saves exactly once and withholds proof on ' + stage + ' capture failure', async (t) => {
      const f = fixture(t, kind);
      f.syntheticBaseline();
      const origin = f.transport.captureBackupWriteIntent(appId);
      // run() also stamps the dispatch-time intent before applying overrides.
      if (stage === 'post-commit') f.faults.afterCommit = true;
      else f.faults.captureAt = f.calls.captures + (stage === 'begin' ? 2 : 3);
      const result = await f.run('HIDDEN', { originBackupWriteIntent: origin });
      assert.equal(f.faults.captureFailed, true);
      assert.deepEqual({ result, persisted: f.persisted(), callbacks: f.calls.callbacks },
        { result: true, persisted: 'HIDDEN', callbacks: [true] });
      assert.equal(f.calls.writes, 1);
      assert.equal(f.calls.uploads.length, 0);
      assert.equal(f.transport.captureBackupWriteIntent(appId), undefined);
      assert.ok(f.calls.pending.includes(appId));
    });
  }

  test(kind + ' reads the saved field before callback and retains it on upload failure', async (t) => {
    const f = fixture(t, kind);
    f.syntheticBaseline();
    f.faults.offline = true;
    assert.equal(await f.run('HIDDEN', {}, (result) => {
      f.calls.callbacks.push([result, f.persisted(), f.calls.uploads.length]);
    }), true);
    assert.deepEqual(f.calls.callbacks, [[true, 'HIDDEN', 0]]);
    assert.equal(f.calls.uploads.length, 1);
    assert.ok(f.calls.uploads[0].committedOperation.intent);
    assert.equal(f.automatic.isBackupVerificationCurrent(appId), false);
    assert.ok(f.calls.pending.includes(appId));
  });

  for (const fault of ['write', 'discard', 'missing']) {
    test(kind + ' returns local failure for ' + fault, async (t) => {
      const f = fixture(t, kind);
      if (fault === 'missing') {
        f.rows()[kind] = [];
        f.save();
      } else f.faults[fault] = true;
      assert.equal(await f.run('HIDDEN'), false);
      assert.deepEqual(f.calls.callbacks, [false]);
      assert.equal(f.calls.uploads.length, 0);
      assert.equal(f.persisted(), fault === 'missing' ? undefined : 'DEFAULT');
    });
  }
}
for (const [kind, hadProof, phase] of [['Wallet', false, 'conflict'], ['Vault', true, 'verified']]) {
  test(kind + ' keeps local success and backup pending when the reconciliation observer throws', async (t) => {
    const f = fixture(t, kind);
    if (hadProof) f.syntheticBaseline();
    f.dispatch(bhr.commitBackupInspection({ appId, phase, pending: false }));
    const notified = [];
    f.transport.setBackupReconciliationHandler(() => {
      notified.push(f.persisted());
      throw new Error('Synthetic reconciliation observer failure');
    });
    const result = await f.run('HIDDEN');
    assert.ok(notified.length > 0 && notified.every(value => value === 'HIDDEN'));
    assert.deepEqual([f.persisted(), f.calls.writes, f.calls.uploads.length], ['HIDDEN', 1, 0]);
    assert.equal(result, true);
    assert.deepEqual(f.calls.callbacks, [true]);
    assert.equal(f.automatic.isBackupVerificationCurrent(appId), false);
    assert.equal(f.transport.captureBackupWriteIntent(appId), undefined);
    assert.equal(f.state.bhr.pendingAllBackupByAppId[appId], true);
    assert.equal(f.state.bhr.backupRepairCompletedByAppId[appId], false);
    assert.equal(f.state.bhr.backupRepairStateByAppId[appId], hadProof ? 'unverified' : 'conflict');
  });
}

test('pending-state subscribers cannot falsify local success or deliver it to a later session', async (t) => {
  for (const switchSession of [false, true]) {
    const f = fixture(t);
    f.transport.setBackupReconciliationHandler(() => { throw new Error('Synthetic observer failure'); });
    f.faults.afterDispatch = () => {
      if (switchSession) {
        f.transport.observeBackupAccount('disposable-B');
        f.transport.observeBackupAccount(appId);
      }
      throw new Error('Synthetic subscriber failure after reducer');
    };
    assert.equal(await f.run('HIDDEN'), !switchSession);
    assert.equal(f.persisted(), 'HIDDEN');
    assert.deepEqual(f.calls.callbacks, switchSession ? [] : [true]);
    assert.equal(f.state.bhr.pendingAllBackupByAppId[appId], true);
    assert.equal(f.transport.captureBackupWriteIntent(appId), undefined);
    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.writes, 1);
  }
});

test('an observer exception cannot hide a failed readback or deliver an old-session callback', async (t) => {
  for (const fault of ['discard', 'session']) {
    const f = fixture(t);
    f.faults.discard = fault === 'discard';
    f.transport.setBackupReconciliationHandler(() => {
      if (fault === 'session') {
        f.transport.observeBackupAccount('disposable-B');
        f.transport.observeBackupAccount(appId);
      }
      throw new Error('Synthetic reconciliation observer failure');
    });
    assert.equal(await f.run('HIDDEN'), false);
    assert.equal(f.persisted(), fault === 'discard' ? 'DEFAULT' : 'HIDDEN');
    assert.deepEqual(f.calls.callbacks, fault === 'discard' ? [false] : []);
    assert.equal(f.calls.uploads.length, 0);
    assert.equal(f.calls.writes, 1);
  }
});

test('wrong account, old A session and missing origin cannot write or deliver a stale callback', async (t) => {
  const f = fixture(t);
  const oldSession = f.transport.currentBackupAccountSession();
  f.transport.observeBackupAccount('disposable-B');
  f.transport.observeBackupAccount(appId);
  for (const origin of [{ originAppId: 'B' }, { originBackupAccountSession: oldSession },
    { originAppId: undefined }, { originBackupAccountSession: undefined }]) {
    assert.equal(await f.run('HIDDEN', origin), false);
  }
  assert.deepEqual(f.calls.callbacks, []);
  assert.equal(f.calls.writes, 0);
});
test('a session or consent change during the transaction rolls back the visibility write', async (t) => {
  for (const transition of ['session', 'consent']) {
    const f = fixture(t);
    const stored = f.rows().Wallet[0];
    let presentation = stored.presentationData;
    Object.defineProperty(stored, 'presentationData', {
      enumerable: true,
      get: () => presentation,
      set(value) {
        presentation = value;
        if (transition === 'session') {
          f.transport.observeBackupAccount('disposable-B');
          f.transport.observeBackupAccount(appId);
        } else f.transport.observeBackupConsentAction({}, appId);
      },
    });
    assert.equal(await f.run('HIDDEN'), false);
    assert.deepEqual(f.calls.callbacks, transition === 'session' ? [] : [false]);
    assert.equal(f.persisted(), 'DEFAULT');
    assert.equal(f.calls.uploads.length, 0);
  }
});
test('only the two supported presentation values and bitcoin entity kinds are writable', async (t) => {
  const f = fixture(t);
  for (const payload of [
    { entityId: 'same-id', entityKind: 'USDT_WALLET', visibility: 'HIDDEN' },
    { entityId: 'same-id', entityKind: 'WALLET', visibility: 'ARCHIVED' },
    { entityId: '', entityKind: 'VAULT', visibility: 'DEFAULT' },
  ]) {
    assert.equal(await f.run('HIDDEN', { payload }), false);
  }
  assert.equal(f.calls.writes, 0);
  assert.deepEqual(f.calls.callbacks, [false, false, false]);
});
test('an existing generic recovery mutation still fails closed on post-commit capture loss', (t) => {
  const f = fixture(t);
  const op = f.automatic.beginBackupLocalOperation(appId);
  f.faults.afterCommit = true;
  const receipt = f.automatic.commitBackupLocalOperation(op, () => { f.rows().Wallet[0].specs = { changed: true }; });
  assert.equal(receipt.committed, false);
  assert.equal(receipt.intent, undefined);
  assert.ok(f.calls.pending.includes(appId));
});

const screens = {
  Wallet: 'src/screens/WalletDetails/WalletSettings.tsx',
  Vault: 'src/screens/Vault/VaultSettings.tsx',
  Manage: 'src/screens/AppSettings/ManageWallets.tsx',
  Home: 'src/screens/Home/components/Wallet/HomeWallet.tsx',
};
// Run the screen's actual callbacks and list projections with synthetic UI boundaries.
function screenDeclarations(screen, names) {
  const file = screens[screen];
  const ast = ts.createSourceFile(file, fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Map();
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(ast))) {
      found.set(node.name.text, node.getText(ast));
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return names.map((name) => {
    assert.ok(found.has(name), file + ' must declare ' + name);
    return 'var ' + found.get(name) + ';';
  }).join('\n');
}
const translations = require('../../src/context/Localization/language/en.json');
function screenFixture(f) {
  const events = { toasts: [], navigation: [] };
  const hooks = {
    react: { useMemo: (get) => get() },
    '@realm/react': { useQuery: f.database.objects },
    'src/services/wallets/enums': enums, 'src/storage/realm/enum': { RealmSchema },
    'src/storage/realm/utils': { getJSONFromRealmObject: copy },
    'src/store/hooks': { useAppSelector: (get) => get(f.state) },
  };
  const useWallets = loadModule('src/hooks/useWallets.tsx', hooks).default;
  const useVault = loadModule('src/hooks/useVault.ts', hooks).default;
  const navigation = { navigate: (route) => events.navigation.push(route) };
  const ui = {
    ...f.scope, updateRecoveryVisibility, activeRealmAppId: () => f.state.storage.appId,
    wallet: f.rows().Wallet[0], vault: f.rows().Vault[0],
    React: { createElement: (type, props) => ({ type, props }) },
    TickIcon: 'tick', ToastErrorIcon: 'error', IToastCategory: { DEFAULT: 'DEFAULT' },
    navigation, showToast: (message) => events.toasts.push(message), setSelectedWallet() {},
    walletText: translations.wallet, walletTranslation: translations.wallet,
    vaultText: translations.vault, errorText: translations.error,
    dispatch(action) {
      events.last = f.run(action.payload.visibility, { payload: action.payload }, action.onLocalComplete);
    },
  };
  function lists() {
    const wallets = useWallets({ getAll: true }).wallets;
    const listed = { ...enums, wallets, allVaults: useVault({ includeArchived: false }).allVaults, usdtWallets: [] };
    const byKind = (items) => items.filter((row) => row.entityKind === f.kind.toUpperCase()).length;
    const manage = evaluate(screenDeclarations('Manage', ['allWallets', 'visibleWallets', 'hiddenWallets']) +
      '\n[visibleWallets, hiddenWallets]', { ...listed });
    const home = evaluate(screenDeclarations('Home', ['nonHiddenWallets', 'allWallets']) + '\nallWallets',
      { ...listed, allVaults: useVault({ includeArchived: false, getHiddenWallets: false }).allVaults });
    return [byKind(home), byKind(manage[0]), byKind(manage[1])];
  }
  return { ui, events, lists, useWallets, useVault };
}

for (const kind of ['Wallet', 'Vault']) {
  test(kind + ' Settings and Manage Wallets report and display the saved visibility', async (t) => {
    const f = fixture(t, kind);
    const { ui, events, lists } = screenFixture(f);
    const settingsHide = evaluate(screenDeclarations(kind, ['updateWalletVisibility']) + '\nupdateWalletVisibility', ui);
    assert.deepEqual(lists(), [1, 1, 0]);
    f.faults.write = true;
    settingsHide();
    await events.last;
    assert.deepEqual(events.navigation, []);
    assert.deepEqual(events.toasts, [translations.wallet.visibilitySaveFailed]);
    assert.deepEqual(lists(), [1, 1, 0]);

    f.faults.write = false;
    settingsHide();
    await events.last;
    assert.deepEqual(events.navigation, ['Home']);
    assert.deepEqual(lists(), [0, 0, 1]);
    f.reopen();
    assert.deepEqual(lists(), [0, 0, 1]);

    Object.assign(ui, { passwordMode: 'DEFAULT', PasswordMode: { DEFAULT: 'DEFAULT', SHOWALL: 'SHOWALL' },
      selectedWallet: f.rows()[kind][0], unhideSession: { current: f.transport.currentBackupAccountSession() } });
    evaluate(screenDeclarations('Manage', ['updateWalletVisibility', 'onProceed']), ui);
    ui.onProceed();
    await events.last;
    assert.equal(events.toasts.at(-1), translations.error.walletUnhidden);
    f.reopen();
    assert.deepEqual(lists(), [1, 1, 0]);

    await ui.updateWalletVisibility(f.rows()[kind][0], true);
    await events.last;
    assert.deepEqual(lists(), [0, 0, 1]);
    ui.unhideSession.current = f.transport.currentBackupAccountSession();
    f.transport.observeBackupAccount('disposable-B');
    f.transport.observeBackupAccount(appId);
    const count = f.calls.writes;
    ui.onProceed();
    assert.equal(f.calls.writes, count, 'Old passcode completion cannot dispatch an unhide');
    assert.equal(f.persisted(), 'HIDDEN');
  });
  test(kind + ' Settings handles missing route targets before dereferencing wallet data', (t) => {
    const f = fixture(t, kind);
    const { ui, useWallets, useVault } = screenFixture(f);
    const Component = kind + 'Settings';
    const scope = {
      ...ui, useWallets, useVault, useContext: () => ({ translations }), LocalizationContext: {},
      useNavigation: () => ui.navigation, ScreenWrapper: 'screen', WalletHeader: 'header',
      [Component + 'Content']: 'content',
    };
    const render = evaluate(functions(screens[kind], [Component]) + '\n' + Component, scope);
    const route = (id) => ({ route: { params: kind === 'Wallet' ? { wallet: { id } } : { vaultId: id } } });
    assert.equal(render(route('same-id')).type, 'content');
    assert.equal(render(route('missing')).type, 'screen');
    assert.equal(render({ route: {} }).type, 'screen');
    if (kind === 'Wallet') {
      f.rows().Wallet[0].presentationData.visibility = 'HIDDEN';
      assert.equal(render(route('same-id')).type, 'screen', 'The visible-only lookup can disappear before navigation');
    }
  });
}
