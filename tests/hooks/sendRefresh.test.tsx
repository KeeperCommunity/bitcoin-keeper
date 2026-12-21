import React from 'react';
import Renderer, { act } from 'react-test-renderer';
import { useSendRefresh } from 'src/screens/Send/useSendRefresh';
import { sendError } from 'src/screens/Send/sendReview';
import { TxPriority, EntityKind } from 'src/services/wallets/enums';
import { acquireWalletRefresh } from 'src/store/sagas/walletRefreshCoordinator';

const mockToast = jest.fn();
const mockDispatch = jest.fn();
let mockState, mockSession, mockWallet, mockFocused;
jest.mock('src/hooks/useToastMessage', () => () => ({ showToast: mockToast }));
jest.mock('src/context/Localization/LocContext', () => ({
  LocalizationContext: require('react').createContext({
    translations: { error: require('src/context/Localization/language/en.json').error },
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
let props;
function Probe() {
  guard = useSendRefresh(props.sender, props.selected, props.priority, false, props.mode);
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
  expect(options).toEqual({ hardRefresh: true, sendAttempt: guard.attempt });
  const lease = acquireWalletRefresh('a', 'TESTNET', wallets, options, mockSession);
  lease.complete(success);
  mockState.wallet.refreshRequests[requestId] = success ? 'success' : 'failure';
  render();
}
beforeEach(() => {
  mockSession = 1;
  mockFocused = true;
  mockWallet = sender;
  props = { sender };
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
  props.selected = [coin];
  render();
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
  props.priority = TxPriority.LOW;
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
  props.sender = { ...sender, id: 'other' };
  render();
  expect(old.check()).toBe(false);
});

test('cached signing works offline, broadcast refresh is explicit and never dispatches a send', () => {
  props.mode = 'cached';
  props.priority = TxPriority.LOW;
  render();
  expect(guard.check()).toBe(true);
  expect(mockDispatch).not.toHaveBeenCalled();
  props.mode = 'broadcast';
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
