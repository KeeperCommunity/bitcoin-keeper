import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import {
  prepareAssistedTestnetPsbt,
  verifyAssistedTestnetPsbt,
} from 'src/services/wallets/recoverable/verifyAssistedTestnetPsbt';
import { maxBitcoinSats, type AssistedWalletCoin } from './walletChain';
import { type AssistedWalletAddress, type AssistedWalletPolicy } from './walletPolicy';

const network = bitcoin.networks.testnet;
// Leave room for signatures and the scoped service request envelope under its 100 KiB limit.
const maxReviewPsbtLength = 95 * 1024;

export interface AssistedWalletSpendRequest {
  coinIds: readonly string[];
  recipient: string;
  amountSats: number;
  feeSats: number;
}

export class AssistedWalletSpendSizeError extends Error {
  constructor() {
    super('The payment PSBT is too large for this trial. Select fewer eligible coins.');
  }
}

function validSats(value: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= maxBitcoinSats;
}

function dustLimit(script: Buffer) {
  // Bitcoin Core's default dust-relay rate of 3 sat/vB, using its output/spend size estimate.
  const witnessProgram =
    (script[0] === 0 || (script[0] >= 0x51 && script[0] <= 0x60)) &&
    script.length === script[1] + 2 &&
    script[1] >= 2 &&
    script[1] <= 40;
  return 3 * (8 + 1 + script.length + (witnessProgram ? 67 : 148));
}

export function buildAssistedWalletSpend(
  wallet: AssistedWalletPolicy,
  coins: readonly AssistedWalletCoin[],
  nextChange: AssistedWalletAddress,
  input: AssistedWalletSpendRequest
) {
  const { recipient, amountSats, feeSats } = input;
  if (!validSats(amountSats) || !validSats(feeSats) || coins.length === 0) {
    throw new Error('Choose confirmed coins and enter whole-satoshi amounts and fees');
  }
  const recipientScript = bitcoin.address.toOutputScript(recipient, network);
  const canonicalRecipient = bitcoin.address.fromOutputScript(recipientScript, network);
  if (amountSats < dustLimit(recipientScript))
    throw new Error('The recipient amount is below dust');
  const total = coins.reduce((sum, coin) => sum + coin.satoshis, 0);
  const remainder = total - amountSats - feeSats;
  if (!validSats(total) || remainder < 0)
    throw new Error('Selected coins do not cover the amount and fee');
  const changeScript = remainder === 0 ? null : wallet.verify(nextChange);
  if (
    changeScript &&
    (remainder < dustLimit(changeScript.scriptPubKey) ||
      changeScript.scriptPubKey.equals(recipientScript))
  ) {
    throw new Error('Enter an amount and fee with valid, distinct change');
  }

  const previousHexLength = coins.reduce(
    (size, coin) => size + coin.previousTransactionHex.length,
    0
  );
  if (4 * Math.ceil(previousHexLength / 6) + 256 * coins.length >= maxReviewPsbtLength) {
    throw new AssistedWalletSpendSizeError();
  }
  const psbt = new bitcoin.Psbt({ network });
  for (const { transactionId, outputIndex } of coins) {
    psbt.addInput({
      hash: transactionId,
      index: outputIndex,
      sighashType: bitcoin.Transaction.SIGHASH_ALL,
    });
  }
  psbt.addOutput({ script: recipientScript, value: amountSats });
  if (changeScript) {
    psbt.addOutput({
      script: changeScript.scriptPubKey,
      value: remainder,
      witnessScript: changeScript.witnessScript,
      bip32Derivation: changeScript.derivations,
    });
  }
  const prevouts = coins.map((coin) => ({
    transactionId: coin.transactionId,
    outputIndex: coin.outputIndex,
    satoshis: coin.satoshis,
    scriptPubKey: Buffer.from(coin.address.scriptPubKey),
    isChange: coin.address.branch === 1,
    addressIndex: coin.address.index,
    previousTransaction: Buffer.from(coin.previousTransactionHex, 'hex'),
  }));
  const unsignedPsbt = prepareAssistedTestnetPsbt({
    policy: wallet.policy,
    unsignedPsbt: psbt.toBase64(),
    prevouts,
  });
  if (unsignedPsbt.length + 256 * coins.length >= maxReviewPsbtLength) {
    throw new AssistedWalletSpendSizeError();
  }
  const view = Object.freeze({
    recipient: canonicalRecipient,
    amountSats,
    feeSats,
    inputSats: total,
    coinIds: Object.freeze(coins.map((coin) => coin.id)),
    change:
      changeScript &&
      Object.freeze({
        address: changeScript.address,
        index: changeScript.index,
        satoshis: remainder,
      }),
  });
  const outputs = Object.freeze(
    psbt.txOutputs.map(({ script, value }) =>
      Object.freeze({ satoshis: value, scriptPubKeyHex: script.toString('hex') })
    )
  );
  return {
    view,
    outputs,
    prevouts,
    unsignedPsbt,
    psbtSha256: bitcoin.crypto.sha256(Buffer.from(unsignedPsbt, 'base64')).toString('hex'),
  };
}

export function finalizeAssistedWalletSpend({
  wallet,
  approvedPsbt,
  returnedPsbt,
  spend,
  secondSigner,
}: {
  wallet: AssistedWalletPolicy;
  approvedPsbt: string;
  returnedPsbt: string;
  spend: ReturnType<typeof buildAssistedWalletSpend>;
  secondSigner: 'server' | 'hardware';
}) {
  const verified = verifyAssistedTestnetPsbt({
    policy: wallet.policy,
    approvedPsbt,
    returnedPsbt,
    prevouts: spend.prevouts,
    secondSigner,
  });
  const psbt = bitcoin.Psbt.fromBase64(verified, { network });
  psbt.finalizeAllInputs();
  if (psbt.getFee() !== spend.view.feeSats)
    throw new Error('The final fee differs from the approved fee');
  const tx = psbt.extractTransaction();
  return Object.freeze({
    txHex: tx.toHex(),
    txid: tx.getId(),
    feeSats: spend.view.feeSats,
    virtualSize: tx.virtualSize(),
    secondSigner,
  });
}

export type AssistedWalletSpendReview = ReturnType<typeof buildAssistedWalletSpend>['view'];
export type AssistedWalletFinalSpend = ReturnType<typeof finalizeAssistedWalletSpend>;
