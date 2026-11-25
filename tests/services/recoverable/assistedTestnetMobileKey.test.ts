import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import { createHash, randomBytes } from 'crypto';
import { NativeModules } from 'react-native';
import {
  restoreDeviceBackup,
  restoreDeviceWallet,
} from 'src/services/assistedMultisig/deviceRecovery';
import { selectTrialDocument } from 'src/services/assistedMultisig/deviceDocuments';
import { recoveryCredentialId } from 'src/services/assistedMultisig/deviceProvision';
jest.mock('src/services/assistedMultisig/deviceDocuments', () => ({
  selectTrialDocument: jest.fn(),
}));
import {
  R6_TESTNET_TRIAL_CAPABILITY,
  type TrialContext,
  TESTNET4_GENESIS_HASH,
} from 'src/services/assistedMultisig/trialEligibility';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';
import { createAssistedTestnetMobileKey } from 'src/services/wallets/recoverable/assistedTestnetMobileKey';
import type {
  RecoverableMobileSigner,
  RecoverablePolicyDraftInput,
} from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';
import { verifyAssistedTestnetPsbt } from 'src/services/wallets/recoverable/verifyAssistedTestnetPsbt';

import * as bip39 from 'bip39';
import { store } from 'src/store/store';
import dbManager from 'src/storage/realm/dbManager';
import ElectrumClient from 'src/services/electrum/client';
import { currentTrialLocalSession } from 'src/services/assistedMultisig/trialLocalSession';
import { assistedBuildKind } from 'src/services/assistedMultisig/trialBuild';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import { originalKeeperAccountId, openOfflineTrialAccountProof, withOfflineTrialAccountProof } from 'src/services/assistedMultisig/offlineAccountRecovery';
jest.mock('src/store/store', () => ({ store: { getState: jest.fn() } }));
jest.mock('src/storage/realm/dbManager', () => ({ getObjectByIndex: jest.fn() }));
jest.mock('src/services/assistedMultisig/trialLocalSession', () => ({ currentTrialLocalSession: jest.fn() }));
jest.mock('src/services/assistedMultisig/trialBuild', () => ({ assistedBuildKind: jest.fn() }));
jest.mock('src/services/backup/transport', () => ({ currentBackupAccountSession: jest.fn() }));
jest.mock('src/services/electrum/client', () => ({
  getConnectionGeneration: jest.fn(), assertConnectionGeneration: jest.fn(), readTestnetGenesisHeader: jest.fn()
}));
jest.mock('src/services/backend/Relay', () => { throw new Error('Relay unavailable'); });
jest.mock('src/services/backend/SigningServer', () => { throw new Error('SigningServer unavailable'); });

const network = bitcoin.networks.testnet;
const { SIGHASH_ALL } = bitcoin.Transaction;
const path = "m/48'/1'/0'/2'";
const bip32 = BIP32Factory(ecc);

type Authority = Parameters<typeof createAssistedTestnetMobileKey>[0];
type Session = NonNullable<ReturnType<Authority['getSession']>>;
type SigningIntent = Parameters<Authority['approveSignature']>[0];

function publicKey(root: ReturnType<typeof bip32.fromSeed>) {
  return {
    xpub: root.derivePath(path).neutered().toBase58(),
    masterFingerprint: Buffer.from(root.fingerprint).toString('hex').toUpperCase(),
    derivationPath: path,
  };
}

function newTestnetRoot() {
  const seed = randomBytes(32);
  try {
    return bip32.fromSeed(seed, network);
  } finally {
    seed.fill(0);
  }
}

function nativeStore() {
  const records = new Map<string, { seed: Buffer; binding?: string }>();
  let generations = 0;
  const read = (scope: string) => {
    const record = records.get(scope);
    if (!record) throw new Error('Mobile Key missing');
    return record;
  };
  const bind = (scope: string, binding: string) => {
    const record = read(scope);
    if (record.binding && record.binding !== binding) throw new Error('Mobile Key conflict');
    record.binding = binding;
    return record.seed.toString('base64');
  };
  return {
    get generations() {
      return generations;
    },
    identities() {
      return [...records.values()].map(({ seed }) => publicKey(bip32.fromSeed(seed, network)));
    },
    clear() {
      for (const { seed } of records.values()) seed.fill(0);
      records.clear();
    },
    bridge: {
      backupRandomBase64: jest.fn(async (length: number) => {
        if (length !== 12 && length !== 16) throw new Error('Invalid entropy request');
        const bytes = randomBytes(length);
        try {
          return bytes.toString('base64');
        } finally {
          bytes.fill(0);
        }
      }),
      prepareSeedBase64: jest.fn(async (scope: string) => {
        if (!records.has(scope)) {
          records.set(scope, { seed: randomBytes(32) });
          generations += 1;
        }
        return read(scope).seed.toString('base64');
      }),
      readSeedBase64: jest.fn(async (scope: string, binding: string) => {
        const record = read(scope);
        if (record.binding && record.binding !== binding) throw new Error('Mobile Key conflict');
        return record.seed.toString('base64');
      }),
      bindSeedBase64: jest.fn(async (scope: string, binding: string) => bind(scope, binding)),
      readBoundSeedBase64: jest.fn(async (scope: string, binding: string) => {
        const record = read(scope);
        if (record.binding !== binding) throw new Error('Mobile Key is not bound to this policy');
        return record.seed.toString('base64');
      }),
      restoreSeedBase64: jest.fn(async (scope: string, binding: string, encoded: string) => {
        const seed = Buffer.from(encoded, 'base64');
        const record = records.get(scope);
        if (!record) {
          records.set(scope, { seed, binding });
        } else {
          try {
            if (!record.seed.equals(seed)) throw new Error('Mobile Key conflict');
          } finally {
            seed.fill(0);
          }
        }
        return bind(scope, binding);
      }),
    },
  };
}

