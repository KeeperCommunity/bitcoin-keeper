// Offline JS boundary test. Render the real route handlers with synthetic rows and native views.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const translations = require('../../src/context/Localization/language/en.json');

const scripts = new Map();
function load(file, mocks, extra = '') {
  if (!scripts.has(file)) {
    const source = fs.readFileSync('src/' + file + (file.endsWith('.ts') ? '' : '.tsx'), 'utf8');
    const { outputText } = ts.transpileModule(source + extra, {
      fileName: file + '.tsx',
      compilerOptions: {
        target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React,
      },
    });
    scripts.set(file, new Function('exports', 'require', outputText));
  }
  const exports = {};
  scripts.get(file)(exports, (name) => mocks[name] ?? { default: name });
  return exports;
}

function views(tree, type) {
  if (Array.isArray(tree)) return tree.flatMap((item) => views(item, type));
  if (!tree?.props) return [];
  return [...(tree.type === type ? [tree.props] : []), ...views(tree.props.children, type)];
}

// Run the actual cache lookup and strict purpose parser. No keys or bitcoin library.
function addressOperations(utilities, EntityKind) {
  const methods = (file, first, last) => {
    const source = fs.readFileSync('src/services/wallets/operations/' + file + '.ts', 'utf8');
    const start = source.indexOf(first);
    const end = source.indexOf(last, start);
    assert.ok(start >= 0 && end > start);
    return source.slice(start, end);
  };
  const source = `
    class WalletUtilities {
      ${methods('utils', 'static getPurpose =', 'static getVersionBytesFromPurpose')}
    }
    Object.assign(WalletUtilities, utilities);
    class WalletOperations {
      ${methods('index', 'public static getExternalInternalAddressAtIdx', 'static transformElectrumTxToTx')}
    }
  `;
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2020 } });
  const idx = (item, read) => item.addresses?.external ? read(item) : undefined;
  return new Function('utilities', 'EntityKind', 'DerivationPurpose', 'idx',
    js.outputText + '\nreturn WalletOperations;'
  )(utilities, EntityKind, { BIP84: 84, BIP86: 86, BIP48: 48 }, idx);
}

