// Exercise the actual Login and AppState callbacks and Home's first card render.
// Native events and credential results are controlled boundaries, with no device I/O.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const compiled = new Map();
function load(file, mocks = {}, globals = {}) {
  if (!compiled.has(file)) {
    const source = fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');
    compiled.set(file, ts.transpileModule(source, {
      fileName: file,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.React, esModuleInterop: true,
      },
    }).outputText);
  }
  const exports = {};
  vm.runInNewContext(compiled.get(file), {
    exports, require: (name) => mocks[name] ?? {}, ...globals,
  }, { filename: file });
  return exports;
}

const enums = load('services/wallets/enums/index.ts');
const timeout = load('navigation/appLockTimeout.ts');
const { PASSCODE_TIMEOUT } = timeout;
const noop = () => {};
const identity = (value) => value;

// Batch updates until flush(), as when two lifecycle events arrive before
// React commits a render. Re-run effects only when their dependencies change.
function hooks() {
  const slots = [];
  let index, dirty, effects;
  const useRef = (current) => slots[index++] ??= { current };
  return {
    useRef,
    useState(initial) {
      const slot = useRef(initial);
      return [slot.current, (update) => {
        const value = typeof update === 'function' ? update(slot.current) : update;
        if (value !== slot.current) dirty = true;
        slot.current = value;
      }];
    },
    useEffect(effect, deps) {
      const slot = useRef();
      if (!slot.deps || deps.some((value, i) => !Object.is(value, slot.deps[i]))) {
        slot.deps = deps;
        effects.push(() => {
          slot.cleanup?.();
          slot.cleanup = effect();
        });
      }
    },
    flush(render) {
      let count = 0;
      do {
        assert.ok(++count < 20, 'render did not settle');
        index = 0;
        dirty = false;
        effects = [];
        render();
        effects.forEach((run) => run());
      } while (dirty);
    },
    unmount: () => slots.forEach((slot) => slot.cleanup?.()),
  };
}

function lifecycle(currentState = 'active') {
  const react = hooks();
  const actions = [], resets = [];
  let now = 1000, change, link;
  const navigation = {
    route: { name: 'App', state: { index: 0, routes: [{ name: 'Home' }] } },
    getState: () => ({ index: 0, routes: [navigation.route] }),
    reset: (state) => resets.push(state.routes[0]),
  };
  const dispatch = (action) => actions.push(action);
  const AppState = {
    currentState,
    addEventListener(_, cb) {
      change = cb;
      return { remove: () => { change = undefined; } };
    },
  };
  const Handler = load('navigation/AppStateHandler.tsx', {
    react,
    'react-native': {
      AppState,
      Linking: { addEventListener(_, cb) {
        link = cb;
        return { remove: () => { link = undefined; } };
      } },
    },
    '@react-navigation/native': { useNavigation: () => navigation },
    'react-redux': { useDispatch: () => dispatch },
    'src/store/reducers/login': { setHasDeepLink: (url) => ({ url }) },
    'src/store/sagaActions/wallets': load('store/sagaActions/wallets.ts'),
    './appLockTimeout': timeout,
  }, { Date: { now: () => now } }).default;
  const flush = () => react.flush(Handler);
  flush();
  return {
    navigation, actions, resets, flush, unmount: react.unmount,
    emit(state, elapsed = 0) {
      now += elapsed;
      AppState.currentState = state;
      change(state);
    },
    link: (url) => link({ url }),
  };
}

test('a long absence consumes the lock and its deep link once before navigation commits', () => {
  const f = lifecycle();
  f.emit('background');
  f.flush();
  f.link('synthetic://pending');
  f.emit('active', PASSCODE_TIMEOUT + 1);
  f.emit('active', 5);
  f.flush();
  assert.equal(f.resets.length, 1);
  assert.equal(f.resets[0].name, 'LoginStack');
  assert.equal(f.resets[0].state.routes[0].name, 'Login');
  assert.equal(f.resets[0].state.routes[0].params.fromBackground, true);
  assert.deepEqual(f.actions, [{ url: 'synthetic://pending' }]);
  f.navigation.route = f.resets[0];
  f.emit('background');
  f.flush();
  f.emit('active', PASSCODE_TIMEOUT + 1);
  assert.equal(f.resets.length, 1);
  assert.equal(f.actions.length, 1);
  f.unmount();
});