function backupTransport() {
  const envelopes = new Map<string, string>();
  return {
    read: jest.fn(async (id: string) => envelopes.get(id) ?? null),
    writeIfAbsent: jest.fn(async (id: string, envelope: string) => {
      if (envelopes.has(id)) throw new Error('Backup conflict');
      envelopes.set(id, envelope);
    }),
    savedEnvelope() {
      const [envelope] = envelopes.values();
      if (!envelope) throw new Error('Test backup missing');
      return envelope;
    },
  };
}

const installedStores: ReturnType<typeof nativeStore>[] = [];
const recoverySecrets: Buffer[] = [];
const privateRoots: ReturnType<typeof bip32.fromSeed>[] = [];
let originalMobileKey: unknown;

beforeAll(() => {
  originalMobileKey = NativeModules.KeeperAssistedTestnetMobileKey;
});
afterEach(() => {
  for (const store of installedStores.splice(0)) store.clear();
  for (const secret of recoverySecrets.splice(0)) secret.fill(0);
  for (const root of privateRoots.splice(0)) root.privateKey?.fill(0);
  NativeModules.KeeperAssistedTestnetMobileKey = originalMobileKey;
});

function trialDevice(overrides: Partial<Session> = {}) {
  const native = nativeStore();
  installedStores.push(native);
  NativeModules.KeeperAssistedTestnetMobileKey = native.bridge;

  const session: Session = {
    accountId: 'disposable-assisted-account',
    sessionId: 'test-session',
    network: NetworkType.TESTNET,
    genesisHash: TESTNET4_GENESIS_HASH,
    nativeAppId: 'io.hexawallet.keeper.assistedtestnet',
    ...overrides,
  };
  const getSession = jest.fn((): Session | null => ({ ...session }));
  const approveSignature = jest.fn(async (_intent: SigningIntent) => true);
  const service = createAssistedTestnetMobileKey({ getSession, approveSignature });
  return { service, native, getSession, session, approveSignature };
}

function policyFor(
  mobile: RecoverableMobileSigner,
  hardware: ReturnType<typeof bip32.fromSeed>,
  server: ReturnType<typeof bip32.fromSeed>
): RecoverablePolicyDraftInput {
  return {
    version: 1,
    network: NetworkType.TESTNET,
    mobile,
    hardware: {
      ...publicKey(hardware),
      role: 'hardware',
      signerType: SignerType.COLDCARD,
      origin: {
        kind: 'hardware-device',
        device: SignerType.COLDCARD,
        transport: 'qr',
        sourceId: 'disposable-hardware-fixture',
      },
    },
    server: {
      ...publicKey(server),
      role: 'server',
      signerType: SignerType.POLICY_SERVER,
      origin: { kind: 'keeper-server-key', sourceId: 'disposable-server-fixture' },
    },
  };
}

async function preparedWallet() {
  const device = trialDevice();
  const mobile = await device.service.prepare();
  const hardware = newTestnetRoot();
  const server = newTestnetRoot();
  privateRoots.push(hardware, server);
  const policy = policyFor(mobile, hardware, server);
  const descriptor = deriveRecoverableTestnetScriptVector(policy, false, 0).descriptor;
  device.session.reviewedDescriptor = descriptor;
  const recoverySecret = randomBytes(32);
  recoverySecrets.push(recoverySecret);
  const backup = { policy, descriptor, credentialId: 'independent-test-backup', recoverySecret };
  const transport = backupTransport();
  return { device, policy, descriptor, mobile, hardware, server, backup, transport };
}

async function backedUpWallet() {
  const wallet = await preparedWallet();
  await wallet.device.service.backup(wallet.backup, wallet.transport);
  return wallet;
}

