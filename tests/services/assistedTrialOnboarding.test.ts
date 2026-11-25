import { NativeModules, Platform } from 'react-native';
import DeviceInfo from 'react-native-device-info';
import Config from 'react-native-config';
import BlobUtil from 'react-native-blob-util';
import { NetworkType } from 'src/services/wallets/enums';
import {
  assistedBuildKind,
  initialOnboardingNetwork,
} from 'src/services/assistedMultisig/trialBuild';
import { selectKeeperRegistration } from 'src/services/assistedMultisig/trialRegistration';
import { trialBundleId } from 'src/services/assistedMultisig/trialEligibility';

jest.mock('react-native-device-info', () => ({
  getBundleId: jest.fn(),
  getVersion: () => '2.6.6',
}));
jest.mock('react-native-config', () => ({}));
jest.mock('react-native-blob-util', () => ({ config: jest.fn() }));

const url = 'http://127.0.0.1:8765/createNewApp';
const fetch = jest.fn();
const ordinary = jest.fn();
const fixtureArgs = ['test-fingerprint', 'disposable-account', 'disposable-token'] as const;
const beforeDev = __DEV__;
function respond(status: number, raw: string, redirects: string[] = []) {
  fetch.mockResolvedValue({ info: () => ({ status, redirects }), text: () => raw });
}
beforeEach(() => {
  (global as any).__DEV__ = false;
  jest.clearAllMocks();
  NativeModules.KeeperAssistedTestnetMobileKey = {};
  (DeviceInfo.getBundleId as jest.Mock).mockReturnValue(trialBundleId);
  Object.assign(Config, {
    ENVIRONMENT: 'ASSISTED_TESTNET',
    KEEPER_ASSISTED_TESTNET: 'true',
    RELAY: 'http://127.0.0.1:1/',
  });
  (BlobUtil.config as jest.Mock).mockReturnValue({ fetch });
  respond(200, '{"created":true}');
});
afterEach(() => {
  (global as any).__DEV__ = beforeDev;
});

test.each([
  [
    'missing bridge',
    () => {
      delete NativeModules.KeeperAssistedTestnetMobileKey;
    },
  ],
  [
    'wrong package',
    () => (DeviceInfo.getBundleId as jest.Mock).mockReturnValue('io.hexawallet.keeper'),
  ],
  [
    'wrong environment',
    () => {
      Config.ENVIRONMENT = 'DEVELOPMENT';
    },
  ],
  [
    'missing flag',
    () => {
      delete Config.KEEPER_ASSISTED_TESTNET;
    },
  ],
  [
    'wrong Relay host',
    () => {
      Config.RELAY = 'http://127.0.0.2:1/';
    },
  ],
  [
    'missing Relay config',
    () => {
      delete Config.RELAY;
    },
  ],
] as const)('refuses partially claimed trial identity (%s)', (_, corrupt) => {
  corrupt();
  expect(assistedBuildKind()).toBe('invalid');
  expect(initialOnboardingNetwork(undefined, false)).toBeNull();
  expect(() => selectKeeperRegistration(NetworkType.TESTNET, ordinary)).toThrow();
  expect(ordinary).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

test('ordinary signed builds retain the existing caller and saved network', () => {
  delete NativeModules.KeeperAssistedTestnetMobileKey;
  (DeviceInfo.getBundleId as jest.Mock).mockReturnValue('io.hexawallet.keeper');
  Object.assign(Config, {
    ENVIRONMENT: 'PRODUCTION',
    KEEPER_ASSISTED_TESTNET: 'false',
    RELAY: 'https://ordinary.invalid',
  });
  expect(assistedBuildKind()).toBe('ordinary');
  expect(initialOnboardingNetwork(undefined, false)).toBe(NetworkType.MAINNET);
  expect(initialOnboardingNetwork(undefined, true)).toBe(NetworkType.TESTNET);
  expect(initialOnboardingNetwork(NetworkType.TESTNET, false)).toBe(NetworkType.TESTNET);
  expect(selectKeeperRegistration(NetworkType.MAINNET, ordinary)).toBe(ordinary);
  expect(selectKeeperRegistration(NetworkType.TESTNET, ordinary)).toBe(ordinary);
  expect(fetch).not.toHaveBeenCalled();
});

test('requires Testnet and rechecks the isolated build before the native request', async () => {
  expect(() => selectKeeperRegistration(NetworkType.MAINNET, ordinary)).toThrow();
  const register = selectKeeperRegistration(NetworkType.TESTNET, ordinary);
  delete NativeModules.KeeperAssistedTestnetMobileKey;
  await expect(register(...fixtureArgs)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

test.each([true, false])('preserves an explicit fixture reply (created=%s)', async (created) => {
  respond(200, JSON.stringify({ created }));
  const register = selectKeeperRegistration(NetworkType.TESTNET, ordinary);
  await expect(register(...fixtureArgs)).resolves.toEqual({ created });
  expect(BlobUtil.config).toHaveBeenCalledWith({ followRedirect: false, timeout: 15000 });
  const [method, target, headers, raw] = fetch.mock.calls[0];
  expect([method, target]).toEqual(['POST', url]);
  expect(headers).toEqual({
    'Content-Type': 'application/json',
    appVersion: '2.6.6',
    os: Platform.OS,
  });
  expect(JSON.parse(raw)).toEqual({
    publicId: fixtureArgs[0],
    appID: fixtureArgs[1],
    fcmToken: fixtureArgs[2],
  });
  expect(ordinary).not.toHaveBeenCalled();
});

test.each([
  [307, '{"created":true}', [url]],
  [200, '{"created":true}', ['https://other.invalid/createNewApp']],
  [500, '{"created":true}', []],
  [200, '{"created":"true"}', []],
  [200, 'not JSON', []],
  [200, ' '.repeat(4097), []],
] as [number, string, string[]][])(
  'rejects invalid or redirected fixture replies',
  async (status, body, redirects) => {
    respond(status, body, redirects);
    await expect(
      selectKeeperRegistration(NetworkType.TESTNET, ordinary)(...fixtureArgs)
    ).rejects.toThrow('did not complete');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(ordinary).not.toHaveBeenCalled();
  }
);

test('redacts a native transport error instead of forwarding the request or reply', async () => {
  fetch.mockRejectedValueOnce(new Error(fixtureArgs[2]));
  await expect(
    selectKeeperRegistration(NetworkType.TESTNET, ordinary)(...fixtureArgs)
  ).rejects.toThrow(/^Disposable account registration did not complete$/);
});
