import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { END, runSaga, stdChannel } from 'redux-saga';
import { ELECTRUM_CLIENT } from 'src/services/electrum/client';
import { EntityKind } from 'src/services/wallets/enums';
import { SEND_PHASE_THREE } from 'src/store/sagaActions/send_and_receive';
import { sendPhaseThreeWatcher } from 'src/store/sagas/send_and_receive';
import { useBroadcast } from 'src/screens/SignTransaction/useBroadcast';

const mockTransfer = jest.fn();
const mockConnect = jest.fn();
const mockLabels = jest.fn();
let mockFocused: boolean;
let mockState;
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => mockFocused }));
jest.mock('src/store/store', () => ({ store: { getState: () => mockState } }));
jest.mock('src/services/electrum/client', () => ({
  __esModule: true,
  default: { resetCurrentPeerIndex: jest.fn() },
  ELECTRUM_CLIENT: { isClientConnected: true },
}));
jest.mock('src/services/wallets/operations', () => ({
  transferST3: (...args) => {
    const beforeBroadcast = args[7];
    beforeBroadcast();
    return mockTransfer(...args);
  },
}));
jest.mock('src/store/sagas/network', () => ({
  connectToNodeWorker: (request) => mockConnect(request),
}));
jest.mock('src/store/sagas/utxos', () => ({ transactionLabelsWorker: () => mockLabels() }));
jest.mock('src/storage/realm/dbManager', () => ({}));
jest.mock('src/utils/utilities', () => ({}));
jest.mock('src/store/reducers/network', () => ({}));
jest.mock('src/store/reducers/login', () => ({}));
jest.mock('src/store/reducers/bhr', () => ({}));
jest.mock('bitcoinjs-lib', () => ({}));
jest.mock('axios', () => ({}));

const abort = jest.fn();
const dispatch = jest.fn();
let tree: ReactTestRenderer;
let screen: ReturnType<typeof useBroadcast>;
let refresh;
let sequence = 0;
function draft() {
  sequence += 1;
  return {
    sendPhaseOne: { outputs: {} },
    customPrioritySendPhaseOne: { outputs: {} },
    sendPhaseTwo: { cachedTxid: `fixture-${sequence}`, serializedPSBTEnvelops: [] },
    sendPhaseThree: {},
  };
}

function Probe() {
  screen = useBroadcast(refresh, 'vault', mockState.sendAndReceive.sendPhaseTwo.cachedTxid, abort);
  return null;
}

function focus(value: boolean) {
  mockFocused = value;
  refresh = { ...refresh, revision: {} };
  act(() => tree.update(<Probe />));
}

function start() {
  let task: ReturnType<typeof runSaga>;
  act(() => {
    const submission = screen.claim();
    if (!submission) throw new Error('Expected a new submission');
    const channel = stdChannel();
    task = runSaga({ getState: () => mockState, dispatch, channel }, sendPhaseThreeWatcher);
    channel.put({
      type: SEND_PHASE_THREE,
      ...submission,
      payload: { wallet: { id: 'vault', entityKind: EntityKind.VAULT } },
    });
    channel.put(END);
  });
  return task;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockFocused = true;
  mockState = {
    storage: { appId: 'app' },
    settings: { bitcoinNetworkType: 'TESTNET' },
    sendAndReceive: draft(),
  };
  refresh = {
    sameOwner: () => true,
    ownsAttempt: () => mockFocused,
    check: jest.fn(() => mockFocused),
    claimBroadcast: jest.fn(() => mockFocused),
  };
  ELECTRUM_CLIENT.isClientConnected = true;
  act(() => {
    tree = create(<Probe />);
  });
});
afterEach(() => act(() => tree.unmount()));

test('blur before submission releases only the old connection, even after a retry', async () => {
  ELECTRUM_CLIENT.isClientConnected = false;
  let connect: () => void;
  mockConnect.mockReturnValue(
    new Promise<void>((resolve) => {
      connect = resolve;
    })
  );
  const old = start();
  expect(screen.busy).toBe(true);
  focus(false);
  expect(screen.busy).toBe(false);
  focus(true);
  ELECTRUM_CLIENT.isClientConnected = true;
  mockTransfer.mockReturnValue(new Promise(() => {}));
  const retry = start();
  await act(async () => {
    connect();
    await old.toPromise();
  });
  expect(mockTransfer).toHaveBeenCalledTimes(1);
  expect(screen.busy).toBe(true);
  expect(screen.claim()).toBeNull();
  act(() => retry.cancel());
  expect(screen.busy).toBe(false);
  expect(screen.unknown).toBe(true);
  expect(screen.claim()).toBeNull();
});

