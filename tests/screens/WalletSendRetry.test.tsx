import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { END, runSaga, stdChannel } from 'redux-saga';
import SendConfirmation from 'src/screens/Send/SendConfirmation';
import { EntityKind } from 'src/services/wallets/enums';
import ElectrumClient, { ELECTRUM_CLIENT } from 'src/services/electrum/client';
import WalletOperations from 'src/services/wallets/operations';
import reducer from 'src/store/reducers/send_and_receive';
import { SEND_PHASE_TWO } from 'src/store/sagaActions/send_and_receive';
import { sendPhaseTwoWatcher } from 'src/store/sagas/send_and_receive';
import { acquireWalletRefresh } from 'src/store/sagas/walletRefreshCoordinator';
import en from 'src/context/Localization/language/en.json';

let mockState, mockFocused, mockRequest;
const mockToast = jest.fn();
const mockHeight = jest.fn();
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => mockFocused,
  useNavigation: () => ({
    isFocused: () => mockFocused,
    addListener: () => jest.fn(),
    goBack: jest.fn(),
  }),
}));
jest.mock('react-redux', () => ({ useDispatch: () => mockDispatch }));
jest.mock('src/store/hooks', () => ({ useAppSelector: (select) => select(mockState) }));
jest.mock('src/store/store', () => ({
  store: { getState: () => mockState, dispatch: (a) => mockDispatch(a) },
}));
jest.mock('src/services/backup/transport', () => ({
  currentBackupAccountSession: () => 1,
  captureBackupWriteIntent: jest.fn(),
}));
jest.mock('src/storage/realm/dbManager', () => ({
  getObjectByIndex: () => ({ id: 'app' }),
  getObjectById: () => mockWallet,
}));
jest.mock('src/services/electrum/client', () => ({
  __esModule: true,
  default: { checkConnection: jest.fn(), resetCurrentPeerIndex: jest.fn() },
  ELECTRUM_CLIENT: { isClientConnected: true },
}));
jest.mock('src/services/wallets/operations/utils', () => ({
  fetchCurrentBlockHeight: () => mockHeight(),
}));
jest.mock('src/store/sagas/network', () => ({
  connectToNodeWorker: async () => {
    throw new Error('connect failed');
  },
}));
jest.mock('src/store/sagas/utxos', () => ({}));
jest.mock('src/store/reducers/login', () => ({ credsAuthenticated: () => ({ type: 'auth' }) }));
jest.mock('src/store/reducers/vaults', () => ({ resetVaultMigration: () => ({ type: 'reset' }) }));
jest.mock('src/store/reducers/wallets', () => ({
  startRefreshRequest: (id) => ({ type: 'start', id }),
  clearRefreshRequest: () => ({ type: 'clear' }),
}));
jest.mock('src/services/sentry', () => ({ SentryErrorBoundary: (screen) => screen }));
jest.mock('src/context/Localization/LocContext', () => ({
  LocalizationContext: require('react').createContext({
    translations: require('src/context/Localization/language/en.json'),
  }),
}));
jest.mock('src/hooks/useToastMessage', () => () => ({ showToast: mockToast }));
jest.mock('src/hooks/useWallets', () => () => ({ wallets: [] }));
jest.mock('src/hooks/useVault', () => () => ({}));
jest.mock('src/hooks/useExchangeRates', () => () => ({}));
jest.mock('src/hooks/useBalance', () => () => ({}));
jest.mock('src/components/Buttons', () => 'Buttons');
jest.mock('src/components/KeeperModal', () => 'KeeperModal');
jest.mock('src/components/ScreenWrapper', () => 'ScreenWrapper');
jest.mock('src/components/WalletHeader', () => 'WalletHeader');
jest.mock('src/components/KeeperText', () => 'KeeperText');
jest.mock('src/components/Modal/PasscodeVerify', () => 'PasscodeVerify');
jest.mock('src/components/Switch/CurrencyTypeSwitch', () => 'CurrencyTypeSwitch');
jest.mock('src/components/HealthCheck/CVVInputsView', () => 'CVVInputsView');
jest.mock('src/components/AppNumPad/KeyPadView', () => 'KeyPadView');
jest.mock('src/screens/FeeInsights/FeeInsightsContent', () => 'FeeInsightsContent');
jest.mock('src/screens/FeeInsights/FeeRateStatementCard', () => 'FeeRateStatementCard');
jest.mock('src/screens/Send/ReceiptWrapper', () => () => null);
jest.mock('src/screens/Send/TransactionPriorityDetails', () => 'TransactionPriorityDetails');
jest.mock('src/screens/Send/HighFeeAlert', () => 'HighFeeAlert');
jest.mock('src/screens/Send/AmountDetails', () => 'AmountDetails');
jest.mock('src/screens/Send/SendSuccessfulContent', () => 'SendSuccessfulContent');
jest.mock('src/screens/Send/PriorityModal', () => 'PriorityModal');
jest.mock('src/screens/Send/CustomPriorityModal', () => 'CustomPriorityModal');
jest.mock('src/screens/Send/SendingCard', () => 'SendingCard');
jest.mock('src/services/backend/SigningServer', () => 'SigningServer');
jest.mock('src/services/backend/Relay', () => 'Relay');
jest.mock('src/store/reducers/storage', () => 'storage');
jest.mock('src/store/reducers/network', () => 'network');
jest.mock('src/store/reducers/bhr', () => 'bhr');
jest.mock('src/utils/utilities', () => 'utilities');
jest.mock('react-native-share', () => ({}));
jest.mock('@react-native-clipboard/clipboard', () => ({}));

