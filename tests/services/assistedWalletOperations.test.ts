import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import { NativeModules } from 'react-native';
import {
  createAssistedWalletOperations,
  type AssistedWalletAccess,
} from 'src/services/assistedMultisig/walletOperations';
import { readAssistedWalletPolicy } from 'src/services/assistedMultisig/walletPolicy';
import { type AssistedTestnetRequestAuthority } from 'src/services/assistedMultisig/testnetService';
import {
  R6_TESTNET_TRIAL_CAPABILITY,
  TESTNET4_GENESIS_HASH,
  type TrialContext,
} from 'src/services/assistedMultisig/trialEligibility';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';
import { type RecoverablePolicyDraftInput } from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';

const network = bitcoin.networks.testnet;
const path = "m/48'/1'/0'/2'";
const bip32 = BIP32Factory(ecc);
const mobileFixtureSeed = Buffer.alloc(32, 71);
const keys = [mobileFixtureSeed, Buffer.alloc(32, 72), Buffer.alloc(32, 73)].map((seed) => {
  const root = bip32.fromSeed(seed, network);
  const account = root.derivePath(path);
  return {
    account,
    fingerprint: Buffer.from(root.fingerprint).toString('hex'),
    public: {
      xpub: account.neutered().toBase58(),
      derivationPath: path,
      masterFingerprint: Buffer.from(root.fingerprint).toString('hex').toUpperCase(),
    },
  };
});
const serverId = Buffer.from(keys[2].account.fingerprint).toString('hex').toUpperCase();
const policy: RecoverablePolicyDraftInput = {
  version: 1,
  network: NetworkType.TESTNET,
  mobile: {
    ...keys[0].public,
    role: 'mobile',
    signerType: SignerType.MOBILE_KEY,
    origin: { kind: 'device-generated', version: 1, sourceId: 'fixture-mobile' },
  },
  hardware: {
    ...keys[1].public,
    role: 'hardware',
    signerType: SignerType.COLDCARD,
    origin: {
      kind: 'hardware-device',
      device: SignerType.COLDCARD,
      transport: 'file',
      sourceId: 'fixture-coldcard',
    },
  },
  server: {
    ...keys[2].public,
    role: 'server',
    signerType: SignerType.POLICY_SERVER,
    origin: { kind: 'keeper-server-key', sourceId: serverId },
  },
};
const expectedScript = (internal: boolean, index: number) =>
  deriveRecoverableTestnetScriptVector(policy, internal, index);
const descriptor = expectedScript(false, 0).descriptor;
const recipientKey = Buffer.from(keys[1].account.derive(0).derive(8).publicKey);
const recipient = bitcoin.payments.p2wpkh({ pubkey: recipientKey, network }).address!;
const origin = 'http://127.0.0.1:8765';
const context: TrialContext = {
  freshWalletCreation: true,
  entry: 'add-new-wallet-chooser',
  capability: R6_TESTNET_TRIAL_CAPABILITY,
  securityReviewApproved: true,
  runtime: 'normal-testnet-trial',
  nativeAppId: 'io.hexawallet.keeper.assistedtestnet',
  approvedTrialAppId: 'io.hexawallet.keeper.assistedtestnet',
  serviceEnvironment: 'test',
  serviceOrigin: origin,
  approvedTestServiceOrigin: origin,
  allowLoopbackService: true,
  activeNetwork: NetworkType.TESTNET,
  chain: { genesisHash: TESTNET4_GENESIS_HASH, verified: true },
  account: { id: 'wallet-fixture', network: NetworkType.TESTNET, disposable: true },
  session: { id: 'wallet-session', accountId: 'wallet-fixture', network: NetworkType.TESTNET },
};
const originalStore = NativeModules.KeeperAssistedTestnetMobileKey;
afterEach(() => {
  NativeModules.KeeperAssistedTestnetMobileKey = originalStore;
});

