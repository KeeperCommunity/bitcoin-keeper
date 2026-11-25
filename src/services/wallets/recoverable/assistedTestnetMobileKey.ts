import BIP32Factory, { type BIP32Interface } from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import { NativeModules, Platform } from 'react-native';
import { TESTNET4_GENESIS_HASH } from '../../assistedMultisig/trialEligibility';
import { NetworkType, SignerType } from '../enums';
import { RECOVERABLE_MOBILE_KEY_SIGNER_PATH as mobilePath } from '../operations/recoverable/mobileKeyConstants';
import ecc from '../operations/taproot-utils/noble_ecc';
import {
  buildRecoverablePolicyReview,
  type RecoverableMobileSigner,
  type RecoverablePolicyDraftInput,
} from './policyDraft';
import {
  type PreviewBackupExpectation,
  type PreviewBackupFixtureCrypto,
  verifyPreviewMobileKeyBackupFixture,
  writeAndVerifyPreviewMobileKeyBackupFixture,
} from './previewMobileKeyBackup';
import { deriveRecoverableTestnetScriptVector } from './testnetScriptVector';
import { prepareAssistedTestnetPsbt } from './verifyAssistedTestnetPsbt';

const trialAppId = 'io.hexawallet.keeper.assistedtestnet';
const network = bitcoin.networks.testnet;
const bip32 = BIP32Factory(ecc);
const { SIGHASH_ALL } = bitcoin.Transaction;
const maxPsbtLength = 100 * 1024;
const activeBackupScopes = new Set<string>();

type Operation = 'prepare' | 'backup' | 'restore' | 'inspect' | 'sign';

interface Session {
  accountId: string;
  /** A new value on every login, logout, account switch, or network change. */
  sessionId: string;
  network: NetworkType;
  genesisHash: string;
  nativeAppId: string;
  /** Loaded independently from the account's reviewed wallet or owner-held recovery descriptor. */
  reviewedDescriptor?: string;
}

interface SignatureIntent {
  readonly accountId: string;
  readonly sessionId: string;
  readonly descriptor: string;
  readonly psbt: string;
  readonly psbtSha256: string;
  readonly feeSats: number;
  readonly outputs: readonly Readonly<{ satoshis: number; scriptPubKeyHex: string }>[];
}

/** First-party trial runtime authority. Construct once; do not expose to navigation parameters. */
export interface AssistedMobileKeyAuthority {
  /**
   * Return the current authorized disposable account only. Apply the existing eligibility
   * decision for fresh setup, and require the applicable authenticated account context for
   * later operations. Restore must work with the Assisted signing service unavailable.
   */
  getSession(operation: Operation): Session | null;
  /**
   * Validate user approval for this exact PSBT, session, descriptor, recipients, fees and change.
   * Reject if the receipt is absent, already consumed, stale, or calculated for different data.
   */
  approveSignature(intent: SignatureIntent): Promise<boolean>;
}

interface PolicyExpectation {
  policy: RecoverablePolicyDraftInput;
  /** The complete checksummed descriptor independently reviewed or held by the owner. */
  descriptor: string;
}

interface BackupExpectation extends PolicyExpectation {
  /** Opaque, independently held public reference to the recovery credential. */
  credentialId: string;
  /** Independently generated 32-byte recovery credential. Ownership stays with the caller. */
  recoverySecret: Uint8Array;
}

interface BackupTransport {
  read(backupId: string): Promise<string | null>;
  /** Atomically write only if missing. Reject storage errors or a different existing value. */
  writeIfAbsent(backupId: string, encryptedEnvelope: string): Promise<void>;
}

interface SignRequest extends PolicyExpectation {
  unsignedPsbt: string;
  /** Independently verified the previous transactions, wallet scripts and address locators. */
  prevouts: Parameters<typeof prepareAssistedTestnetPsbt>[0]['prevouts'];
}

interface NativeStore {
  prepareSeedBase64(scope: string): Promise<string>;
  readSeedBase64(scope: string, binding: string): Promise<string>;
  bindSeedBase64(scope: string, binding: string): Promise<string>;
  readBoundSeedBase64(scope: string, binding: string): Promise<string>;
  restoreSeedBase64(scope: string, binding: string, seed: string): Promise<string>;
  backupRandomBase64(length: number): Promise<string>;
}

