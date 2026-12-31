import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { useSigningDraft } from 'src/screens/SignTransaction/useSigningDraft';
import reducer, { updatePSBTEnvelops } from 'src/store/reducers/send_and_receive';
import { useSendRefresh } from 'src/screens/Send/useSendRefresh';
import useCoinSelection, { coinOwner, outpoint } from 'src/screens/UTXOManagement/useCoinSelection';
import { sendError } from 'src/screens/Send/sendReview';
import { TxPriority, EntityKind } from 'src/services/wallets/enums';
import { acquireWalletRefresh } from 'src/store/sagas/walletRefreshCoordinator';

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

const coin = { txId: 'fixture', vout: 0, address: 'a', height: 5, value: 5400 };
const sender = {
  id: 'v',
  networkType: 'TESTNET',
  entityKind: EntityKind.VAULT,
  isMultiSig: true,
  scheme: { m: 2, n: 3 },
  specs: { confirmedUTXOs: [coin], lastSynched: 1 },
};
let guard: ReturnType<typeof useSendRefresh>;
let tree: Renderer.ReactTestRenderer;
let fixtureProps;
function Probe() {
  guard = useSendRefresh(
    fixtureProps.sender,
    fixtureProps.selected,
    fixtureProps.priority,
    false,
    fixtureProps.mode,
    fixtureProps.review
  );
  return null;
}
function render() {
  act(() => {
    if (tree) tree.update(<Probe />);
    else tree = Renderer.create(<Probe />);
  });
}
function complete(success = true) {
  const { wallets, requestId, options } =
    mockDispatch.mock.calls[mockDispatch.mock.calls.length - 1][0].payload;
  expect(options).toEqual({
    hardRefresh: true,
    sendAttempt: guard.attempt,
    ...(fixtureProps.mode === 'broadcast' && { vaultBroadcast: true }),
  });
  const lease = acquireWalletRefresh('a', 'TESTNET', wallets, options, mockSession);
  lease.complete(success);
  mockState.wallet.refreshRequests[requestId] = success ? 'success' : 'failure';
  render();
}
beforeEach(() => {
  mockSession = 1;
  mockFocused = true;
  mockWallet = sender;
  fixtureProps = { sender };
  mockState = {
    storage: { appId: 'a' },
    settings: { bitcoinNetworkType: 'TESTNET' },
    wallet: { walletSyncing: {}, refreshRequests: {} },
    sendAndReceive: {
      sendPhaseOne: { outputs: { txPrerequisites: { low: { inputs: [coin] } } } },
      sendPhaseTwo: { serializedPSBTEnvelops: ['signed'] },
    },
  };
  mockDispatch.mockClear().mockImplementation(({ type, id }) => {
    if (type === 'start') mockState.wallet.refreshRequests[id] = 'pending';
    if (type === 'clear') delete mockState.wallet.refreshRequests[id];
  });
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  jest.restoreAllMocks();
});

test('pending, missing and bare success never authorize Send Max, failure permits retry', () => {
  render();
  expect(guard.check(true)).toBe(false);
  expect(mockToast).toHaveBeenCalledWith(expect.stringContaining('Send Max'));
  const first = guard;
  complete(false);
  expect(guard.ready).toBe(false);
  act(() => guard.retry());
  expect(first.check()).toBe(false);
  mockState.wallet.refreshRequests[guard.attempt] = 'success';
  render();
  expect(guard.ready).toBe(false);
  delete mockState.wallet.refreshRequests[guard.attempt];
  render();
  expect(guard.ready).toBe(false);
});

test('ordinary send and max require the refreshed pool, selected inputs survive unrelated changes', () => {
  render();
  complete();
  expect(guard.check()).toBe(true);
  expect(guard.check(true)).toBe(true);
  mockWallet = { ...sender, specs: { confirmedUTXOs: [coin, { ...coin, vout: 1 }] } };
  expect(guard.check(true)).toBe(false);
  fixtureProps.selected = [coin];
  render();
  complete();
  expect(guard.check()).toBe(true);
  mockWallet = { ...sender, specs: { confirmedUTXOs: [{ ...coin, value: 12 }] } };
  expect(guard.check()).toBe(false);
});

test('a queued or failed refresh and elapsed time revoke approval', () => {
  render();
  complete();
  const now = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(now + 61000);
  expect(guard.check(false, false)).toBe(false);
  act(() => guard.retry());
  complete();
  expect(guard.check()).toBe(true);
  const next = acquireWalletRefresh('a', 'TESTNET', [sender]);
  expect(guard.check(false, false)).toBe(false);
  next.complete(false);
  expect(guard.check(false, false)).toBe(false);
});

