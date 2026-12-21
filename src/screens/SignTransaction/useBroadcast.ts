import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { store } from 'src/store/store';
import type { useSendRefresh } from '../Send/useSendRefresh';

type Broadcast = {
  status: 'connecting' | 'submitting' | 'unknown' | 'sent';
  txid?: string;
};

// Keep only draft identifiers and outcomes, including across screen remounts.
// A dropped connection after starting the broadcast RPC cannot prove non-submission.
const broadcasts = new Map<string, Broadcast>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(key: string, value?: Broadcast) {
  if (value) broadcasts.set(key, value);
  else broadcasts.delete(key);
  listeners.forEach((notify) => notify());
}

export function useBroadcast(
  refresh: ReturnType<typeof useSendRefresh>,
  vaultId: string,
  cachedTxid: string,
  onAbort: () => void
) {
  const focused = useIsFocused();
  const { storage, settings, sendAndReceive } = store.getState();
  const key = JSON.stringify([storage.appId, settings.bitcoinNetworkType, vaultId, cachedTxid]);
  const origin = useRef({ key, preparation: sendAndReceive.sendPhaseOne }).current;
  const pending = useRef<Broadcast>(null);
  const result = useSyncExternalStore(subscribe, () => broadcasts.get(key));
  const sameDraft = () => {
    const draft = store.getState().sendAndReceive;
    return (
      !!cachedTxid &&
      origin.key === key &&
      refresh.sameOwner() &&
      origin.preparation === draft.sendPhaseOne &&
      draft.customPrioritySendPhaseOne === sendAndReceive.customPrioritySendPhaseOne &&
      draft.sendPhaseTwo === sendAndReceive.sendPhaseTwo &&
      draft.sendPhaseTwo.cachedTxid === cachedTxid
    );
  };

  useLayoutEffect(
    () => () => {
      // A stale connection must never unlock a later attempt or an active transfer.
      if (pending.current && broadcasts.get(key) === pending.current) publish(key);
      pending.current = null;
    },
    [key, focused, refresh.revision, sendAndReceive.sendPhaseTwo]
  );

  function claim() {
    if (!focused || broadcasts.has(key) || !sameDraft() || !refresh.claimBroadcast()) return null;
    const connecting: Broadcast = { status: 'connecting' };
    const submitting: Broadcast = { status: 'submitting' };
    pending.current = connecting;
    publish(key, connecting);
    const isCurrent = () => {
      const current = broadcasts.get(key);
      return (
        sameDraft() &&
        (current === submitting || (current === connecting && refresh.ownsAttempt()))
      );
    };
    return {
      isCurrent,
      canSubmit: () => broadcasts.get(key) === connecting && refresh.check(false, false),
      onSubmitting: () => {
        if (broadcasts.get(key) !== connecting || !isCurrent()) {
          throw new Error('SEND_REFRESH_REQUIRED');
        }
        pending.current = null;
        publish(key, submitting);
      },
      onSettled: (txid?: string) => {
        const current = broadcasts.get(key);
        if (current === connecting) {
          pending.current = null;
          publish(key);
          if (sameDraft() && refresh.ownsAttempt()) onAbort();
        } else if (current === submitting) {
          publish(key, txid ? { status: 'sent', txid } : { status: 'unknown' });
        }
      },
    };
  }

  return {
    claim,
    focused,
    locked: () => broadcasts.has(key),
    sameDraft,
    busy: result?.status === 'connecting' || result?.status === 'submitting',
    unknown: result?.status === 'unknown',
    txid: result?.txid,
  };
}