function signingRequest(policy: RecoverablePolicyDraftInput, descriptor: string) {
  const inputs = [
    { isChange: false, addressIndex: 3, satoshis: 60_000 },
    { isChange: true, addressIndex: 7, satoshis: 40_000 },
  ];
  const psbt = new bitcoin.Psbt({ network });
  const prevouts = inputs.map(({ isChange, addressIndex, satoshis }, index) => {
    const vector = deriveRecoverableTestnetScriptVector(policy, isChange, addressIndex);
    const previous = new bitcoin.Transaction();
    previous.addInput(Buffer.alloc(32, index + 1), 0);
    previous.addOutput(vector.scriptPubKey, satoshis);
    psbt.addInput({ hash: previous.getId(), index: 0 });
    return {
      transactionId: previous.getId(),
      previousTransaction: previous.toBuffer(),
      outputIndex: 0,
      satoshis,
      scriptPubKey: vector.scriptPubKey,
      isChange,
      addressIndex,
    };
  });
  const recipient = deriveRecoverableTestnetScriptVector(policy, false, 10);
  const change = deriveRecoverableTestnetScriptVector(policy, true, 13);
  psbt
    .addOutput({ script: recipient.scriptPubKey, value: 24_000 })
    .addOutput({ script: change.scriptPubKey, value: 75_000 });
  return { policy, descriptor, unsignedPsbt: psbt.toBase64(), prevouts };
}

function verifyMobileAndQuorum(
  approvedPsbt: string,
  request: ReturnType<typeof signingRequest>,
  secondSigner: 'hardware' | 'server',
  signingRoot: ReturnType<typeof bip32.fromSeed>
) {
  const mobileSigned = bitcoin.Psbt.fromBase64(approvedPsbt, { network });
  const unsignedBytes = bitcoin.Psbt.fromBase64(request.unsignedPsbt, {
    network,
  }).data.globalMap.unsignedTx.toBuffer();
  expect(mobileSigned.data.globalMap.unsignedTx.toBuffer()).toEqual(unsignedBytes);

  const transaction = bitcoin.Transaction.fromBuffer(unsignedBytes);
  const publicAccount = bip32.fromBase58(request.policy.mobile.xpub, network);
  const secondAccount = signingRoot.derivePath(path);
  const combined = mobileSigned.clone();
  request.prevouts.forEach((input, index) => {
    const branch = input.isChange ? 1 : 0;
    const publicChild = publicAccount.derive(branch).derive(input.addressIndex);
    const witnessScript = deriveRecoverableTestnetScriptVector(
      request.policy,
      input.isChange,
      input.addressIndex
    ).witnessScript;
    const partials = mobileSigned.data.inputs[index].partialSig ?? [];
    expect(partials).toHaveLength(1);
    expect(partials[0].pubkey).toEqual(Buffer.from(publicChild.publicKey));
    const { signature, hashType } = bitcoin.script.signature.decode(partials[0].signature);
    expect(hashType).toBe(SIGHASH_ALL);
    const digest = transaction.hashForWitnessV0(index, witnessScript, input.satoshis, hashType);
    expect(ecc.verify(digest, publicChild.publicKey, signature)).toBe(true);

    const secondChild = secondAccount.derive(branch).derive(input.addressIndex);
    combined.signInput(index, secondChild, [SIGHASH_ALL]);
  });

  const returnedPsbt = combined.toBase64();
  expect(
    verifyAssistedTestnetPsbt({
      policy: request.policy,
      approvedPsbt,
      returnedPsbt,
      prevouts: request.prevouts,
      secondSigner,
    })
  ).toBe(returnedPsbt);
  const finalTransaction = combined.finalizeAllInputs().extractTransaction();
  expect(finalTransaction.ins.map(({ witness }) => witness.length)).toEqual([4, 4]);
}

