import BIP32Factory from 'bip32';
import bitcoinMessage from 'bitcoinjs-message';
import * as bitcoin from 'bitcoinjs-lib';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';

import {
  ColdcardOwnershipProofSession,
  createColdcardOwnershipChallenge,
  parseColdcardOwnershipSignature,
  validateColdcardOwnershipExport,
  verifyColdcardOwnershipSignature,
} from 'src/hardware/coldcard/ownershipProof';

const bip32 = BIP32Factory(ecc);
const root = bip32.fromSeed(Buffer.alloc(32, 7), bitcoin.networks.testnet);
const account = root.derivePath("m/48'/1'/6'/2'");
const genericExport = {
  account: 6,
  chain: 'XTN',
  xfp: root.fingerprint.toString('hex'),
  bip48_2: { deriv: "m/48'/1'/6'/2'", xpub: account.neutered().toBase58() },
};
const options = {
  accountId: 'assisted-42',
  sessionId: 'session-99',
  now: 1234,
  randomBytes: (size: number) => new Uint8Array(size).fill(0xa5),
};

const sign = (message: string) =>
  bitcoinMessage
    .sign(
      message,
      account.derivePath('0/0').privateKey,
      true,
      bitcoin.networks.testnet.messagePrefix
    )
    .toString('base64');

describe('Coldcard assisted-testnet ownership proof', () => {
  it('creates a no-spend, account/session-specific challenge for BIP48 /0/0', () => {
    const challenge = createColdcardOwnershipChallenge(genericExport, options);

    expect(challenge.message).toContain('NO SPEND');
    expect(challenge.message).toMatch(/^[ -~]{1,240}$/);
    expect(
      createColdcardOwnershipChallenge(genericExport, { ...options, sessionId: 'other' }).message
    ).not.toBe(challenge.message);
    expect(
      createColdcardOwnershipChallenge(genericExport, { ...options, accountId: 'other' }).message
    ).not.toBe(challenge.message);
    expect(challenge.derivationPath).toBe("m/48'/1'/6'/2'/0/0");
    expect(challenge.address).toMatch(/^[mn]/);
    expect(challenge.createdAt).toBe(1234);
  });

  it('verifies a compressed testnet P2PKH Bitcoin Signed Message', () => {
    const challenge = createColdcardOwnershipChallenge(genericExport, options);
    expect(
      verifyColdcardOwnershipSignature(challenge, {
        message: challenge.message,
        address: challenge.address,
        signature: sign(challenge.message),
        account: challenge.account,
        derivationPath: challenge.derivationPath,
        masterFingerprint: challenge.masterFingerprint.toLowerCase(),
      })
    ).toBe(true);
  });

  it('refuses unsolicited responses and metadata mismatches', () => {
    const challenge = createColdcardOwnershipChallenge(genericExport, options);
    const signature = sign(challenge.message);

    expect(() =>
      verifyColdcardOwnershipSignature(challenge, {
        message: `${challenge.message} changed`,
        address: challenge.address,
        signature,
      })
    ).toThrow('Unsolicited');
    expect(() =>
      verifyColdcardOwnershipSignature(challenge, {
        message: challenge.message,
        address: challenge.address,
        signature,
        derivationPath: "m/48'/1'/7'/2'/0/0",
      })
    ).toThrow('derivation metadata mismatch');
  });

  it('rejects non-testnet and account/path-mismatched generic exports', () => {
    expect(() => validateColdcardOwnershipExport({ ...genericExport, chain: 'BTC' })).toThrow(
      'not testnet'
    );
    expect(() =>
      validateColdcardOwnershipExport({
        ...genericExport,
        bip48_2: { ...genericExport.bip48_2, deriv: "m/48'/1'/7'/2'" },
      })
    ).toThrow('path does not match');
  });

  it('consumes the challenge only after a valid proof', () => {
    const challenge = createColdcardOwnershipChallenge(genericExport, options);
    const session = new ColdcardOwnershipProofSession(challenge);
    const response = {
      message: challenge.message,
      address: challenge.address,
      signature: sign(challenge.message),
    };

    expect(session.verify(response, options.now)).toBe(true);
    expect(() => session.verify(response, options.now)).toThrow('already consumed');
  });

  it('accepts only the exact generic Coldcard signature envelope', () => {
    const challenge = createColdcardOwnershipChallenge(genericExport, options);
    const payload = [
      '-----BEGIN BITCOIN SIGNED MESSAGE-----',
      challenge.message,
      '-----BEGIN BITCOIN SIGNATURE-----',
      challenge.address,
      sign(challenge.message),
      '-----END BITCOIN SIGNATURE-----',
    ].join('\n');

    expect(
      verifyColdcardOwnershipSignature(
        challenge,
        parseColdcardOwnershipSignature(challenge, payload)
      )
    ).toBe(true);
    expect(() =>
      parseColdcardOwnershipSignature(challenge, `${payload}\nmetadata=surprise`)
    ).toThrow('unsolicited');
  });
});

it('rejects private keys and accepts the hardened-path spelling used by Coldcard exports', () => {
  expect(() =>
    validateColdcardOwnershipExport({
      ...genericExport,
      bip48_2: { ...genericExport.bip48_2, xpub: account.toBase58() },
    })
  ).toThrow();
  expect(
    validateColdcardOwnershipExport({
      ...genericExport,
      bip48_2: { ...genericExport.bip48_2, deriv: 'm/48h/1h/6h/2h' },
    }).bip48_2.deriv
  ).toBe(genericExport.bip48_2.deriv);
  const c = createColdcardOwnershipChallenge(genericExport, options);
  expect(() =>
    new ColdcardOwnershipProofSession(c).verify(
      { message: c.message, address: c.address, signature: sign(c.message) },
      options.now + 901000
    )
  ).toThrow('expired');
});
