import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { EntityKind, ScriptTypes } from 'src/services/wallets/enums';
import { acquireWalletRefresh } from 'src/store/sagas/walletRefreshCoordinator';
import useCoinSelection, { coinOwner, outpoint } from 'src/screens/UTXOManagement/useCoinSelection';
import en from 'src/context/Localization/language/en.json';

const mockToast = jest.fn();
const mockDispatch = jest.fn();
let mockState, mockSession, mockWallet, mockFocused;
jest.mock('src/hooks/useToastMessage', () => () => ({ showToast: mockToast }));
jest.mock('src/context/Localization/LocContext', () => ({
  LocalizationContext: require('react').createContext({
    translations: require('src/context/Localization/language/en.json'),
  }),
}));
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => mockFocused,
  useNavigation: () => ({ isFocused: () => mockFocused }),
}));
jest.mock('src/services/backup/transport', () => ({
  currentBackupAccountSession: () => mockSession,
}));
jest.mock('src/store/hooks', () => ({ useAppSelector: (select) => select(mockState) }));
jest.mock('src/store/store', () => ({
  store: { getState: () => mockState, dispatch: (action) => mockDispatch(action) },
}));
jest.mock('src/storage/realm/dbManager', () => ({
  getObjectByIndex: () => ({ id: 'a' }),
  getObjectById: () => mockWallet,
}));
jest.mock('src/store/reducers/wallets', () => ({
  startRefreshRequest: (id) => ({ type: 'start', id }),
  clearRefreshRequest: (id) => ({ type: 'clear', id }),
}));

jest.doMock('react-redux', () => ({ useDispatch: () => mockDispatch }));
jest.doMock('@gluestack-ui/themed-native-base', () => ({
  Box: 'Box',
  useColorMode: () => ({ colorMode: 'light' }),
}));
jest.doMock('src/constants/responsive', () => ({ hp: Number, wp: Number }));
jest.doMock('src/constants/Bitcoin', () => ({ SATOSHIS_IN_BTC: 100000000 }));
jest.doMock('src/hooks/useBalance', () => () => ({}));
jest.doMock('src/hooks/useExchangeRates', () => () => ({}));
jest.doMock('src/store/hooks/state-selectors/useCurrencyCode', () => () => 'USD');
for (const name of [
  'KeeperText',
  'Buttons',
  'ScreenWrapper',
  'HexagonIcon',
  'AppNumPad/KeyPadView',
  'KeeperModal',
  'WalletHeader',
]) {
  jest.doMock(`../../src/components/${name}`, () => name);
}
for (const name of ['AmountDetailsInput', 'CustomPriorityModal', 'PriorityModal']) {
  jest.doMock(`../../src/screens/Send/${name}`, () => name);
}
jest.doMock('src/screens/Home/components/CurrencyInfo', () => 'CurrencyInfo');
for (const icon of [
  'delete',
  'deleteLight',
  'collaborative_vault_white',
  'assisted-vault-white-icon',
  'daily_wallet',
  'vault_icon',
  'toast_error',
  'icon_arrow',
  'icon_arrow_white',
  'receipt',
  'receipt-white',
]) {
  jest.doMock(`../../src/assets/images/${icon}.svg`, () => 'Icon');
}
const Amount = require('src/screens/Send/AddSendAmount').default;
const operations = require('src/services/wallets/operations').default;
const selector = jest.spyOn(
  require('src/services/wallets/operations/coinselectFixed'),
  'coinselect'
);

const address = 'fixture';
const coin = { txId: 'fixture', vout: 0, address, height: 1, value: 5000 };
const restricted = { ...coin, vout: 1, spendability: 'doNotSpend' };
const target = { address, amount: 0 };
const wallet = (coins) => ({
  id: 'w',
  presentationData: { name: 'fixture' },
  networkType: 'TESTNET',
  entityKind: EntityKind.WALLET,
  scriptType: ScriptTypes.P2WPKH,
  specs: { confirmedUTXOs: coins },
});
let tree: Renderer.ReactTestRenderer;
beforeEach(() => {
  mockFocused = true;
  mockSession = 1;
  mockState = {
    storage: { appId: 'a' },
    settings: { currencyKind: 'BITCOIN', satsEnabled: true, bitcoinNetworkType: 'TESTNET' },
    network: { averageTxFees: { TESTNET: { low: { feePerByte: 1 } } } },
    wallet: { refreshRequests: {}, walletSyncing: {} },
  };
});
afterEach(() => {
  if (tree) act(() => tree.unmount());
  tree = undefined;
  jest.clearAllMocks();
});

test.each([
  ['empty', [], [target]],
  ['automatic restricted', [restricted], [target]],
  ['one sat', [{ ...coin, value: 1 }], [target]],
  [
    'uneconomic group',
    Array.from({ length: 5000 }, (_, vout) => ({ ...coin, vout, value: 60 })),
    [target],
  ],
  ['exhausted', [coin], [{ address, amount: 5000 }, target]],
  ['fee exceeds remainder', [coin], [{ address, amount: 4999 }, target]],
  ['invalid prior amount', [coin], [{ address, amount: NaN }, target]],
  ['missing output', [coin], []],
])('no usable maximum for %s', (_, coins, recipients) => {
  expect(operations.calculateSendMaxFee(wallet(coins), recipients, 1)).toEqual({ fee: 0 });
  expect(selector.mock.calls.length).toBeLessThanOrEqual(3);
});

