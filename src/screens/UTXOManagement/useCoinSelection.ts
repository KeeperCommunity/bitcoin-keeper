import { createContext, useMemo, useState } from 'react';
import { UTXO } from 'src/services/wallets/interfaces';

export const outpoint = (coin: UTXO) => `${coin.txId}:${coin.vout}`;

type Selection = {
  // True only for an explicit "Use Coin" in this selection, never a persisted override.
  selected: ReadonlyMap<string, boolean>;
  pending: { key: string } | null;
};

export default function useCoinSelection(utxos: UTXO[]) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const index = useMemo(
    () => new Map(utxos.map((coin, position) => [outpoint(coin), { coin, position }])),
    [utxos]
  );

  // Resolve only selected outpoints, preserving the wallet's original input order.
  const { selectedUTXOs, selectionTotal, stale } = useMemo(() => {
    const positions: number[] = [];
    let total = 0;
    let needsPruning = false;
    selection?.selected.forEach((approved, key) => {
      const entry = index.get(key);
      const blocked = entry?.coin.spendability === 'doNotSpend';
      if (!entry || blocked !== approved) needsPruning = true;
      if (entry && (!blocked || approved)) {
        positions.push(entry.position);
        total += entry.coin.value;
      }
    });
    return {
      selectedUTXOs: positions.sort((a, b) => a - b).map((position) => utxos[position]),
      selectionTotal: total,
      stale: needsPruning,
    };
  }, [selection?.selected, index, utxos]);

  // Forget removed choices and expired permissions before rendering children.
  const pending = selection?.pending;
  const isBlocked = (key: string) => index.get(key)?.coin.spendability === 'doNotSpend';
  const expired = pending && !isBlocked(pending.key);
  if (stale || expired) {
    setSelection({
      selected: new Map(
        selectedUTXOs.map((coin) => [outpoint(coin), coin.spendability === 'doNotSpend'])
      ),
      pending: expired ? null : pending,
    });
  }

  const setEnableSelection = (enabled: boolean) =>
    setSelection((prev) => (enabled ? prev ?? { selected: new Map(), pending: null } : null));

  const toggle = (key: string) =>
    setSelection((prev) => {
      if (!prev || prev.pending || !index.has(key)) return prev;
      if (!prev.selected.has(key) && isBlocked(key)) return { ...prev, pending: { key } };
      const selected = new Map(prev.selected);
      if (selected.has(key)) selected.delete(key);
      else selected.set(key, false);
      return { selected, pending: null };
    });

  const resolveWarning = (confirm: boolean) =>
    setSelection((prev) => {
      if (!pending || prev?.pending !== pending) return prev;
      return {
        selected: confirm ? new Map(prev.selected).set(pending.key, true) : prev.selected,
        pending: null,
      };
    });

  return { selection, setEnableSelection, toggle, resolveWarning, selectedUTXOs, selectionTotal };
}

export const SelectionContext = createContext<ReturnType<typeof useCoinSelection>>(null);
