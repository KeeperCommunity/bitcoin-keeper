import { address, networks, Transaction } from 'bitcoinjs-lib';
import { NetworkType, TxPriority } from 'src/services/wallets/enums';
import type { SendAndReceiveState } from 'src/store/reducers/send_and_receive';
import { matchesDraft, matchesReceipt } from 'src/services/wallets/operations/signerReceipt';
import { updatePSBTEnvelops, UpdatePSBTPayload } from 'src/store/reducers/send_and_receive';
import { store } from 'src/store/store';
import { matchesReview, SendReview } from '../Send/sendReview';

// Resolve the local envelope at receipt time. Never use a PSBT, txid or
// transaction description from the incoming message as the expected payment.
export function checkedSignerUpdate(payload: UpdatePSBTPayload) {
  const { settings, sendAndReceive } = store.getState();
  const { cachedTxid, serializedPSBTEnvelops } = sendAndReceive.sendPhaseTwo;
  const envelope = serializedPSBTEnvelops?.find((item) => item.xfp === payload.xfp);
  // Digest-only devices add signatures to the existing local PSBT in transferST3.
  const receipt =
    payload.signingPayload?.length && payload.signedSerializedPSBT == null && !payload.txHex
      ? { signedSerializedPSBT: envelope?.serializedPSBT }
      : payload;
  if (!matchesReceipt(envelope, cachedTxid, settings.bitcoinNetworkType, receipt)) {
    throw new Error('Signed transaction does not match the reviewed draft');
  }
  return updatePSBTEnvelops(payload);
}

// Phase one has unaddressed change. Phase two assigns its local address and
// sorts outputs. Reconcile that exact payment with the visible confirmation.
export function matchesConfirmation(
  draft: SendAndReceiveState,
  priority: TxPriority,
  visible: SendReview,
  vaultId: string,
  network: NetworkType
) {
  try {
    const { serializedPSBTEnvelops: envelopes, cachedTxid, cachedTxPriority } = draft.sendPhaseTwo;
    if (
      priority !== cachedTxPriority ||
      !matchesReview(draft, priority, visible) ||
      !matchesDraft(envelopes, cachedTxid, vaultId, network)
    )
      return false;
    const { unsignedHex, changeAddress } = envelopes[0].review;
    const tx = Transaction.fromHex(unsignedHex);
    const { inputs, outputs } =
      priority === TxPriority.CUSTOM
        ? draft.customPrioritySendPhaseOne.outputs.customTxPrerequisites[priority]
        : draft.sendPhaseOne.outputs.txPrerequisites[priority];
    const chain = network === NetworkType.TESTNET ? networks.testnet : networks.bitcoin;
    const expected = outputs.map((out) => ({
      address: out.address || changeAddress,
      value: out.value,
    }));
    expected.sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
    return (
      tx.ins.length === inputs.length &&
      inputs.every(
        (input, i) =>
          tx.ins[i].index === input.vout &&
          Buffer.from(tx.ins[i].hash).reverse().toString('hex') === input.txId.toLowerCase()
      ) &&
      tx.outs.length === expected.length &&
      expected.every(
        (out, i) =>
          tx.outs[i].value === out.value &&
          tx.outs[i].script.equals(address.toOutputScript(out.address, chain))
      )
    );
  } catch {
    return false;
  }
}
