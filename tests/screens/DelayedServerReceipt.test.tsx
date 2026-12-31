import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { Psbt } from 'bitcoinjs-lib';
import SignTransactionScreen from 'src/screens/SignTransaction/SignTransactionScreen';
import { SignerType } from 'src/services/wallets/enums';
import { hash256 } from 'src/utils/service-utilities/encryption';
import storage, {
  deleteDelayedTransaction,
  updateDelayedTransaction,
} from 'src/store/reducers/storage';
import send, { updatePSBTEnvelops } from 'src/store/reducers/send_and_receive';

const mockServer = jest.fn();
const mockToast = jest.fn();
const mockBroadcast = jest.fn();
const mockActions = jest.fn();
let mockState, mockVault, mockSession, mockOwner, mockLocked;
function mockDispatch(action) {
  mockActions(action);
  mockState = {
    ...mockState,
    storage: storage(mockState.storage, action),
    sendAndReceive: send(mockState.sendAndReceive, action),
  };
}
jest.mock('src/store/store', () => ({
  store: { getState: () => mockState, dispatch: (action) => mockDispatch(action) },
}));
jest.mock('src/store/hooks', () => ({ useAppSelector: (select) => select(mockState) }));
jest.mock('react-redux', () => ({ useDispatch: () => mockDispatch }));
jest.mock('src/services/backend/SigningServer', () => ({
  signPSBT: (...args) => mockServer(...args),
}));
jest.mock('src/services/backup/transport', () => ({
  currentBackupAccountSession: () => mockSession,
}));
jest.mock('src/storage/realm/dbManager', () => ({
  getObjectByIndex: () => ({ id: mockOwner }),
  getObjectById: (_, id) => (mockVault?.id === id ? mockVault : undefined),
}));
jest.mock('src/utils/service-utilities/encryption', () => ({
  hash256: (data) => require('crypto').createHash('sha256').update(data).digest('hex'),
}));
jest.mock('src/utils/service-utilities/utils', () => ({
  generateOutputDescriptors: () => 'fixture',
}));
jest.mock('src/utils/utilities', () => ({ getKeyUID: (key) => key.xfp }));
jest.mock('src/hooks/useVault', () => () => ({ activeVault: mockVault }));
jest.mock('src/hooks/useSignerMap', () => () => ({
  signerMap: { device: { type: require('src/services/wallets/enums').SignerType.POLICY_SERVER } },
}));
jest.mock('src/hooks/useToastMessage', () => () => ({ showToast: mockToast }));
jest.mock('src/screens/SignTransaction/useBroadcast', () => ({
  useBroadcast: (...args) => mockBroadcast(...args),
}));
jest.mock('src/screens/Send/useSendRefresh', () => ({ useSendRefresh: () => ({}) }));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({}),
  useRoute: () => ({ params: { vaultId: 'original', sender: mockVault, tnxDetails: {} } }),
}));
jest.mock('src/context/Localization/LocContext', () => ({
  LocalizationContext: require('react').createContext({
    translations: require('src/context/Localization/language/en.json'),
  }),
}));
jest.mock('src/services/sentry', () => ({
  SentryErrorBoundary: (screen) => screen,
  captureError: jest.fn(),
}));
jest.mock('src/store/sagaActions/bhr', () => ({
  healthCheckStatusUpdate: () => ({ type: 'health' }),
}));
jest.mock('src/store/sagaActions/vaults', () => ({}));
jest.mock('src/store/sagaActions/wallets', () => ({}));
jest.mock('src/store/sagaActions/send_and_receive', () => ({}));
jest.mock('src/store/reducers/bhr', () => ({}));
jest.mock('src/services/backend/Relay', () => ({}));
jest.mock('src/utils/service-utilities/config', () => ({}));
jest.mock('src/constants/Bitcoin', () => ({}));
jest.mock('src/services/wallets/operations', () => ({}));
jest.mock('src/services/wallets/factories/VaultFactory', () => ({}));
jest.mock('src/services/wallets/factories/WalletFactory', () => ({}));
jest.mock('src/hardware', () => ({}));
jest.mock('src/hardware/keystone', () => ({}));
jest.mock('src/hardware/portal', () => ({ isReading: () => false }));
jest.mock('src/hardware/tapsigner', () => ({}));
jest.mock('src/hardware/satochip', () => ({}));
jest.mock('src/hardware/coldcard', () => ({}));
jest.mock('src/hooks/useNfcModal', () => () => ({}));
jest.mock('src/hooks/useSatochipModal', () => () => ({}));
jest.mock('src/hooks/useTapsignerModal', () => () => ({}));
jest.mock('cktap-protocol-react-native', () => ({ CKTapCard: jest.fn() }));
jest.mock('satochip-react-native', () => ({ SatochipCard: jest.fn() }));
jest.mock('react-native-share', () => ({}));
jest.mock('src/screens/SigningDevices/SetupPortal', () => ({}));
jest.mock('src/screens/SignTransaction/SignerModals', () => 'SignerModals');
jest.mock('src/screens/SignTransaction/SignerList', () => 'SignerList');
jest.mock('src/screens/Send/SendSuccessfulContent', () => 'Success');
jest.mock('src/components/ScreenWrapper', () => 'Wrapper');
jest.mock('src/components/Buttons', () => 'Buttons');
jest.mock('src/components/WalletHeader', () => 'Header');
jest.mock('src/components/NfcPromptAndroid', () => 'Prompt');
jest.mock('src/components/KeeperModal', () => 'Modal');
jest.mock('src/components/Modal/PasscodeVerify', () => 'Verify');
jest.mock('src/components/AppActivityIndicator/ActivityIndicatorView', () => 'Activity');