describe('Assisted testnet Mobile Key', () => {
  test('only prepares once per authorized isolated account and returns public origin', async () => {
    const { device, mobile } = await preparedWallet();
    expect(mobile).toMatchObject({
      ...device.native.identities()[0],
      role: 'mobile',
      signerType: SignerType.MOBILE_KEY,
      origin: { kind: 'device-generated', version: 1 },
    });
    expect(mobile.xpub).toMatch(/^tpub/);
    expect(await device.service.prepare()).toEqual(mobile);
    expect(device.native.generations).toBe(1);
  });

  test('verifies exact backup readback, reuses an authenticated existing backup, then restores to a fresh store', async () => {
    const setup = await backedUpWallet();
    const originalEnvelope = setup.transport.savedEnvelope();
    await setup.device.service.backup(setup.backup, setup.transport);
    expect(setup.transport.writeIfAbsent).toHaveBeenCalledTimes(1);
    expect(setup.transport.savedEnvelope() === originalEnvelope).toBe(true);

    const restored = trialDevice({
      sessionId: 'separate-installation-session',
      reviewedDescriptor: setup.descriptor,
    });
    const identity = await restored.service.restore(setup.backup, setup.transport);
    expect(identity).toEqual(setup.mobile);
    expect(restored.native.identities()).toEqual(setup.device.native.identities());
    expect(restored.native.generations).toBe(0);

    const request = signingRequest(setup.policy, setup.descriptor);
    const signed = await restored.service.sign(request);
    verifyMobileAndQuorum(signed, request, 'hardware', setup.hardware);
    expect(restored.native.bridge.prepareSeedBase64).not.toHaveBeenCalled();
  });

  test('produces the approved SIGHASH_ALL Mobile signatures for both receive and change inputs', async () => {
    const setup = await backedUpWallet();
    const request = signingRequest(setup.policy, setup.descriptor);
    const signed = await setup.device.service.sign(request);
    expect(setup.device.approveSignature).toHaveBeenCalledTimes(1);
    const [intent] = setup.device.approveSignature.mock.calls[0];
    const approved = bitcoin.Psbt.fromBase64(intent.psbt, { network });
    expect(intent).toMatchObject({
      accountId: setup.device.session.accountId,
      sessionId: setup.device.session.sessionId,
      descriptor: setup.descriptor,
      psbtSha256: createHash('sha256').update(approved.toBuffer()).digest('hex'),
      feeSats: 1_000,
      outputs: approved.txOutputs.map(({ value, script }) => ({
        satoshis: value,
        scriptPubKeyHex: script.toString('hex'),
      })),
    });
    expect(approved.data.inputs.every(({ partialSig }) => partialSig === undefined)).toBe(true);
    verifyMobileAndQuorum(signed, request, 'server', setup.server);
  });

  test('does not bind after a write acknowledgement when exact readback is absent', async () => {
    const setup = await preparedWallet();
    setup.transport.read.mockResolvedValue(null);
    await expect(setup.device.service.backup(setup.backup, setup.transport)).rejects.toBeInstanceOf(
      Error
    );
    expect(setup.transport.writeIfAbsent).toHaveBeenCalledTimes(1);
    expect(setup.device.native.bridge.bindSeedBase64).not.toHaveBeenCalled();
  });

  test('does not use backup transport for a different policy on a bound account', async () => {
    const setup = await backedUpWallet();
    const otherHardware = newTestnetRoot();
    privateRoots.push(otherHardware);
    const policy = policyFor(setup.mobile, otherHardware, setup.server);
    const descriptor = deriveRecoverableTestnetScriptVector(policy, false, 0).descriptor;
    setup.device.session.reviewedDescriptor = descriptor;
    setup.transport.read.mockClear();
    setup.transport.writeIfAbsent.mockClear();
    await expect(
      setup.device.service.backup({ ...setup.backup, policy, descriptor }, setup.transport)
    ).rejects.toBeInstanceOf(Error);
    expect(setup.transport.read).not.toHaveBeenCalled();
    expect(setup.transport.writeIfAbsent).not.toHaveBeenCalled();
  });

  test('refuses overlapping backup and restore for the same account', async () => {
    const setup = await preparedWallet();
    let completeRead: (value: null) => void;
    let beginRead: () => void;
    const transportReached = new Promise<void>((resolve) => {
      beginRead = resolve;
    });
    setup.transport.read.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          completeRead = resolve;
          beginRead();
        })
    );
    const backup = setup.device.service.backup(setup.backup, setup.transport);
    await transportReached;
    try {
      await expect(
        setup.device.service.restore(setup.backup, setup.transport)
      ).rejects.toBeInstanceOf(Error);
      expect(setup.device.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
      expect(setup.transport.read).toHaveBeenCalledTimes(1);
    } finally {
      completeRead(null);
      await backup;
    }
  });
  test.each(['account', 'policy', 'secret', 'ciphertext'] as const)(
    'rejects a restore that does not authenticate the same %s',
    async (change) => {
      const setup = await backedUpWallet();
      const restored = trialDevice({ reviewedDescriptor: setup.descriptor });
      const expected = { ...setup.backup };
      let envelope = setup.transport.savedEnvelope();
      switch (change) {
        case 'account':
          restored.session.accountId = 'different-disposable-account';
          break;
        case 'policy': {
          const otherHardware = newTestnetRoot();
          privateRoots.push(otherHardware);
          expected.policy = policyFor(setup.mobile, otherHardware, setup.server);
          expected.descriptor = deriveRecoverableTestnetScriptVector(
            expected.policy,
            false,
            0
          ).descriptor;
          restored.session.reviewedDescriptor = expected.descriptor;
          break;
        }
        case 'secret':
          expected.recoverySecret = randomBytes(32);
          recoverySecrets.push(expected.recoverySecret);
          break;
        case 'ciphertext': {
          const parsed = JSON.parse(envelope) as { ciphertextHex: string };
          const replacement = parsed.ciphertextHex.startsWith('00') ? '01' : '00';
          parsed.ciphertextHex = replacement + parsed.ciphertextHex.slice(2);
          envelope = JSON.stringify(parsed);
          break;
        }
      }
      // Simulate a transport that returns the untrusted record under any lookup key.
      setup.transport.read.mockResolvedValue(envelope);
      await expect(restored.service.restore(expected, setup.transport)).rejects.toBeInstanceOf(
        Error
      );
      expect(restored.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
      expect(restored.native.bridge.prepareSeedBase64).not.toHaveBeenCalled();
      expect(restored.native.identities()).toHaveLength(0);
    }
  );

  test('rejects authenticated recovery onto an installation with a different Mobile Key', async () => {
    const setup = await backedUpWallet();
    const restored = trialDevice({ reviewedDescriptor: setup.descriptor });
    const existing = await restored.service.prepare();
    await expect(restored.service.restore(setup.backup, setup.transport)).rejects.toBeInstanceOf(
      Error
    );
    const [unchanged] = restored.native.identities();
    expect(existing).toMatchObject(unchanged);
    expect(restored.native.generations).toBe(1);
    expect(restored.native.bridge.restoreSeedBase64).toHaveBeenCalledTimes(1);
  });

  test('rejects a stale session after backup readback and before installing recovered material', async () => {
    const setup = await backedUpWallet();
    const restored = trialDevice({ reviewedDescriptor: setup.descriptor });
    setup.transport.read.mockImplementationOnce(async () => {
      restored.session.sessionId = 'changed-during-backup-read';
      return setup.transport.savedEnvelope();
    });
    await expect(restored.service.restore(setup.backup, setup.transport)).rejects.toBeInstanceOf(
      Error
    );
    expect(restored.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
  });

  test('rejects recovery when native readback cannot prove the restored key', async () => {
    const setup = await backedUpWallet();
    const restored = trialDevice({ reviewedDescriptor: setup.descriptor });
    const mismatched = randomBytes(32);
    recoverySecrets.push(mismatched);
    restored.native.bridge.readBoundSeedBase64.mockResolvedValueOnce(mismatched.toString('base64'));
    await expect(restored.service.restore(setup.backup, setup.transport)).rejects.toBeInstanceOf(
      Error
    );
    expect(restored.native.bridge.restoreSeedBase64).toHaveBeenCalledTimes(1);
    expect(restored.native.bridge.prepareSeedBase64).not.toHaveBeenCalled();
  });

  test('rejects the request descriptor if the current account has no matching independent review', async () => {
    const setup = await backedUpWallet();
    const restored = trialDevice({ reviewedDescriptor: 'different-descriptor' });
    setup.transport.read.mockClear();
    await expect(restored.service.restore(setup.backup, setup.transport)).rejects.toBeInstanceOf(
      Error
    );
    expect(setup.transport.read).not.toHaveBeenCalled();
    expect(restored.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
  });
  test('requires an exact committed policy and refuses signatures before backup binding', async () => {
    const setup = await preparedWallet();
    const request = signingRequest(setup.policy, setup.descriptor);
    await expect(setup.device.service.sign(request)).rejects.toBeInstanceOf(Error);
    await setup.device.service.backup(setup.backup, setup.transport);
    setup.device.native.bridge.readBoundSeedBase64.mockClear();
    await expect(
      setup.device.service.sign({ ...request, descriptor: setup.descriptor.slice(0, -1) })
    ).rejects.toBeInstanceOf(Error);
    expect(setup.device.native.bridge.readBoundSeedBase64).not.toHaveBeenCalled();
  });

  test('refuses an unauthorized signature without accessing the key', async () => {
    const setup = await backedUpWallet();
    setup.device.approveSignature.mockResolvedValueOnce(false);
    await expect(
      setup.device.service.sign(signingRequest(setup.policy, setup.descriptor))
    ).rejects.toBeInstanceOf(Error);
    expect(setup.device.native.bridge.readBoundSeedBase64).not.toHaveBeenCalled();
  });

  test('signs only the snapshot taken before asynchronous approval', async () => {
    const setup = await backedUpWallet();
    const request = signingRequest(setup.policy, setup.descriptor);
    const reviewed = signingRequest(setup.policy, setup.descriptor);
    setup.device.approveSignature.mockImplementationOnce(async () => {
      request.prevouts[0].addressIndex = 16;
      request.prevouts[0].previousTransaction.fill(0);
      request.unsignedPsbt = 'different-unsigned-transaction';
      return true;
    });
    const signed = await setup.device.service.sign(request);
    verifyMobileAndQuorum(signed, reviewed, 'server', setup.server);
  });

  test('discards a native read if the active trial session changes before signing', async () => {
    const setup = await backedUpWallet();
    const bridge = setup.device.native.bridge.readBoundSeedBase64;
    const read = bridge.getMockImplementation();
    bridge.mockImplementationOnce(async (scope, binding) => {
      setup.device.session.sessionId = 'changed-during-native-read';
      return read(scope, binding);
    });
    await expect(
      setup.device.service.sign(signingRequest(setup.policy, setup.descriptor))
    ).rejects.toBeInstanceOf(Error);
    expect(bridge).toHaveBeenCalledTimes(1);
  });

  test('refuses to read the key when the active account changes during approval', async () => {
    const setup = await backedUpWallet();
    setup.device.approveSignature.mockImplementationOnce(async () => {
      setup.device.session.accountId = 'changed-during-approval';
      return true;
    });
    await expect(
      setup.device.service.sign(signingRequest(setup.policy, setup.descriptor))
    ).rejects.toBeInstanceOf(Error);
    expect(setup.device.native.bridge.readBoundSeedBase64).not.toHaveBeenCalled();
  });

  test('rejects a signature if the independent policy review changes during approval', async () => {
    const setup = await backedUpWallet();
    setup.device.approveSignature.mockImplementationOnce(async () => {
      setup.device.session.reviewedDescriptor = 'different-descriptor';
      return true;
    });
    await expect(
      setup.device.service.sign(signingRequest(setup.policy, setup.descriptor))
    ).rejects.toBeInstanceOf(Error);
    expect(setup.device.native.bridge.readBoundSeedBase64).not.toHaveBeenCalled();
  });
  test.each([
    ['ordinary app', { nativeAppId: 'io.hexawallet.keeper' }],
    ['ordinary network', { network: NetworkType.MAINNET }],
    ['different test chain', { genesisHash: '0'.repeat(64) }],
  ] as const)('rejects %s before native generation', async (_, invalid) => {
    const device = trialDevice(invalid);
    await expect(device.service.prepare()).rejects.toBeInstanceOf(Error);
    expect(device.native.bridge.prepareSeedBase64).not.toHaveBeenCalled();
  });

  test('fails closed before native generation when trial authorization is missing', async () => {
    const device = trialDevice();
    device.getSession.mockReturnValue(null);
    await expect(device.service.prepare()).rejects.toBeInstanceOf(Error);
    expect(device.native.bridge.prepareSeedBase64).not.toHaveBeenCalled();
  });
});

test.each([false, true])(
  'the device recovery file workflow authenticates owner-held bytes and restores without a service (bound issuance scope %s)',
  async (bindScope) => {
    const wallet = await preparedWallet();
    const hex = Buffer.from(wallet.backup.recoverySecret).toString('hex');
    const issuanceScope = bindScope
      ? {
          accountId: wallet.device.session.accountId,
          nativeAppId: wallet.device.session.nativeAppId,
          genesisHash: TESTNET4_GENESIS_HASH,
          serviceOrigin: 'http://127.0.0.1:9876',
        }
      : undefined;
    const credentialId = recoveryCredentialId(hex, issuanceScope);
    await wallet.device.service.backup({ ...wallet.backup, credentialId }, wallet.transport);
    const [backupId, encrypted] = wallet.transport.writeIfAbsent.mock.calls[0];
    const fresh = trialDevice({
      sessionId: 'fresh-device-session',
      reviewedDescriptor: wallet.descriptor,
    });
    const scope = fresh.session;
    const c: TrialContext = {
      freshWalletCreation: true,
      entry: 'add-new-wallet-chooser',
      capability: R6_TESTNET_TRIAL_CAPABILITY,
      securityReviewApproved: true,
      runtime: 'normal-testnet-trial',
      nativeAppId: scope.nativeAppId,
      approvedTrialAppId: scope.nativeAppId,
      serviceEnvironment: 'test',
      serviceOrigin: 'http://127.0.0.1:9876',
      approvedTestServiceOrigin: 'http://127.0.0.1:9876',
      allowLoopbackService: true,
      activeNetwork: NetworkType.TESTNET,
      chain: { genesisHash: TESTNET4_GENESIS_HASH, verified: true },
      account: { id: scope.accountId, network: NetworkType.TESTNET, disposable: true },
      session: { id: scope.sessionId, accountId: scope.accountId, network: NetworkType.TESTNET },
    };
    const file = {
      format: 'keeper-assisted-testnet-recovery-v1',
      issuanceScope,
      accountId: scope.accountId,
      descriptor: wallet.descriptor,
      policy: wallet.policy,
      backupId,
      credentialId,
      encrypted,
    };
    (selectTrialDocument as jest.Mock).mockResolvedValue(JSON.stringify(file));
    await expect(
      restoreDeviceBackup(() => c, wallet.descriptor + 'changed', hex)
    ).rejects.toThrow();
    (selectTrialDocument as jest.Mock).mockResolvedValue(
      JSON.stringify({ ...file, encrypted: encrypted + 'changed' })
    );
    await expect(restoreDeviceBackup(() => c, wallet.descriptor, hex)).rejects.toThrow();
    if (issuanceScope) {
      (selectTrialDocument as jest.Mock).mockResolvedValue(
        JSON.stringify({
          ...file,
          issuanceScope: { ...issuanceScope, serviceOrigin: 'http://127.0.0.1:8888' },
        })
      );
      await expect(restoreDeviceBackup(() => c, wallet.descriptor, hex)).rejects.toThrow();
    }
    expect(fresh.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
    let open = true;
    let finishPicker!: (value: string) => void;
    (selectTrialDocument as jest.Mock).mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finishPicker = resolve;
        })
    );
    const canceled = expect(
      restoreDeviceWallet(() => (open ? c : null), wallet.descriptor, hex)
    ).rejects.toThrow('Recovery session changed');
    open = false;
    finishPicker(JSON.stringify(file));
    await canceled;
    expect(fresh.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
    (selectTrialDocument as jest.Mock).mockResolvedValue(JSON.stringify(file));
    expect(await restoreDeviceBackup(() => c, wallet.descriptor, hex)).toBe(
      wallet.mobile.masterFingerprint
    );
    const restored = await restoreDeviceWallet(() => c, wallet.descriptor, hex);
    expect(restored.fingerprint).toBe(wallet.mobile.masterFingerprint);
    if (issuanceScope) {
      expect(restored.wallet).toMatchObject({ mode: 'recovery', descriptor: wallet.descriptor });
      expect(restored.wallet?.isCurrent()).toBe(true);
    } else {
      expect(restored.wallet).toBeNull();
    }
    expect(fresh.native.identities()).toEqual(wallet.device.native.identities());
    expect(fresh.native.generations).toBe(0);
  }
);