function fixture(width = 390) {
  const wallet = {
    id: 'chosen', entityKind: 'WALLET', type: 'DEFAULT', networkType: 'MAINNET',
    presentationData: { name: 'Synthetic', visibility: 'DEFAULT' },
    specs: {
      balances: { confirmed: 7000, unconfirmed: 0 }, transactions: [], xpriv: true,
      nextFreeAddressIndex: 0, totalExternalAddresses: 1, addresses: { external: ['fixture'] },
    },
  };
  const state = {
    settings: { bitcoinNetworkType: 'MAINNET' }, wallet: { walletSyncing: {} },
    storage: {}, network: { averageTxFees: {} },
  };
  const f = { wallet, state, rows: [wallet], vaults: [], width, actions: [], notices: [], refresh: [] };
  const navigate = (name, params) => f.actions.push({ name, params });
  const nav = {
    navigate, setParams: () => {}, dispatch: (action) => f.actions.push(action), goBack: () => navigate('Back'),
  };
  let index, effects;
  let slots;
  const states = new Map();
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useMemo: (fn, deps) => {
      const i = index++;
      if (!slots[i] || deps.some((value, j) => value !== slots[i].deps[j])) {
        slots[i] = { deps, value: fn() };
      }
      return slots[i].value;
    },
    useContext: () => ({ translations }), useRef: (current) => (slots[index++] ??= { current }),
    useEffect: (fn, deps) => {
      const i = index++;
      if (!deps || !slots[i] || deps.some((value, j) => value !== slots[i][j])) effects.push(fn);
      slots[i] = deps;
    },
    useState: (value) => {
      const i = index++;
      if (!(i in slots)) slots[i] = value;
      return [slots[i], (next) => { slots[i] = next; }];
    },
  };
  const actions = {
    navigate: (name, params) => typeof name === 'string' ? { name, params } : name,
    push: (name, params) => ({ name, params }),
  };
  const noop = () => {};
  const mocks = {
    react: { default: react, ...react },
    'react-native': {
      Vibration: { vibrate: noop },
      Dimensions: { get: () => ({ width, height: 1133 }) },
      StyleSheet: { create: (styles) => styles }, TouchableOpacity: 'touch', Pressable: 'press',
      useWindowDimensions: () => ({ width: f.width }), Platform: { OS: 'ios', select: (x) => x.ios },
      InteractionManager: { runAfterInteractions: noop }, Keyboard: { dismiss: noop },
    },
    '@gluestack-ui/themed-native-base': { Box: 'box', useColorMode: () => ({ colorMode: 'light' }) },
    '@react-navigation/native': { useNavigation: () => nav, CommonActions: actions, StackActions: actions },
    'react-redux': { useDispatch: () => noop },
    '@realm/react': {
      useQuery: () => f.rows,
      useRealm: () => ({
        objectForPrimaryKey(schema, id) {
          const rows = schema === 'Vault' ? f.vaults : f.rows;
          const row = rows.find((item) => item.id === id);
          if (!row) return null;
          return {
            isValid: () => !row.invalid,
            toJSON: () => {
              assert.ok(!row.invalid);
              return structuredClone(row);
            },
          };
        },
      }),
    },
    'src/storage/realm/enum': { RealmSchema: { Vault: 'Vault', Wallet: 'Wallet' } },
    'src/storage/realm/utils': { getJSONFromRealmObject: (row) => row.toJSON?.() ?? row },
    'src/store/hooks': { useAppSelector: (select) => select(state), useAppDispatch: () => noop },
    'src/store/reducers/send_and_receive': { sendPhaseOneReset: noop },
    'src/services/sentry': { SentryErrorBoundary: (component) => component },
    'src/services/wallets/enums': {
      EntityKind: { WALLET: 'WALLET', VAULT: 'VAULT', USDT_WALLET: 'USDT_WALLET' },
      VisibilityType: { DEFAULT: 'DEFAULT', HIDDEN: 'HIDDEN' }, WalletType: { DEFAULT: 'DEFAULT' },
      VaultType: { CANARY: 'CANARY' }, SignerType: {}, NetworkType: {}, PaymentInfoKind: { ADDRESS: 'ADDRESS' },
    },
    'src/hooks/useWalletAsset': { default: () => ({ getWalletTags: noop, getWalletCardGradient: noop }) },
    'src/hooks/useWalletRefresh': { useWalletRefresh: () => ({ refresh: ([row]) => f.refresh.push(row) }) },
    'src/hooks/useUTXOSpendability': { useUTXOSpendability: () => ({}) },
    'src/hooks/useToastMessage': { default: () => ({ showToast: (msg) => f.notices.push(msg) }) },
    'src/hooks/useVault': { default: () => ({ allVaults: f.vaults }) },
    'src/hooks/useSigners': { default: () => ({ vaultSigners: [] }) },
    'src/hooks/useSignerMap': { default: () => ({}) },
    'src/hooks/useLabelsNew': { default: () => ({}) },
    'src/hooks/useSmallDevices': { default: noop },
    'src/hooks/useExchangeRates': { default: noop },
    'src/store/hooks/state-selectors/useCurrencyCode': { default: noop },
    'src/components/ThemedColor/ThemedColor': { default: noop },
    './useSendRefresh': { useSendRefresh: () => ({ ownsAttempt: () => true }) },
    idx: { default: (item, fn) => fn(item) },
    'src/services/wallets/operations/utils': { default: {
      getNetworkByType: (type) => type,
      getSingleKeyAddressByIndex: (...args) => f.derive(...args),
      isValidAddress: (value, network) => network === 'MAINNET' && ['fixture', 'derived'].includes(value),
      addressDiff: (address, network) => ({
        type: address === 'valid' && network === 'MAINNET' ? 'ADDRESS' : 'INVALID', address,
      }),
    } },
  };
  mocks['src/services/wallets/operations'] = { default: addressOperations(
    mocks['src/services/wallets/operations/utils'].default,
    mocks['src/services/wallets/enums'].EntityKind
  ) };
  const operations = mocks['src/services/wallets/operations'].default;
  const next = operations.getNextFreeAddress;
  f.lookups = 0;
  operations.getNextFreeAddress = (item) => {
    f.lookups++;
    return next(item);
  };
  if (fs.existsSync('src/screens/Recieve/checkedAddress.ts')) {
    mocks['src/screens/Recieve/checkedAddress'] = load('screens/Recieve/checkedAddress.ts', mocks);
  }
  mocks['src/constants/responsive'] = load('constants/responsive', mocks);
  mocks['src/hooks/useWallets'] = load('hooks/useWallets', mocks);
  const home = load('screens/Home/components/Wallet/HomeWallet', mocks, '\nexport { WalletCardItem };');
  const details = load('screens/WalletDetails/WalletDetails', mocks).default;
  const cards = load('screens/WalletDetails/components/DetailCards', mocks).default;
  const send = load('screens/Send/SendScreen', mocks).default;
  const receive = load('screens/Recieve/ReceiveScreen', mocks).default;
  function render(component, props) {
    if (!states.has(component)) states.set(component, []);
    slots = states.get(component);
    index = 0;
    effects = [];
    const tree = component(props);
    effects.forEach((fn) => fn());
    return typeof tree.type === 'function' ? render(tree.type, tree.props) : tree;
  }
  f.home = () => {
    render(home.WalletCardItem, {
      item: wallet, navigation: nav, getWalletCardGradient: noop, getWalletTags: noop,
    }).props.onPress();
    return f.actions.pop();
  };
  f.details = (route) => render(details, { route });
  f.cards = (tree) => render(cards, views(tree, './components/DetailCards')[0]);
  f.send = (route) => render(send, { route });
  f.receive = (route) => render(receive, { route });
  return f;
}

