import { Buffer } from 'buffer';
import { TurboModuleRegistry, type TurboModule } from 'react-native';
import { equalBytes } from '@noble/curves/utils.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { decrypt, hash512 } from '../utils/service-utilities/encryption';

type Metadata = Record<string, unknown>;
type LegacyCredential = {
  hash: string;
  enc_key: string;
  pubKey?: string;
} & Metadata;
type VersionedCredential = {
  version: 1;
  salt: string;
  verifier: string;
  key: string;
  pubKey?: string;
  metadata?: Metadata;
};
export type CredentialRecord = LegacyCredential | VersionedCredential;

interface NativeRandom extends TurboModule {
  getRandomBase64(byteLength: number): string;
}

// OWASP scrypt cost (32 MiB, p=3). Work factors belong to the version,
// never to data supplied by a stored record.
const SCRYPT_V1 = { N: 2 ** 15, r: 8, p: 3, dkLen: 32, maxmem: 33 * 1024 * 1024 };
const MAX_RECORD_LENGTH = 16 * 1024;
const MAX_PUBLIC_KEY_LENGTH = 4096;
const VERSIONED_FIELDS = new Set(['version', 'salt', 'verifier', 'key', 'pubKey', 'metadata']);
const LEGACY_FIELDS = new Set(['hash', 'enc_key', 'pubKey']);
const own = (record: object, field: string) => Object.prototype.hasOwnProperty.call(record, field);
const isObject = (value: unknown): value is Metadata =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isHex = (value: unknown, length: number): value is string =>
  typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
const isBase64 = (value: unknown, limit: number): value is string =>
  typeof value === 'string' &&
  !!value.length &&
  value.length <= limit &&
  Buffer.from(value, 'base64').toString('base64') === value;
const invalidRecord = () => new Error('Saved credential is unavailable');

export const isAppPin = (pin: unknown): pin is string =>
  typeof pin === 'string' && pin.length === 4 && /^[0-9]+$/.test(pin);
export const isRealmKey = (key: unknown): key is string => isHex(key, 64);
export const isBiometricPublicKey = (key: unknown): key is string =>
  isBase64(key, MAX_PUBLIC_KEY_LENGTH);
export const isLegacyCredential = (record: CredentialRecord): record is LegacyCredential =>
  !own(record, 'version');

export function parseCredential(value: string): CredentialRecord {
  if (typeof value !== 'string' || value.length > MAX_RECORD_LENGTH) throw invalidRecord();
  let record: unknown;
  try {
    record = JSON.parse(value);
  } catch {
    throw invalidRecord();
  }
  // Both writers use JSON.stringify. The round trip excludes duplicate members
  // and ambiguous encodings before the format discriminator is examined.
  if (
    !isObject(record) ||
    JSON.stringify(record) !== value ||
    (own(record, 'pubKey') && !isBiometricPublicKey(record.pubKey))
  )
    throw invalidRecord();
  if (own(record, 'version')) {
    if (
      record.version !== 1 ||
      !own(record, 'salt') ||
      !own(record, 'verifier') ||
      !own(record, 'key') ||
      !isHex(record.salt, 32) ||
      !isHex(record.verifier, 64) ||
      !isRealmKey(record.key) ||
      (own(record, 'metadata') && !isObject(record.metadata)) ||
      Object.keys(record).some((field) => !VERSIONED_FIELDS.has(field))
    )
      throw invalidRecord();
    return record as VersionedCredential;
  }
  if (
    !own(record, 'hash') ||
    !own(record, 'enc_key') ||
    !isHex(record.hash, 128) ||
    !isBase64(record.enc_key, 128) ||
    record.enc_key.length !== 128 ||
    Buffer.from(record.enc_key, 'base64').toString('latin1', 0, 8) !== 'Salted__' ||
    Object.keys(record).some((field) => VERSIONED_FIELDS.has(field) && !LEGACY_FIELDS.has(field))
  )
    throw invalidRecord();
  return record as LegacyCredential;
}

const derive = (pin: string, salt: string, isCurrent: () => boolean) =>
  scryptAsync(pin, hexToBytes(salt), {
    ...SCRYPT_V1,
    onProgress() {
      if (!isCurrent()) throw new Error('Credential request changed');
    },
  });

export async function matchesPin(record: CredentialRecord, pin: string, isCurrent: () => boolean) {
  if (!isAppPin(pin)) return false;
  if (isLegacyCredential(record))
    return equalBytes(hexToBytes(hash512(pin)), hexToBytes(record.hash));
  const actual = await derive(pin, record.salt, isCurrent);
  try {
    return equalBytes(actual, hexToBytes(record.verifier));
  } finally {
    actual.fill(0);
  }
}

export function realmKey(record: CredentialRecord) {
  // Legacy Keychain records already store both the wrapping material and
  // the ciphertext. Unwrap only after PIN or biometric authentication.
  try {
    const key = isLegacyCredential(record) ? decrypt(record.hash, record.enc_key) : record.key;
    if (isRealmKey(key)) return key;
  } catch {
    // Never surface crypto-library details for an invalid legacy wrap.
  }
  throw invalidRecord();
}

const randomHex = (length: number) => {
  // The library's global polyfill has a debugger-only Math.random fallback.
  // Call its installed OS-backed module directly and fail if it is unavailable.
  const native = TurboModuleRegistry.getEnforcing<NativeRandom>('RNGetRandomValues');
  const base64 = native.getRandomBase64(length);
  if (!isBase64(base64, Math.ceil(length / 3) * 4)) throw invalidRecord();
  const random = Buffer.from(base64, 'base64');
  if (random.length !== length) throw invalidRecord();
  const hex = bytesToHex(random);
  random.fill(0);
  return hex;
};

export const generateRealmKey = () => randomHex(32);

export const credentialFingerprint = (serializedRecord: string) =>
  bytesToHex(sha256(utf8ToBytes(serializedRecord)));
export const generateSetupId = () => randomHex(16);

export async function newCredential(
  pin: string,
  key: string,
  isCurrent: () => boolean,
  previous?: CredentialRecord
): Promise<VersionedCredential> {
  if (!isAppPin(pin) || !isRealmKey(key)) throw invalidRecord();
  const salt = randomHex(16);
  const derived = await derive(pin, salt, isCurrent);
  const verifier = bytesToHex(derived);
  derived.fill(0);

  const next: VersionedCredential = { version: 1, salt, verifier, key };
  if (previous?.pubKey) next.pubKey = previous.pubKey;
  if (previous) {
    const metadata = isLegacyCredential(previous)
      ? Object.fromEntries(Object.entries(previous).filter(([field]) => !LEGACY_FIELDS.has(field)))
      : previous.metadata;
    if (metadata && Object.keys(metadata).length) next.metadata = metadata;
  }
  return next;
}