const coin = { txId: 'fixture', vout: 0, address: 'a', height: 1, value: 5100 };
const mockWallet = {
  id: 'w',
  entityKind: EntityKind.WALLET,
  networkType: 'TESTNET',
  specs: { confirmedUTXOs: [coin] },
};
const route = {
  params: { sender: mockWallet, addresses: ['recipient'], amounts: [5000], internalRecipients: [] },
};
function preparation() {
  return {
    outputs: {
      txRecipients: { low: [{ amount: 5000 }] },
      txPrerequisites: {
        low: { inputs: [coin], outputs: [{ address: 'recipient', value: 5000 }] },
      },
    },
  };
}
let tree: ReactTestRenderer;
let task: ReturnType<typeof runSaga>;
let broadcast: jest.SpyInstance;
function mockDispatch(action) {
  if (action.type === 'start') mockState.wallet.refreshRequests[action.id] = 'pending';
  if (action.payload?.options?.sendAttempt) mockRequest = action.payload;
  mockState.sendAndReceive = reducer(mockState.sendAndReceive, action);
  if (action.type === SEND_PHASE_TWO) {
    const channel = stdChannel();
    task = runSaga(
      { channel, getState: () => mockState, dispatch: mockDispatch },
      sendPhaseTwoWatcher
    );
    channel.put(action);
    channel.put(END);
  }
  return action;
}
function render() {
  const view = <SendConfirmation route={route} />;
  act(() => {
    if (tree) tree.update(view);
    else tree = create(view);
  });
}
function sync() {
  const { wallets, options, requestId } = mockRequest;
  acquireWalletRefresh('app', 'TESTNET', wallets, options, 1).complete(true);
  mockState.wallet.refreshRequests[requestId] = 'success';
  render();
}
function approve() {
  act(() => tree.root.findByType('Buttons' as any).props.primaryCallback());
  const modal = tree.root
    .findAllByType('KeeperModal' as any)
    .find((m) => m.props.title === en.wallet.confirmPassTitle);
  if (!modal.props.visible) return;
  act(() => modal.props.Content().props.onSuccess());
}
async function settle() {
  await act(async () => {
    await Promise.resolve();
    await task?.toPromise();
  });
  render();
}
beforeEach(() => {
  ELECTRUM_CLIENT.isClientConnected = true;
  mockFocused = true;
  task = undefined;
  mockHeight.mockResolvedValue({ currentBlockHeight: 10 });
  mockState = {
    storage: { appId: 'app' },
    settings: { bitcoinNetworkType: 'TESTNET' },
    concierge: {},
    cachedTxn: { snapshots: {} },
    wallet: { refreshRequests: {}, walletSyncing: {} },
    network: {},
    sendAndReceive: {
      ...reducer(undefined, { type: 'init' }),
      sendPhaseOne: preparation(),
      transactionFeeInfo: { low: { amount: 100 } },
    },
  };
  jest.spyOn(WalletOperations, 'createTransaction').mockResolvedValue({ inputs: [coin] } as any);
  jest.spyOn(WalletOperations, 'signHotWalletTransaction').mockReturnValue({
    signedPSBT: {
      finalizeAllInputs: () => ({ extractTransaction: () => ({ toHex: () => 'fixture' }) }),
    },
  } as any);
  broadcast = jest
    .spyOn(WalletOperations, 'broadcastTransaction')
    .mockRejectedValue(new Error('response lost'));
  render();
  sync();
});
afterEach(() => {
  act(() => tree.unmount());
  tree = undefined;
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

test('a lost reply cannot submit the same review twice', async () => {
  approve();
  await settle();
  expect(broadcast).toHaveBeenCalledTimes(1);
  approve();
  await settle();
  expect(broadcast).toHaveBeenCalledTimes(1);
});

function reopen(newPreparation = false) {
  act(() => tree.unmount());
  tree = undefined;
  if (newPreparation)
    mockState.sendAndReceive = {
      ...mockState.sendAndReceive,
      sendPhaseOne: preparation(),
    };
  render();
}

test('remount and sync alone cannot reuse the old review, a new one needs fresh sync and approval', async () => {
  approve();
  await settle();
  expect(mockToast).toHaveBeenCalledWith(en.error.walletSendUncertain);
  reopen();
  sync();
  approve();
  await settle();
  expect(broadcast).toHaveBeenCalledTimes(1);
  reopen(true);
  approve();
  await settle();
  sync();
  expect(broadcast).toHaveBeenCalledTimes(1);
  broadcast.mockResolvedValueOnce('new-payment');
  approve();
  await settle();
  expect(broadcast).toHaveBeenCalledTimes(2);
  expect(mockState.sendAndReceive.sendPhaseTwo.txid).toBe('new-payment');
});

test('local failures before node submission are retryable', async () => {
  mockHeight.mockRejectedValueOnce(new Error('height'));
  jest.mocked(WalletOperations.createTransaction).mockRejectedValueOnce(new Error('local'));
  jest.mocked(ElectrumClient.checkConnection).mockImplementationOnce(() => {
    throw new Error('disconnected');
  });
  const expectLocalFailure = async () => {
    approve();
    await settle();
    expect(broadcast).not.toHaveBeenCalled();
  };
  await expectLocalFailure();
  await expectLocalFailure();
  await expectLocalFailure();
  broadcast.mockResolvedValueOnce('sent');
  approve();
  await settle();
  expect(mockHeight).toHaveBeenCalledTimes(4);
  expect(mockState.sendAndReceive.sendPhaseTwo.txid).toBe('sent');
});

test('cancel before construction finishes prevents broadcast', async () => {
  approve();
  act(() => tree.root.findByType('Buttons' as any).props.secondaryCallback());
  await settle();
  expect(broadcast).not.toHaveBeenCalled();
});

test.each([true, false])(
  'late reply after blur stays with the original review (accepted=%s)',
  async (accepted) => {
    let finish: () => void;
    broadcast.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        finish = () => (accepted ? resolve('sent') : reject(new Error('lost')));
      })
    );
    approve();
    await act(async () => {
      await Promise.resolve();
    });
    expect(broadcast).toHaveBeenCalledTimes(1);
    mockFocused = false;
    render();
    finish();
    await settle();
    mockFocused = true;
    render();
    sync();
    approve();
    await settle();
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(mockState.sendAndReceive.sendPhaseTwo.txid).toBe(accepted ? 'sent' : null);
    const success = tree.root
      .findAllByType('KeeperModal' as any)
      .find((m) => m.props.title === en.wallet.SendSuccess);
    expect(success.props.visible).toBe(accepted);
  }
);