test('home waits for the requested row and then refreshes and routes both cards', () => {
  const f = fixture();
  const route = f.home();
  assert.equal(route.name, 'WalletDetails');
  f.rows = [];
  assert.equal(views(f.details(route), './components/DetailCards').length, 0);
  assert.equal(f.refresh.length, 0);
  f.rows = [{ ...f.wallet, id: 'other' }, f.wallet];
  const [send, receive] = views(f.cards(f.details(route)), 'touch');
  f.details(route);
  assert.deepEqual(f.refresh, [f.wallet]);
  send.onPress();
  receive.onPress();
  assert.equal(f.actions[0].name, 'Send');
  assert.equal(f.actions[0].params.sender, f.wallet);
  assert.equal(f.actions[1].name, 'Receive');
  assert.equal(f.actions[1].params.wallet, f.wallet);
});

test('missing ID never uses the first wallet', () => {
  const f = fixture();
  assert.equal(views(f.details({ params: {} }), './components/DetailCards').length, 0);
});

test('wrong network and missing network cannot expose actions', () => {
  const f = fixture();
  const route = f.home();
  for (const network of ['TESTNET', undefined]) {
    f.state.settings.bitcoinNetworkType = network;
    assert.equal(views(f.details(route), './components/DetailCards').length, 0);
  }
});

test('iPad split view keeps all wallet cards on one row after a wide launch', () => {
  const f = fixture(744);
  f.width = 320;
  const cards = f.cards(f.details(f.home()));
  const boxes = views(cards, 'box').slice(1);
  assert.equal(boxes.length, 3);
  const styles = boxes.map(({ style }) => Object.assign({}, ...[style].flat()));
  assert.ok(styles.reduce((sum, s) => sum + s.width + 2 * s.margin, 0) <= f.width);
});

