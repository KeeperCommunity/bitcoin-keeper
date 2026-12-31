import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useIsFocused, useNavigation } from '@react-navigation/native';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import useToastMessage from 'src/hooks/useToastMessage';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import { EntityKind, TxPriority } from 'src/services/wallets/enums';
import type { UTXO } from 'src/services/wallets/interfaces';
import type { Vault } from 'src/services/wallets/interfaces/vault';
import type { Wallet } from 'src/services/wallets/interfaces/wallet';
import dbManager from 'src/storage/realm/dbManager';
import { RealmSchema } from 'src/storage/realm/enum';
import { useAppSelector } from 'src/store/hooks';
import { clearRefreshRequest, startRefreshRequest } from 'src/store/reducers/wallets';
import type { SendPhaseOneAction } from 'src/store/sagaActions/send_and_receive';
import { refreshWallets } from 'src/store/sagaActions/wallets';
import { hasSendCheck } from 'src/store/sagas/walletRefreshCoordinator';
import { store } from 'src/store/store';
import {
  approvalFor,
  coinOwner,
  revokeApproval,
  selectionKey,
} from '../UTXOManagement/useCoinSelection';
import { matchesReview, reviewInputs, SendReview, sendError, validInputs } from './sendReview';

let sequence = 0;

export function useSendRefresh(
  sender: Wallet | Vault,
  selected?: UTXO[],
  priority?: TxPriority,
  donation = false,
  mode: 'entry' | 'new' | 'cached' | 'broadcast' = 'new',
  review: SendReview = undefined
) {
  const { showToast } = useToastMessage();
  const {
    translations: { error },
  } = useContext(LocalizationContext);
  const navigation = useNavigation();
  const focused = useIsFocused();
  const appId = useAppSelector((s) => s.storage.appId);
  const network = useAppSelector((s) => s.settings.bitcoinNetworkType);
  const session = currentBackupAccountSession();
  const origin = useRef({ appId, network, session }).current;
  const active = useRef<string>(null);
  const consumed = useRef<string>(null);
  const signedDraft = useRef(null);
  const [attempt, setAttempt] = useState<string>(null);
  const status = useAppSelector((s) => s.wallet.refreshRequests[attempt]);
  const syncing = useAppSelector((s) => s.wallet.walletSyncing[sender?.id]);
  const pending = status === 'pending';
  const vaultBroadcast = mode === 'broadcast' && sender?.entityKind === EntityKind.VAULT;
  const draft = useAppSelector((s) => priority && s.sendAndReceive);
  const originalPhase = useRef(draft?.sendPhaseOne);
  const scope = useRef(null);
  const identity = JSON.stringify([sender?.id, sender?.entityKind, sender?.networkType, mode]);
  const selection = selectionKey(selected);
  const owner = coinOwner(sender, appId, network, session);
  // Popping any participating screen ends this send. A failed refresh
  // leaves the same selection live for a retry.
  const approval = approvalFor(selected);
  useLayoutEffect(() => {
    if (!approval) return undefined;
    if (approval.owner !== owner || approval.selection !== selection) revokeApproval(selected);
    return () => {
      revokeApproval(selected);
    };
  }, [approval, owner, selection]);
  useLayoutEffect(() => {
    if (!approval || !draft) return;
    if (
      approval.preparation !== draft.sendPhaseOne ||
      (approval.draftId && approval.draftId !== draft.sendPhaseTwo.cachedTxid) ||
      draft.sendPhaseTwo.txid ||
      draft.sendPhaseThree?.txid
    )
      revokeApproval(selected);
  }, [approval, draft]);
  const selectionRequired = useRef(false);
  const recipients = JSON.stringify(review?.addresses);
  const details = JSON.stringify([priority, donation, review?.amounts, review?.edit]);
  // A -> B -> A must not restore a callback from the first visit to A.
  const revision = useMemo(
    () => ({}),
    [identity, approval, selection, recipients, details, network, focused, session, appId]
  );
  const latest = useRef(revision);
  useLayoutEffect(() => {
    scope.current = identity;
    latest.current = revision;
    if (selected?.length) selectionRequired.current = true;
    return () => {
      latest.current = null;
    };
  }, [revision]);
  const sameOwner = () => {
    const state = store.getState();
    try {
      return (
        scope.current === identity &&
        !!sender?.id &&
        !!origin.appId &&
        origin.appId === state.storage.appId &&
        origin.session === currentBackupAccountSession() &&
        origin.network === state.settings.bitcoinNetworkType &&
        origin.network === sender.networkType &&
        (dbManager.getObjectByIndex(RealmSchema.KeeperApp) as any)?.id === origin.appId
      );
    } catch {
      return false;
    }
  };

  const inScope = () =>
    latest.current === revision &&
    sameOwner() &&
    navigation.isFocused() &&
    selectionKey(selected) === selection &&
    JSON.stringify(review?.addresses) === recipients;
  function start() {
    if (!inScope()) return;
    if (active.current) {
      if (store.getState().wallet.refreshRequests[active.current] === 'pending') return;
      store.dispatch(clearRefreshRequest(active.current));
    }
    const id = `send-${++sequence}`;
    active.current = id;
    signedDraft.current = mode === 'broadcast' ? draft.sendPhaseTwo : null;
    store.dispatch(startRefreshRequest(id));
    setAttempt(id);
    const options = { hardRefresh: true, sendAttempt: id, ...(vaultBroadcast && { vaultBroadcast }) };
    store.dispatch(refreshWallets([sender], options, id));
  }

  useEffect(() => {
    setAttempt(null);
    if (focused && mode === 'new') start();
    return () => {
      if (active.current) store.dispatch(clearRefreshRequest(active.current));
      active.current = null;
    };
  }, [focused, identity, selection, recipients, appId, network, session]);

  const ownsAttempt = () => {
    if (!inScope() || active.current !== attempt) return false;
    if (mode === 'entry' && selectionRequired.current && !selected?.length) return false;
    const state = store.getState();
    if (
      priority &&
      (originalPhase.current !== draft.sendPhaseOne ||
        draft.sendPhaseOne !== state.sendAndReceive.sendPhaseOne ||
        draft.customPrioritySendPhaseOne !== state.sendAndReceive.customPrioritySendPhaseOne ||
        (mode !== 'new' && draft.sendPhaseTwo !== state.sendAndReceive.sendPhaseTwo))
    )
      return false;
    return true;
  };

  const current = () => {
    if (!ownsAttempt()) return false;
    const state = store.getState();
    if (mode === 'broadcast' && signedDraft.current !== draft.sendPhaseTwo) return false;
    if (mode === 'cached') return true; // Resume and sign offline. Broadcast checks separately.
    return (
      !!attempt &&
      state.wallet.refreshRequests[attempt] === 'success' &&
      !state.wallet.walletSyncing[sender.id] &&
      hasSendCheck(appId, sender, attempt, session)
    );
  };

  useEffect(() => {
    if (status !== 'success') return undefined;
    const timer = setTimeout(() => {
      if (active.current === attempt) store.dispatch(clearRefreshRequest(attempt));
    }, 60000);
    return () => clearTimeout(timer);
  }, [attempt, status]);

  const ready =
    focused &&
    !syncing &&
    status === 'success' &&
    !!sender &&
    network === sender.networkType &&
    hasSendCheck(appId, sender, attempt, session);
  function check(max = false, notify = true) {
    if (!current()) {
      if (notify && inScope() && active.current === attempt) {
        if (!pending) start();
        showToast(max ? error.sendMaxSyncPending : error.sendSyncPending);
      }
      return false;
    }
    if (
      (approval &&
        ((!priority && approval.preparation) ||
          approvalFor(selected) !== approval ||
          draft?.sendPhaseTwo?.txid ||
          draft?.sendPhaseThree?.txid)) ||
      (selectionRequired.current && !selected?.length) ||
      (priority && review && !matchesReview(draft, priority, review))
    ) {
      if (notify) showToast(error.sendInputsChanged);
      return false;
    }
    if (mode === 'cached') return true;
    try {
      const schema =
        sender.entityKind === EntityKind.VAULT ? RealmSchema.Vault : RealmSchema.Wallet;
      const wallet = dbManager.getObjectById(schema, sender.id) as unknown as Wallet | Vault;
      const inputs = priority && reviewInputs(draft, priority);
      if (
        wallet?.id === sender.id &&
        wallet.entityKind === sender.entityKind &&
        wallet.networkType === network &&
        (!priority || inputs?.length) &&
        validInputs(wallet.specs, sender.specs, selected, inputs, donation, mode === 'broadcast', {
          owner,
          preparation: priority ? draft.sendPhaseOne : undefined,
          draftId: draft?.sendPhaseTwo?.cachedTxid,
        })
      )
        return true;
      revokeApproval(selected);
    } catch {
      // A closed Realm or invalidated object cannot establish spendability.
    }
    if (notify) showToast(error.sendInputsChanged);
    return false;
  }

  useEffect(() => {
    if (!focused || !attempt || !ownsAttempt()) return;
    if (status === 'failure')
      showToast(vaultBroadcast ? error.vaultBroadcastSyncFailed : error.sendSyncRetry);
    if (status === 'success' && mode === 'broadcast' && current() && check())
      showToast(error.sendBroadcastReady);
  }, [attempt, status]);

  // Only the initiating screen may advance. The global phase-one result also
  // changes for donations, swaps and other mounted send screens.
  const preparing = useRef<{ attempt: string; revision: object }>(null);
  const submitting = () =>
    preparing.current?.attempt === attempt && preparing.current?.revision === revision;
  function prepare(action: SendPhaseOneAction, advance: () => void) {
    const { wallet } = action.payload;
    if (
      wallet !== sender ||
      (approval && action.payload.selectedUTXOs !== selected) ||
      selectionKey(action.payload.selectedUTXOs) !== selection ||
      submitting() ||
      !check()
    )
      return;
    preparing.current = { attempt, revision };
    let finished = false;
    store.dispatch({
      ...action,
      isCurrent: () => !finished && submitting() && check(false, false),
      onPrepared: (success: boolean, message?: string) => {
        if (finished || !submitting() || !check()) return;
        finished = true;
        if (success) {
          if (approval) approval.preparation = store.getState().sendAndReceive.sendPhaseOne;
          advance();
        } else {
          preparing.current = null;
          showToast(
            !message
              ? error.averageFeeError
              : message === 'Insufficient balance'
              ? error.insufficientBalance
              : sendError(message, error.sendSyncFailed)
          );
        }
      },
    });
  }

  function bindSigningDraft() {
    if (!approval)
      return (
        mode === 'cached' ||
        donation ||
        !selected?.some((coin) => coin.spendability === 'doNotSpend')
      );
    const id = draft.sendPhaseTwo.cachedTxid;
    if (!id || approval.draftId || mode !== 'new' || !check()) return false;
    approval.draftId = id;
    return true;
  }

  function claimBroadcast() {
    if (mode !== 'broadcast' || !check()) return false;
    if (consumed.current === attempt) {
      start();
      showToast(error.sendSyncPending);
      return false;
    }
    consumed.current = attempt;
    return true;
  }

  return {
    revision,
    selection,
    prepare,
    submitting,
    sameOwner,
    ready,
    pending,
    check,
    ownsAttempt,
    attempt,
    retry: start,
    claimBroadcast,
    bindSigningDraft,
  };
}