test('an abandoned claim cannot mark a newer attempt as submitted', () => {
  let old: ReturnType<typeof screen.claim>;
  act(() => {
    old = screen.claim();
  });
  focus(false);
  focus(true);
  let retry: ReturnType<typeof screen.claim>;
  act(() => {
    retry = screen.claim();
  });
  expect(() => old.onSubmitting()).toThrow('SEND_REFRESH_REQUIRED');
  act(() => old.onSettled());
  expect(abort).not.toHaveBeenCalled();
  expect(retry.canSubmit()).toBe(true);
  act(() => retry.onSettled());
  expect(screen.locked()).toBe(false);
});

test('a failed last check and a cancelled connection allow a fresh claim', () => {
  refresh.check.mockReturnValueOnce(false);
  start();
  expect(abort).toHaveBeenCalledTimes(1);
  expect(screen.locked()).toBe(false);
  ELECTRUM_CLIENT.isClientConnected = false;
  mockConnect.mockReturnValue(new Promise(() => {}));
  const task = start();
  act(() => task.cancel());
  expect(screen.locked()).toBe(false);
  expect(mockTransfer).not.toHaveBeenCalled();
});

test('only the submitted draft can complete while blurred, once, without a retry', async () => {
  let finish: (value: { txid: string }) => void;
  mockTransfer.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const task = start();
  expect(screen.claim()).toBeNull();
  focus(false);
  expect(screen.busy).toBe(true);
  mockState.sendAndReceive.sendPhaseThree = { txid: 'foreign' };
  focus(true);
  expect(screen.txid).toBeUndefined();
  expect(screen.claim()).toBeNull();
  focus(false);
  await act(async () => {
    finish({ txid: 'ours' });
    await task.toPromise();
  });
  expect(screen.busy).toBe(false);
  focus(true);
  expect(abort).not.toHaveBeenCalled();
  expect(screen.txid).toBe('ours');
  expect(screen.claim()).toBeNull();
  expect(mockTransfer).toHaveBeenCalledTimes(1);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch.mock.calls[0][0].payload).toEqual({ successful: true, txid: 'ours' });
});

test('replacement draft does not consume a late completion or its labels', async () => {
  let finish;
  mockTransfer.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const task = start();
  mockState.sendAndReceive = draft();
  focus(true);
  await act(async () => {
    finish({ txid: 'old', finalOutputs: [] });
    await task.toPromise();
  });
  expect(dispatch).not.toHaveBeenCalled();
  expect(mockLabels).not.toHaveBeenCalled();
  expect(screen.txid).toBeUndefined();
  expect(screen.busy).toBe(false);
});

test('unconfirmed transfer outcome stays locked across remount', async () => {
  mockTransfer.mockRejectedValue(new Error('response lost'));
  const task = start();
  await act(async () => {
    await task.toPromise();
  });
  expect(screen.busy).toBe(false);
  act(() => tree.unmount());
  act(() => {
    tree = create(<Probe />);
  });
  expect(screen.unknown).toBe(true);
  expect(screen.claim()).toBeNull();
  expect(mockTransfer).toHaveBeenCalledTimes(1);
});

test('an unguarded vault reconnect still reports failures to Home', async () => {
  ELECTRUM_CLIENT.isClientConnected = false;
  const channel = stdChannel();
  const task = runSaga({ getState: () => mockState, dispatch, channel }, sendPhaseThreeWatcher);
  channel.put({ type: SEND_PHASE_THREE, payload: { wallet: { entityKind: EntityKind.VAULT } } });
  channel.put(END);
  await task.toPromise();
  expect(mockConnect.mock.calls[0][0].vaultBroadcast).toBeFalsy();
  expect(mockTransfer).not.toHaveBeenCalled();
});

test('returning offline from reconnect aborts before transfer and permits retry', () => {
  ELECTRUM_CLIENT.isClientConnected = false;
  start();
  expect(screen.unknown).toBe(false);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(mockConnect).toHaveBeenCalledWith(expect.objectContaining({ vaultBroadcast: true }));
  expect(mockTransfer).not.toHaveBeenCalled();
  expect(screen.busy).toBe(false);
  expect(screen.locked()).toBe(false);
  expect(abort).toHaveBeenCalledTimes(1);
  ELECTRUM_CLIENT.isClientConnected = true;
  mockTransfer.mockReturnValue({ txid: 'retry' });
  start();
  expect(screen.txid).toBe('retry');
});

test('a confirmed transfer completes before labels and survives cancellation of label work', () => {
  mockTransfer.mockReturnValue({ txid: 'sent', finalOutputs: [] });
  mockLabels.mockReturnValue(new Promise(() => {}));
  const task = start();
  expect(mockLabels).toHaveBeenCalledTimes(1);
  expect(screen.busy).toBe(false);
  expect(screen.txid).toBe('sent');
  act(() => task.cancel());
  focus(false);
  focus(true);
  expect(screen.txid).toBe('sent');
  expect(screen.claim()).toBeNull();
  expect(dispatch).toHaveBeenCalledTimes(1);
});