test('Receive QR and border fit inside the padded window before and after resize', () => {
  const f = fixture(1024);
  for (const width of [1024, 744, 390]) {
    f.width = width;
    const [qr] = views(f.receive({ params: { wallet: f.wallet } }), './ReceiveQR');
    assert.equal(qr.qrValue, 'fixture');
    assert.ok(qr.qrSize > 0 && qr.qrSize + 20 <= width - 40);
  }
});

test('single wallet and archived vault cannot open an empty internal picker', () => {
  const f = fixture(744);
  const route = { params: { sender: f.wallet } };
  const targets = () => views(f.send(route), 'press').filter((p) => !p.disabled);
  f.vaults = [{ ...f.wallet, id: 'old', entityKind: 'VAULT', archived: true }];
  targets(); // settle initial effects
  assert.equal(targets().length, 0);
  f.rows = [...f.rows, { ...f.wallet, id: 'other' }];
  assert.equal(targets().length, 1);
  targets()[0].onPress();
  assert.equal(f.actions[0].name, 'SelectWallet');
});

test('7000 sats external Send checks address and fees, then retries to amount entry', () => {
  const f = fixture(744);
  const route = { params: { sender: f.wallet } };
  const screen = () => f.send(route);
  const enter = (value) => views(screen(), 'src/components/KeeperTextInput')[0].onChangeText(value);
  const proceed = () => views(screen(), 'src/components/Buttons')[0].primaryCallback();
  enter('invalid');
  proceed();
  assert.equal(f.notices.pop(), translations.error.invalidBitCoinAddress);
  enter('valid');
  f.state.network.averageTxFees = null;
  proceed();
  assert.equal(f.notices.pop(), translations.error.averageFeeError);
  assert.equal(f.actions.length, 0);
  f.state.network.averageTxFees = {};
  proceed();
  assert.equal(f.actions[0].name, 'AddSendAmount');
  assert.equal(f.actions[0].params.sender, f.wallet);
});

test('watch-only Send returns with feedback, Receive still shows the selected address', () => {
  const f = fixture();
  delete f.wallet.specs.xpriv;
  f.send({ params: { sender: f.wallet } });
  assert.equal(f.actions[0].name, 'Back');
  assert.equal(f.notices[0], translations.error.cannotSendViaWatchOnly);
  const g = fixture();
  assert.equal(views(g.receive({ params: { wallet: f.wallet } }), './ReceiveQR')[0].qrValue, 'fixture');
});


test('uncached Receive waits for derivation data, then accepts the same wallet on retry', () => {
  const f = fixture();
  const route = f.home();
  const receive = () => views(f.cards(f.details(route)), 'touch')[1].onPress();
  f.wallet.specs.addresses = undefined;
  f.wallet.specs.xpub = null;
  receive();
  assert.equal(f.actions.length, 0);
  assert.equal(f.notices[0], translations.wallet.walletUnavailable);
  f.wallet.specs.xpub = 'synthetic';
  receive();
  assert.equal(f.actions[0].params.wallet, f.wallet);
  const destination = () => f.receive(f.actions[0]);
  const retry = assertUnavailable(destination());
  f.wallet.derivationDetails = { xDerivationPath: "m/84'/0'/0'" };
  f.derive = () => 'derived';
  retry.onPress();
  assertAddress(destination(), 'derived');
});

test('only the external address path is offered without another visible wallet', () => {
  const f = fixture(744);
  const route = { params: { sender: f.wallet } };
  assert.equal(views(f.send(route), 'press').length, 0);
  f.rows = [...f.rows, { ...f.wallet, id: 'hidden', presentationData: { visibility: 'HIDDEN' } }];
  assert.equal(views(f.send(route), 'press').length, 0);
  assert.ok(!views(f.send(route), 'src/components/KeeperTextInput')[0].isDisabled);
});

