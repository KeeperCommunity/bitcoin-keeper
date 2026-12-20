import { TransactionType } from '../enums';

export const readHistoryPrevout = (input: unknown): { txid: string; vout: number } | undefined => {
  if (!input || typeof input !== 'object' || 'coinbase' in input) return undefined;
  const { txid, vout } = input as { txid?: unknown; vout?: unknown };
  if (
    typeof txid !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(txid) ||
    typeof vout !== 'number' ||
    !Number.isSafeInteger(vout) ||
    vout < 0 ||
    vout > 0xffffffff
  )
    return undefined;
  return { txid: txid.toLowerCase(), vout };
};

const btcToSats = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  const sats = Math.round(value * 1e8);
  return Number.isSafeInteger(sats) ? sats : undefined;
};

const safeAdd = (total: number, value: number): number | undefined => {
  const sum = total + value;
  return Number.isSafeInteger(sum) ? sum : undefined;
};

/** Build history arithmetic without treating an unknown prevout as zero. */
export const calculateHistoryAmounts = (
  inputs: any[],
  outputs: any[],
  externalAddresses: Record<string, number>,
  internalAddresses: Record<string, number>
) => {
  const isWalletAddress = (address: unknown) =>
    typeof address === 'string' &&
    (Object.prototype.hasOwnProperty.call(externalAddresses, address) ||
      Object.prototype.hasOwnProperty.call(internalAddresses, address));

  let walletAmount: number | undefined = 0;
  let totalInputs = 0;
  let totalOutputs = 0;
  let feeAvailable = inputs.length > 0;

  for (const input of inputs) {
    const value = btcToSats(input?.value);
    if (value === undefined) feeAvailable = false;
    else {
      const sum = safeAdd(totalInputs, value);
      if (sum === undefined) feeAvailable = false;
      else totalInputs = sum;
    }

    if (walletAmount !== undefined && isWalletAddress(input?.addresses?.[0])) {
      walletAmount = value === undefined ? undefined : safeAdd(walletAmount, -value);
    }
  }

  for (const output of outputs) {
    // Output value contributes to the fee even when its script has no address (for example OP_RETURN).
    const value = btcToSats(output?.value);
    if (value === undefined) feeAvailable = false;
    else {
      const sum = safeAdd(totalOutputs, value);
      if (sum === undefined) feeAvailable = false;
      else totalOutputs = sum;
    }

    if (walletAmount !== undefined && isWalletAddress(output?.scriptPubKey?.addresses?.[0])) {
      walletAmount = value === undefined ? undefined : safeAdd(walletAmount, value);
    }
  }

  const calculatedFee = feeAvailable ? totalInputs - totalOutputs : undefined;
  const fee = Number.isSafeInteger(calculatedFee) ? calculatedFee : undefined;
  return {
    amount: walletAmount === undefined ? undefined : Math.abs(walletAmount),
    transactionType:
      walletAmount !== undefined && walletAmount > 0
        ? TransactionType.RECEIVED
        : TransactionType.SENT,
    // Negative fees indicate incomplete/malformed server data and are unavailable, not a real fee.
    fee: fee !== undefined && fee >= 0 ? fee : undefined,
  };
};
