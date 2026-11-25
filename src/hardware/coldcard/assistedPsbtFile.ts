import { Psbt } from 'bitcoinjs-lib';
import { Buffer } from 'buffer';

/** Maximum decoded PSBT size accepted by the assisted file handoff (1 MiB). */
export const MAX_ASSISTED_PSBT_BYTES = 1024 * 1024;

/** Maximum canonical base64 characters needed to represent the decoded limit. */
export const MAX_ASSISTED_PSBT_BASE64_CHARS = 4 * Math.ceil(MAX_ASSISTED_PSBT_BYTES / 3);

const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const assertValidPsbt = (bytes: Buffer): void => {
  try {
    Psbt.fromBuffer(bytes);
  } catch (_) {
    throw new Error('Invalid PSBT file');
  }
};

/** Convert wallet-provided canonical PSBT base64 to the exact BIP174 file bytes. */
export const canonicalPsbtBase64ToBytes = (canonicalBase64: string): Uint8Array => {
  if (
    typeof canonicalBase64 !== 'string' ||
    canonicalBase64.length === 0 ||
    canonicalBase64.length > MAX_ASSISTED_PSBT_BASE64_CHARS ||
    !CANONICAL_BASE64.test(canonicalBase64)
  ) {
    throw new Error('Invalid canonical PSBT base64');
  }

  const bytes = Buffer.from(canonicalBase64, 'base64');
  if (bytes.length > MAX_ASSISTED_PSBT_BYTES || bytes.toString('base64') !== canonicalBase64) {
    throw new Error('Invalid canonical PSBT base64');
  }

  assertValidPsbt(bytes);
  return Uint8Array.from(bytes);
};

/** Decode a bounded raw-binary or canonical-base64 .psbt file to canonical base64. */
export const assistedPsbtFileToCanonicalBase64 = (file: Uint8Array | string): string => {
  if (typeof file === 'string') {
    canonicalPsbtBase64ToBytes(file);
    return file;
  }

  if (!(file instanceof Uint8Array) || file.length === 0 || file.length > MAX_ASSISTED_PSBT_BYTES) {
    throw new Error('Invalid PSBT file');
  }

  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  assertValidPsbt(bytes);
  return bytes.toString('base64');
};
