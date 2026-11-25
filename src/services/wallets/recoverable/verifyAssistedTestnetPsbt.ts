import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import ecc from '../operations/taproot-utils/noble_ecc';
import { buildRecoverablePolicyReview, type RecoverablePolicyDraftInput } from './policyDraft';

const bip32 = BIP32Factory(ecc);
const network = bitcoin.networks.testnet;
const { SIGHASH_ALL } = bitcoin.Transaction;

export interface AssistedTestnetPrevout {
  transactionId: string;
  outputIndex: number;
  satoshis: number;
  scriptPubKey: Buffer;
  isChange: boolean;
  addressIndex: number;
}

type AssistedFundingInput = AssistedTestnetPrevout & { previousTransaction: Buffer };

function testnetAccounts(policy: RecoverablePolicyDraftInput) {
  const review = buildRecoverablePolicyReview(policy);
  if (review.inheritance !== null || !review.baseVaultScheme) {
    throw new Error('Assisted signing requires a plain testnet 2-of-3 policy');
  }
  return review.base.signers.map((signer) => ({
    ...signer,
    account: bip32.fromBase58(signer.xpub, network),
  }));
}

function inputPolicy(
  accounts: ReturnType<typeof testnetAccounts>,
  input: bitcoin.Transaction['ins'][number],
  prevout: AssistedTestnetPrevout
) {
  const txid = Buffer.from(input.hash).reverse().toString('hex');
  if (
    !prevout ||
    prevout.transactionId !== txid ||
    prevout.outputIndex !== input.index ||
    !Number.isSafeInteger(prevout.satoshis) ||
    prevout.satoshis <= 0 ||
    typeof prevout.isChange !== 'boolean' ||
    !Number.isSafeInteger(prevout.addressIndex) ||
    prevout.addressIndex < 0 ||
    prevout.addressIndex >= 0x80000000
  ) {
    throw new Error('Input does not match a verified testnet prevout');
  }
  const branch = prevout.isChange ? 1 : 0;
  const derivations = accounts.map(({ account, masterFingerprint, derivationPath }) => ({
    pubkey: Buffer.from(account.derive(branch).derive(prevout.addressIndex).publicKey),
    masterFingerprint: Buffer.from(masterFingerprint, 'hex'),
    path: `${derivationPath}/${branch}/${prevout.addressIndex}`,
  }));
  const pubkeys = derivations.map(({ pubkey }) => pubkey).sort(Buffer.compare);
  if (pubkeys[0].equals(pubkeys[1]) || pubkeys[1].equals(pubkeys[2])) {
    throw new Error('Derived policy keys must be distinct');
  }
  const redeem = bitcoin.payments.p2ms({ m: 2, pubkeys, network });
  const payment = bitcoin.payments.p2wsh({ redeem, network });
  if (
    !redeem.output ||
    !payment.output ||
    !Buffer.isBuffer(prevout.scriptPubKey) ||
    !prevout.scriptPubKey.equals(payment.output)
  ) {
    throw new Error('PSBT input does not match the enrolled wallet and verified prevout');
  }
  return { txid, witnessScript: redeem.output, script: payment.output, derivations };
}

function previousOutputMatches(
  previousTransaction: Buffer,
  input: bitcoin.Transaction['ins'][number],
  prevout: AssistedTestnetPrevout
): boolean {
  const previous = bitcoin.Transaction.fromBuffer(previousTransaction);
  const output = previous.outs[input.index];
  return (
    previous.getHash().equals(input.hash) &&
    output?.value === prevout.satoshis &&
    output.script.equals(prevout.scriptPubKey)
  );
}

/** Add the exact enrolled-policy data required by the isolated service before Mobile signs. */
export function prepareAssistedTestnetPsbt({
  policy,
  unsignedPsbt,
  prevouts,
}: {
  policy: RecoverablePolicyDraftInput;
  unsignedPsbt: string;
  prevouts: readonly AssistedFundingInput[];
}): string {
  const accounts = testnetAccounts(policy);
  const psbt = bitcoin.Psbt.fromBase64(unsignedPsbt, { network });
  const transaction = bitcoin.Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer());
  if (transaction.ins.length === 0 || prevouts.length !== transaction.ins.length) {
    throw new Error('The approved transaction needs a verified prevout for every input');
  }

  for (const [index, txInput] of transaction.ins.entries()) {
    const prevout = prevouts[index];
    const { witnessScript, script, derivations } = inputPolicy(accounts, txInput, prevout);
    if (!previousOutputMatches(prevout.previousTransaction, txInput, prevout)) {
      throw new Error('PSBT previous transaction conflicts with the verified prevout');
    }
    const input = psbt.data.inputs[index];
    if (
      input.partialSig !== undefined ||
      input.finalScriptSig !== undefined ||
      input.finalScriptWitness !== undefined ||
      input.tapKeySig !== undefined ||
      input.tapScriptSig !== undefined ||
      input.tapLeafScript !== undefined ||
      input.tapBip32Derivation !== undefined ||
      input.tapInternalKey !== undefined ||
      input.tapMerkleRoot !== undefined ||
      (input.sighashType !== undefined && input.sighashType !== SIGHASH_ALL) ||
      (input.redeemScript && !input.redeemScript.equals(script)) ||
      (input.witnessScript && !input.witnessScript.equals(witnessScript)) ||
      (input.witnessUtxo &&
        (!input.witnessUtxo.script.equals(script) ||
          input.witnessUtxo.value !== prevout.satoshis)) ||
      (input.nonWitnessUtxo && !input.nonWitnessUtxo.equals(prevout.previousTransaction))
    ) {
      throw new Error('Existing PSBT input data conflicts with the verified native SegWit input');
    }
    for (const existing of input.bip32Derivation ?? []) {
      if (
        !derivations.some(
          ({ pubkey, path, masterFingerprint }) =>
            pubkey.equals(existing.pubkey) &&
            path === existing.path &&
            masterFingerprint.equals(existing.masterFingerprint)
        )
      ) {
        throw new Error('Existing PSBT key derivation conflicts with the enrolled policy');
      }
    }
    // Keeper's ordinary PSBT may carry the P2WSH program in both script fields.
    // The testnet service requires a native SegWit input without a redeemScript.
    delete input.redeemScript;
    input.nonWitnessUtxo = prevout.previousTransaction;
    input.witnessUtxo = { script, value: prevout.satoshis };
    input.witnessScript = witnessScript;
    input.bip32Derivation = derivations;
  }
  return psbt.toBase64();
}

