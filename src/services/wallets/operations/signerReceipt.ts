import { Psbt, Transaction } from 'bitcoinjs-lib';
import type { SerializedPSBTEnvelop } from '../interfaces';
import type { NetworkType } from '../enums';

type Receipt = { signedSerializedPSBT?: string; txHex?: string };

export function unsignedHex(psbt: Psbt) {
  return psbt.data.globalMap.unsignedTx.toBuffer().toString('hex');
}

// Only unlocking data may differ. Re-serialize the parsed transaction to compare
// every outpoint, sequence and ordered output (including change), version and locktime.
function matchesRaw(hex: string, expected: string) {
  if (typeof hex !== 'string' || !hex) return false;
  const tx = Transaction.fromHex(hex);
  if (tx.toHex() !== hex.toLowerCase() || !tx.ins.length || !tx.outs.length) return false;
  for (const input of tx.ins) {
    if (!input.script.length && !input.witness.length) return false;
    input.script = Buffer.alloc(0);
    input.witness = [];
  }
  return tx.toHex() === expected;
}

export function matchesReceipt(
  envelope: SerializedPSBTEnvelop,
  cachedTxid: string,
  network: NetworkType,
  receipt: Receipt
) {
  const review = envelope?.review;
  try {
    return (
      !!review?.unsignedHex &&
      !!review.vaultId &&
      !!network &&
      network === review.network &&
      !!cachedTxid &&
      cachedTxid === review.cachedTxid &&
      !!(receipt.signedSerializedPSBT || receipt.txHex) &&
      (receipt.signedSerializedPSBT === undefined ||
        (typeof receipt.signedSerializedPSBT === 'string' &&
          unsignedHex(Psbt.fromBase64(receipt.signedSerializedPSBT)) === review.unsignedHex)) &&
      (receipt.txHex === undefined || matchesRaw(receipt.txHex, review.unsignedHex))
    );
  } catch {
    return false;
  }
}

export function matchesDraft(
  envelopes: SerializedPSBTEnvelop[],
  cachedTxid: string,
  vaultId: string,
  network: NetworkType,
  finalHex?: string
) {
  const first = envelopes?.[0];
  return (
    !!first &&
    envelopes.every(
      (item) =>
        !!item.serializedPSBT &&
        item.review?.vaultId === vaultId &&
        item.review?.unsignedHex === first.review?.unsignedHex &&
        matchesReceipt(item, cachedTxid, network, {
          signedSerializedPSBT: item.serializedPSBT,
          txHex: item.txHex,
        })
    ) &&
    (finalHex === undefined || matchesReceipt(first, cachedTxid, network, { txHex: finalHex }))
  );
}