function nativeStore(): NativeStore {
  const module = NativeModules?.KeeperAssistedTestnetMobileKey as NativeStore | undefined;
  if (
    (Platform.OS !== 'ios' && Platform.OS !== 'android') ||
    !module ||
    typeof module.prepareSeedBase64 !== 'function' ||
    typeof module.readSeedBase64 !== 'function' ||
    typeof module.bindSeedBase64 !== 'function' ||
    typeof module.readBoundSeedBase64 !== 'function' ||
    typeof module.restoreSeedBase64 !== 'function' ||
    typeof module.backupRandomBase64 !== 'function'
  ) {
    throw new Error('Isolated native Mobile Key store is unavailable');
  }
  return module;
}

function decodeNativeBytes(base64: string, length: number): Buffer {
  if (typeof base64 !== 'string' || base64.length !== 4 * Math.ceil(length / 3)) {
    throw new Error('Invalid native Mobile Key bytes');
  }
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length !== length || bytes.toString('base64') !== base64) {
    bytes.fill(0);
    throw new Error('Invalid native Mobile Key bytes');
  }
  return bytes;
}

function digest(data: Buffer): string {
  return Buffer.from(bitcoin.crypto.sha256(data)).toString('hex');
}

function scopeDigest(fields: readonly string[]): string {
  return digest(Buffer.from(JSON.stringify(fields), 'utf8'));
}

function seedAccount(seed: Buffer) {
  const root = bip32.fromSeed(seed, network);
  try {
    return {
      account: root.derivePath(mobilePath),
      masterFingerprint: Buffer.from(root.fingerprint).toString('hex').toUpperCase(),
    };
  } finally {
    root.privateKey?.fill(0);
  }
}

function publicIdentity(
  account: BIP32Interface,
  masterFingerprint: string
): RecoverableMobileSigner {
  const xpub = account.neutered().toBase58();
  return {
    role: 'mobile',
    signerType: SignerType.MOBILE_KEY,
    masterFingerprint,
    xpub,
    derivationPath: mobilePath,
    origin: { kind: 'device-generated', version: 1, sourceId: `device-generated:${xpub}` },
  };
}

function withAccount<T>(
  seed: Buffer,
  operation: (account: ReturnType<typeof seedAccount>) => T
): T {
  try {
    const account = seedAccount(seed);
    try {
      return operation(account);
    } finally {
      account.account.privateKey?.fill(0);
    }
  } finally {
    seed.fill(0);
  }
}

function requireIdentity(seed: Buffer, mobile: RecoverableMobileSigner) {
  return withAccount(seed, ({ account, masterFingerprint }) => {
    const identity = publicIdentity(account, masterFingerprint);
    if (identity.xpub !== mobile.xpub || identity.masterFingerprint !== mobile.masterFingerprint) {
      throw new Error('Stored Mobile Key does not match the reviewed wallet');
    }
    return identity;
  });
}

function bindPolicy(scope: string, expected: PolicyExpectation) {
  const review = buildRecoverablePolicyReview(expected.policy);
  const [mobile, hardware, server] = review.base.signers;
  if (review.inheritance !== null || mobile.origin.kind !== 'device-generated') {
    throw new Error('Mobile Key requires an isolated plain testnet 2-of-3 policy');
  }
  const policy: RecoverablePolicyDraftInput = {
    version: review.version,
    network: review.network,
    mobile,
    hardware,
    server,
  };
  const { descriptor } = deriveRecoverableTestnetScriptVector(policy, false, 0);
  if (descriptor !== expected.descriptor) throw new Error('Reviewed wallet descriptor changed');
  const binding = scopeDigest([
    'keeper-assisted-testnet-mobile-policy-v1',
    scope,
    descriptor,
    JSON.stringify(review.base.signers),
  ]);
  return { policy, descriptor, binding, mobile };
}