// All coins and second signers are software fixtures. The broadcast method only parses in memory.
function fixture(mode: AssistedWalletAccess['mode'] = 'enrolled') {
  let current = true;
  const readBound = jest.fn(async () => mobileFixtureSeed.toString('base64'));
  NativeModules.KeeperAssistedTestnetMobileKey = {
    readBoundSeedBase64: readBound,
    prepareSeedBase64: jest.fn(),
    readSeedBase64: jest.fn(),
    bindSeedBase64: jest.fn(),
    restoreSeedBase64: jest.fn(),
    backupRandomBase64: jest.fn(),
  };
  const raw: Record<string, unknown> = {};
  const scripts = new Map<string, { history: unknown[]; unspent: unknown[] }>();
  function addCoin(
    internal: boolean,
    index: number,
    value: number,
    height: number,
    coinbase = false,
    extraInputs = 0
  ) {
    const { scriptPubKey } = expectedScript(internal, index);
    const hash = Buffer.from(bitcoin.crypto.sha256(scriptPubKey)).reverse().toString('hex');
    const transaction = new bitcoin.Transaction();
    transaction.addInput(
      coinbase ? Buffer.alloc(32) : Buffer.alloc(32, index + (internal ? 11 : 3)),
      coinbase ? 0xffffffff : 0
    );
    for (let i = 0; i < extraInputs; i++) transaction.addInput(Buffer.alloc(32, index + 33), i);
    transaction.addOutput(scriptPubKey, value);
    const txid = transaction.getId();
    raw[txid] = transaction.toHex();
    scripts.set(hash, {
      history: [{ tx_hash: txid, height }],
      unspent: [{ tx_hash: txid, height, value, tx_pos: 0 }],
    });
    return { txid, id: txid + ':0', hash };
  }
  const receive = addCoin(false, 0, 30_000, 950);
  const change = addCoin(true, 2, 50_000, 980);
  const unconfirmed = addCoin(false, 1, 10_000, 0);
  const immature = addCoin(true, 0, 20_000, 982, true);
  const node = {
    readScripts: jest.fn(async (hashes: string[]) =>
      hashes.map((hash) => scripts.get(hash) ?? { history: [], unspent: [] })
    ),
    readTransactions: jest.fn(async (ids: string[]) =>
      Object.fromEntries(ids.map((id) => [id, raw[id]]))
    ),
    readTipHeight: jest.fn(async () => 1000),
    broadcast: jest.fn(async (hex: string) => bitcoin.Transaction.fromHex(hex).getId()),
  };
  function signOther(psbt: string, signer: 0 | 1 | 2) {
    const value = bitcoin.Psbt.fromBase64(psbt, { network });
    for (let index = 0; index < value.inputCount; index++) {
      const derived = value.data.inputs[index].bip32Derivation!.find(
        ({ masterFingerprint }) => masterFingerprint.toString('hex') === keys[signer].fingerprint
      )!;
      const [, branch, child] = derived.path.slice(path.length).split('/');
      value.signInput(index, keys[signer].account.derive(Number(branch)).derive(Number(child)));
    }
    return value.toBase64();
  }
  const post = jest.fn(
    async ({ url, body }: Parameters<AssistedTestnetRequestAuthority['post']>[0]) => {
      expect(body.verificationToken).toBe('012345');
      expect(body.id).toBe(serverId);
      const route = new URL(url).pathname;
      if (route === '/v3/fetchSignerSetup')
        return {
          url,
          body: {
            valid: true,
            id: serverId,
            isBIP85: true,
            ...keys[2].public,
            linkedViaSecondary: false,
            policy: { verification: { method: 'TWO_FA', verifier: null } },
          },
        };
      if (route === '/v3/enrollAssistedWallet')
        return { url, body: { enrolled: true, descriptor: body.descriptor } };
      if (route === '/v3/signTransaction')
        return {
          url,
          body: {
            signedPSBT: signOther(body.serializedPSBT as string, 2),
          },
        };
      throw new Error('Unexpected request to service fixture');
    }
  );
  const verified = { isCurrent: () => current, context, policy, descriptor };
  const access: AssistedWalletAccess =
    mode === 'recovery'
      ? { ...verified, mode }
      : {
          ...verified,
          mode,
          scope: {
            accountId: context.account.id,
            nativeAppId: context.nativeAppId,
            genesisHash: TESTNET4_GENESIS_HASH,
            serviceOrigin: origin,
          },
          requests: { getTrialContext: () => context, post },
        };
  const wallet = createAssistedWalletOperations(access, node);
  const payment = {
    recipient,
    amountSats: 51_000,
    feeSats: 1000,
    coinIds: [receive.id, change.id],
  };
  return {
    wallet,
    node,
    post,
    raw,
    scripts,
    readBound,
    receive,
    change,
    unconfirmed,
    immature,
    payment,
    addCoin,
    signOther,
    invalidate: () => {
      current = false;
    },
  };
}