test('preserves ordinary, explicit, donation and mixed economic input fees', () => {
  const funds = wallet([coin, restricted]);
  expect(operations.calculateSendMaxFee(funds, [target], 2)).toEqual({ fee: 228 });
  expect(
    operations.calculateSendMaxFee(funds, [{ address, amount: 500 }, target], 1, [coin])
  ).toEqual({ fee: 148 });
  expect(operations.calculateSendMaxFee(funds, [target], 1, [restricted])).toEqual({ fee: 114 });
  const mixed = wallet([coin, { ...coin, vout: 2, value: 50 }, { ...coin, vout: 3, value: 50 }]);
  expect(operations.calculateSendMaxFee(mixed, [target], 1)).toEqual({ fee: 214 });
});

function show(selectedUTXOs = [], recipients = []) {
  const screen = (
    <Amount
      route={{
        params: {
          sender: mockWallet,
          address,
          internalRecipients: [],
          isSendMax: true,
          selectedUTXOs,
          recipients,
        },
      }}
    />
  );
  act(() => {
    if (tree) tree.update(screen);
    else tree = Renderer.create(screen);
  });
}
function sync(...args: Parameters<typeof show>) {
  show(...args);
  const { wallets, options, requestId } = mockDispatch.mock.lastCall[0].payload;
  acquireWalletRefresh('a', 'TESTNET', wallets, options, mockSession).complete(true);
  mockState.wallet.refreshRequests[requestId] = 'success';
  show(...args);
}
const button = () => tree.root.findByType('Buttons' as any).props;
const amount = () => tree.root.findByType('AmountDetailsInput' as any).props;
const sends = () => mockDispatch.mock.calls.filter(([action]) => action.type === 'SEND_PHASE_ONE');

test('a live rate change invalidates the old Max and permits a fresh calculation', () => {
  mockWallet = wallet([coin, restricted]);
  sync();
  expect(amount().amount).toBe('4886');
  const old = button().primaryCallback;
  mockState.network.averageTxFees.TESTNET.low.feePerByte = 100;
  show();
  expect(amount().amount).toBe('0');
  expect(mockToast).toHaveBeenCalledWith(en.error.insufficientBalance);
  expect(button().primaryDisable).toBe(true);
  act(() => {
    old();
    button().primaryCallback();
  });
  expect(sends()).toHaveLength(0);
  mockState.network.averageTxFees.TESTNET.low.feePerByte = 2;
  show();
  expect(amount().amount).toBe('4772');
  act(() => button().primaryCallback());
  expect(sends()[0][0].payload.recipients[0].amount).toBe(4772);
});

test('an exhausted last recipient never advances', () => {
  mockWallet = wallet([coin]);
  sync([], [{ address, amount: 5000 }]);
  act(() => button().primaryCallback());
  expect(mockToast).toHaveBeenCalledWith(en.error.insufficientBalance);
  expect(sends()).toHaveLength(0);
});

test('missing rate cannot use a previous fee or enable Send', () => {
  mockWallet = wallet([coin]);
  sync();
  mockState.network.averageTxFees = {};
  show();
  expect(button().primaryDisable).toBe(true);
  expect(amount().specificBitcoinAmount).toBeNull();
  act(() => button().primaryCallback());
  expect(sends()).toHaveLength(0);
});

test.each([0, -1, 1.5, NaN, Infinity, undefined])('rejects invalid fee rate %s', (rate) => {
  expect(operations.calculateSendMaxFee(wallet([coin]), [target], rate)).toEqual({ fee: 0 });
  expect(selector).not.toHaveBeenCalled();
});

test('a selected uneconomic coin cannot draw on other funds, even after a valid Max', () => {
  const tiny = { ...coin, value: 1, vout: 2 };
  mockWallet = wallet([coin, tiny, restricted]);
  sync([coin]);
  const old = button().primaryCallback;
  sync([tiny]);
  expect(amount().amount).toBe('0');
  expect(button().primaryDisable).toBe(true);
  act(() => {
    old();
    button().primaryCallback();
  });
  expect(sends()).toHaveLength(0);
});

test('Use Coin approval survives an unaffordable fee and still applies only to the chosen coin', () => {
  mockWallet = wallet([coin, restricted]);
  const coins = mockWallet.specs.confirmedUTXOs;
  let picker: ReturnType<typeof useCoinSelection>;
  function Picker() {
    picker = useCoinSelection(coins, coinOwner(mockWallet, 'a', 'TESTNET', mockSession));
    return null;
  }
  let list: Renderer.ReactTestRenderer;
  act(() => {
    list = Renderer.create(<Picker />);
  });
  act(() => picker.setEnableSelection(true));
  act(() => picker.toggle(outpoint(coins[1])));
  act(() => picker.resolveWarning(true));
  const selection = picker.selectedUTXOs;
  act(() => {
    expect(picker.finishSelection()).toBe(true);
  });
  mockState.network.averageTxFees.TESTNET.low.feePerByte = 100;
  sync(selection);
  expect(mockToast).toHaveBeenCalledWith(en.error.selectEnoughUTXOstoAccommodateFee);
  expect(button().primaryDisable).toBe(true);
  mockState.network.averageTxFees.TESTNET.low.feePerByte = 1;
  show(selection);
  act(() => button().primaryCallback());
  expect(sends()).toHaveLength(1);
  expect(sends()[0][0].payload.selectedUTXOs).toBe(selection);
  expect(sends()[0][0].payload.recipients[0].amount).toBe(4886);
  act(() => list.unmount());
});
