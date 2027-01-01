import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { EntityKind, VaultType } from 'src/services/wallets/enums';
import en from 'src/context/Localization/language/en.json';

const prepare = jest.fn();
const navigate = jest.fn();
const toast = jest.fn();
const selectVaultSpendingPaths = jest.fn();
const formatSatsCompact = jest.fn(String);
let rates, sender;
const params = { tipAddress: 'fixture', selectedWalletIdFromSelection: null };

jest.doMock('src/screens/Send/useSendRefresh', () => ({
  useSendRefresh: () => ({ check: () => true, submitting: () => false, prepare }),
}));
jest.doMock('@react-navigation/native', () => ({
  useRoute: () => ({ params }),
  useNavigation: () => ({ dispatch: navigate, setParams: (next) => Object.assign(params, next) }),
  CommonActions: { navigate: (name, params) => ({ name, params }) },
}));
jest.doMock('src/store/hooks', () => ({
  useAppSelector: (select) =>
    select({
      network: { exchangeRates: { exchangeRates: rates } },
      settings: { currencyCode: 'EUR' },
      concierge: { conciergeUser: {} },
    }),
}));
jest.doMock('src/store/store', () => ({}));
jest.doMock('src/store/reducers/send_and_receive', () => ({ sendPhaseOneReset: jest.fn() }));
jest.doMock('react-redux', () => ({ useDispatch: () => jest.fn() }));
jest.doMock('src/hooks/useWallets', () => () => ({ wallets: [sender] }));
jest.doMock('src/hooks/useVault', () => () => ({ allVaults: [] }));
jest.doMock('src/hooks/useToastMessage', () => () => ({ showToast: toast }));
jest.doMock('src/hooks/useSmallDevices', () => () => false);
jest.doMock('src/services/wallets/factories/VaultFactory', () => ({}));
jest.doMock('src/services/wallets/operations/utils', () => ({}));
jest.doMock('src/utils/service-utilities/config', () => ({}));
jest.doMock('src/utils/utilities', () => ({ formatSatsCompact }));
jest.doMock('src/context/Localization/LocContext', () => ({
  LocalizationContext: React.createContext({ translations: en }),
}));
jest.doMock('src/constants/responsive', () => ({ hp: Number, wp: Number, windowWidth: 400 }));
jest.doMock('src/components/ThemedColor/ThemedColor', () => () => 'color');
jest.doMock('@gluestack-ui/themed-native-base', () => ({
  Box: 'Box',
  useColorMode: () => ({ colorMode: 'light' }),
}));
jest.doMock('react-native', () => ({
  StyleSheet: { create: (styles) => styles },
  Platform: { select: () => 0 },
  KeyboardAvoidingView: 'KeyboardAvoidingView',
  ScrollView: 'ScrollView',
  Pressable: 'Pressable',
  TouchableOpacity: 'TouchableOpacity',
}));
for (const name of [
  'Buttons',
  'KeeperTextInput',
  'ScreenWrapper',
  'WalletHeader',
  'KeeperText',
  'HexagonIcon',
  'KeeperModal',
  'ThemedSvg.tsx/ThemedSvg',
  'MiniscriptPathSelector',
  'AppActivityIndicator/ActivityIndicatorView',
]) {
  jest.doMock(`../../src/components/${name}`, () => name);
}
for (const name of [
  'daily-wallet-small',
  'collaborative-icon-small',
  'vault-icon-small',
  'toast_error',
  'equivalent-green',
  'equivalent-grey',
  'TipIllustration2',
]) {
  jest.doMock(`../../src/assets/images/${name}.svg`, () => 'Icon');
}

const { SendTip } = require('src/screens/Send/SendTip');
let tree: Renderer.ReactTestRenderer;
const button = () => tree.root.findByType('Buttons' as any).props;
const proceed = () => act(async () => button().primaryCallback());
const paths = () => tree.root.findByType('MiniscriptPathSelector' as any).props;
const enter = (value: string) =>
  act(() => tree.root.findByProps({ placeholder: '$0.00' }).props.onChangeText(value));

function show(rate: unknown, confirmed = 100000, miniscript = false) {
  rates = rate === undefined ? undefined : { USD: { last: rate } };
  sender = {
    id: 'test',
    entityKind: miniscript ? EntityKind.VAULT : EntityKind.WALLET,
    type: miniscript ? VaultType.MINISCRIPT : VaultType.DEFAULT,
    specs: { balances: { confirmed, unconfirmed: 0 } },
    presentationData: { name: 'test' },
  };
  act(() => {
    tree = Renderer.create(<SendTip />, {
      createNodeMock: () => ({ selectVaultSpendingPaths }),
    });
  });
}

function updateRate(last: number) {
  rates = { USD: { last } };
  act(() => tree.update(<SendTip />));
}

afterEach(() => {
  if (tree) act(() => tree.unmount());
  jest.clearAllMocks();
});