it('derives receive and change independently and refuses an altered descriptor', () => {
  const candidate = readAssistedWalletPolicy(policy, descriptor);
  for (const branch of [0, 1] as const) {
    const built = candidate.verify(candidate.derive(branch, 7));
    const reference = expectedScript(branch === 1, 7);
    expect(built.address).toBe(reference.referenceAddress);
    expect(built.witnessScript).toEqual(reference.witnessScript);
    expect(built.derivations.every(({ path: derived }) => derived.endsWith(`/${branch}/7`))).toBe(
      true
    );
  }
  expect(() => readAssistedWalletPolicy(policy, descriptor.slice(0, -1))).toThrow(
    'descriptor changed'
  );
});

it('syncs both branches, reviews exact sats and verifies Mobile plus Server signatures before explicit broadcast', async () => {
  const test = fixture();
  const balance = await test.wallet.sync();
  expect(balance.receiveAddress).toBe(expectedScript(false, 2).referenceAddress);
  expect(balance.coins.map(({ id }) => id)).toEqual([test.receive.id, test.change.id]);
  expect(test.node.broadcast).not.toHaveBeenCalled();
  const review = await test.wallet.review(test.payment);
  expect(review).toMatchObject({
    inputSats: 80_000,
    amountSats: 51_000,
    feeSats: 1000,
    change: { satoshis: 28_000, address: expectedScript(true, 3).referenceAddress },
  });
  const signed = await test.wallet.signWithServer(review, '012345');
  expect(signed.secondSigner).toBe('server');
  expect(test.node.broadcast).not.toHaveBeenCalled();
  const transaction = bitcoin.Transaction.fromHex(signed.txHex);
  expect(transaction.ins).toHaveLength(2);
  expect(transaction.ins.every((input) => input.witness.length === 4)).toBe(true);
  expect(transaction.outs.map(({ value }) => value)).toEqual([51_000, 28_000]);
  expect(test.post.mock.calls.map(([{ url }]) => new URL(url).pathname)).toEqual([
    '/v3/fetchSignerSetup',
    '/v3/enrollAssistedWallet',
    '/v3/signTransaction',
  ]);
  await expect(test.wallet.broadcast(review, { ...signed })).rejects.toThrow('Review the verified');
  expect(test.node.broadcast).not.toHaveBeenCalled();
  await expect(test.wallet.broadcast(review, signed)).resolves.toBe(signed.txid);
  expect(test.node.broadcast).toHaveBeenCalledTimes(1);
  await expect(test.wallet.broadcast(review, signed)).rejects.toThrow('review changed');
});

it('recovers only confirmed existing funds and verifies a Coldcard file without calling any service', async () => {
  const test = fixture('recovery');
  const balance = await test.wallet.sync();
  expect(balance.receiveAddress).toBeNull();
  await expect(test.wallet.review(test.payment)).rejects.toThrow('Recovery sweeps');
  const review = await test.wallet.review({ ...test.payment, amountSats: 79_000 });
  expect(review.change).toBeNull();
  await expect(test.wallet.signWithServer(review, '012345')).rejects.toThrow(
    'requires the enrolled'
  );
  const unsignedForHardware = await test.wallet.signForHardware(review);
  const approved = bitcoin.Psbt.fromBase64(unsignedForHardware, { network });
  expect(approved.data.inputs.every((input) => input.partialSig?.length === 1)).toBe(true);
  const changed = approved.clone();
  for (const input of changed.data.inputs) delete input.partialSig;
  changed.setLocktime(1);
  const changedMobile = test.signOther(changed.toBase64(), 0);
  await expect(
    test.wallet.acceptHardware(review, test.signOther(changedMobile, 1))
  ).rejects.toThrow('changed the approved transaction');
  await expect(
    test.wallet.acceptHardware(review, test.signOther(unsignedForHardware, 2))
  ).rejects.toThrow('used another signer');
  const signed = await test.wallet.acceptHardware(review, test.signOther(unsignedForHardware, 1));
  expect(signed.secondSigner).toBe('hardware');
  expect(test.post).not.toHaveBeenCalled();
  expect(test.node.broadcast).not.toHaveBeenCalled();
});

