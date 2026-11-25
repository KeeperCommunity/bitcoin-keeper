import BIP32Factory from 'bip32';
import bitcoinMessage from 'bitcoinjs-message';
import * as bitcoin from 'bitcoinjs-lib';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';

const bip32 = BIP32Factory(ecc);

export const COLDCARD_OWNERSHIP_PURPOSE = "m/48'/1'";
export const COLDCARD_OWNERSHIP_CHILD = '0/0';
const CHALLENGE_PREFIX = 'Keeper Assisted TESTNET ownership, NO SPEND';
const TOKEN_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

type ColdcardGenericExport = {
  account: number;
  chain: string;
  xfp: string;
  bip48_2: { deriv: string; xpub: string };
};

export type ColdcardOwnershipSignature = {
  message: string;
  address: string;
  signature: string;
  account?: number;
  derivationPath?: string;
  masterFingerprint?: string;
};

export type ColdcardOwnershipChallenge = {
  accountId: string;
  sessionId: string;
  account: number;
  message: string;
  address: string;
  derivationPath: string;
  masterFingerprint: string;
  createdAt: number;
};

type ChallengeOptions = {
  accountId: string;
  sessionId: string;
  now?: number;
  randomBytes?: (size: number) => Uint8Array;
};

const normalizeFingerprint = (fingerprint: string) => fingerprint.toUpperCase();

const secureRandomBytes = (size: number): Uint8Array => {
  const cryptoObject = globalThis.crypto;
  if (!cryptoObject?.getRandomValues) throw new Error('Secure randomness is unavailable');
  return cryptoObject.getRandomValues(new Uint8Array(size));
};

const assertToken = (name: string, value: string) => {
  if (!TOKEN_PATTERN.test(value)) throw new Error(`Invalid ${name}`);
};

/** Validates the canonical Coldcard Generic JSON account export used by Keeper. */
export const validateColdcardOwnershipExport = (data: unknown): ColdcardGenericExport => {
  if (!data || typeof data !== 'object') throw new Error('Invalid Coldcard export');
  const candidate = data as Partial<ColdcardGenericExport>;
  const account = candidate.account;
  const bip48 = candidate.bip48_2;
  if (
    typeof account !== 'number' ||
    !Number.isSafeInteger(account) ||
    account < 0 ||
    account > 0x7fffffff
  )
    throw new Error('Invalid Coldcard account');
  if (candidate.chain !== 'XTN') throw new Error('Coldcard export is not testnet');
  if (!candidate.xfp || !/^[0-9a-fA-F]{8}$/.test(candidate.xfp))
    throw new Error('Invalid Coldcard master fingerprint');
  const expectedPath = `${COLDCARD_OWNERSHIP_PURPOSE}/${account}'/2'`;
  if (!bip48 || typeof bip48.deriv !== 'string' || bip48.deriv.replace(/h/g, "'") !== expectedPath)
    throw new Error('Coldcard BIP48 account path does not match export account');
  if (typeof bip48.xpub !== 'string') throw new Error('Missing Coldcard BIP48 account xpub');
  try {
    const node = bip32.fromBase58(bip48.xpub, bitcoin.networks.testnet);
    if (!node.isNeutered() || node.depth !== 4 || node.index !== 0x80000002) throw new Error();
  } catch (_) {
    throw new Error('Invalid Coldcard testnet BIP48 account xpub');
  }
  return {
    account,
    chain: 'XTN',
    xfp: candidate.xfp,
    bip48_2: { deriv: expectedPath, xpub: bip48.xpub },
  };
};

