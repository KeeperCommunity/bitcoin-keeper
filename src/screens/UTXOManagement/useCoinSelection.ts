import { createContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { UTXO } from 'src/services/wallets/interfaces';

export const outpoint = (coin: UTXO) => `${coin.txId}:${coin.vout}`;

export const coinKey = (coin: UTXO) =>
  JSON.stringify([
    coin.txId,
    coin.vout,
    coin.value,
    coin.address,
    coin.height,
    coin.spendability === 'doNotSpend',
    !!coin.isManualOverride,
    coin.dustReason,
  ]);

export const selectionKey = (selected?: UTXO[]) => JSON.stringify(selected?.map(coinKey) || []);

export const coinOwner = (
  wallet: { id: string; entityKind: string; networkType: string },
  appId: string,
  network: string,
  session: number
) => JSON.stringify([wallet?.id, wallet?.entityKind, wallet?.networkType, appId, network, session]);

// Navigation passes the same array through Send. Copies, cached drafts and
// restored routes cannot reconstruct this in-memory association.
type Approval = { owner: string; selection: string; preparation?: object; draftId?: string };
const approvals = new WeakMap<UTXO[], Approval>();
export const approvalFor = (selected?: UTXO[]) => approvals.get(selected);
export const revokeApproval = (selected?: UTXO[]) => approvals.delete(selected);

type Selection = {
  owner: string;
  // Fingerprint only for an explicit "Use Coin" in this selection, never a persisted override.
  selected: ReadonlyMap<string, string | null>;
  pending: { key: string; fingerprint: string } | null;
};

export default function useCoinSelection(utxos: UTXO[], owner: string) {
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
      const current = blocked ? coinKey(entry.coin) : null;
      if (!entry || current !== approved) needsPruning = true;
      if (entry && (!blocked || current === approved)) {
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
  const expired =
    pending &&
    (!isBlocked(pending.key) || coinKey(index.get(pending.key).coin) !== pending.fingerprint);
  if (selection && selection.owner !== owner) setSelection(null);
  else if (stale || expired) {
    setSelection({
      owner,
      selected: new Map(
        selectedUTXOs.map((coin) => [
          outpoint(coin),
          coin.spendability === 'doNotSpend' ? coinKey(coin) : null,
        ])
      ),
      pending: expired ? null : pending,
    });
  }

  const setEnableSelection = (enabled: boolean) =>
    setSelection((prev) =>
      enabled ? prev ?? { owner, selected: new Map(), pending: null } : null
    );

  const toggle = (key: string) =>
    setSelection((prev) => {
      if (!prev || prev.pending || !index.has(key)) return prev;
      if (!prev.selected.has(key) && isBlocked(key))
        return { ...prev, pending: { key, fingerprint: coinKey(index.get(key).coin) } };
      const selected = new Map(prev.selected);
      if (selected.has(key)) selected.delete(key);
      else selected.set(key, null);
      return { ...prev, selected, pending: null };
    });

  const resolveWarning = (confirm: boolean) =>
    setSelection((prev) => {
      if (!pending || prev?.pending !== pending) return prev;
      return {
        ...prev,
        selected: confirm
          ? new Map(prev.selected).set(pending.key, pending.fingerprint)
          : prev.selected,
        pending: null,
      };
    });

  const transferred = useRef<UTXO[]>(null);
  useLayoutEffect(
    () => () => {
      revokeApproval(transferred.current);
    },
    [owner]
  );
  useLayoutEffect(() => {
    const sent = transferred.current;
    const permission = approvalFor(sent);
    if (
      permission &&
      (selection ||
        permission.selection !== selectionKey(sent) ||
        sent.some((coin) => {
          const fresh = index.get(outpoint(coin));
          return !fresh || coinKey(fresh.coin) !== coinKey(coin);
        }))
    )
      revokeApproval(sent);
  }, [index, selection]);

  const revision = useMemo(() => ({}), [selection, index]);
  const active = useRef<object>(null);
  useLayoutEffect(() => {
    active.current = revision;
    return () => {
      active.current = null;
    };
  }, [revision]);
  const finishSelection = () => {
    if (!selection || active.current !== revision || pending || !selectedUTXOs.length) return false;
    active.current = null;
    if (
      !selectedUTXOs.every(
        (coin) =>
          selection.selected.get(outpoint(coin)) ===
          (coin.spendability === 'doNotSpend' ? coinKey(coin) : null)
      )
    )
      return false;
    if (selectedUTXOs.some((coin) => coin.spendability === 'doNotSpend')) {
      transferred.current = selectedUTXOs;
      approvals.set(selectedUTXOs, { owner, selection: selectionKey(selectedUTXOs) });
    }
    setEnableSelection(false);
    return true;
  };

  return {
    selection,
    finishSelection,
    setEnableSelection,
    toggle,
    resolveWarning,
    selectedUTXOs,
    selectionTotal,
  };
}

export const SelectionContext = createContext<ReturnType<typeof useCoinSelection>>(null);