test('a brief second pause after resume cannot reuse the first interval and relock Home', () => {
  const f = lifecycle();
  f.emit('background');
  f.flush();
  f.emit('active', PASSCODE_TIMEOUT - 1000);
  f.emit('background', 10); // Android pauses again before the listener is replaced.
  f.flush();
  f.emit('active', 1500);
  f.flush();
  assert.equal(f.resets.length, 0);
  assert.deepEqual(f.actions.map((a) => a.payload.archivedOnly), [true, true]);
  f.unmount();
});

test('an unknown initial app state can become active without a reset or poll', () => {
  const f = lifecycle(null);
  f.emit('active');
  f.flush();
  assert.equal(f.resets.length, 0);
  assert.equal(f.actions.length, 0);
  f.unmount();
});

test('inactive and background in one batch cannot postpone the five-minute lock', () => {
  const f = lifecycle();
  f.emit('inactive');
  f.emit('background', 15);
  f.flush();
  f.emit('active', PASSCODE_TIMEOUT - 1);
  assert.equal(f.resets.length, 1);
  f.unmount();
});

test('the timeout boundary resumes Home and never polls during an internal PIN check', () => {
  const f = lifecycle();
  for (const screen of ['Home', 'Login']) {
    f.navigation.route.state.routes[0].name = screen;
    f.emit('background');
    f.flush();
    f.emit('active', PASSCODE_TIMEOUT);
    f.flush();
  }
  assert.equal(f.resets.length, 0);
  assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].payload.archivedOnly, true);
  f.unmount();
});

const utilities = load('services/wallets/operations/utils.ts', {
  '../enums': enums, 'src/constants/Bitcoin': { isTestnet: () => true },
  'bitcoinjs-lib': { initEccLib: noop }, bip32: noop, ecpair: noop,
}).default;
const walletAsset = load('hooks/useWalletAsset.ts', {
  'src/services/wallets/operations/utils': utilities,
  'src/services/wallets/enums': enums, idx: (value, select) => select(value),
});

// Query the synthetic Realm row with useWallets, then run HomeWallet's
// FlatList item renderer through to WalletCard props. Stub unrelated hooks.
function firstCard(row) {
  const state = {
    settings: { bitcoinNetworkType: 'TESTNET' }, storage: { appId: 'B' },
    wallet: { walletSyncing: {} }, vault: {}, utxos: {},
  };
  const react = {
    useMemo: (fn) => fn(), useEffect: noop, useCallback: identity,
    useContext: () => ({ translations: { wallet: {}, home: {}, common: {} } }),
    useState: (v) => [v, noop],
    createElement: (type, props, ...children) => ({ type, props, children }),
  };
  const boundary = {
    react, 'src/store/hooks': { useAppSelector: (select) => select(state) },
    'src/services/wallets/enums': enums,
  };
  const wallets = load('hooks/useWallets.tsx', {
    ...boundary, '@realm/react': { useQuery: () => [{ toJSON: () => row, ...row }] },
    'src/storage/realm/enum': load('storage/realm/enum.ts'),
    'src/storage/realm/utils': load('storage/realm/utils.ts'),
  });
  const HomeWallet = load('screens/Home/components/Wallet/HomeWallet.tsx', {
    ...boundary, 'react-native': { StyleSheet: { create: identity }, FlatList: 'list' },
    '@gluestack-ui/themed-native-base': { useColorMode: () => ({}) },
    '@react-navigation/native': { useNavigation: noop, useIsFocused: () => true }, 'react-redux': { useDispatch: noop },
    'src/constants/responsive': { hp: identity, wp: identity },
    'src/hooks/useWallets': wallets,
    'src/hooks/useWalletAsset': walletAsset,
    'src/hooks/useVault': () => ({ allVaults: [] }),
    'src/hooks/useUSDTWallets': { useUSDTWallets: () => ({ usdtWallets: [] }) },
    'src/hooks/useUTXOSpendability': load('hooks/useUTXOSpendability.ts', { react }),
    'src/hooks/useWalletRefresh': { useWalletRefresh: () => ({}) },
    'src/hooks/useCollaborativeWalletHandoff': { useCollaborativeWalletHandoff: () => ({}) },
    'src/hooks/useToastMessage': () => ({}),
    'src/services/electrum/client': { ELECTRUM_CLIENT: {} },
  }).default;
  const list = HomeWallet().children.find((child) => child.type === 'list').props;
  const item = list.renderItem({ item: list.data[0] });
  return item.type(item.props).children[0].props;
}

