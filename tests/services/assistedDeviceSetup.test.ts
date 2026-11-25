import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import bitcoinMessage from 'bitcoinjs-message';
import { Buffer } from 'buffer';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import { createDeviceSetup } from 'src/services/assistedMultisig/deviceSetup';
import {
  R6_TESTNET_TRIAL_CAPABILITY,
  TESTNET4_GENESIS_HASH,
  type TrialContext,
} from 'src/services/assistedMultisig/trialEligibility';
import {
  exportTrialDocument,
  selectTrialDocument,
} from 'src/services/assistedMultisig/deviceDocuments';
import { createAssistedTestnetMobileKey } from 'src/services/wallets/recoverable/assistedTestnetMobileKey';
jest.mock('src/services/assistedMultisig/deviceDocuments', () => ({
  selectTrialDocument: jest.fn(),
  exportTrialDocument: jest.fn(),
}));
jest.mock('src/services/wallets/recoverable/assistedTestnetMobileKey', () => ({
  createAssistedTestnetMobileKey: jest.fn(),
}));
const mockStore = new Map<string, string>();
jest.mock('react-native-mmkv', () => ({
  createMMKV: () => ({
    contains: (k: string) => mockStore.has(k),
    getString: (k: string) => mockStore.get(k),
    set: (k: string, v: string) => mockStore.set(k, v),
  }),
}));
const bip32 = BIP32Factory(ecc),
  net = bitcoin.networks.testnet,
  path = "m/48'/1'/0'/2'";