function backupCrypto(store: NativeStore): PreviewBackupFixtureCrypto {
  const { createCipheriv, createDecipheriv, pbkdf2 }: typeof import('crypto') = require('crypto');

  return {
    kind: 'local-fixture-crypto',
    async randomBytes(length) {
      return decodeNativeBytes(await store.backupRandomBase64(length), length);
    },
    deriveKey(secret, salt, iterations) {
      return new Promise((resolve, reject) => {
        pbkdf2(secret, salt, iterations, 32, 'sha256', (error, key) => {
          if (error) reject(new Error('Mobile Key backup key derivation failed'));
          else resolve(key);
        });
      });
    },
    async encrypt(key, nonce, plaintext, aad) {
      const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
      cipher.setAAD(aad);
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return { ciphertext, tag: cipher.getAuthTag() };
    },
    async decrypt(key, nonce, ciphertext, tag, aad) {
      const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      const candidate = decipher.update(ciphertext);
      try {
        return Buffer.concat([candidate, decipher.final()]);
      } finally {
        candidate.fill(0);
      }
    },
  };
}

function prepareSignature(request: SignRequest, policy: RecoverablePolicyDraftInput) {
  if (!request.unsignedPsbt || request.unsignedPsbt.length >= maxPsbtLength) {
    throw new Error('Invalid approved testnet PSBT size');
  }
  const psbt = prepareAssistedTestnetPsbt({
    policy,
    unsignedPsbt: request.unsignedPsbt,
    prevouts: request.prevouts,
  });
  if (psbt.length >= maxPsbtLength) throw new Error('Prepared testnet PSBT exceeds the limit');
  const prepared = bitcoin.Psbt.fromBase64(psbt, { network });
  const previous = new Set<string>();
  for (const { hash, index } of prepared.txInputs) {
    const outpoint = `${hash.toString('hex')}:${index.toString()}`;
    if (previous.has(outpoint)) throw new Error('Duplicate verified testnet prevout');
    previous.add(outpoint);
  }
  const outputs = prepared.txOutputs.map(({ value, script }) =>
    Object.freeze({ satoshis: value, scriptPubKeyHex: script.toString('hex') })
  );
  const feeSats =
    request.prevouts.reduce((sum, { satoshis }) => sum + satoshis, 0) -
    outputs.reduce((sum, { satoshis }) => sum + satoshis, 0);
  if (!outputs.length || !Number.isSafeInteger(feeSats) || feeSats < 0) {
    throw new Error('Invalid approved testnet fee or outputs');
  }
  const locators = request.prevouts.map(({ isChange, addressIndex }) => ({
    branch: isChange ? 1 : 0,
    index: addressIndex,
  }));
  return { psbt, locators, outputs: Object.freeze(outputs), feeSats };
}

function signInputs(
  psbt: string,
  locators: ReturnType<typeof prepareSignature>['locators'],
  seed: Buffer,
  mobile: RecoverableMobileSigner
): string {
  return withAccount(seed, ({ account, masterFingerprint }) => {
    const identity = publicIdentity(account, masterFingerprint);
    if (identity.xpub !== mobile.xpub || masterFingerprint !== mobile.masterFingerprint) {
      throw new Error('Stored Mobile Key does not match the reviewed wallet');
    }
    const signed = bitcoin.Psbt.fromBase64(psbt, { network });
    for (const [index, locator] of locators.entries()) {
      const branch = account.derive(locator.branch);
      try {
        const child = branch.derive(locator.index);
        try {
          signed.signInput(index, child, [SIGHASH_ALL]);
          const partial = signed.data.inputs[index].partialSig;
          if (
            partial?.length !== 1 ||
            !partial[0].pubkey.equals(child.publicKey) ||
            bitcoin.script.signature.decode(partial[0].signature).hashType !== SIGHASH_ALL ||
            !signed.validateSignaturesOfInput(
              index,
              (pubkey, hash, signature) => ecc.verify(hash, pubkey, signature, true),
              child.publicKey
            )
          ) {
            throw new Error('Mobile signature failed verification');
          }
        } finally {
          child.privateKey?.fill(0);
        }
      } finally {
        branch.privateKey?.fill(0);
      }
    }
    return signed.toBase64();
  });
}

