import { TxPriority } from 'src/services/wallets/enums';
import type { UTXO } from 'src/services/wallets/interfaces';
import type { SendAndReceiveState } from 'src/store/reducers/send_and_receive';

export const reviewPriority = (cached: boolean, saved?: TxPriority, initial?: TxPriority) =>
  (cached ? saved : initial) || TxPriority.LOW;

export const showPrioritySelector = (donation: boolean) => !donation;

const prerequisites = (draft: SendAndReceiveState, priority: TxPriority) =>
  priority === TxPriority.CUSTOM
    ? draft.customPrioritySendPhaseOne.outputs?.customTxPrerequisites?.[priority]
    : draft.sendPhaseOne.outputs?.txPrerequisites?.[priority];

export const reviewInputs = (draft: SendAndReceiveState, priority: TxPriority) =>
  prerequisites(draft, priority)?.inputs;

export type SendReview = { addresses: string[]; amounts?: number[]; edit?: unknown };

export function matchesReview(
  draft: SendAndReceiveState,
  priority: TxPriority,
  review: SendReview
) {
  // Coin selection leaves change unaddressed until generateChange runs.
  const outputs = prerequisites(draft, priority)?.outputs?.filter((output) => output.address);
  return (
    !!outputs?.length &&
    outputs.length === review.addresses?.length &&
    outputs.length === review.amounts?.length &&
    outputs.every(
      (output, index) =>
        output.address === review.addresses[index] && output.value === review.amounts[index]
    )
  );
}

export const selectionKey = (selected?: UTXO[]) =>
  JSON.stringify(selected?.map((coin) => [coin.txId, coin.vout, coin.value, coin.address]) || []);

export const sendError = (message: string, fallback: string) =>
  /SEND_REFRESH_REQUIRED|can(?:not| not|'t) finalize input|missing[- ]inputs?|inputs?-missingorspent|missing utxo|input not found/i.test(
    message
  )
    ? fallback
    : message;

type Coins = { confirmedUTXOs?: UTXO[]; unconfirmedUTXOs?: UTXO[] };
const coins = (specs: Coins) => [
  ...(specs.confirmedUTXOs || []),
  ...(specs.unconfirmedUTXOs || []),
];

export function validInputs(
  current: Coins,
  original: Coins,
  selected: UTXO[] = [],
  inputs: UTXO[] = null,
  donation = false,
  signed = false
) {
  const available = coins(current);
  const key = (coin: UTXO) => JSON.stringify([coin.txId, coin.vout, coin.value, coin.address]);
  const byKey = new Map(available.map((coin) => [key(coin), coin]));
  const usable = (coin: UTXO) => {
    const found = byKey.get(key(coin));
    return found && (found.spendability === 'doNotSpend') === donation;
  };
  // A new calculation uses the route snapshot. A signed draft only depends on
  // its own inputs and remains valid when unrelated funds arrive.
  if (!signed && !selected.length) {
    const pool = coins(original).filter((coin) => coin.spendability !== 'doNotSpend');
    if (pool.length !== available.filter(usable).length || !pool.every(usable)) return false;
  }
  const selection = new Set(selected.map(key));
  if (selection.size !== selected.length || (!signed && !selected.every(usable))) return false;
  if (!inputs) return !signed;
  return (
    inputs.length > 0 &&
    new Set(inputs.map(key)).size === inputs.length &&
    inputs.every((coin) => usable(coin) && (!selection.size || selection.has(key(coin))))
  );
}