/**
 * Compare the signer response with a Mobile-signed, user-approved PSBT and
 * the independently verified prevouts for its enrolled testnet wallet.
 * The caller establishes account, enrollment, chain and authorization
 * before calling this check. It does not sign, finalize or broadcast.
 */
export function verifyAssistedTestnetPsbt({
  policy,
  approvedPsbt,
  returnedPsbt,
  prevouts,
  secondSigner,
}: {
  policy: RecoverablePolicyDraftInput;
  approvedPsbt: string;
  returnedPsbt: string;
  prevouts: readonly AssistedTestnetPrevout[];
  secondSigner: 'server' | 'hardware';
}): string {
  if (secondSigner !== 'server' && secondSigner !== 'hardware') {
    throw new Error('An expected second signer is required');
  }
  const accounts = testnetAccounts(policy);

  const approved = bitcoin.Psbt.fromBase64(approvedPsbt, { network });
  const returned = bitcoin.Psbt.fromBase64(returnedPsbt, { network });
  const unsignedBytes = approved.data.globalMap.unsignedTx.toBuffer();
  if (!unsignedBytes.equals(returned.data.globalMap.unsignedTx.toBuffer())) {
    throw new Error('Signer response changed the approved transaction');
  }
  const transaction = bitcoin.Transaction.fromBuffer(unsignedBytes);
  if (transaction.ins.length === 0 || prevouts.length !== transaction.ins.length) {
    throw new Error('The approved transaction needs a verified prevout for every input');
  }

  const withoutReturnedSignatures = returned.clone();
  const seenOutpoints = new Set<string>();
  for (const [index, txInput] of transaction.ins.entries()) {
    const prevout = prevouts[index];
    const {
      txid: transactionId,
      script,
      witnessScript,
      derivations,
    } = inputPolicy(accounts, txInput, prevout);
    const outpoint = `${transactionId}:${txInput.index}`;
    if (seenOutpoints.has(outpoint)) {
      throw new Error('Input does not match a distinct verified testnet prevout');
    }
    seenOutpoints.add(outpoint);

    const [mobileKey, hardwareKey, serverKey] = derivations.map(({ pubkey }) => pubkey);
    const input = approved.data.inputs[index];
    if (
      !input.witnessScript?.equals(witnessScript) ||
      !input.witnessUtxo?.script.equals(script) ||
      input.witnessUtxo.value !== prevout.satoshis ||
      input.finalScriptSig !== undefined ||
      input.finalScriptWitness !== undefined ||
      (input.sighashType !== undefined && input.sighashType !== SIGHASH_ALL)
    ) {
      throw new Error('PSBT input does not match the enrolled wallet and verified prevout');
    }
    if (input.nonWitnessUtxo && !previousOutputMatches(input.nonWitnessUtxo, txInput, prevout)) {
      throw new Error('PSBT previous transaction conflicts with the verified prevout');
    }

    const original = input.partialSig;
    const signed = returned.data.inputs[index].partialSig;
    if (original?.length !== 1 || !original[0].pubkey.equals(mobileKey) || signed?.length !== 2) {
      throw new Error('Each input needs the original Mobile signature and one second signature');
    }
    const expectedKey = secondSigner === 'server' ? serverKey : hardwareKey;
    const mobile = signed.find(({ pubkey }) => pubkey.equals(mobileKey));
    const other = signed.find(({ pubkey }) => pubkey.equals(expectedKey));
    if (!mobile?.signature.equals(original[0].signature) || !other) {
      throw new Error('Signer response replaced the Mobile signature or used another signer');
    }
    const hash = transaction.hashForWitnessV0(index, witnessScript, prevout.satoshis, SIGHASH_ALL);
    for (const partial of [mobile, other]) {
      const { signature, hashType } = bitcoin.script.signature.decode(partial.signature);
      if (hashType !== SIGHASH_ALL || !ecc.verify(hash, partial.pubkey, signature, true)) {
        throw new Error('Assisted PSBT contains an invalid or unapproved signature');
      }
    }
    withoutReturnedSignatures.data.inputs[index].partialSig = original;
  }

  if (!withoutReturnedSignatures.toBuffer().equals(approved.toBuffer())) {
    throw new Error('Signer response changed approved PSBT metadata');
  }
  return returned.toBase64();
}