test('missing balances or history do not mount the actions or trigger refresh', () => {
  const f = fixture();
  const route = f.home();
  for (const field of ['balances', 'transactions']) {
    f.rows = [{ ...f.wallet, specs: { ...f.wallet.specs, [field]: undefined } }];
    assert.equal(views(f.details(route), './components/DetailCards').length, 0);
  }
  assert.equal(f.refresh.length, 0);
  f.rows = [f.wallet];
  assert.equal(views(f.details(route), './components/DetailCards').length, 1);
  assert.deepEqual(f.refresh, [f.wallet]);
});

test('a selected recipient can still be removed when the picker becomes empty', () => {
  const f = fixture();
  const other = { ...f.wallet, id: 'other' };
  f.rows = [f.wallet, other];
  const route = { params: { sender: f.wallet, internalRecipientWallet: other } };
  f.send(route);
  f.rows = [f.wallet];
  f.send(route);
  const screen = f.send(route);
  assert.ok(views(screen, 'src/components/KeeperTextInput')[0].isDisabled);
  const [remove, change] = views(screen, 'press');
  assert.ok(!remove.disabled);
  assert.ok(change.disabled);
  remove.onPress();
  assert.ok(!views(f.send(route), 'src/components/KeeperTextInput')[0].isDisabled);
  assert.equal(f.actions.length, 0);
});

function assertUnavailable(tree) {
  assert.equal(views(tree, './ReceiveQR').length, 0);
  assert.equal(views(tree, './ReceiveAddress').length, 0);
  const retry = views(tree, 'touch').find((p) => p.testID === 'retry_receive_address');
  assert.ok(retry);
  assert.equal(views(retry.children, 'src/components/KeeperText')[0].children[0],
    translations.wallet.retryReceiveAddress);
  return retry;
}

function assertAddress(tree, address) {
  assert.equal(views(tree, './ReceiveQR')[0].qrValue, address);
  assert.equal(views(tree, './ReceiveAddress')[0].address, address);
}

test('page changes clear the previous address on thrown, empty and invalid lookups', () => {
  const f = fixture();
  Object.assign(f.wallet.specs, { xpub: 'synthetic', totalExternalAddresses: 2 });
  f.wallet.derivationDetails = { xDerivationPath: "m/84'/0'/0'" };
  const destination = () => f.receive({ params: { wallet: f.wallet } });
  const tree = destination();
  assertAddress(tree, 'fixture');
  const touches = views(tree, 'touch');
  touches[touches.findIndex((p) => p.testID === 'btn_address_page_0') + 1].onPress();
  for (const value of [new Error('lookup'), '', 'invalid']) {
    f.derive = () => {
      if (value instanceof Error) throw value;
      return value;
    };
    assertUnavailable(destination()).onPress();
  }
  f.derive = (_, internal, index) => !internal && index === 1 ? 'derived' : null;
  assertAddress(destination(), 'derived');
  views(destination(), 'touch').find((p) => p.testID === 'btn_address_page_1').onPress();
  assertAddress(destination(), 'fixture');
});

test('invalid cached address is never exposed, including on a stale incoming route', () => {
  const f = fixture();
  const route = { params: { wallet: f.wallet } };
  f.rows = [{ ...f.wallet, specs: { ...f.wallet.specs, addresses: { external: ['invalid'] } } }];
  assertUnavailable(f.receive(route));
  f.rows = [f.wallet];
  assertAddress(f.receive(route), 'fixture');
});

for (const screen of ['send', 'receive']) {
  test(screen + ' rejects missing, deleted and wrong-network route owners', () => {
    const f = fixture();
    const route = { params: { sender: f.wallet, wallet: f.wallet } };
    const blocked = (tree) => {
      assert.equal(views(tree, './ReceiveQR').length, 0);
      assert.equal(views(tree, 'src/components/KeeperTextInput').length, 0);
      assert.equal(views(tree, 'src/components/WalletHeader')[0].title, translations.wallet.walletUnavailable);
    };
    blocked(f[screen]({}));
    f.rows = [];
    blocked(f[screen](route));
    f.rows = [f.wallet];
    f.state.settings.bitcoinNetworkType = 'TESTNET';
    blocked(f[screen](route));
  });
}