test('old callbacks cannot approve another wallet, session, network or draft', () => {
  fixtureProps.priority = TxPriority.LOW;
  render();
  complete();
  const old = guard;
  expect(old.check()).toBe(true);
  mockState.settings.bitcoinNetworkType = 'MAINNET';
  expect(old.check()).toBe(false);
  mockState.settings.bitcoinNetworkType = 'TESTNET';
  mockState.storage.appId = 'b';
  expect(old.check()).toBe(false);
  mockState.storage.appId = 'a';
  mockSession++;
  expect(old.check()).toBe(false);
  mockSession--;
  mockState.sendAndReceive.sendPhaseOne = {};
  expect(old.check(false, false)).toBe(false);
  fixtureProps.sender = { ...sender, id: 'other' };
  render();
  expect(old.check()).toBe(false);
});

test.each(['broadcast', 'entry', 'new', 'cached'])('%s refresh failure stays local to its owner', (mode) => {
  const { error } = require('src/context/Localization/language/en.json');
  fixtureProps.mode = mode;
  fixtureProps.priority = TxPriority.LOW;
  render();
  if (mode !== 'new') act(() => guard.retry());
  mockToast.mockClear();
  complete(false);
  expect(mockToast.mock.calls).toEqual([
    [mode === 'broadcast' ? error.vaultBroadcastSyncFailed : error.sendSyncRetry],
  ]);
  expect(guard.ready).toBe(false);
  act(() => guard.retry());
  mockSession++;
  complete(false);
  expect(mockToast).toHaveBeenCalledTimes(1);
});

test('cached signing works offline, broadcast refresh is explicit and never dispatches a send', () => {
  fixtureProps.mode = 'cached';
  fixtureProps.priority = TxPriority.LOW;
  render();
  expect(guard.check()).toBe(true);
  expect(mockDispatch).not.toHaveBeenCalled();
  fixtureProps.mode = 'broadcast';
  render();
  act(() => {
    expect(guard.check()).toBe(false);
  });
  const count = mockDispatch.mock.calls.length;
  complete();
  expect(mockDispatch).toHaveBeenCalledTimes(count);
  expect(guard.claimBroadcast()).toBe(true);
  act(() => {
    expect(guard.claimBroadcast()).toBe(false);
  });
  complete();
  mockWallet = { ...sender, specs: {} };
  expect(guard.check()).toBe(false);
  expect(mockState.sendAndReceive.sendPhaseTwo.serializedPSBTEnvelops).toEqual(['signed']);
  mockFocused = false;
  expect(guard.check()).toBe(false);
});

test('technical finalization errors have a neutral retry message', () => {
  expect(sendError('Can not finalize input #0', 'retry')).toBe('retry');
  expect(sendError('private node unavailable', 'retry')).toBe('private node unavailable');
});

test('only the current successful preparation advances once, even after a late callback', () => {
  render();
  const advance = jest.fn();
  const action: any = { type: 'SEND_PHASE_ONE', payload: { wallet: sender } };
  const prepare = () => guard.prepare(action, advance);
  prepare();
  expect(mockDispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: action.type }));
  complete();
  prepare();
  const first = mockDispatch.mock.calls[mockDispatch.mock.calls.length - 1][0];
  expect(first.isCurrent()).toBe(true);
  act(() => guard.retry());
  first.onPrepared(true);
  expect(advance).not.toHaveBeenCalled();
  complete();
  prepare();
  prepare();
  const requests = mockDispatch.mock.calls.filter(([a]) => a.type === action.type);
  expect(requests).toHaveLength(2);
  requests[1][0].onPrepared(true);
  requests[1][0].onPrepared(true);
  expect(advance).toHaveBeenCalledTimes(1);
});

test('same-size replacement cancels preparation, clearing selection never spends the whole vault', () => {
  const other = { ...coin, vout: 1, value: 12000 };
  mockWallet = { ...sender, specs: { confirmedUTXOs: [coin, other] } };
  fixtureProps.sender = mockWallet;
  fixtureProps.selected = [coin];
  render();
  complete();
  const advance = jest.fn();
  guard.prepare(
    {
      type: 'SEND_PHASE_ONE',
      payload: { wallet: mockWallet, selectedUTXOs: [coin], recipients: [] },
    },
    advance
  );
  const first = mockDispatch.mock.calls[mockDispatch.mock.calls.length - 1][0];
  fixtureProps.selected = [other];
  render();
  expect(first.isCurrent()).toBe(false);
  first.onPrepared(true);
  expect(advance).not.toHaveBeenCalled();
  complete();
  expect(guard.check(true)).toBe(true);
  fixtureProps.selected = [];
  render();
  complete();
  expect(guard.check(true)).toBe(false);
});

