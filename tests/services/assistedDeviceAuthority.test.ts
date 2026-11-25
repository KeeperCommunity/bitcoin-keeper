import { NativeModules } from 'react-native';
import Config from 'react-native-config';
import DeviceInfo from 'react-native-device-info';
import BlobUtil from 'react-native-blob-util';
import RNFS from 'react-native-fs';
import { store } from 'src/store/store';
import ElectrumClient from 'src/services/electrum/client';
import { NetworkType } from 'src/services/wallets/enums';
import { createTrialDeviceAuthority } from 'src/services/assistedMultisig/deviceAuthority';
import { digest, trialBundleId } from 'src/services/assistedMultisig/deviceProvision';
import { TESTNET4_GENESIS_HASH } from 'src/services/assistedMultisig/trialEligibility';
jest.mock('react-native-config', () => ({
  KEEPER_ASSISTED_TESTNET: 'true',
  ENVIRONMENT: 'ASSISTED_TESTNET',
  RELAY: 'http://127.0.0.1:1/',
}));
jest.mock('react-native-device-info', () => ({ getBundleId: jest.fn() }));
jest.mock('react-native-blob-util', () => ({ config: jest.fn() }));
jest.mock('react-native-fs', () => ({
  DocumentDirectoryPath: '/private/trial',
  stat: jest.fn(),
  readFile: jest.fn(),
  writeFile: jest.fn(),
}));
jest.mock('src/store/store', () => ({ store: { getState: jest.fn(), subscribe: jest.fn() } }));
jest.mock('src/services/electrum/client', () => ({
  getConnectionGeneration: jest.fn(),
  assertConnectionGeneration: jest.fn(),
  readTestnetGenesisHeader: jest.fn(),
}));
jest.mock('src/services/assistedMultisig/deviceDocuments', () => ({
  randomName: () => 'disposable-session',
}));
const header =
  '01000000' +
  '00'.repeat(32) +
  '4e7b2b9128fe0291db0693af2ae418b767e657cd407e80cb1434221eaea7a07a046f3566ffff001dbb0c7817';
const state = {
  login: { isAuthenticated: true },
  settings: { bitcoinNetworkType: NetworkType.TESTNET },
  storage: { appId: 'trial-1' },
};
let change: () => void;
let text: string;
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => {
  jest.clearAllMocks();
  (DeviceInfo.getBundleId as jest.Mock).mockReturnValue(trialBundleId);
  Config.KEEPER_ASSISTED_TESTNET = 'true';
  (store.getState as jest.Mock).mockReturnValue(state);
  (store.subscribe as jest.Mock).mockImplementation((cb) => {
    change = cb;
    return () => {};
  });
  (ElectrumClient.getConnectionGeneration as jest.Mock).mockReturnValue(4);
  (ElectrumClient.assertConnectionGeneration as jest.Mock).mockImplementation(() => undefined);
  (ElectrumClient.readTestnetGenesisHeader as jest.Mock).mockResolvedValue(header);
  text = JSON.stringify({
    version: 1,
    reviewApproved: true,
    disposable: true,
    bundleId: trialBundleId,
    genesisHash: TESTNET4_GENESIS_HASH,
    accountId: 'trial-1',
    serviceOrigin: 'http://127.0.0.1:8765',
    expiresAt: Date.now() + 60000,
    serviceIdSha256: digest('disposable-test-id'),
  });
  NativeModules.KeeperAssistedTestnetMobileKey = { provisionSha256: digest(text) };
  (RNFS.stat as jest.Mock).mockResolvedValue({ size: text.length });
  (RNFS.readFile as jest.Mock).mockResolvedValue(text);
});
it('opens only the reviewed isolated app and checks the actual genesis header', async () => {
  const device = createTrialDeviceAuthority();
  const stop = device.start();
  try {
    await settle();
    device.authorizeService('disposable-test-id');
    const context = device.getTrialContext();
    expect(context?.chain.genesisHash).toBe(TESTNET4_GENESIS_HASH);
    (store.getState as jest.Mock).mockReturnValue({ ...state, storage: { appId: 'different' } });
    change();
    expect(device.getTrialContext()).toBeNull();
  } finally {
    stop();
  }
});
it('does not open or read any private file in an ordinary app or on the wrong network', async () => {
  (DeviceInfo.getBundleId as jest.Mock).mockReturnValue('io.hexawallet.keeper');
  const device = createTrialDeviceAuthority();
  const stop = device.start();
  try {
    await settle();
    expect(device.getTrialContext()).toBeNull();
    expect(RNFS.readFile).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});
it('refuses a redirected service response and disallows sending to a different origin', async () => {
  const device = createTrialDeviceAuthority();
  const stop = device.start();
  try {
    await settle();
    device.authorizeService('disposable-test-id');
    const context = device.getTrialContext()!;
    const fetcher = jest
      .fn()
      .mockResolvedValue({ info: () => ({ status: 307, redirects: [] }), text: () => '{}' });
    (BlobUtil.config as jest.Mock).mockReturnValue({ fetch: fetcher });
    await expect(
      device.requestAuthority.post({
        context,
        url: context.serviceOrigin + '/v3/setupSigner',
        redirect: 'error',
        body: {},
      })
    ).rejects.toThrow();
    expect(BlobUtil.config).toHaveBeenCalledWith(
      expect.objectContaining({ followRedirect: false })
    );
    await expect(
      device.requestAuthority.post({
        context,
        url: 'https://example.invalid/v3/setupSigner',
        redirect: 'error',
        body: {},
      })
    ).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it('admits an imported public review record and release-mode JavaScript only in the authenticated dedicated package', async () => {
  const runtime = globalThis as typeof globalThis & { __DEV__: boolean };
  const previous = runtime.__DEV__;
  runtime.__DEV__ = false;
  const device = createTrialDeviceAuthority();
  const stop = device.start();
  try {
    await settle();
    expect(device.getRecoveryContext()?.account.id).toBe('trial-1');
    expect(device.getTrialContext()).toBeNull();
    expect(() => device.authorizeService('unrelated-access')).toThrow();
    await expect(device.importApproval(async () => text + 'altered')).rejects.toThrow();
    await device.importApproval(async () => text);
    await settle();
    expect(RNFS.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('keeper-assisted-provision.json'),
      text,
      'utf8'
    );
    device.authorizeService('disposable-test-id');
    expect(device.getTrialContext()).toBeTruthy();
    (DeviceInfo.getBundleId as jest.Mock).mockReturnValue('io.hexawallet.keeper');
    change();
    expect(device.canProvision()).toBe(false);
    expect(device.getTrialContext()).toBeNull();
  } finally {
    stop();
    runtime.__DEV__ = previous;
  }
});