test('internal Send handles a missing derivation path and retries without advancing early', () => {
  const f = fixture();
  const other = { ...f.wallet, id: 'other', specs: { ...f.wallet.specs, addresses: undefined, xpub: 'synthetic' } };
  f.rows.push(other);
  const route = { params: { sender: f.wallet, internalRecipientWallet: other } };
  f.send(route);
  const proceed = () => views(f.send(route), 'src/components/Buttons')[0].primaryCallback();
  proceed();
  assert.equal(f.notices.pop(), translations.wallet.walletUnavailable);
  assert.equal(f.actions.length, 0);
  other.derivationDetails = { xDerivationPath: "m/84'/0'/0'" };
  f.derive = () => 'derived';
  proceed();
  assert.equal(f.actions[0].name, 'AddSendAmount');
  assert.equal(f.actions[0].params.address, 'derived');
});

test('stale internal recipient cannot advance from a deleted wallet snapshot', () => {
  const f = fixture();
  const other = { ...f.wallet, id: 'gone' };
  const route = { params: { sender: f.wallet, internalRecipientWallet: other } };
  f.send(route);
  views(f.send(route), 'src/components/Buttons')[0].primaryCallback();
  assert.equal(f.actions.length, 0);
  assert.equal(f.notices.pop(), translations.wallet.walletUnavailable);
});

test('a rejected purpose cannot fall back to another address type', () => {
  const f = fixture();
  f.wallet.specs.addresses = undefined;
  f.wallet.specs.xpub = 'synthetic';
  f.wallet.derivationDetails = { xDerivationPath: "m/48'/0'/0'" };
  let attempts = 0;
  f.derive = () => { attempts++; return 'derived'; };
  assertUnavailable(f.receive({ params: { wallet: f.wallet } }));
  assert.equal(attempts, 0);
});

function vault(f, id) {
  return { ...f.wallet, entityKind: 'VAULT', id, scheme: { m: 1 }, signers: [], archived: false };
}

const proceed = (tree) => views(tree, 'src/components/Buttons')[0].primaryCallback();
const health = (tree) => views(tree, 'src/components/PendingHealthCheckModal')[0];

for (const kind of ['WALLET', 'VAULT']) {
  test(kind + ' eligibility is checked at tap time before address lookup', () => {
    const f = fixture();
    const recipient = { ...vault(f, 'target'), entityKind: kind };
    const setRow = (row) => {
      const rows = row ? [row] : [];
      if (kind === 'VAULT') f.vaults = rows;
      else f.rows = [f.wallet, ...rows];
    };
    setRow(recipient);
    const route = { params: { sender: f.wallet, internalRecipientWallet: recipient } };
    f.send(route);
    const tree = f.send(route);
    for (const change of [
      null, { presentationData: { visibility: 'HIDDEN' } }, { networkType: 'TESTNET' },
      { entityKind: kind === 'VAULT' ? 'WALLET' : 'VAULT' }, { invalid: true },
      ...(kind === 'VAULT' ? [{ archived: true }, { type: 'CANARY' }] : []),
    ]) {
      setRow(change && { ...recipient, ...change });
      proceed(tree);
      assert.equal(f.lookups, 0);
      assert.equal(f.actions.length, 0);
      assert.equal(f.notices.pop(), translations.wallet.walletUnavailable);
    }
    const fresh = { ...recipient, specs: { ...recipient.specs, receivingAddress: 'derived' } };
    setRow(fresh);
    proceed(f.send(route));
    assert.equal(f.actions[0].params.address, 'derived');
    assert.deepEqual(f.actions[0].params.internalRecipients[0], fresh);
    assert.notEqual(f.actions[0].params.internalRecipients[0], fresh);
  });
}