it('rejects changed prevout amounts and missing bound Mobile Key before displaying an address', async () => {
  const test = fixture();
  (test.scripts.get(test.receive.hash)!.unspent[0] as { value: number }).value += 1;
  await expect(test.wallet.sync()).rejects.toThrow('previous output differs');
  await expect(test.wallet.review(test.payment)).rejects.toThrow('Refresh');
  test.readBound.mockRejectedValueOnce(new Error('Mobile Key unbound'));
  test.node.readScripts.mockClear();
  await expect(test.wallet.sync()).rejects.toThrow('Mobile Key unbound');
  expect(test.node.readScripts).not.toHaveBeenCalled();
});

it('rejects invalid outputs, spent inputs, and stale approvals', async () => {
  const test = fixture();
  await test.wallet.sync();
  const mainnetRecipient = bitcoin.payments.p2wpkh({ pubkey: recipientKey }).address!;
  await expect(
    test.wallet.review({ ...test.payment, recipient: mainnetRecipient })
  ).rejects.toThrow();
  await expect(test.wallet.review({ ...test.payment, feeSats: 28_999 })).rejects.toThrow(
    'valid, distinct change'
  );
  const a = await test.wallet.review(test.payment);
  const b = await test.wallet.review(test.payment);
  await expect(test.wallet.signForHardware(a)).rejects.toThrow('review changed');
  test.scripts.get(test.receive.hash)!.unspent = [];
  await expect(test.wallet.signForHardware(b)).rejects.toThrow('selected Testnet4 coin changed');
  test.invalidate();
  await expect(test.wallet.sync()).rejects.toThrow('wallet or session changed');
  expect(test.node.broadcast).not.toHaveBeenCalled();
});

it('keeps verified oversized coins visible but unavailable and rejects a combined oversized PSBT', async () => {
  const test = fixture('recovery');
  const oversized = test.addCoin(false, 3, 90_000, 990, false, 1850);
  const left = test.addCoin(false, 4, 95_000, 990, false, 940);
  const right = test.addCoin(false, 5, 96_000, 990, false, 940);
  const synced = await test.wallet.sync();
  expect(synced.oversizedCoins).toEqual([{ id: oversized.id, satoshis: 90_000, height: 990 }]);
  expect(synced.coins.map(({ id }) => id)).toEqual(expect.arrayContaining([left.id, right.id]));
  expect(synced.coins.map(({ id }) => id)).not.toContain(oversized.id);
  await expect(test.wallet.review({ ...test.payment, coinIds: [oversized.id] })).rejects.toThrow(
    'previous transaction exceeds'
  );
  await expect(
    test.wallet.review({ ...test.payment, coinIds: [left.id, right.id], amountSats: 190_000 })
  ).rejects.toThrow('PSBT is too large');
  expect(test.post).not.toHaveBeenCalled();
});

it('never sends the co-sign request when the wallet closes while the Mobile Key is returning', async () => {
  const test = fixture();
  await test.wallet.sync();
  const review = await test.wallet.review(test.payment);
  let markEntered!: () => void;
  let finishNative!: (seed: string) => void;
  const entered = new Promise<void>((resolve) => {
    markEntered = resolve;
  });
  const nativeRead = new Promise<string>((resolve) => {
    finishNative = resolve;
  });
  test.readBound.mockImplementationOnce(() => {
    markEntered();
    return nativeRead;
  });
  const failed = expect(test.wallet.signWithServer(review, '012345')).rejects.toThrow(
    /session changed|wallet.*changed/
  );
  await entered;
  test.wallet.close();
  finishNative(mobileFixtureSeed.toString('base64'));
  await failed;
  expect(test.post.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
    '/v3/fetchSignerSetup',
    '/v3/enrollAssistedWallet',
  ]);
  expect(test.node.broadcast).not.toHaveBeenCalled();
});