test.each([
  [50250, 19900],
  [80125, 12480],
  [80000, 12500],
])('$10 at %s uses one whole-sat amount through confirmation', (rate, sats) => {
  show(rate, sats);
  act(() => tree.root.findAllByType('TouchableOpacity' as any)[0].props.onPress());
  expect(button().primaryDisable).toBe(false);
  button().primaryCallback();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(formatSatsCompact).toHaveBeenCalledWith(sats);
  const [action, advance] = prepare.mock.calls[0];
  expect(action.payload.recipients).toEqual([{ address: 'fixture', amount: sats, name: '' }]);
  updateRate(100000);
  advance();
  expect(navigate).toHaveBeenCalledWith({
    name: 'SendConfirmation',
    params: expect.objectContaining({
      addresses: ['fixture'],
      amounts: [sats],
      tipMessage: `${en.settings.tipDefaultMessage} \nAmount tipped: ${sats} sats`,
    }),
  });
});

test('one sat below the required balance cannot proceed', () => {
  show(50250, 19899);
  enter('10');
  button().primaryCallback();
  expect(toast).toHaveBeenCalledWith(en.error.insufficientBalance);
  expect(prepare).not.toHaveBeenCalled();
});

test('a half-sat tie rounds up and survives a rate refresh while selecting a path', async () => {
  show('80000.00', 13, true);
  enter('0.01');
  await proceed();
  expect(selectVaultSpendingPaths).toHaveBeenCalledTimes(1);
  expect(prepare).not.toHaveBeenCalled();
  updateRate(50000);
  const path = { selectedPhase: 1 };
  act(() => paths().onPathSelected(path));
  const [action, advance] = prepare.mock.calls[0];
  expect(action.payload.recipients[0].amount).toBe(13);
  advance();
  expect(navigate.mock.calls[0][0].params).toMatchObject({
    amounts: [13],
    miniscriptSelectedSatisfier: path,
    tipMessage: expect.stringContaining('Amount tipped: 13 sats'),
  });
});

test('cancelling a path discards the quote and a retry uses the latest rate', async () => {
  show(50250, 19900, true);
  enter('10');
  await proceed();
  const first = paths();
  act(() => first.onCancel());
  first.onPathSelected({});
  expect(prepare).not.toHaveBeenCalled();

  updateRate(80125);
  await proceed();
  act(() => paths().onPathSelected({}));
  expect(prepare.mock.calls[0][0].payload.recipients[0].amount).toBe(12480);
});

test('repeated Proceed cannot replace a quote before a path is chosen', async () => {
  show(50250, 19900, true);
  enter('10');
  act(() => {
    button().primaryCallback();
    button().primaryCallback();
  });
  updateRate(80125);
  expect(button().primaryDisable).toBe(true);
  await proceed();
  expect(selectVaultSpendingPaths).toHaveBeenCalledTimes(1);
  act(() => paths().onPathSelected({}));
  expect(prepare.mock.calls[0][0].payload.recipients[0].amount).toBe(19900);
});

test.each(['amount', 'vault'])(
  'changing %s retires all callbacks from a loading selector',
  async (edit) => {
    show(80000, 100000, true);
    enter('10');
    let reject, loading;
    selectVaultSpendingPaths.mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      })
    );
    act(() => {
      loading = button().primaryCallback();
    });
    const stale = paths();
    if (edit === 'amount') enter('20');
    else {
      sender = { ...sender, id: 'other' };
      params.selectedWalletIdFromSelection = sender.id;
      act(() => tree.update(<SendTip />));
    }
    stale.onPathSelected({ selectedPhase: 1 });
    expect(prepare).not.toHaveBeenCalled();
    await proceed();
    stale.onCancel();
    stale.onError('obsolete');
    stale.onPathSelected({ selectedPhase: 1 });
    reject(new Error('late failure'));
    await loading;
    expect(toast).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
    const path = { selectedPhase: 2 };
    act(() => paths().onPathSelected(path));
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0][0].payload).toMatchObject({
      wallet: { id: sender.id },
      recipients: [{ amount: edit === 'amount' ? 25000 : 12500 }],
      miniscriptSelectedSatisfier: path,
    });
  }
);

test('current errors and rejections unlock retry without reviving old callbacks', async () => {
  show(50250, 19900, true);
  enter('10');
  await proceed();
  const first = paths();
  act(() => first.onError('unavailable'));
  selectVaultSpendingPaths.mockRejectedValueOnce(new Error('try again'));
  await proceed();
  expect(toast).toHaveBeenCalledTimes(2);
  await proceed();
  first.onPathSelected({});
  expect(prepare).not.toHaveBeenCalled();
  act(() => paths().onPathSelected({}));
  expect(prepare).toHaveBeenCalledTimes(1);
});

test.each([undefined, null, true, 0, -1, NaN, Infinity, 'oops'])('rejects USD rate %s', (rate) => {
  show(rate);
  enter('10');
  expect(button().primaryDisable).toBe(true);
  button().primaryCallback();
  expect(formatSatsCompact).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});

test.each(['', '0', '0.0001', '-1', '1.2.3', '1e2', '1/2', '999999999999999'])(
  'rejects invalid, zero-sat or out-of-range input "%s"',
  (value) => {
    show(50250);
    enter(value);
    expect(button().primaryDisable).toBe(true);
    button().primaryCallback();
    expect(prepare).not.toHaveBeenCalled();
  }
);
