import { AppState } from 'react-native';
import realm from 'src/storage/realm/realm';
import { store } from 'src/store/store';
import { NetworkType } from 'src/services/wallets/enums';
import { PASSCODE_TIMEOUT } from 'src/navigation/appLockTimeout';
import { assistedBuildKind } from './trialBuild';

type Unlock = Readonly<{ database: ReturnType<typeof realm.getDatabase> }>;
let unlock: Unlock | null = null;
let previousAuthenticated = false;
let previousPinStored = false;
let owner = '';
let leftAt: number | null = null;

export function endTrialLocalSession() {
  unlock = null;
  previousAuthenticated = false;
  previousPinStored = false;
  leftAt = null;
  owner = '';
}

export function observeTrialAppState(next: string) {
  if (next === 'active') {
    if (leftAt !== null && Date.now() - leftAt > PASSCODE_TIMEOUT) unlock = null;
    leftAt = null;
  } else if (leftAt === null) leftAt = Date.now();
}

/** Latch an actual successful credential-store or unlock event for this opened PIN Realm.
 * Login consumes its success notification immediately after navigation. The grant is memory-only. */
export function observeTrialLocalSession() {
  if (assistedBuildKind() !== 'isolated') return endTrialLocalSession();
  const state = store.getState();
  const authenticated = !!state.login.isAuthenticated;
  const pinStored = !!state.login.hasCreds;
  const success = (authenticated && !previousAuthenticated) || (pinStored && !previousPinStored);
  previousAuthenticated = authenticated;
  previousPinStored = pinStored;
  const selected = state.storage.appId || '';
  try {
    const database = realm.getDatabase();
    const catalog = state.account.allAccounts;
    const keeperOwner =
      catalog.find((entry) => entry.appId === selected) ||
      (!catalog.length ? state.account.tempDetails : undefined);
    const expectedPath = keeperOwner?.realmId;

    if (
      !state.login.key ||
      state.settings.bitcoinNetworkType !== NetworkType.TESTNET ||
      !database ||
      !expectedPath ||
      !(database.path === expectedPath || database.path.endsWith('/' + expectedPath)) ||
      database.isClosed
    ) {
      unlock = null;
      return;
    }
    if (unlock && (unlock.database !== database || (owner && selected !== owner))) unlock = null;
    if (success) unlock = Object.freeze({ database });
    owner = selected;
  } catch {
    unlock = null;
  }
}

export function currentTrialLocalSession(): Unlock | null {
  if (!unlock || (leftAt !== null && Date.now() - leftAt > PASSCODE_TIMEOUT)) return null;
  try {
    const state = store.getState();
    return assistedBuildKind() === 'isolated' &&
      state.login.key &&
      !unlock.database.isClosed &&
      realm.getDatabase() === unlock.database
      ? unlock
      : null;
  } catch {
    return null;
  }
}

export function beginTrialAppObservation(onChange: () => void) {
  endTrialLocalSession();
  // A sticky hasCreds value at observer startup is not a fresh successful PIN write.
  previousPinStored = !!store.getState().login.hasCreds;
  if (AppState.currentState && AppState.currentState !== 'active')
    observeTrialAppState(AppState.currentState);
  observeTrialLocalSession();
  return AppState.addEventListener('change', (next) => {
    observeTrialAppState(next);
    onChange();
  });
}