test('changing the recipient revokes approval even when the same address returns', () => {
  fixtureProps.priority = TxPriority.LOW;
  fixtureProps.review = { addresses: ['dest'], amounts: [4000] };
  mockState.sendAndReceive.sendPhaseOne.outputs.txPrerequisites.low.outputs = [
    { address: 'dest', value: 4000 },
    { value: 1000 },
  ];
  render();
  complete();
  const old = guard;
  expect(old.check()).toBe(true);
  fixtureProps.review.addresses = ['other'];
  render();
  expect(old.check(false, false)).toBe(false);
  complete();
  expect(guard.check()).toBe(false);
  fixtureProps.review.addresses = ['dest'];
  render();
  complete();
  expect(old.check(false, false)).toBe(false);
  expect(guard.check()).toBe(true);
  fixtureProps.review.amounts = [4001];
  render();
  expect(guard.check()).toBe(false);
});

test('amount change while a preparation is pending permits a new action without late navigation', () => {
  fixtureProps.review = { addresses: ['dest'], edit: '10' };
  render();
  complete();
  const action: any = { type: 'SEND_PHASE_ONE', payload: { wallet: sender } };
  const advance = jest.fn();
  guard.prepare(action, advance);
  const first = mockDispatch.mock.calls[mockDispatch.mock.calls.length - 1][0];
  fixtureProps.review.edit = '11';
  render();
  first.onPrepared(true);
  expect(advance).not.toHaveBeenCalled();
  expect(guard.submitting()).toBe(false);
  guard.prepare(action, advance);
  mockDispatch.mock.calls[mockDispatch.mock.calls.length - 1][0].onPrepared(true);
  expect(advance).toHaveBeenCalledTimes(1);
});

test('slow node ages from completion, another network and a replaced signed draft revoke the result', () => {
  fixtureProps.mode = 'broadcast';
  fixtureProps.priority = TxPriority.LOW;
  const now = jest.spyOn(Date, 'now').mockReturnValue(1000);
  render();
  act(() => guard.retry());
  now.mockReturnValue(121000);
  complete();
  expect(guard.check()).toBe(true);
  const old = guard;
  mockState.settings.bitcoinNetworkType = 'MAINNET';
  render();
  mockState.settings.bitcoinNetworkType = 'TESTNET';
  render();
  expect(old.check(false, false)).toBe(false);
  act(() => guard.retry());
  complete();
  mockState.sendAndReceive.sendPhaseTwo = { serializedPSBTEnvelops: ['different'] };
  render();
  expect(guard.check(false, false)).toBe(false);
});

test('a delayed signature can only update its own still-current envelope', () => {
  const state = mockState.sendAndReceive;
  state.sendPhaseTwo = {
    cachedTxid: 'draft-a',
    serializedPSBTEnvelops: [
      { xfp: 'one', serializedPSBT: 'unsigned' },
      { xfp: 'two', serializedPSBT: 'unsigned' },
    ],
  };
  let accept;
  function Signing() {
    accept = useSigningDraft(sender.id);
    return null;
  }
  act(() => {
    tree = Renderer.create(<Signing />);
  });
  const old = accept;
  const apply = (xfp, value) => {
    if (old(xfp))
      mockState.sendAndReceive = reducer(
        mockState.sendAndReceive,
        updatePSBTEnvelops({ xfp, signedSerializedPSBT: value })
      );
  };
  apply('two', 'returned-2');
  apply('one', 'returned-1');
  apply('two', 'duplicate');
  expect(
    mockState.sendAndReceive.sendPhaseTwo.serializedPSBTEnvelops.map((e) => e.serializedPSBT)
  ).toEqual(['returned-1', 'returned-2']);
  mockState.sendAndReceive = {
    ...state,
    sendPhaseTwo: { ...state.sendPhaseTwo, cachedTxid: 'draft-b' },
  };
  expect(old('one')).toBe(false);
  mockState.sendAndReceive = state;
  mockState.settings.bitcoinNetworkType = 'MAINNET';
  act(() => tree.update(<Signing />));
  expect(old('one')).toBe(false);
  mockState.settings.bitcoinNetworkType = 'TESTNET';
  act(() => tree.update(<Signing />));
  expect(old('one')).toBe(false);
  expect(accept('one')).toBe(true);
  mockSession++;
  expect(accept('one')).toBe(false);
});