describe('fresh Assisted account proof with Relay and SigningServer unavailable', () => {
  async function kit() {
    require('src/services/assistedMultisig/deviceDocuments').randomName = () => 'disposable-offline-session';
    const mnemonic = bip39.generateMnemonic();
    const accountId = originalKeeperAccountId(mnemonic);
    const old = trialDevice({ accountId });
    const mobile = await old.service.prepare();
    const h = newTestnetRoot(),
      s = newTestnetRoot();
    privateRoots.push(h, s);
    const policy = policyFor(mobile, h, s);
    const descriptor = deriveRecoverableTestnetScriptVector(policy, false, 0).descriptor;
    old.session.reviewedDescriptor = descriptor;
    const scope = {
      accountId,
      nativeAppId: old.session.nativeAppId,
      genesisHash: TESTNET4_GENESIS_HASH,
      serviceOrigin: 'http://127.0.0.1:8989',
    };
    const secret = randomBytes(32);
    recoverySecrets.push(secret);
    const credential = secret.toString('hex');
    const credentialId = recoveryCredentialId(credential, scope);
    const transport = backupTransport();
    await old.service.backup(
      { policy, descriptor, credentialId, recoverySecret: secret },
      transport
    );
    const [backupId] = transport.writeIfAbsent.mock.calls[0];
    const backup = JSON.stringify({
      format: 'keeper-assisted-testnet-recovery-v1',
      accountId,
      descriptor,
      policy,
      backupId,
      credentialId,
      issuanceScope: scope,
      encrypted: transport.savedEnvelope(),
    });
    const approval = JSON.stringify({
      version: 1,
      reviewApproved: true,
      disposable: true,
      bundleId: scope.nativeAppId,
      genesisHash: scope.genesisHash,
      accountId,
      expiresAt: Date.now() + 3600000,
      serviceOrigin: scope.serviceOrigin,
      serviceIdSha256: 'aa'.repeat(32),
    });
    const fresh = trialDevice({
      accountId,
      reviewedDescriptor: descriptor,
      sessionId: 'new-installation',
    });
    NativeModules.KeeperAssistedTestnetMobileKey.provisionSha256 = createHash('sha256')
      .update(approval)
      .digest('hex');
    (assistedBuildKind as jest.Mock).mockReturnValue('isolated');
    (currentTrialLocalSession as jest.Mock).mockReturnValue({});
    (currentBackupAccountSession as jest.Mock).mockReturnValue(10);
    (store.getState as jest.Mock).mockReturnValue({
      storage: { appId: '', appCreated: false },
      account: { allAccounts: [] },
      settings: { bitcoinNetworkType: NetworkType.TESTNET },
    });
    (dbManager.getObjectByIndex as jest.Mock).mockReturnValue(undefined);
    (ElectrumClient.getConnectionGeneration as jest.Mock).mockReturnValue(7);
    (ElectrumClient.readTestnetGenesisHeader as jest.Mock).mockResolvedValue(
      '01000000' +
        '00'.repeat(32) +
        '4e7b2b9128fe0291db0693af2ae418b767e657cd407e80cb1434221eaea7a07a046f3566ffff001dbb0c7817'
    );
    return {
      accountId,
      fresh,
      input: { mnemonic, descriptor, credential, approval, backup },
      mobile,
      policy,
      transport,
      secret,
      credentialId,
    };
  }
  it('authenticates both actual owner materials, issues a one-use scoped proof, and restores the same Mobile Key on a separate store after bootstrap', async () => {
    const f = await kit();
    let oldProof;
    const { freshInstallFixture } = require('../../recovery/freshInstallHarness.cjs');
    const networkCalls: string[] = [];
    const account = freshInstallFixture({
      trialKind: 'isolated',
      originalAppId: f.accountId,
      onRelay: () => networkCalls.push('ordinary'),
      onRegistration: () => networkCalls.push('signup'),
    });
    account.state.account.allAccounts = [];
    account.state.storage.appCreated = false;
    account.scope.bip39.mnemonicToSeedSync = bip39.mnemonicToSeedSync;
    account.scope.bip39.generateMnemonic = () => {
      throw new Error('Original Keeper identity is required');
    };
    account.scope.require = (name) => {
      if (name === 'src/services/assistedMultisig/offlineAccountRecovery')
        return { openOfflineTrialAccountProof };
      throw new Error('External service unavailable');
    };
    (store.getState as jest.Mock).mockImplementation(() => account.state);
    (currentBackupAccountSession as jest.Mock).mockImplementation(() =>
      account.state.storage.appId ? 11 : 10
    );
    (dbManager.getObjectByIndex as jest.Mock).mockImplementation((type) =>
      account.scope.dbManager.getObjectByIndex(type)
    );
    const persist = jest.fn(async (proof, confirmedAccountId) => {
      oldProof = proof;
      expect(confirmedAccountId).toBe(f.accountId);
      expect(f.fresh.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
      expect(f.fresh.native.identities()).toEqual([]);
      expect(JSON.stringify(proof)).not.toContain(f.input.mnemonic);
      await account.setup(proof);
      expect(() => openOfflineTrialAccountProof(proof)).toThrow();
      expect(account.state.storage.appId).toBe(f.accountId);
      expect(account.state.storage.appCreated).toBe(true);
      expect(account.collections.Wallet).toHaveLength(1);
      expect(account.collections.Signer).toHaveLength(1);
      expect(networkCalls).toEqual([]);
      expect(account.calls).toHaveLength(0);
    });
    await withOfflineTrialAccountProof(f.input, () => true, persist);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(() => openOfflineTrialAccountProof(oldProof)).toThrow();
    const restored = await f.fresh.service.restore(
      {
        policy: f.policy,
        descriptor: f.input.descriptor,
        credentialId: f.credentialId,
        recoverySecret: f.secret,
      },
      f.transport
    );
    expect(restored.xpub).toBe(f.mobile.xpub);
    expect(restored.masterFingerprint).toBe(f.mobile.masterFingerprint);
  });
  it.each([
    'account',
    'credential',
    'descriptor',
    'ciphertext',
    'forged-credential',
    'scope',
    'approval',
    'mainnet',
    'realm',
    'lease',
    'genesis',
    'ordinary',
  ])('cannot write any fresh account or native key after %s changes', async (bad) => {
    const f = await kit();
    const input = { ...f.input };
    if (bad === 'account') input.mnemonic = bip39.generateMnemonic();
    if (bad === 'credential') input.credential = '11'.repeat(32);
    if (bad === 'descriptor') input.descriptor += 'x';
    if (bad === 'approval') input.approval += ' ';
    if (bad === 'forged-credential') {
      const doc = JSON.parse(input.backup);
      input.credential = '44'.repeat(32);
      doc.credentialId = recoveryCredentialId(input.credential, doc.issuanceScope);
      input.backup = JSON.stringify(doc);
    }
    if (bad === 'ciphertext' || bad === 'scope') {
      const doc = JSON.parse(input.backup);
      if (bad === 'scope') doc.issuanceScope.serviceOrigin = 'http://127.0.0.1:9999';
      else doc.encrypted = doc.encrypted.replace(/.$/, '');
      input.backup = JSON.stringify(doc);
    }
    if (bad === 'mainnet')
      (store.getState as jest.Mock).mockReturnValue({
        storage: { appId: '' },
        account: { allAccounts: [] },
        settings: { bitcoinNetworkType: NetworkType.MAINNET },
      });
    if (bad === 'realm')
      (dbManager.getObjectByIndex as jest.Mock).mockReturnValue({ id: 'different-account' });
    if (bad === 'genesis')
      (ElectrumClient.readTestnetGenesisHeader as jest.Mock).mockResolvedValue('00'.repeat(80));
    if (bad === 'ordinary') (assistedBuildKind as jest.Mock).mockReturnValue('ordinary');
    let active = true;
    if (bad === 'lease')
      (ElectrumClient.readTestnetGenesisHeader as jest.Mock).mockImplementationOnce(async () => {
        active = false;
        return '00'.repeat(80);
      });
    const persist = jest.fn();
    await expect(withOfflineTrialAccountProof(input, () => active, persist)).rejects.toThrow();
    expect(persist).not.toHaveBeenCalled();
    expect(f.fresh.native.bridge.restoreSeedBase64).not.toHaveBeenCalled();
    expect(f.fresh.native.identities()).toEqual([]);
  });
});
