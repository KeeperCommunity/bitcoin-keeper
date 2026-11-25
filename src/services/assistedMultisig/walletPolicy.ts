import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';
import {
  buildRecoverablePolicyReview,
  type RecoverablePolicyDraftInput,
} from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';

const network = bitcoin.networks.testnet;
const bip32 = BIP32Factory(ecc);
const prefix = 'wsh(sortedmulti(2,';
export const lastAssistedAddressIndex = 1000;

/** Read the enrolled descriptor independently of the retained signer records. */
export function readAssistedWalletPolicy(input: RecoverablePolicyDraftInput, descriptor: string) {
  const review = buildRecoverablePolicyReview(input);
  const [mobile, hardware, server] = review.base.signers;
  if (
    review.inheritance !== null ||
    mobile.origin.kind !== 'device-generated' ||
    hardware.signerType !== SignerType.COLDCARD ||
    !review.base.signers.every((signer) => signer.derivationPath === "m/48'/1'/0'/2'")
  ) {
    throw new Error('The Assisted trial requires the reviewed Testnet4 Coldcard policy');
  }
  const policy: RecoverablePolicyDraftInput = Object.freeze({
    version: review.version,
    network: NetworkType.TESTNET,
    mobile: Object.freeze({ ...mobile, origin: Object.freeze(mobile.origin) }),
    hardware: Object.freeze({ ...hardware, origin: Object.freeze(hardware.origin) }),
    server: Object.freeze({ ...server, origin: Object.freeze(server.origin) }),
  });
  const reference = deriveRecoverableTestnetScriptVector(policy, false, 0);
  if (reference.descriptor !== descriptor) throw new Error('The enrolled descriptor changed');

  const keys = descriptor
    .slice(prefix.length, -11)
    .split(',')
    .map((expression) => {
      const [, fingerprint, origin, xpub] =
        /^\[([0-9A-F]{8})\/(48h\/1h\/0h\/2h)\](tpub[1-9A-HJ-NP-Za-km-z]{107})\/<0;1>\/\*$/.exec(
          expression
        ) ?? [];
      if (!xpub) throw new Error('The enrolled descriptor has an unsupported key');
      const account = bip32.fromBase58(xpub, network);
      const branches = [account.derive(0), account.derive(1)];
      return { fingerprint, path: `m/${origin.replace(/h/g, "'")}`, branches };
    });
  if (keys.length !== 3) throw new Error('The enrolled descriptor has an unsupported threshold');

  function derive(branch: 0 | 1, index: number) {
    if (
      (branch !== 0 && branch !== 1) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > lastAssistedAddressIndex
    ) {
      throw new Error('Invalid Assisted testnet address index');
    }
    const derivations = keys.map(({ branches, fingerprint, path }) => ({
      pubkey: Buffer.from(branches[branch].derive(index).publicKey),
      masterFingerprint: Buffer.from(fingerprint, 'hex'),
      path: `${path}/${branch}/${index}`,
    }));
    const pubkeys = derivations.map(({ pubkey }) => pubkey).sort(Buffer.compare);
    const { OP_2, OP_3, OP_0, OP_CHECKMULTISIG } = bitcoin.opcodes;
    const witnessScript = bitcoin.script.compile([OP_2, ...pubkeys, OP_3, OP_CHECKMULTISIG]);
    const scriptPubKey = bitcoin.script.compile([OP_0, bitcoin.crypto.sha256(witnessScript)]);
    const address = bitcoin.address.fromOutputScript(scriptPubKey, network);
    return { branch, index, address, scriptPubKey, witnessScript, derivations };
  }

  function verify(address: ReturnType<typeof derive>) {
    const expected = deriveRecoverableTestnetScriptVector(
      policy,
      address.branch === 1,
      address.index
    );
    if (
      expected.descriptor !== descriptor ||
      expected.referenceAddress !== address.address ||
      !expected.scriptPubKey.equals(address.scriptPubKey) ||
      !expected.witnessScript.equals(address.witnessScript)
    ) {
      throw new Error('Assisted testnet address does not match the enrolled descriptor');
    }
    return address;
  }

  verify(derive(0, 0));
  return Object.freeze({ descriptor, policy, derive, verify });
}

export type AssistedWalletPolicy = ReturnType<typeof readAssistedWalletPolicy>;
export type AssistedWalletAddress = ReturnType<AssistedWalletPolicy['derive']>;