function savedWallet(scriptType) {
  return {
    id: 'synthetic', type: 'IMPORTED', entityKind: 'WALLET', networkType: 'TESTNET', scriptType,
    presentationData: { visibility: 'DEFAULT', name: 'Synthetic', description: '' },
    derivationDetails: { xDerivationPath: utilities.getDerivationForScriptType(scriptType) },
    specs: {
      xpub: 'synthetic-placeholder', xpriv: null, balances: { confirmed: 0, unconfirmed: 0 },
      nextFreeAddressIndex: 0, nextFreeChangeAddressIndex: 0, totalExternalAddresses: 0,
      confirmedUTXOs: [], unconfirmedUTXOs: [], transactions: [], hasNewUpdates: false, lastSynched: 0,
    },
  };
}

for (const [script, tag] of [['P2SH-P2WPKH', 'Single-Key'], ['P2WPKH', 'Single-Key'], ['P2TR', 'Taproot']]) {
  test(`first Home card loads a saved ${script} watch-only wallet after unlock`, () => {
    const row = savedWallet(script);
    const before = JSON.stringify(row);
    const card = firstCard(row);
    assert.equal(card.wallet, row);
    assert.deepEqual(Array.from(card.tags, (t) => t.tag), ['Watch Only', tag]);
    assert.equal(JSON.stringify(row), before);
  });
}

// Drive the real keypad, submit handler and success/failure effects. Deliver
// the saga's terminal result separately so we can pause at the native boundary.
function login(route, onReplace, storage = { appId: 'A', failedAttempts: 0 }) {
  const react = hooks();
  // Run the slice's own state transitions on disposable mutable state.
  let reducers;
  const slice = load('store/reducers/login.ts', {
    '@reduxjs/toolkit': { createSlice: (config) => {
      reducers = config.reducers;
      return { actions: { credsAuthenticated: (payload) => ({ type: 'consumed', payload }) } };
    } },
  });
  const state = {
    storage, account: { allAccounts: [{ appId: 'A' }, { appId: 'B' }], biometricEnabledAppId: null },
    settings: { loginMethod: 'PIN' }, notifications: {}, bhr: {},
    login: structuredClone(slice.initialState),
  };
  if (route.params.fromBackground) reducers.credsAuthenticated(state.login, { payload: false });
  const requests = [], controls = {};
  const dispatch = (action) => {
    if (action.type === 'CREDS_AUTH') {
      requests.push(action.payload.method);
      reducers.credsAuthenticatedError(state.login, { payload: '' });
      reducers.setupLoading(state.login, { payload: 'authenticating' });
    } else if (action.type === 'consumed') {
      reducers.credsAuthenticated(state.login, action);
    }
  };
  const Login = load('screens/LoginScreen/Login.tsx', {
    react: {
      ...react, useMemo: (fn) => fn(),
      useContext: () => ({ translations: require('../../src/context/Localization/language/en.json') }),
      createElement: (type, props) => { if (typeof type === 'string') controls[type] = props; },
    },
    'react-native': { StyleSheet: { create: identity } },
    'react-native-responsive-screen': { widthPercentageToDP: identity },
    '@gluestack-ui/themed-native-base': { useColorMode: () => ({}) },
    'src/constants/responsive': { wp: identity, hp: identity },
    'src/components/AppNumPad/KeyPadView': 'pad', 'src/components/Buttons': 'proceed',
    'src/components/AppPinInput/PinDotView': 'dots', 'src/components/ThemedColor/ThemedColor': noop,
    'src/constants/Bitcoin': { isTestnet: () => true },
    'src/constants/defaultData': { getSecurityTip: () => ({}) },
    'src/store/hooks': { useAppSelector: (select) => select(state), useAppDispatch: () => dispatch },
    'src/store/sagaActions/login': load('store/sagaActions/login.ts'),
    'src/store/reducers/login': slice,
    'src/store/reducers/concierge': { setAccountManagerDetails: () => ({}) },
    'src/store/reducers/bhr': { isAutomaticCloudBackupEnabled: () => false },
    'src/models/enums/LoginMethod': load('models/enums/LoginMethod.ts'),
    'src/utils/PasswordTimeout': load('utils/PasswordTimeout.ts'),
    'src/services/backup/transport': { currentBackupAccountSession: () => storage.appId === 'B' ? 2 : 1 },
    'src/services/backend/Relay': { getAccountManagerDetails: async () => null },
    'src/services/rest/RestClient': { getTorStatus: noop, subToTorStatus: noop, unsubscribe: noop },
    'react-native-biometrics': class {},
    '@react-native-firebase/app': { getApp: noop },
    '@react-native-firebase/messaging': {
      getMessaging: noop, requestPermission: async () => 0, AuthorizationStatus: {}, getToken: noop,
    },
    'src/store/sagaActions/notifications': { updateFCMTokens: () => ({}) },
  }, { setTimeout: noop, clearTimeout: noop }).default;
  const navigation = { replace: onReplace };
  const flush = () => react.flush(() => Login({ navigation, route }));
  flush();
  return {
    requests, controls, unmount: react.unmount,
    submit(digits) {
      for (const digit of digits) controls.pad.onPressNumber(digit);
      flush();
      controls.proceed.primaryCallback();
      flush();
    },
    result(success) {
      if (success) storage.appId = 'B';
      else reducers.credsAuthenticatedError(state.login, { payload: new Error('Incorrect Passcode') });
      reducers.credsAuthenticated(state.login, { payload: success });
      flush();
    },
  };
}