const xfp = 'device';
const psbt = new Psbt()
  .addInput({ hash: Buffer.alloc(32, 1), index: 0 })
  .addOutput({ script: Buffer.from([81]), value: 8800 });
const serializedPSBT = psbt.toBase64();
const txid = hash256(serializedPSBT);
const receipt = {
  txid,
  serializedPSBT,
  signerId: xfp,
  timestamp: 100,
  delayUntil: 200,
  verificationToken: 'fixture',
  outgoing: 8800,
  FCM: '',
};
let finish: (result: any) => void;
let tree: ReactTestRenderer;
const records = () => mockState.storage.delayedTransactions;
const start = () =>
  tree.root.findByType('SignerModals' as any).props.signTransaction({
    xfp,
    signingServerOTP: '000001',
  });
const reply = (data = receipt) => finish({ delayed: true, delayedTransaction: data });

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = 1;
  mockLocked = false;
  mockBroadcast.mockReturnValue({ sameDraft: () => false, locked: () => mockLocked });
  mockOwner = 'owner';
  const network = 'TESTNET';
  mockVault = {
    id: 'original',
    networkType: network,
    scheme: { m: 1 },
    signers: [{ xfp, masterFingerprint: 'server' }],
  };
  const envelope = {
    xfp,
    mfp: 'server',
    serializedPSBT,
    signerType: SignerType.POLICY_SERVER,
    signingPayload: [{}],
    isSigned: false,
    review: {
      vaultId: mockVault.id,
      network,
      cachedTxid: txid,
      unsignedHex: psbt.data.globalMap.unsignedTx.toBuffer().toString('hex'),
    },
  };
  mockState = {
    storage: { appId: mockOwner, delayedTransactions: {} },
    settings: { bitcoinNetworkType: network },
    notifications: {},
    concierge: {},
    bhr: {},
    cachedTxn: { snapshots: {} },
    sendAndReceive: {
      sendPhaseOne: {},
      sendPhaseTwo: { cachedTxid: txid, serializedPSBTEnvelops: [envelope] },
    },
  };
  mockServer.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  act(() => {
    tree = create(<SignTransactionScreen />);
  });
});
afterEach(() => act(() => tree.unmount()));