test('amount screen recalculates Max from the replacement coin and dispatches only that input', () => {
  const fee = jest.fn(() => ({ fee: 200 }));
  jest.doMock('src/services/wallets/operations', () => ({ calculateSendMaxFee: fee }));
  jest.doMock('react-redux', () => ({ useDispatch: () => mockDispatch }));
  jest.doMock('@gluestack-ui/themed-native-base', () => ({
    Box: 'Box', useColorMode: () => ({ colorMode: 'light' }),
  }));
  jest.doMock('src/constants/responsive', () => ({ hp: Number, wp: Number }));
  jest.doMock('src/constants/Bitcoin', () => ({ SATOSHIS_IN_BTC: 100000000 }));
  jest.doMock('src/hooks/useBalance', () => () => ({}));
  jest.doMock('src/hooks/useExchangeRates', () => () => ({}));
  jest.doMock('src/store/hooks/state-selectors/useCurrencyCode', () => () => 'USD');
  for (const name of ['KeeperText', 'Buttons', 'ScreenWrapper', 'HexagonIcon',
    'AppNumPad/KeyPadView', 'KeeperModal', 'WalletHeader']) {
    jest.doMock('../../src/components/' + name, () => name);
  }
  for (const name of ['AmountDetailsInput', 'CustomPriorityModal', 'PriorityModal']) {
    jest.doMock('../../src/screens/Send/' + name, () => name);
  }
  jest.doMock('src/screens/Home/components/CurrencyInfo', () => 'CurrencyInfo');
  for (const icon of ['delete','deleteLight','collaborative_vault_white','assisted-vault-white-icon',
    'daily_wallet','vault_icon','toast_error','icon_arrow','icon_arrow_white','receipt','receipt-white']) {
    jest.doMock('../../src/assets/images/' + icon + '.svg', () => 'Icon');
  }
  const Amount = require('src/screens/Send/AddSendAmount').default;
  const other = { ...coin, vout: 7, value: 13000 };
  mockWallet = { ...sender, specs: { confirmedUTXOs: [coin, other] } };
  mockState.network = { averageTxFees: { TESTNET: { low: {feePerByte: 1} } } };
  Object.assign(mockState.settings, { currencyKind: 'BITCOIN', satsEnabled: true });
  const show = (input) => {
    const screen = <Amount route={{params: { sender: mockWallet, address: 'dest',
      selectedUTXOs: [input], internalRecipients: [], isSendMax: true }}} />;
    act(() => { if (tree) tree.update(screen); else tree = Renderer.create(screen); });
  };
  const resolve = (input) => {
    const calls = mockDispatch.mock.calls;
    const { wallets, requestId, options } = calls[calls.length - 1][0].payload;
    acquireWalletRefresh('a', 'TESTNET', wallets, options, mockSession).complete(true);
    mockState.wallet.refreshRequests[requestId] = 'success';
    show(input);
  };
  const button = () => tree.root.findByType('Buttons' as any).props;
  show(coin);
  expect(fee).not.toHaveBeenCalled();
  resolve(coin);
  const old = button().primaryCallback;
  expect(tree.root.findByType('AmountDetailsInput' as any).props.amount).toBe('5200');
  show(other);
  expect(button().primaryDisable).toBe(true);
  resolve(other);
  expect(tree.root.findByType('AmountDetailsInput' as any).props.amount).toBe('12800');
  act(() => { old(); button().primaryCallback(); button().primaryCallback(); });
  const sends = mockDispatch.mock.calls.filter(([a]) => a.type === 'SEND_PHASE_ONE');
  expect(sends).toHaveLength(1);
  expect(sends[0][0].payload.selectedUTXOs).toEqual([other]);
  expect(sends[0][0].payload.recipients[0].amount).toBe(12800);
});


