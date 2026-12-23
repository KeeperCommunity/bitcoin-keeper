import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { FlatList, Text, TouchableOpacity } from 'react-native';
import { useQuery } from '@realm/react';
import { RealmSchema } from 'src/storage/realm/enum';
import { EntityKind, NetworkType, VaultType } from 'src/services/wallets/enums';
import UTXOManagement from 'src/screens/UTXOManagement/UTXOManagement';
import { validInputs } from 'src/screens/Send/sendReview';
import { coinOwner } from 'src/screens/UTXOManagement/useCoinSelection';
import KeeperModal from 'src/components/KeeperModal';
import MiniscriptPathSelector from 'src/components/MiniscriptPathSelector';

jest.mock('src/services/backup/transport', () => ({ currentBackupAccountSession: () => 1 }));
const mockNavigate = jest.fn();
const mockDispatch = jest.fn();
const mockPaths = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ dispatch: mockNavigate }),
  CommonActions: { navigate: (name, params) => ({ name, params }) },
}));
jest.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useSelector: (select) =>
    select({
      storage: { appId: 'app' },
      settings: { bitcoinNetworkType: 'TESTNET' },
      wallet: { walletSyncing: {} },
      sendAndReceive: {},
      network: {},
    }),
}));
jest.mock('src/store/reducers/wallets', () => ({ resetSyncing: jest.fn() }));
jest.mock('src/services/wallets/operations/utils', () => ({}));
jest.mock('src/hooks/useToastMessage', () => () => ({}));
jest.mock('src/hooks/useBalance', () => () => ({ getSatUnit: () => 'sats', getBalance: Number }));
jest.mock('src/context/Localization/LocContext', () => ({
  LocalizationContext: require('react').createContext({
    translations: {
      common: { send: 'Send', cancel: 'Cancel' },
      wallet: {
        selectToSend: 'Select',
        useCoin: 'Use Coin',
        donateDust: 'Donate',
        donateDustSummary: '{count} coins, {amount} sats',
      },
    },
  }),
}));
jest.mock('src/components/ScreenWrapper', () => 'Screen');
jest.mock('src/components/WalletHeader', () => 'Header');
jest.mock('src/components/KeeperText', () => require('react-native').Text);
jest.mock('src/components/KeeperModal', () => 'Modal');
jest.mock('src/components/MiniscriptPathSelector', () => (props) => {
  require('react').useImperativeHandle(props.ref, () => ({ selectVaultSpendingPaths: mockPaths }));
  return null;
});
jest.mock('src/components/AppActivityIndicator/ActivityIndicatorView', () => 'Spinner');
jest.mock('src/components/ThemedSvg.tsx/ThemedSvg', () => 'Icon');
jest.mock('src/components/Switch/CurrencyTypeSwitch', () => 'Switch');
jest.mock('src/screens/Home/components/CurrencyInfo', () => 'Amount');
jest.mock('src/screens/UTXOManagement/components/LabelItem', () => 'Label');
jest.mock('src/assets/images/no_transaction_icon.svg', () => 'Empty');
jest.mock('src/assets/images/btc.svg', () => 'BTC');
jest.mock('src/assets/images/pending.svg', () => 'Pending');
jest.mock('src/assets/images/selected.svg', () => 'Selected');
jest.mock('src/assets/images/send-green.svg', () => 'Send');
jest.mock('src/assets/images/send-white.svg', () => 'Send');

const a = { txId: 'a'.repeat(64), vout: 0, height: 80, value: 9000, address: 'fixture' };
const b = { ...a, vout: 1 };
const blocked = { ...b, spendability: 'doNotSpend', isManualOverride: true };
let screen: ReactTestRenderer;