test('only an unresolved handoff warns about duplicate payments on the active draft', () => {
  const { error } = require('src/context/Localization/language/en.json');
  const abort = mockBroadcast.mock.calls[0][3];
  abort();
  expect(mockToast.mock.calls[0][0]).toBe(error.vaultBroadcastStopped);

  function renderOutcome(focused: boolean, current: boolean) {
    mockBroadcast.mockReturnValue({
      focused,
      unknown: true,
      sameDraft: () => current,
      locked: () => true,
    });
    act(() => tree.update(<SignTransactionScreen />));
  }
  renderOutcome(true, false);
  renderOutcome(false, true);
  expect(mockToast).toHaveBeenCalledTimes(1);
  renderOutcome(true, true);
  expect(mockToast.mock.calls.map(([message]) => message)).toEqual([
    error.vaultBroadcastStopped,
    error.vaultBroadcastUnknown,
  ]);
});

test('active request saves exactly once and remains cancellable under the original id', async () => {
  const pending = start();
  reply();
  await pending;
  expect(mockActions).toHaveBeenCalledTimes(1);
  expect(mockActions).toHaveBeenCalledWith(updateDelayedTransaction(receipt));
  expect(mockToast).toHaveBeenCalledTimes(1);
  mockDispatch(deleteDelayedTransaction(txid));
  expect(records()).toEqual({});
});

test.each(['unmount', 'replacement', 'locked'])(
  'keeps the original delayed receipt after %s',
  async (event) => {
    const pending = start();
    expect(mockServer).toHaveBeenCalledTimes(1);
    if (event === 'unmount') act(() => tree.unmount());
    if (event === 'replacement')
      mockState.sendAndReceive = { sendPhaseOne: {}, sendPhaseTwo: { cachedTxid: 'other' } };
    if (event === 'locked') mockLocked = true;
    const latest = mockState.sendAndReceive;
    reply();
    await pending;
    expect(records()[txid]).toEqual(receipt);
    expect(mockState.sendAndReceive).toBe(latest);
    expect(mockActions).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalled();
  }
);

test.each(['account', 'session', 'network', 'realm', 'vault', 'signer'])(
  'rejects a changed %s',
  async (event) => {
    const pending = start();
    if (event === 'account') mockState.storage = { ...mockState.storage, appId: 'replacement' };
    if (event === 'session') mockSession++;
    if (event === 'network') mockState.settings.bitcoinNetworkType = 'MAINNET';
    if (event === 'realm') mockOwner = 'other';
    if (event === 'vault') mockVault = { ...mockVault, id: 'other' };
    if (event === 'signer') mockVault = { ...mockVault, signers: [] };
    reply();
    await pending;
    expect(mockActions).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  }
);

test.each([{ txid: 'other' }, { signerId: 'other' }, { serializedPSBT: 'other' }])(
  'rejects an unrelated receipt %p',
  async (override) => {
    const pending = start();
    reply({ ...receipt, ...override });
    await pending;
    expect(mockActions).not.toHaveBeenCalled();
  }
);

test.each([false, true])(
  'immediate signatures still require a current screen (unmount=%s)',
  async (leave) => {
    const pending = start();
    if (leave) act(() => tree.unmount());
    finish({ signedPSBT: serializedPSBT });
    await pending;
    if (leave) expect(mockActions).not.toHaveBeenCalled();
    else
      expect(mockActions).toHaveBeenCalledWith(
        updatePSBTEnvelops({ xfp, signedSerializedPSBT: serializedPSBT })
      );
  }
);

test('duplicate callbacks cannot send again while pending or after persistence', async () => {
  const pending = start();
  mockServer.mockResolvedValue({ delayed: true, delayedTransaction: receipt });
  await start();
  reply();
  await pending;
  await start();
  expect(mockServer).toHaveBeenCalledTimes(1);
  expect(mockActions).toHaveBeenCalledTimes(1);
  expect(records()[txid]).toEqual(receipt);
});

test('an error after unmount does not notify another screen', async () => {
  const pending = start();
  act(() => tree.unmount());
  finish({ delayed: false });
  await pending;
  expect(mockToast).not.toHaveBeenCalled();
  expect(mockActions).not.toHaveBeenCalled();
});