test('a replacement review during an in-flight payment cannot reuse an early refresh or receive its result', async () => {
  let finish: () => void;
  broadcast.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve('old');
    })
  );
  approve();
  await act(async () => {
    await Promise.resolve();
  });
  reopen(true);
  sync();
  approve();
  finish();
  await settle();
  approve();
  await settle();
  expect(broadcast).toHaveBeenCalledTimes(1);
  expect(mockState.sendAndReceive.sendPhaseTwo.txid).toBeFalsy();
});

test('failed connection and focus loss before handoff both allow a deliberate retry', async () => {
  ELECTRUM_CLIENT.isClientConnected = false;
  approve();
  await settle();
  expect(mockState.sendAndReceive.sendPhaseTwo.hasFailed).toBe(true);
  ELECTRUM_CLIENT.isClientConnected = true;
  let finish: () => void;
  jest.mocked(WalletOperations.createTransaction).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ inputs: [coin] } as any);
    })
  );
  approve();
  await act(async () => {
    await Promise.resolve();
  });
  expect(WalletOperations.createTransaction).toHaveBeenCalledTimes(1);
  mockFocused = false;
  render();
  mockFocused = true;
  render();
  sync();
  finish();
  await settle();
  expect(broadcast).not.toHaveBeenCalled();
  approve();
  await settle();
  expect(broadcast).toHaveBeenCalledTimes(1);
});

test('unbound cached drafts stay saved and direct the user to prepare a fresh payment', () => {
  act(() => tree.unmount());
  tree = undefined;
  const draft = mockState.sendAndReceive;
  draft.sendPhaseTwo = {
    cachedTxid: 'older',
    cachedTxPriority: 'low',
    serializedPSBTEnvelops: [{ serializedPSBT: 'legacy' }],
  };
  const snapshot = { state: draft, routeParams: route.params };
  mockState.cachedTxn.snapshots.older = snapshot;
  render();
  approve();
  expect(mockToast).toHaveBeenCalledWith(en.error.sendReviewRequired, expect.anything());
  expect(mockState.cachedTxn.snapshots.older).toBe(snapshot);
  expect(mockState.sendAndReceive.sendPhaseTwo).toBe(draft.sendPhaseTwo);
  expect(mockHeight).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();
});