/** No singleton, default authority, ordinary Keychain fallback, or network client. */
export function createAssistedTestnetMobileKey(authority: AssistedMobileKeyAuthority) {
  if (
    typeof authority?.getSession !== 'function' ||
    typeof authority.approveSignature !== 'function'
  ) {
    throw new Error('Assisted testnet Mobile Key authority is unavailable');
  }

  function capture(operation: Operation) {
    const session = authority.getSession(operation);
    if (
      !session ||
      session.nativeAppId !== trialAppId ||
      session.network !== NetworkType.TESTNET ||
      session.genesisHash !== TESTNET4_GENESIS_HASH ||
      (operation !== 'prepare' &&
        (typeof session.reviewedDescriptor !== 'string' || !session.reviewedDescriptor)) ||
      typeof session.accountId !== 'string' ||
      !session.accountId.trim() ||
      session.accountId.length > 128 ||
      typeof session.sessionId !== 'string' ||
      !session.sessionId.trim() ||
      session.sessionId.length > 128
    ) {
      throw new Error('Assisted testnet Mobile Key session is unavailable');
    }
    const { accountId, sessionId, reviewedDescriptor } = session;
    const scope = scopeDigest([
      'keeper-assisted-testnet-mobile-v1',
      TESTNET4_GENESIS_HASH,
      accountId,
    ]);
    return {
      accountId,
      sessionId,
      reviewedDescriptor,
      scope,
      store: nativeStore(),
      check() {
        const current = authority.getSession(operation);
        if (
          !current ||
          current.accountId !== accountId ||
          current.sessionId !== sessionId ||
          current.reviewedDescriptor !== reviewedDescriptor ||
          current.network !== NetworkType.TESTNET ||
          current.nativeAppId !== trialAppId ||
          current.genesisHash !== TESTNET4_GENESIS_HASH
        ) {
          throw new Error('Assisted testnet Mobile Key session changed');
        }
      },
    };
  }

  type CapturedSession = ReturnType<typeof capture>;

  async function withBackup<T>(
    operation: 'backup' | 'restore',
    expected: BackupExpectation,
    transport: BackupTransport,
    perform: (
      session: CapturedSession,
      bound: ReturnType<typeof bindPolicy>,
      backup: PreviewBackupExpectation,
      read: () => Promise<string | null>
    ) => Promise<T>
  ): Promise<T> {
    const session = capture(operation);
    if (expected.descriptor !== session.reviewedDescriptor) {
      throw new Error('Mobile Key requires the independently held wallet descriptor');
    }
    const bound = bindPolicy(session.scope, expected);
    if (!(expected.recoverySecret instanceof Uint8Array) || expected.recoverySecret.length !== 32) {
      throw new Error('Invalid Mobile Key recovery credential');
    }
    if (activeBackupScopes.has(session.scope)) {
      throw new Error('A Mobile Key backup or restore is already in progress');
    }
    const backupId = scopeDigest(['keeper-assisted-testnet-mobile-backup-v1', bound.binding]);
    const backup: PreviewBackupExpectation = {
      policy: bound.policy,
      context: {
        scope: 'recoverable-preview-local-fixture',
        network: NetworkType.TESTNET,
        backupId,
        credentialId: expected.credentialId,
      },
      recoverySecret: Buffer.from(expected.recoverySecret),
    };
    async function read() {
      session.check();
      let record: string | null;
      try {
        record = await transport.read(backupId);
      } catch {
        throw new Error('Mobile Key backup read failed');
      }
      session.check();
      return record;
    }
    activeBackupScopes.add(session.scope);
    try {
      return await perform(session, bound, backup, read);
    } finally {
      activeBackupScopes.delete(session.scope);
      backup.recoverySecret.fill(0);
    }
  }

  return Object.freeze({
    async prepare(): Promise<RecoverableMobileSigner> {
      const session = capture('prepare');
      const seed = decodeNativeBytes(await session.store.prepareSeedBase64(session.scope), 32);
      return withAccount(seed, ({ account, masterFingerprint }) => {
        session.check();
        return publicIdentity(account, masterFingerprint);
      });
    },

    async backup(expected: BackupExpectation, transport: BackupTransport) {
      return withBackup('backup', expected, transport, async (session, bound, backup, read) => {
        const { store, scope } = session;
        const seed = decodeNativeBytes(await store.readSeedBase64(scope, bound.binding), 32);
        try {
          session.check();
          requireIdentity(Buffer.from(seed), bound.mobile);
          const crypto = backupCrypto(store);
          const existing = await read();
          if (existing !== null) {
            await verifyPreviewMobileKeyBackupFixture(existing, backup, crypto);
          } else {
            await writeAndVerifyPreviewMobileKeyBackupFixture(
              seed,
              backup,
              {
                kind: 'local-fixture',
                async write(backupId, encryptedEnvelope) {
                  session.check();
                  await transport.writeIfAbsent(backupId, encryptedEnvelope);
                },
                read,
              },
              crypto
            );
          }
          session.check();
          const boundSeed = decodeNativeBytes(await store.bindSeedBase64(scope, bound.binding), 32);
          const identity = requireIdentity(boundSeed, bound.mobile);
          session.check();
          return identity;
        } finally {
          seed.fill(0);
        }
      });
    },

    /** Authenticate the existing owner file before creating local state on an empty installation. */
    async verifyRecovery(expected: BackupExpectation, transport: BackupTransport) {
      return withBackup('restore', expected, transport, async (session, bound, backup, read) => {
        const encrypted = await read();
        if (!encrypted) throw new Error('Mobile Key backup is unavailable');
        await verifyPreviewMobileKeyBackupFixture(encrypted, backup, backupCrypto(session.store));
        session.check();
        return bound.mobile.masterFingerprint;
      });
    },

    async restore(expected: BackupExpectation, transport: BackupTransport) {
      return withBackup('restore', expected, transport, async (session, bound, backup, read) => {
        const encrypted = await read();
        if (encrypted === null) throw new Error('Mobile Key backup is missing');
        const crypto = backupCrypto(session.store);
        let seed: Buffer | undefined;
        try {
          await verifyPreviewMobileKeyBackupFixture(encrypted, backup, {
            ...crypto,
            async decrypt(...args) {
              const plaintext = await crypto.decrypt(...args);
              // Keep a private copy until the existing validator finishes checking every binding,
              // including that the decrypted seed really derives the independently held tpub.
              seed = Buffer.from(plaintext);
              return plaintext;
            },
          });
          if (!seed) throw new Error('Mobile Key backup has no authenticated seed');
          session.check();
          await session.store.restoreSeedBase64(
            session.scope,
            bound.binding,
            seed.toString('base64')
          );
          session.check();
          const readback = decodeNativeBytes(
            await session.store.readBoundSeedBase64(session.scope, bound.binding),
            32
          );
          try {
            if (!readback.equals(seed)) throw new Error('Restored Mobile Key readback changed');
            const identity = requireIdentity(readback, bound.mobile);
            session.check();
            return identity;
          } finally {
            readback.fill(0);
          }
        } finally {
          seed?.fill(0);
        }
      });
    },

    /** Read the bound native identity before showing a deposit address. */
    async inspect(expected: PolicyExpectation): Promise<RecoverableMobileSigner> {
      const session = capture('inspect');
      if (expected.descriptor !== session.reviewedDescriptor) {
        throw new Error('Mobile Key requires the independently held wallet descriptor');
      }
      const { binding, mobile } = bindPolicy(session.scope, expected);
      const seed = decodeNativeBytes(
        await session.store.readBoundSeedBase64(session.scope, binding), 32
      );
      try {
        session.check();
        return requireIdentity(seed, mobile);
      } finally {
        seed.fill(0);
      }
    },

    async sign(request: SignRequest): Promise<string> {
      const session = capture('sign');
      if (request.descriptor !== session.reviewedDescriptor) {
        throw new Error('Mobile Key requires the independently held wallet descriptor');
      }
      const { policy, descriptor, binding, mobile } = bindPolicy(session.scope, request);
      const { psbt, outputs, feeSats, locators } = prepareSignature(request, policy);
      const intent = Object.freeze({
        accountId: session.accountId,
        sessionId: session.sessionId,
        descriptor,
        psbt,
        psbtSha256: digest(Buffer.from(psbt, 'base64')),
        outputs,
        feeSats,
      });
      if ((await authority.approveSignature(intent)) !== true) {
        throw new Error('Exact testnet Mobile signature was not approved');
      }
      session.check();
      const seed = decodeNativeBytes(
        await session.store.readBoundSeedBase64(session.scope, binding),
        32
      );
      try {
        session.check();
        const signed = signInputs(psbt, locators, seed, mobile);
        session.check();
        return signed;
      } finally {
        seed.fill(0);
      }
    },
  });
}