export const createColdcardOwnershipChallenge = (
  genericExport: unknown,
  options: ChallengeOptions
): ColdcardOwnershipChallenge => {
  const data = validateColdcardOwnershipExport(genericExport);
  assertToken('account id', options.accountId);
  assertToken('session id', options.sessionId);
  const nonce = Buffer.from((options.randomBytes || secureRandomBytes)(32));
  if (nonce.length !== 32) throw new Error('Ownership nonce must be 32 bytes');
  const child = bip32
    .fromBase58(data.bip48_2.xpub, bitcoin.networks.testnet)
    .derivePath(COLDCARD_OWNERSHIP_CHILD);
  const address = bitcoin.payments.p2pkh({
    pubkey: child.publicKey,
    network: bitcoin.networks.testnet,
  }).address;
  if (!address) throw new Error('Unable to derive ownership address');
  const createdAt = options.now ?? Date.now();
  // Coldcard signs one ASCII line of at most 240 characters. Bind the complete
  // account/session/export without exposing account identifiers on removable media.
  const binding = bitcoin.crypto
    .sha256(
      Buffer.from(
        JSON.stringify([
          options.accountId,
          options.sessionId,
          data.xfp.toUpperCase(),
          data.bip48_2.deriv,
          data.bip48_2.xpub,
        ])
      )
    )
    .toString('hex');
  const message = [CHALLENGE_PREFIX, binding, nonce.toString('hex')].join(' ');
  return {
    accountId: options.accountId,
    sessionId: options.sessionId,
    account: data.account,
    message,
    address,
    derivationPath: `${data.bip48_2.deriv}/${COLDCARD_OWNERSHIP_CHILD}`,
    masterFingerprint: normalizeFingerprint(data.xfp),
    createdAt,
  };
};

export const verifyColdcardOwnershipSignature = (
  challenge: ColdcardOwnershipChallenge,
  response: ColdcardOwnershipSignature
): boolean => {
  if (!response || response.message !== challenge.message || response.address !== challenge.address)
    throw new Error('Unsolicited or mismatched Coldcard ownership signature');
  if (response.account !== undefined && response.account !== challenge.account)
    throw new Error('Coldcard account metadata mismatch');
  if (response.derivationPath !== undefined && response.derivationPath !== challenge.derivationPath)
    throw new Error('Coldcard derivation metadata mismatch');
  if (
    response.masterFingerprint !== undefined &&
    normalizeFingerprint(response.masterFingerprint) !== challenge.masterFingerprint
  )
    throw new Error('Coldcard fingerprint metadata mismatch');
  if (
    typeof response.signature !== 'string' ||
    !/^[A-Za-z0-9+/]{87}=$/.test(response.signature) ||
    Buffer.from(response.signature, 'base64')[0] < 31 ||
    Buffer.from(response.signature, 'base64')[0] > 34
  )
    throw new Error('Missing Coldcard ownership signature');
  const verified = bitcoinMessage.verify(
    challenge.message,
    challenge.address,
    response.signature,
    bitcoin.networks.testnet.messagePrefix,
    false
  );
  if (!verified) throw new Error('Invalid Coldcard ownership signature');
  return true;
};

/** Parses Coldcard's generic signed-message file without accepting extra metadata. */
export const parseColdcardOwnershipSignature = (
  challenge: ColdcardOwnershipChallenge,
  signedMessage: string
): ColdcardOwnershipSignature => {
  const lines = signedMessage.trimEnd().replace(/\r\n/g, '\n').split('\n');
  if (
    lines.length !== 6 ||
    lines[0] !== '-----BEGIN BITCOIN SIGNED MESSAGE-----' ||
    lines[1] !== challenge.message ||
    lines[2] !== '-----BEGIN BITCOIN SIGNATURE-----' ||
    lines[5] !== '-----END BITCOIN SIGNATURE-----'
  ) {
    throw new Error('Invalid or unsolicited Coldcard signature payload');
  }
  return { message: lines[1], address: lines[3], signature: lines[4] };
};

/** A one-shot verifier prevents a valid response from being replayed in the same session. */
export class ColdcardOwnershipProofSession {
  private consumed = false;

  constructor(readonly challenge: ColdcardOwnershipChallenge) {}

  verify(response: ColdcardOwnershipSignature, now = Date.now()): boolean {
    if (this.consumed) throw new Error('Coldcard ownership challenge already consumed');
    if (
      !Number.isFinite(now) ||
      now < this.challenge.createdAt ||
      now - this.challenge.createdAt > 15 * 60 * 1000
    ) {
      throw new Error('Coldcard ownership challenge expired');
    }
    const verified = verifyColdcardOwnershipSignature(this.challenge, response);
    this.consumed = true;
    return verified;
  }
}
