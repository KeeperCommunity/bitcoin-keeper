import { useLayoutEffect, useMemo, useRef } from 'react';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import dbManager from 'src/storage/realm/dbManager';
import { RealmSchema } from 'src/storage/realm/enum';
import { useAppSelector } from 'src/store/hooks';
import { store } from 'src/store/store';

// File, QR and NFC callbacks may run while a child screen has focus. Bind them
// to the original draft and signer, independently of online refresh status.
export function useSigningDraft(vaultId: string) {
  const phase = useAppSelector((s) => s.sendAndReceive.sendPhaseTwo);
  const network = useAppSelector((s) => s.settings.bitcoinNetworkType);
  const { storage, sendAndReceive } = store.getState();
  const origin = useRef({
    vaultId,
    appId: storage.appId,
    network,
    session: currentBackupAccountSession(),
    preparation: sendAndReceive.sendPhaseOne,
    id: phase.cachedTxid,
  }).current;
  const binding = useMemo(() => ({}), [network, vaultId]);
  const mounted = useRef(binding);
  useLayoutEffect(() => {
    mounted.current = binding;
    return () => {
      mounted.current = null;
    };
  }, [binding]);

  return (xfp: string) => {
    const state = store.getState();
    const draft = state.sendAndReceive;
    const envelope = phase.serializedPSBTEnvelops?.find((item) => item.xfp === xfp);
    try {
      return (
        mounted.current === binding &&
        !!origin.id &&
        !!origin.appId &&
        !!vaultId &&
        origin.vaultId === vaultId &&
        origin.appId === state.storage.appId &&
        origin.session === currentBackupAccountSession() &&
        origin.network === state.settings.bitcoinNetworkType &&
        (dbManager.getObjectByIndex(RealmSchema.KeeperApp) as any)?.id === origin.appId &&
        (dbManager.getObjectById(RealmSchema.Vault, vaultId) as any)?.networkType ===
          origin.network &&
        origin.preparation === draft.sendPhaseOne &&
        origin.id === draft.sendPhaseTwo.cachedTxid &&
        !draft.sendPhaseThree?.txid &&
        !!envelope &&
        draft.sendPhaseTwo.serializedPSBTEnvelops?.includes(envelope)
      );
    } catch {
      return false;
    }
  };
}
