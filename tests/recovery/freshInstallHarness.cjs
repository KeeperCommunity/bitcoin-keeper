const assert = require('node:assert/strict');
const vm = require('node:vm');
const ts = require('typescript');
const { runSaga } = require('redux-saga');
const { fixture, enums, account, wallet, signer, loadModule, functions } = require('./sagaHarness.cjs');

// Disposable adapters only: run the production setup, wallet/key registration,
// faucet and refresh workers without a live relay, Realm file or user seed.
function freshInstallFixture(options = {}) {
  const network = options.network || enums.NetworkType.TESTNET;
  const f = fixture({ appId: options.originalAppId, bhr: { automaticCloudBackup: false } });
  f.state.storage.appId = '';
  f.state.settings.bitcoinNetworkType = network;
  f.state.settings.loginMethod = 'PIN';
  let activeApp;
  let activeRealm = {};
  let rejectKeyWrite = options.rejectKeyWrite;
  let rejectWalletWrite = options.rejectWalletWrite;
  let generationCount = 0;
  let faucetRequests = 0;
  const writes = [];
  const txid = 'c'.repeat(64);
  const originalGet = f.scope.dbManager.getObjectByIndex;
  const originalCreate = f.scope.dbManager.createObject;
  const originalBulkCreate = f.scope.dbManager.createObjectBulk;
  const originalGetCollection = f.scope.dbManager.getCollection;
  f.scope.realm = { getDatabase: () => activeRealm };
  f.scope.RealmDatabase = { get file() { return f.state.account.tempDetails?.realmId; } };
  Object.assign(f.scope, loadModule('src/storage/setupIntent.ts', {
    './index': { getString: () => JSON.stringify({ account: JSON.stringify(f.state.account) }) },
    './pinPersistence': { ROOT_PERSIST_KEY: 'persist:root' },
  }));
  f.scope.dbManager.getObjectByIndex = (schema, ...args) =>
    schema === 'KeeperApp' ? activeApp : originalGet(schema, ...args);
  f.scope.dbManager.createObject = (schema, value, ...args) => {
    writes.push({ schema, owner: f.state.storage.appId });
    if ((schema === 'Wallet' && rejectWalletWrite) ||
      (schema === 'Signer' && rejectKeyWrite)) return false;
    if (schema !== 'KeeperApp') return originalCreate(schema, value, ...args);
    if (options.rejectAppWrite) return false;
    activeApp = { ...value };
    options.afterAppWrite?.(f);
    return true;
  };
  f.scope.dbManager.createObjectBulk = (schema, values, ...args) => {
    writes.push({ schema, owner: f.state.storage.appId });
    if ((schema === 'Wallet' && rejectWalletWrite) ||
      (schema === 'Signer' && rejectKeyWrite)) return false;
    return originalBulkCreate(schema, values, ...args);
  };
  f.scope.dbManager.getCollection = (schema) => {
    const values = originalGetCollection(schema);
    if (schema === 'Signer' && values.length) options.afterRecoveryKeyRead?.(f);
    return values;
  };
  f.scope.bip39.generateMnemonic = () => 'disposable setup fixture';
  f.scope.WalletUtilities.getDerivationPath = () => "m/84'/1'/0'";
  f.scope.LoginMethod = { BIOMETRIC: 'BIOMETRIC' };
  const trialKind = options.trialKind || 'ordinary';
  const fixtureFetch = async (method, url, headers, body) => {
    assert.equal(method, 'POST');
    assert.equal(url, 'http://127.0.0.1:8765/createNewApp');
    assert.deepEqual(Object.keys(JSON.parse(body)).sort(), ['appID', 'fcmToken', 'publicId']);
    options.onRegistration?.(f);
    return {
      info: () => ({ status: 200 }),
      text: () => JSON.stringify({ created: options.fixtureCreated !== false }),
    };
  };
  f.scope.selectKeeperRegistration = loadModule('src/services/assistedMultisig/trialRegistration.ts', {
    './trialBuild': { assistedBuildKind: () => trialKind },
    'src/services/wallets/enums': enums,
    'react-native': { Platform: { OS: 'android' } },
    'react-native-device-info': { getVersion: () => '2.6.6' },
    'react-native-blob-util': { config: () => ({ fetch: fixtureFetch }) },
  }).selectKeeperRegistration;
  f.scope.Relay.createNewApp = async () => {
    options.onRelay?.(f);
    return { created: true };
  };
  f.scope.addNewWallet = async () => {
    generationCount += 1;
    options.onWalletGeneration?.(f);
    return {
      ...wallet('disposable-mobile', network),
      specs: {
        receivingAddress: 'tb1qdisposable',
        balances: { confirmed: 0, unconfirmed: 0 },
        confirmedUTXOs: [], unconfirmedUTXOs: [], transactions: [],
        addresses: { external: {}, internal: {} },
      },
    };
  };
  f.scope.setupRecoveryKeySigningKey = () => ({
    ...signer('RECOVERY', network, enums.SignerType.SEED_WORDS), hidden: true,
  });
  f.scope.setAppCreationError = (payload) => ({ type: 'setAppCreationError', payload });
  f.scope.resetRealyWalletState = () => ({ type: 'resetRealyWalletState' });
  f.scope.getJSONFromRealmObject = (value) => JSON.parse(JSON.stringify(value));
  f.scope.WALLET_SYNC_SCOPE_CHANGED = 'WALLET_SYNC_SCOPE_CHANGED';
  f.scope.ELECTRUM_CLIENT = { isClientConnected: true };
  f.scope.ElectrumClient = {
    getConnectionGeneration: () => 1,
    assertConnectionGeneration: (_generation, currentNetwork) => assert.equal(currentNetwork, network),
    syncHistoryByAddress: async () => ({ txids: [txid] }),
  };
  f.scope.WalletUtilities.getNetworkByType = () => ({});
  f.scope.WalletOperations = {
    getNextFreeAddress: (w) => w.specs.receivingAddress,
    syncWalletsViaElectrumClient: async (wallets) => {
      const synced = f.scope.getJSONFromRealmObject(wallets[0]);
      synced.specs.unconfirmedUTXOs = [{ txId: txid, vout: 0, value: 1000 }];
      synced.specs.balances = { confirmed: 0, unconfirmed: 1000 };
      synced.specs.hasNewUpdates = true;
      return { synchedWallets: [{ synchedWallet: synced, newUTXOs: [] }] };
    },
  };
  f.scope.Relay.getTestcoins = async (_address, requestedNetwork, appId) => {
    faucetRequests += 1;
    assert.equal(requestedNetwork, enums.NetworkType.TESTNET);
    assert.equal(appId, activeApp.id);
    return { txid, funded: true };
  };
  f.scope.isFaucetTxVisible = loadModule('src/store/sagas/faucetVisibility.ts').isFaucetTxVisible;
  f.scope.classifyDustByAddress = () => ({
    taintedAddresses: new Set(), initialTaintAddresses: new Set(), dustSpendTxids: new Set(),
  });
  for (const name of ['setTestCoinsReceived', 'setTestCoinsFailed', 'setTestCoinsPending',
    'setTestCoinsQuotaReached', 'setSyncing', 'setElectrumNotConnectedErr']) {
    f.scope[name] = (payload) => ({ type: name, payload });
  }
  f.scope.ELECTRUM_NOT_CONNECTED_ERR = 'offline';
  f.scope.ELECTRUM_NOT_CONNECTED_ERR_TOR = 'tor-offline';
  f.scope.delay = () => Promise.resolve();
  const dispatch = (action) => {
    f.actions.push(action);
    if (action.type === 'setAppId') f.state.storage.appId = action.payload;
    if (action.type === 'setAppCreated') f.state.storage.appCreated = action.payload;
    f.state.account = account.default(f.state.account, action);
    options.onDispatch?.(f, action);
    return action;
  };
  f.scope.store = { getState: () => f.state, dispatch };
  vm.runInNewContext(ts.transpileModule([
    functions('src/store/sagas/storage.ts', ['setupKeeperAppWorker']),
    functions('src/store/sagas/wallets.ts', ['refreshWalletsWorker', 'testcoinsWorker']),
  ].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText, f.scope);
  f.run = (name, ...args) => runSaga({ getState: () => f.state, dispatch },
    f.scope[name], ...args).toPromise();
  f.setup = (offlineProof) => f.run('setupKeeperAppWorker', { payload: { appName: 'Disposable', fcmToken: '' } }, offlineProof);
  f.switchToB = () => {
    activeRealm = {};
    activeApp = { id: 'B' };
    f.state.storage.appId = 'B';
    f.collections.Wallet = [wallet('disposable-mobile', network)];
    f.collections.Signer = [];
    f.state.account = { ...f.state.account, allAccounts: [{ appId: 'B' }] };
    f.switchActionIndex = f.actions.length;
    f.switchWriteIndex = writes.length;
  };
  f.allowKeyWrites = () => { rejectKeyWrite = false; };
  f.allowWalletWrites = () => { rejectWalletWrite = false; };
  f.counts = () => ({ generationCount, faucetRequests });
  f.writes = writes;
  return f;
}

module.exports = { freshInstallFixture };