for (const phase of ['cold unlock', 'background lock', 'cold relaunch']) {
  test(`${phase} accepts a retry only after fresh PIN success and renders the saved card`, () => {
    const f = lifecycle();
    const persisted = JSON.stringify(savedWallet('P2SH-P2WPKH'));
    const storage = { appId: phase === 'cold unlock' ? 'A' : 'B', failedAttempts: 0 };
    let route = { name: 'Login', params: { relogin: false } };
    if (phase === 'background lock') {
      f.emit('background');
      f.flush();
      f.emit('active', PASSCODE_TIMEOUT + 1);
      f.flush();
      route = f.resets[0].state.routes[0];
    }
    f.navigation.route = { name: 'LoginStack' };
    const transitions = [];
    const screen = login(route, (name) => transitions.push(name), storage);
    assert.deepEqual(screen.requests, []);
    screen.submit('0000');
    screen.result(false);
    assert.equal(screen.controls.dots.passCode, '');
    assert.deepEqual(transitions, []);

    screen.submit('1111');
    assert.deepEqual(screen.requests, ['PIN', 'PIN']);
    assert.equal(screen.controls.proceed.primaryDisable, true);
    f.emit('background');
    f.flush();
    f.emit('active', 750); // PIN result still pending on a brief return.
    f.flush();
    assert.equal(f.actions.some((a) => a.type === 'AUTO_SYNC_WALLETS'), false);
    assert.deepEqual(transitions, []);
    screen.result(true);
    assert.deepEqual(transitions, ['App']);
    screen.unmount();
    f.unmount();
    assert.equal(firstCard(JSON.parse(persisted)).wallet.id, 'synthetic');
  });
}

test('an active persisted cooldown blocks PIN submission on re-entry', () => {
  const screen = login({ params: { fromBackground: true } }, assert.fail, {
    appId: 'A', failedAttempts: 1, lastLoginFailedAt: Date.now(),
  });
  screen.submit('1111');
  assert.equal(screen.controls.pad.disabled, true);
  assert.deepEqual(screen.requests, []);
  screen.unmount();
});
