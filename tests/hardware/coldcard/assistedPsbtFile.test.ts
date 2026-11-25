import { networks, Psbt } from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import {
  assistedPsbtFileToCanonicalBase64,
  canonicalPsbtBase64ToBytes,
  MAX_ASSISTED_PSBT_BASE64_CHARS,
  MAX_ASSISTED_PSBT_BYTES,
} from 'src/hardware/coldcard/assistedPsbtFile';

const makeSoftwarePsbt = (): Buffer => {
  const psbt = new Psbt({ network: networks.testnet });
  psbt.addInput({ hash: Buffer.alloc(32, 1), index: 0 });
  psbt.addOutput({ script: Buffer.from([0x51]), value: 1 });
  psbt.addUnknownKeyValToGlobal({ key: Buffer.from([0xfc, 0x01]), value: Buffer.from([0, 255]) });
  return psbt.toBuffer();
};

describe('Coldcard assisted PSBT file adapter', () => {
  const rawPsbt = makeSoftwarePsbt();
  const canonicalBase64 = rawPsbt.toString('base64');

  test('exports canonical base64 as byte-for-byte identical BIP174 data', () => {
    const exported = canonicalPsbtBase64ToBytes(canonicalBase64);

    expect(Buffer.from(exported).equals(rawPsbt)).toBe(true);
    expect(Buffer.from(exported.subarray(0, 5)).toString('hex')).toBe('70736274ff');
  });

  test('imports raw binary and canonical base64 without changing the payload', () => {
    expect(assistedPsbtFileToCanonicalBase64(new Uint8Array(rawPsbt))).toBe(canonicalBase64);
    expect(assistedPsbtFileToCanonicalBase64(canonicalBase64)).toBe(canonicalBase64);
  });

  test.each([`${canonicalBase64}=`, `\n${canonicalBase64}`, `-${canonicalBase64.slice(1)}`])(
    'rejects non-canonical base64 before import: %s',
    (encoded) => {
      expect(() => assistedPsbtFileToCanonicalBase64(encoded)).toThrow(
        'Invalid canonical PSBT base64'
      );
    }
  );

  test('rejects malformed and oversized input', () => {
    expect(() => assistedPsbtFileToCanonicalBase64(Buffer.from('psbt\xff'))).toThrow(
      'Invalid PSBT file'
    );
    expect(() => canonicalPsbtBase64ToBytes('cHNidP8=')).toThrow('Invalid PSBT file');
    expect(() =>
      assistedPsbtFileToCanonicalBase64(new Uint8Array(MAX_ASSISTED_PSBT_BYTES + 1))
    ).toThrow('Invalid PSBT file');
    expect(() =>
      canonicalPsbtBase64ToBytes('A'.repeat(MAX_ASSISTED_PSBT_BASE64_CHARS + 1))
    ).toThrow('Invalid canonical PSBT base64');
  });
});
