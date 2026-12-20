import type { TempDetails } from 'src/store/reducers/account';
import { getString } from './index';
import { ROOT_PERSIST_KEY } from './pinPersistence';

export type SetupIntent = TempDetails & { setupId: string };

export const isStagedSetup = (candidate: unknown): candidate is SetupIntent => {
  if (!candidate || typeof candidate !== 'object') return false;
  const { setupId, realmId, accountIdentifier, startsForgotRecovery, unwritten } = candidate as SetupIntent;
  return (unwritten === undefined || unwritten === true) &&
    (startsForgotRecovery === undefined || startsForgotRecovery === true) && typeof setupId === 'string' && /^[a-f0-9]{32}$/.test(setupId) &&
    typeof accountIdentifier === 'string' && (accountIdentifier === '' || /^[a-f0-9]{6}$/.test(accountIdentifier)) &&
    realmId === 'keeper.realm' + accountIdentifier;
};

export const isLegacyPendingSetup = (value: unknown): value is TempDetails => {
  if (!value || typeof value !== 'object') return false;
  const pending = value as TempDetails;
  const { accountIdentifier, realmId } = pending;
  return pending.setupId === undefined && pending.startsForgotRecovery === undefined &&
    pending.recoveryMode === undefined && pending.recoveryAppId === undefined &&
    pending.unwritten === undefined && typeof accountIdentifier === 'string' &&
    (accountIdentifier === '' || /^[a-f0-9]{6}$/.test(accountIdentifier)) &&
    realmId === 'keeper.realm' + accountIdentifier;
};

function persistedPending(): unknown {
  const root = JSON.parse(getString(ROOT_PERSIST_KEY));
  return JSON.parse(root.account).tempDetails;
}

export function readPersistedLegacySetup(pending: TempDetails) {
  try {
    const saved = persistedPending();
    return isLegacyPendingSetup(pending) && isLegacyPendingSetup(saved) &&
      saved.realmId === pending.realmId && saved.accountIdentifier === pending.accountIdentifier;
  } catch {
    return false;
  }
}

export const sameSetupIntent = (a: unknown, b: unknown) =>
  isStagedSetup(a) && isStagedSetup(b) && a.setupId === b.setupId &&
  a.realmId === b.realmId && a.accountIdentifier === b.accountIdentifier &&
  a.startsForgotRecovery === b.startsForgotRecovery;

export function readPersistedSetupIntent(
  intent: SetupIntent,
  recoveryMode?: TempDetails['recoveryMode'],
  recoveryAppId?: string
) {
  try {
    const pending = persistedPending();
    return isStagedSetup(pending) && sameSetupIntent(pending, intent) &&
      pending.recoveryMode === recoveryMode && pending.recoveryAppId === recoveryAppId &&
      pending.unwritten === intent.unwritten;
  } catch {
    return false;
  }
}