function refresh(confirmedUTXOs, unconfirmedUTXOs = [], id = 'first', vault = false) {
  const data = {
    id,
    entityKind: vault ? EntityKind.VAULT : EntityKind.WALLET,
    type: vault ? VaultType.MINISCRIPT : undefined,
    networkType: NetworkType.TESTNET,
    presentationData: {},
    specs: { confirmedUTXOs, unconfirmedUTXOs },
  };
  const collection = [{ ...data, toJSON: () => data }];
  (useQuery as jest.Mock).mockImplementation((schema) =>
    schema === RealmSchema.Tags ? [] : collection
  );
  const route = { params: { data, vaultId: vault ? id : undefined } };
  const tree = <UTXOManagement {...({ route } as any)} />;
  act(() => {
    if (screen) screen.update(tree);
    else screen = create(tree);
  });
}

afterEach(() => {
  act(() => screen?.unmount());
  screen = undefined;
  jest.clearAllMocks();
});

const sent = () => mockNavigate.mock.lastCall[0].params;
const buttons = (id) =>
  screen.root.findAllByType(TouchableOpacity).filter((button) => button.props.testID === id);
const press = (id) => act(() => buttons(id)[0].props.onPress());
const tap = (...rows: number[]) =>
  act(() => {
    const coins = buttons('btn_selectUtxos');
    rows.forEach((row) => coins[row].props.onPress());
  });
const warning = () =>
  screen.root.findAllByType(KeeperModal).find((m) => m.props.buttonText === 'Use Coin').props;
function expectTotal(count, sats) {
  const text = screen.root.findAllByType(Text).flatMap((item) => item.props.children);
  expect(text).toContain(`${count} UTXO Selected`);
  expect(text).toContain(`${sats} `);
  expect(screen.root.findAllByType('Selected' as any)).toHaveLength(count);
  expect(buttons('btn_primaryText')[0].props.disabled).toBe(!count);
}

test('batched equal-value swap keeps the right vout through repeated taps and Send', () => {
  refresh([a, b]);
  press('btn_Select');
  expectTotal(0, 0);
  tap(0);
  expectTotal(1, 9000);
  tap(0, 1, 1, 1);
  expectTotal(1, 9000);
  const send = buttons('btn_primaryText')[0].props.onPress;
  act(() => {
    send();
    send();
  });
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(mockNavigate.mock.lastCall[0].name).toBe('Send');
  expect(sent().selectedUTXOs).toEqual([{ ...b, confirmed: true }]);
  press('btn_Select');
  expectTotal(0, 0);
});

test('refresh prunes removed inputs without resurrection and uses fresh values and confirmation', () => {
  refresh([a], [{ ...b, height: 0 }]);
  press('btn_Select');
  tap(0, 1);
  expectTotal(2, 18000);
  act(() => screen.root.findByType(FlatList).props.onRefresh());
  expect(mockDispatch.mock.lastCall[0].payload.options).toEqual({ hardRefresh: true });
  const updated = { ...b, height: 90, value: 9500 };
  refresh([updated]);
  expectTotal(1, 9500);
  refresh([a, updated]);
  expectTotal(1, 9500);
  press('btn_primaryText');
  expect(sent().selectedUTXOs).toEqual([{ ...updated, confirmed: true }]);
});

test('new Do Not Spend status needs consent, scoped to this selection', () => {
  refresh([a, b]);
  press('btn_Select');
  tap(1);
  refresh([a, blocked]);
  expectTotal(0, 0);
  press('btn_primaryText');
  expect(mockNavigate).not.toHaveBeenCalled();
  tap(1);
  expect(warning().visible).toBe(true);
  const cancelled = warning().buttonCallback;
  act(() => warning().secondaryCallback());
  expectTotal(0, 0);
  tap(1, 1);
  act(() => cancelled());
  expect(warning().visible).toBe(true);
  act(() => {
    warning().buttonCallback();
    warning().buttonCallback();
  });
  refresh([a, { ...blocked }]);
  expectTotal(1, 9000);
  tap(1);
  expect(warning().visible).toBe(false);
  expectTotal(0, 0);
  tap(1);
  act(() => warning().buttonCallback());
  tap(0);
  press('btn_primaryText');
  expect(sent().selectedUTXOs).toEqual([
    { ...a, confirmed: true },
    { ...blocked, confirmed: true },
  ]);
});