const keys = [1, 2, 3].map((n) => {
  const root = bip32.fromSeed(Buffer.alloc(32, n), net),
    key = root.derivePath(path);
  return {
    root,
    key,
    xpub: key.neutered().toBase58(),
    xfp: Buffer.from(root.fingerprint).toString('hex').toUpperCase(),
  };
});
const ctx: TrialContext = {
  freshWalletCreation: true,
  entry: 'add-new-wallet-chooser',
  capability: R6_TESTNET_TRIAL_CAPABILITY,
  securityReviewApproved: true,
  runtime: 'normal-testnet-trial',
  nativeAppId: 'io.hexawallet.keeper.assistedtestnet',
  approvedTrialAppId: 'io.hexawallet.keeper.assistedtestnet',
  serviceEnvironment: 'test',
  serviceOrigin: 'http://127.0.0.1:8765',
  approvedTestServiceOrigin: 'http://127.0.0.1:8765',
  allowLoopbackService: true,
  activeNetwork: NetworkType.TESTNET,
  chain: { genesisHash: TESTNET4_GENESIS_HASH, verified: true },
  account: { id: 'fixture-only', network: NetworkType.TESTNET, disposable: true },
  session: { id: 'fixture-session', accountId: 'fixture-only', network: NetworkType.TESTNET },
};
function harness(runtimeContext = ctx) {
  let current = true;
  const posts: string[] = [];
  const files = new Map<string, string>();
  let selected = '';
  let backupCalls = 0;
  (selectTrialDocument as jest.Mock).mockImplementation(async () => selected);
  (exportTrialDocument as jest.Mock).mockImplementation(async (text, name) => {
    files.set(name, text);
    if (name === 'keeper-testnet-recovery.json') selected = text;
  });
  (createAssistedTestnetMobileKey as jest.Mock).mockImplementation(() => ({
    async prepare() {
      return {
        role: 'mobile',
        signerType: SignerType.MOBILE_KEY,
        xpub: keys[0].xpub,
        derivationPath: path,
        masterFingerprint: keys[0].xfp,
        origin: { kind: 'device-generated', version: 1, sourceId: 'device-fixture' },
      };
    },
    async backup(_expected: any, transport: any) {
      backupCalls++;
      const existing = await transport.read('fixture-id');
      if (existing === null) await transport.writeIfAbsent('fixture-id', 'software-test-envelope');
      if ((await transport.read('fixture-id')) !== 'software-test-envelope')
        throw Error('failed readback');
    },
  }));
  const app = createDeviceSetup(runtimeContext, () => current, {
    getTrialContext: () => runtimeContext,
    async post({ url, body }) {
      const route = new URL(url).pathname;
      posts.push(route);
      if (route === '/v3/setupSigner')
        return {
          url,
          body: {
            setupSuccessful: true,
            setupData: {
              id: Buffer.from(keys[2].key.fingerprint).toString('hex').toUpperCase(),
              isBIP85: true,
              bhXpub: keys[2].xpub,
              masterFingerprint: keys[2].xfp,
              derivationPath: path,
              verification: { method: 'TWO_FA', verifier: 'JBSWY3DPEHPK3PXP' },
            },
          },
        };
      if (route === '/v3/fetchSignerSetup')
        return {
          url,
          body: {
            valid: true,
            id: Buffer.from(keys[2].key.fingerprint).toString('hex').toUpperCase(),
            isBIP85: true,
            xpub: keys[2].xpub,
            masterFingerprint: keys[2].xfp,
            derivationPath: path,
            linkedViaSecondary: false,
            policy: { verification: { method: 'TWO_FA', verifier: null } },
          },
        };
      if (route === '/v3/validateSingerSetup') return { url, body: { valid: true } };
      if (route === '/v3/enrollAssistedWallet')
        return { url, body: { enrolled: true, descriptor: body.descriptor } };
      throw Error('unexpected route');
    },
  });
  const hw = keys[1];
  const generic = JSON.stringify({
    account: 0,
    chain: 'XTN',
    xfp: hw.xfp,
    xpub: hw.root.neutered().toBase58(),
    bip84: { deriv: 'm/84h/1h/0h', xpub: hw.root.derivePath("m/84'/1'/0'").neutered().toBase58() },
    bip48_2: { deriv: 'm/48h/1h/0h/2h', xpub: hw.xpub },
  });
  async function reviewed() {
    await app.prepareMobile();
    await app.requestServer(10000);
    await app.confirmServer('123456');
    selected = generic;
    const addr = await app.importHardware(hw.xfp);
    const [msg, deriv, fmt] = files.get('keeper-ownership.txt')!.split('\n');
    expect(deriv).toBe('m/48h/1h/0h/2h/0/0');
    expect(fmt).toBe('P2PKH');
    const sig = bitcoinMessage
      .sign(msg, hw.key.derivePath('0/0').privateKey!, true, net.messagePrefix)
      .toString('base64');
    selected = [
      '-----BEGIN BITCOIN SIGNED MESSAGE-----',
      msg,
      '-----BEGIN BITCOIN SIGNATURE-----',
      addr,
      sig,
      '-----END BITCOIN SIGNATURE-----',
    ].join('\n');
    return app.verifyHardware();
  }
  return {
    app,
    posts,
    reviewed,
    backupCount: () => backupCalls,
    revoke: () => {
      current = false;
    },
  };
}
beforeEach(() => {
  mockStore.clear();
  jest.clearAllMocks();
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: require('crypto').webcrypto,
  });
});
it('runs Mobile, Server, ownership proof, review, independent file readback and exact enrollment', async () => {
  const h = harness();
  await expect(h.app.importHardware(keys[1].xfp)).rejects.toThrow('Server Key');
  const descriptor = await h.reviewed();
  await expect(h.app.openEnrolledWallet()).rejects.toThrow('Verify enrollment');
  await expect(h.app.enroll('123456')).rejects.toThrow('backup');
  await expect(h.app.backup('ab'.repeat(32), descriptor + 'changed')).rejects.toThrow(
    'displayed policy'
  );
  await h.app.backup('ab12'.repeat(16), descriptor);
  expect(h.backupCount()).toBe(2);
  expect(await h.app.enroll('123456')).toBe(descriptor);
  expect(h.posts).toEqual([
    '/v3/setupSigner',
    '/v3/validateSingerSetup',
    '/v3/validateSingerSetup',
    '/v3/enrollAssistedWallet',
  ]);
  const opened = await h.app.openEnrolledWallet();
  expect(opened).toMatchObject({ mode: 'enrolled', descriptor });
  expect(opened.isCurrent()).toBe(true);
  const draftSlot = [...mockStore.keys()].find(
    (key) => key.endsWith('-policy') && !key.endsWith('-pending-policy')
  )!;
  mockStore.set(draftSlot, 'changed public draft');
  expect(opened.isCurrent()).toBe(false);
  await expect(h.app.openEnrolledWallet()).rejects.toThrow('draft does not match');
});
it('rejects a different saved document before enrollment and rejects a switched session', async () => {
  const h = harness();
  const descriptor = await h.reviewed();
  (exportTrialDocument as jest.Mock).mockImplementation(async () => undefined);
  await expect(h.app.backup('ab12'.repeat(16), descriptor)).rejects.toThrow();
  expect(h.posts).not.toContain('/v3/enrollAssistedWallet');
  h.revoke();
  await expect(h.app.enroll('123456')).rejects.toThrow('closed');
});

it('resumes the same issued Server Key after restart, reauthenticates the recovery copy, and never allocates a replacement', async () => {
  const first = harness();
  const descriptor = await first.reviewed();
  await first.app.backup('ab12'.repeat(16), descriptor);
  const next = harness();
  expect(next.app.reopenLocalPending()).toEqual({ descriptor, enrolled: false });
  await expect(next.app.openEnrolledWallet()).rejects.toThrow('Verify enrollment');
  await expect(next.app.prepareMobile()).rejects.toThrow('already has');
  await next.app.backup('ab12'.repeat(16), descriptor);
  await next.app.enroll('123456');
  expect(next.posts).toEqual(['/v3/fetchSignerSetup', '/v3/enrollAssistedWallet']);
  expect(next.app.reopenLocalPending()).toEqual({ descriptor, enrolled: true });
});

it('refuses a different service approval for an account that already issued a Server Key', async () => {
  const first = harness();
  await first.app.prepareMobile();
  await first.app.requestServer(10000);
  const different = harness({
    ...ctx,
    serviceOrigin: 'http://127.0.0.1:1111',
    approvedTestServiceOrigin: 'http://127.0.0.1:1111',
  });
  await expect(different.app.prepareMobile()).rejects.toThrow('another service');
  expect(different.posts).toEqual([]);
});