describe('Use Coin lifetime', () => {
  const restricted = { ...coin, vout: 1, spendability: 'doNotSpend', dustReason: 'initial' } as const;
  const coins = [coin, restricted];
  let picker: ReturnType<typeof useCoinSelection>;
  const mounted: Renderer.ReactTestRenderer[] = [];
  function Picker() {
    picker = useCoinSelection(coins, coinOwner(sender, 'a', 'TESTNET', mockSession));
    return null;
  }
  function select(mixed = false) {
    act(() => { mounted.push(Renderer.create(<Picker />)); });
    act(() => picker.setEnableSelection(true));
    if (mixed) act(() => picker.toggle(outpoint(coin)));
    act(() => picker.toggle(outpoint(restricted)));
    act(() => picker.resolveWarning(true));
    mockWallet = { ...sender, specs: { confirmedUTXOs: coins } };
    fixtureProps = { sender: mockWallet, selected: picker.selectedUTXOs };
    act(() => { expect(picker.finishSelection()).toBe(true); });
    render();
  }
  function pushScreen() {
    mounted.push(tree);
    tree = undefined;
    render();
  }
  afterEach(() => act(() => { mounted.splice(0).forEach((screen) => screen.unmount()); }));

  test.each([false, true])('preparation, review and broadcast survive failed refresh (mixed %s)', (mixed) => {
    select(mixed);
    complete(false);
    expect(guard.check(false, false)).toBe(false);
    act(() => guard.retry());
    complete();
    expect(guard.check(true)).toBe(true);
    const advance = jest.fn();
    const payload = { wallet: mockWallet, selectedUTXOs: fixtureProps.selected, recipients: [] };
    guard.prepare({ type: 'SEND_PHASE_ONE', payload }, advance);
    const request = mockDispatch.mock.lastCall[0];
    expect(request.isCurrent()).toBe(true);
    const tx = { inputs: fixtureProps.selected.map((c) => ({ ...c })), outputs: [{ address: 'dest', value: 123 }] };
    const draft = mockState.sendAndReceive;
    draft.sendPhaseOne = { outputs: { txPrerequisites: { low: tx } } };
    request.onPrepared(true);
    expect(advance).toHaveBeenCalledTimes(1);
    expect(guard.check(false, false)).toBe(false);
    fixtureProps.priority = TxPriority.LOW;
    fixtureProps.review = { addresses: ['dest'], amounts: [123] };
    pushScreen();
    complete();
    expect(guard.check()).toBe(true);
    draft.sendPhaseTwo = { cachedTxid: 'fixture-draft' };
    render();
    expect(guard.bindSigningDraft()).toBe(true);
    fixtureProps.mode = 'broadcast';
    pushScreen();
    act(() => guard.retry());
    complete();
    expect(guard.claimBroadcast()).toBe(true);
    draft.sendPhaseTwo = { cachedTxid: 'other' };
    render();
    act(() => guard.retry());
    complete();
    expect(guard.check(false, false)).toBe(false);
  });

  test('leaving the flow expires consent even for the identical array and wallet', () => {
    select();
    complete();
    expect(guard.check()).toBe(true);
    act(() => tree.unmount());
    tree = undefined;
    render();
    complete();
    expect(guard.check(false, false)).toBe(false);
  });

  test('restored restricted draft stays available offline but cannot broadcast', () => {
    mockWallet = { ...sender, specs: { confirmedUTXOs: coins } };
    const draft = mockState.sendAndReceive;
    draft.sendPhaseOne.outputs.txPrerequisites.low.inputs = [restricted];
    fixtureProps = { sender: mockWallet, selected: [{ ...restricted }], mode: 'cached', priority: TxPriority.LOW };
    render();
    expect(guard.check()).toBe(true);
    expect(mockDispatch).not.toHaveBeenCalled();
    fixtureProps.mode = 'broadcast';
    pushScreen();
    act(() => guard.retry());
    complete();
    expect(guard.claimBroadcast()).toBe(false);
    expect(draft.sendPhaseTwo.serializedPSBTEnvelops).toEqual(['signed']);
  });

  test('policy change during preparation cannot be undone by restoring the same inputs', () => {
    select();
    complete();
    const advance = jest.fn();
    guard.prepare({ type: 'SEND_PHASE_ONE', payload: {
      wallet: mockWallet, selectedUTXOs: fixtureProps.selected, recipients: [],
    } }, advance);
    const request = mockDispatch.mock.lastCall[0];
    mockWallet = { ...sender, specs: { confirmedUTXOs: [{ ...restricted, dustReason: 'adjacent' }] } };
    expect(request.isCurrent()).toBe(false);
    mockWallet = fixtureProps.sender;
    request.onPrepared(true);
    expect(advance).not.toHaveBeenCalled();
  });
});