test('removed pending coin, cancel and switching wallets cannot carry choices forward', () => {
  refresh([a, blocked]);
  press('btn_Select');
  tap(0, 1);
  const confirm = warning().buttonCallback;
  refresh([a]);
  expect(warning().visible).toBe(false);
  act(() => confirm());
  refresh([a, blocked]);
  expectTotal(1, 9000);
  press('btn_secondaryText');
  expect(buttons('btn_Donate')).toHaveLength(1);
  press('btn_Select');
  expectTotal(0, 0);
  tap(0, 1);
  refresh([a, blocked], [], 'second');
  expect(warning().visible).toBe(false);
  press('btn_Select');
  expectTotal(0, 0);
});

test('approval expires when the restriction clears and empty refresh leaves Cancel available', () => {
  refresh([blocked]);
  press('btn_Select');
  tap(0);
  act(() => warning().buttonCallback());
  refresh([b]);
  expectTotal(1, 9000);
  refresh([blocked]);
  expectTotal(0, 0);
  refresh([]);
  expectTotal(0, 0);
  press('btn_secondaryText');
  refresh([b]);
  expect(buttons('btn_Select')).toHaveLength(1);
});

test('selection taps and cancellation do not revisit offscreen outputs', () => {
  refresh(Array.from({ length: 5000 }, (_, vout) => ({ ...a, vout })));
  const last = screen.root.findByType(FlatList).props.data[4999];
  const read = jest.fn(() => a.txId);
  const spendability = jest.fn();
  Object.defineProperties(last, { txId: { get: read }, spendability: { get: spendability } });
  press('btn_Select');
  tap(1, 3, 3);
  expectTotal(1, 9000);
  press('btn_secondaryText');
  expect(read).not.toHaveBeenCalled();
  expect(spendability).not.toHaveBeenCalled();
});

test('Miniscript cancel keeps selection and a later path uses current inputs', () => {
  refresh([a]);
  press('btn_Select');
  tap(0);
  refresh([a, b], [], 'vault', true);
  press('btn_Select');
  tap(1);
  press('btn_primaryText');
  expect(mockPaths).toHaveBeenCalledTimes(1);
  const paths = () => screen.root.findByType(MiniscriptPathSelector).props;
  const cancelled = paths().onPathSelected;
  act(() => paths().onCancel());
  act(() => cancelled('old'));
  expect(mockNavigate).not.toHaveBeenCalled();
  expectTotal(1, 9000);
  press('btn_primaryText');
  const select = paths().onPathSelected;
  refresh([a], [], 'vault', true);
  act(() => select('old'));
  expect(mockNavigate).not.toHaveBeenCalled();
  tap(0);
  press('btn_primaryText');
  const finish = paths().onPathSelected;
  refresh([{ ...a, height: 99 }], [], 'vault', true);
  act(() => finish('fixture'));
  expect(sent()).toMatchObject({
    selectedUTXOs: [{ ...a, height: 99 }],
    miniscriptSelectedSatisfier: 'fixture',
  });
});

const openPath = () => {
  press('btn_primaryText');
  return screen.root.findByType(MiniscriptPathSelector).props;
};

test.each([false, true])('reopening a canceled path isolates old callbacks (swap=%s)', (swap) => {
  refresh([a, b], [], 'vault', true);
  press('btn_Select');
  tap(0);
  const first = openPath();
  act(() => first.onCancel());
  if (swap) tap(0, 1);
  const second = openPath();
  act(() => first.onPathSelected('late'));
  expect(mockNavigate).not.toHaveBeenCalled();
  act(() => {
    first.onCancel();
    first.onError('late');
  });
  refresh([{ ...a, height: 95 }, { ...b, height: 95 }], [], 'vault', true);
  act(() => {
    second.onPathSelected('current');
    second.onPathSelected('duplicate');
  });
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  expect(sent()).toMatchObject({
    selectedUTXOs: [{ ...(swap ? b : a), height: 95 }],
    miniscriptSelectedSatisfier: 'current',
  });
});

