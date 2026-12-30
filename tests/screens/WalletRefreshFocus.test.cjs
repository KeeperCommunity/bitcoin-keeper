const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const ts = require('typescript');

// Run screen render functions with synthetic hooks and inert native components.
function load(path, mocks) {
  const { outputText } = ts.transpileModule(readFileSync(require.resolve(path), 'utf8'), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, (name) => mocks[name] ?? name);
  return exports.default;
}

function stack() {
  const wallet = {
    id: 'A',
    networkType: 'TESTNET',
    presentationData: {},
    specs: { balances: { confirmed: 7000, unconfirmed: 0 }, transactions: [] },
  };
  const walletSyncing = {};
  const state = { wallet: { walletSyncing }, vault: {}, storage: {}, settings: { bitcoinNetworkType: 'TESTNET' }, utxos: {} };
  const client = { isClientConnected: true };
  const effects = [];
  const identity = (value) => value;
  const empty = () => ({});
  let focused = 'Home';
  let rendering;
  let status;
  const mocks = {
    react: {
      createElement: (type, props, ...children) => ({ type, props, children }),
      useCallback: identity,
      useEffect: (effect) => effects.push(effect),
      useState: (value) => [value, empty],
      useContext: () => ({ translations: { wallet: {}, home: {}, common: {} } }),
    },
    'react-native': { StyleSheet: { create: identity } },
    'react-redux': { useDispatch: () => empty },
    '@gluestack-ui/themed-native-base': { useColorMode: empty, Modal: 'Modal' },
    '@react-navigation/native': {
      useNavigation: empty,
      useIsFocused: () => rendering === focused,
    },
    'src/constants/responsive': { hp: identity, wp: identity },
    'src/services/sentry': { SentryErrorBoundary: identity },
    'src/services/electrum/client': { ELECTRUM_CLIENT: client },
    'src/services/wallets/enums': { VisibilityType: { HIDDEN: 'hidden' } },
    'src/store/hooks': { useAppSelector: (select) => select(state) },
    'src/store/reducers/send_and_receive': { sendPhaseOneReset: empty },
    'src/hooks/useWallets': () => ({ wallets: [wallet] }),
    'src/hooks/useVault': () => ({ allVaults: [] }),
    'src/hooks/useUSDTWallets': { useUSDTWallets: () => ({ usdtWallets: [] }) },
    'src/hooks/useWalletAsset': () => ({ getWalletCardGradient: empty, getWalletTags: empty }),
    'src/hooks/useToastMessage': empty,
    'src/hooks/useUTXOSpendability': { useUTXOSpendability: empty },
    'src/hooks/useCollaborativeWalletHandoff': { useCollaborativeWalletHandoff: empty },
    'src/components/ThemedColor/ThemedColor': empty,
    'src/hooks/useWalletRefresh': {
      useWalletRefresh: () => ({
        refreshing: status === 'pending',
        refresh: ([item]) => {
          status = 'pending';
          walletSyncing[item.id] = true;
        },
      }),
    },
  };
  mocks['src/components/AppActivityIndicator/ActivityIndicatorView'] = load(
    '../../src/components/AppActivityIndicator/ActivityIndicatorView.tsx',
    mocks
  );
  const Home = load('../../src/screens/Home/components/Wallet/HomeWallet.tsx', mocks);
  const Details = load('../../src/screens/WalletDetails/WalletDetails.tsx', mocks);
  const route = { params: { walletId: wallet.id, autoRefresh: true } };

  function loaders(screen) {
    rendering = screen;
    effects.length = 0;
    function count(node) {
      if (!node || !node.children) return 0;
      if (typeof node.type === 'function') return count(node.type(node.props));
      if (node.type === 'Modal' && node.props.isOpen) return 1;
      return node.children.reduce((total, child) => total + count(child), 0);
    }
    return count(screen === 'Home' ? Home() : Details({ route }));
  }

  return {
    client,
    walletSyncing,
    focus(screen) {
      focused = screen;
    },
    openWallet() {
      focused = 'Details';
      loaders('Details');
      // Flush mount effects once, including the route's auto-refresh.
      effects.forEach((effect) => effect());
      assert.equal(walletSyncing.A, true);
    },
    finish(succeeded) {
      // Both outcomes clear syncing in the refresh saga's finally block.
      walletSyncing.A = false;
      status = succeeded ? 'success' : 'failure';
    },
    visible: () => [loaders('Home'), loaders('Details')],
  };
}

test('Home to wallet auto-refresh presents only the focused loader', () => {
  const view = stack();
  view.openWallet();
  assert.deepEqual(view.visible(), [0, 1]);
  view.focus('Home');
  assert.deepEqual(view.visible(), [1, 0]);
  view.client.isClientConnected = false;
  assert.deepEqual(view.visible(), [0, 0]);
});

test('unrelated sync cannot cover wallet details or Send', () => {
  const view = stack();
  view.walletSyncing.B = true;
  assert.deepEqual(view.visible(), [1, 0]);
  view.focus('Details');
  assert.deepEqual(view.visible(), [0, 0]);
  view.focus('Send');
  assert.deepEqual(view.visible(), [0, 0]);
});

test('pending wallet sync follows focus away from Send and back to details', () => {
  const view = stack();
  view.focus('Details');
  view.walletSyncing.A = true;
  assert.equal(view.visible()[1], 1);
  view.focus('Send');
  assert.deepEqual(view.visible(), [0, 0]);
  view.focus('Details');
  assert.deepEqual(view.visible(), [0, 1]);
});

for (const succeeded of [true, false]) {
  test('refresh ' + (succeeded ? 'success' : 'failure') + ' during blur stays dismissed', () => {
    const view = stack();
    view.openWallet();
    view.focus('Send');
    view.finish(succeeded);
    view.focus('Details');
    assert.deepEqual(view.visible(), [0, 0]);
    view.focus('Home');
    assert.deepEqual(view.visible(), [0, 0]);
  });
}