test('self selection cannot reach address lookup', () => {
  const f = fixture();
  const route = { params: { sender: f.wallet, internalRecipientWallet: f.wallet } };
  f.send(route);
  proceed(f.send(route));
  assert.equal(f.lookups, 0);
  assert.equal(f.actions.length, 0);
});

test('migration keeps health checks and rechecks the exact destination after the modal', () => {
  const f = fixture();
  const sender = { ...vault(f, 'old'), isMigrating: true, archivedId: 'old' };
  const target = { ...vault(f, 'new'), archivedId: 'old' };
  const route = { params: { sender } };
  f.vaults = [sender, target, vault(f, 'unrelated')];
  const screen = () => f.send(route);
  screen();
  health(screen()).setPendingHealthCheckCount(1);
  for (const current of [null, { ...target, archived: true }, target]) {
    f.vaults = [sender, target];
    proceed(screen());
    const modal = health(screen());
    assert.ok(modal.showHealthCheckModal);
    assert.equal(modal.selectedItem.id, target.id);
    f.vaults = current ? [sender, current] : [sender];
    modal.primaryButtonCallback();
    if (current !== target) {
      assert.equal(f.lookups, 0);
      assert.equal(f.actions.length, 0);
      assert.equal(f.notices.pop(), translations.wallet.walletUnavailable);
    }
  }
  assert.equal(f.actions.length, 1);
  assert.equal(f.actions[0].params.internalRecipients[0].id, target.id);
  assert.equal(f.actions[0].params.sender, sender);
});

test('failed picker return clears the previous choice and allows re-selection', () => {
  const f = fixture();
  const target = vault(f, 'new');
  f.vaults = [target];
  const route = { params: { sender: f.wallet, internalRecipientWallet: target } };
  f.send(route);
  f.send({ params: { ...route.params, selectedWalletIdFromSelection: 'gone' } });
  assert.ok(views(f.send(route), 'src/components/Buttons')[0].primaryDisable);
  f.send({ params: { ...route.params, selectedWalletIdFromSelection: target.id } });
  proceed(f.send(route));
  assert.equal(f.actions[0].params.internalRecipients[0].id, target.id);
});

test('a delayed health confirmation cannot authorize a reselected vault', () => {
  const f = fixture();
  const target = vault(f, 'recipient');
  f.vaults = [target];
  const route = { params: { sender: f.wallet, internalRecipientWallet: target } };
  f.send(route);
  health(f.send(route)).setPendingHealthCheckCount(1);
  proceed(f.send(route));
  const modal = health(f.send(route));
  assert.ok(modal.showHealthCheckModal);
  views(f.send(route), 'press')[0].onPress();
  f.send({ params: { ...route.params, selectedWalletIdFromSelection: target.id } });
  modal.primaryButtonCallback();
  assert.equal(f.lookups, 0);
  assert.equal(f.actions.length, 0);
  proceed(f.send(route));
  assert.ok(health(f.send(route)).showHealthCheckModal);
});

test('invalidating a managed route record cannot crash the next render or Proceed', () => {
  const f = fixture();
  const target = vault(f, 'recipient');
  let valid = true;
  const live = new Proxy(target, {
    get(row, field) {
      if (field === 'isValid') return () => valid;
      assert.ok(valid, 'read after deletion');
      if (field === 'toJSON') return () => structuredClone(row);
      return row[field];
    },
    has: (row, field) => field === 'isValid' || field in row,
  });
  f.vaults = [target];
  const route = { params: { sender: f.wallet, internalRecipientWallet: live } };
  f.send(route);
  valid = false;
  f.vaults = [];
  proceed(f.send(route));
  assert.equal(f.lookups, 0);
  assert.equal(f.actions.length, 0);
  assert.equal(f.notices.pop(), translations.wallet.walletUnavailable);
});