test('path callbacks expire on a same-count swap, wallet replacement and unmount', () => {
  refresh([a, b], [], 'vault', true);
  press('btn_Select');
  tap(0);
  const first = openPath();
  tap(0, 1);
  act(() => first.onPathSelected('old coin'));
  expect(mockNavigate).not.toHaveBeenCalled();
  const second = openPath();
  refresh([b], [], 'other', true);
  press('btn_Select');
  tap(0);
  const third = openPath();
  act(() => second.onPathSelected('old wallet'));
  act(() => screen.unmount());
  act(() => third.onPathSelected('unmounted'));
  expect(mockNavigate).not.toHaveBeenCalled();
});

test('the live mixed selection alone carries Use Coin through Send', () => {
  refresh([a, blocked]);
  press('btn_Select');
  tap(0, 1);
  act(() => warning().buttonCallback());
  press('btn_primaryText');
  const { sender, selectedUTXOs } = sent();
  const owner = coinOwner(sender, 'app', 'TESTNET', 1);
  const check = (selection = selectedUTXOs, scope = owner) =>
    validInputs(sender.specs, sender.specs, selection, selectedUTXOs, false, false, { owner: scope });
  expect(check()).toBe(true);
  expect(check(JSON.parse(JSON.stringify(selectedUTXOs)))).toBe(false);
  expect(check(selectedUTXOs, coinOwner(sender, 'app', 'TESTNET', 2))).toBe(false);
  expect(check(selectedUTXOs, coinOwner(sender, 'app', 'MAINNET', 1))).toBe(false);
  expect(check(selectedUTXOs, coinOwner({ ...sender, id: 'other' }, 'app', 'TESTNET', 1))).toBe(false);
  refresh([a, { ...blocked, dustReason: 'initial' }]);
  refresh([a, blocked]);
  expect(check()).toBe(false);
});

test.each([{ dustReason: 'adjacent' }, { isManualOverride: false }, { address: 'other' }, { value: 12 }])(
  'a changed blocked coin expires both warning and consent %j',
  (change) => {
    refresh([blocked]);
    press('btn_Select');
    tap(0);
    const stale = warning().buttonCallback;
    refresh([{ ...blocked, ...change }]);
    expect(warning().visible).toBe(false);
    tap(0);
    act(() => stale());
    expectTotal(0, 0);
    act(() => warning().buttonCallback());
    expectTotal(1, { ...blocked, ...change }.value);
    refresh([blocked]);
    expectTotal(0, 0);
  }
);

test('a pending path cannot spend after the restriction clears or take a fresh approval', () => {
  refresh([a, blocked], [], 'vault', true);
  press('btn_Select');
  tap(0, 1);
  act(() => warning().buttonCallback());
  const expired = openPath();
  refresh([a, b], [], 'vault', true);
  act(() => expired.onPathSelected('cleared'));
  expect(mockNavigate).not.toHaveBeenCalled();

  refresh([a, blocked], [], 'vault', true);
  tap(1);
  act(() => warning().buttonCallback());
  const canceled = openPath();
  act(() => canceled.onCancel());
  const current = openPath();
  act(() => canceled.onPathSelected('late'));
  expect(mockNavigate).not.toHaveBeenCalled();
  act(() => current.onPathSelected('current'));
  expect(mockNavigate).toHaveBeenCalledTimes(1);
  const { sender, selectedUTXOs, miniscriptSelectedSatisfier } = sent();
  expect(miniscriptSelectedSatisfier).toBe('current');
  expect(selectedUTXOs).toHaveLength(2);
  expect(validInputs(sender.specs, sender.specs, selectedUTXOs, selectedUTXOs, false, false, {
    owner: coinOwner(sender, 'app', 'TESTNET', 1),
  })).toBe(true);
});
