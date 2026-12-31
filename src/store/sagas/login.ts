import { call, put, select } from 'redux-saga/effects';
import DeviceInfo from 'react-native-device-info';
import { KeeperApp } from 'src/models/interfaces/KeeperApp';
import LoginMethod from 'src/models/enums/LoginMethod';
import { RealmSchema } from 'src/storage/realm/enum';
import { getReleaseTopic } from 'src/utils/releaseTopic';
import { getApp } from '@react-native-firebase/app';
import { getMessaging, subscribeToTopic } from '@react-native-firebase/messaging';
import Relay from 'src/services/backend/Relay';
import semver from 'semver';
import { uaiType } from 'src/models/interfaces/Uai';
import * as SecureStore from 'src/storage/secure-store';
import { isStagedSetup, readPersistedSetupIntent, sameSetupIntent } from 'src/storage/setupIntent';

import dbManager from 'src/storage/realm/dbManager';
import SubScription from 'src/models/interfaces/Subscription';
import { AppSubscriptionLevel, SubscriptionTier } from 'src/models/enums/SubscriptionTier';
import { generateAccountIdentifier, manipulateIosProdProductId } from 'src/utils/utilities';
import {
  CHANGE_AUTH_CRED,
  CHANGE_LOGIN_METHOD,
  CREDS_AUTH,
  STORE_CREDS,
} from '../sagaActions/login';
import {
  credsAuthenticated,
  credsChanged,
  pinChangedFailed,
  setCredStored,
  setPendingSetupResume,
  setKey,
  setupLoading,
  finishStoringCreds,
  setRecepitVerificationError,
  setRecepitVerificationFailed,
  credsAuthenticatedError,
} from '../reducers/login';
import {
  setAppId,
  setAppCreated,
  setAppVersion,
  setAutoUpdateEnabledBeforeDowngrade,
  setPlebDueToOffline,
} from '../reducers/storage';

import { RootState, store, persistor } from '../store';
import { createWatcher } from '../utilities';
import { fetchExchangeRates } from '../sagaActions/send_and_receive';
import { setLoginMethod } from '../reducers/settings';
import { setSubscription } from 'src/store/sagaActions/settings';
import { uaiChecks } from '../sagaActions/uai';
import { applyUpgradeSequence, observeCurrentVersionHistory } from './upgrade';
import {
  captureBackupWriteIntent,
  currentBackupAccountSession,
} from 'src/services/backup/transport';
import { resetSyncing } from '../reducers/wallets';
import { autoSyncWallets } from '../sagaActions/wallets';
import { connectToNode } from '../sagaActions/network';
import { fetchDelayedPolicyUpdate, fetchSignedDelayedTransaction } from '../sagaActions/storage';
import {
  setAutomaticCloudBackup,
  setBackupType,
  migrateLegacyAutomaticCloudBackup,
} from '../reducers/bhr';
import {
  addAccount,
  saveDefaultWalletState,
  setBiometricEnabledAppId,
  setTempDetails,
  updateOneTimeBackupStatus,
} from '../reducers/account';
import { REALM_FILE, RealmDatabase } from 'src/storage/realm/realm';
import { loadConciergeUserOnLogin, saveBackupMethodByAppId } from '../sagaActions/account';

export const stringToArrayBuffer = (byteString: string): Uint8Array => {
  if (byteString) {
    const byteArray = new Uint8Array(byteString.length);
    for (let i = 0; i < byteString.length; i++) {
      byteArray[i] = byteString.codePointAt(i);
    }
    return byteArray;
  }
  return null;
};

let signupInFlight = false;

function* credentialsStorageWorker({ payload }) {
  if (signupInFlight) {
    payload.callback?.('PIN setup already in progress');
    return;
  }
  let stored = false;
  let active = true;
  let recover = false;
  let failure = 'Could not complete PIN setup';
  signupInFlight = true;
  const originSession = currentBackupAccountSession();
  const isCurrent = () => originSession === currentBackupAccountSession();
  try {
    yield put(setupLoading('storingCreds'));
    const { allAccounts, tempDetails } = yield select((state: RootState) => state.account);
    if (!isCurrent()) return;
    if (tempDetails && !isStagedSetup(tempDetails)) throw new Error('Setup already exists');
    const accountIdentifier = tempDetails?.accountIdentifier ?? generateAccountIdentifier(allAccounts?.length);
    const realmId = REALM_FILE + accountIdentifier;
    const requestedForgot = !!payload.startsForgotRecovery;
    const newIntent = (setupId: string) => ({
      realmId, accountIdentifier, setupId, unwritten: true as const,
      ...(requestedForgot && { startsForgotRecovery: true as const }),
    });
    let intent = tempDetails ?? newIntent(yield call(SecureStore.generateSetupId));
    if (!isCurrent()) return;
    recover = !intent.unwritten;
    if (!isStagedSetup(intent) || intent.recoveryMode)
      throw new Error('A different setup is pending');
    if (!tempDetails) {
      const canStage = yield call(SecureStore.canStageCredential, accountIdentifier);
      if (!isCurrent()) return;
      if (!canStage || allAccounts.some((account) => account.realmId === realmId))
        throw new Error('Setup service is unavailable');
      yield put(setTempDetails(intent));
    } else if (!!intent.startsForgotRecovery !== requestedForgot) {
      const replacement = newIntent(yield call(SecureStore.generateSetupId));
      const replaced = yield call(SecureStore.replaceUnwrittenSetup, intent, () => {
        const account = store.getState().account;
        if (!isCurrent() || account.tempDetails !== tempDetails ||
            account.allAccounts !== allAccounts || RealmDatabase.exists(realmId)) return false;
        store.dispatch(setTempDetails(replacement));
        return true;
      });
      if (!replaced) throw new Error('A different setup is pending');
      intent = replacement;
    }
    yield call([persistor, persistor.flush]);
    const setupIsCurrent = () => {
      const account = store.getState().account;
      return active && isCurrent() && account.allAccounts === allAccounts &&
        sameSetupIntent(account.tempDetails, intent) &&
        account.tempDetails?.unwritten === intent.unwritten && readPersistedSetupIntent(intent);
    };
    if (!setupIsCurrent()) throw new Error('Could not persist setup');
    if (RealmDatabase.exists(realmId)) {
      recover = true;
      return;
    }
    const AES_KEY = yield call(SecureStore.generateRealmKey);
    if (!setupIsCurrent()) return;
    // An interrupted or unacknowledged native write must leave a non-replaceable intent.
    const reserveWrite = async () => {
      if (!setupIsCurrent()) return false;
      recover = true;
      intent = { ...intent, unwritten: undefined };
      store.dispatch(setTempDetails(intent));
      await persistor.flush();
      return setupIsCurrent();
    };
    const pinStored = yield call(
      SecureStore.createCredential, payload.passcode, AES_KEY, accountIdentifier, reserveWrite
    );
    if (!isCurrent()) return;
    if (pinStored !== true) {
      recover = typeof pinStored !== 'string' && !(yield call(SecureStore.canRetrySetup, intent));
      failure = typeof pinStored === 'string' && pinStored ? pinStored : 'Could not store PIN';
      return;
    }

    recover = true;
    const uint8array = yield call(stringToArrayBuffer, AES_KEY);
    const opened = yield call(dbManager.initializeRealm, uint8array, realmId, {
      isCurrent: setupIsCurrent, allowEmpty: true, disallowedAppIds: allAccounts.map(account => account.appId),
    });
    if (!setupIsCurrent()) return;
    if (!opened.success) throw new Error('Failed to initialize setup database');

    if (opened.isActive && !opened.isActive()) return;
    yield put(setKey(AES_KEY));
    yield put(setCredStored());
    stored = true;
    yield put(setAppVersion(DeviceInfo.getVersion()));

    yield call(dbManager.createObject, RealmSchema.VersionHistory, {
      version: `${DeviceInfo.getVersion()}(${DeviceInfo.getBuildNumber()})`,
      date: new Date().toString(),
      title: 'Initially installed',
    });

    if (!isCurrent()) return;
    yield put(fetchExchangeRates());
    yield put(
      uaiChecks([
        uaiType.SIGNING_DEVICES_HEALTH_CHECK,
        uaiType.SECURE_VAULT,
        uaiType.RECOVERY_PHRASE_HEALTH_CHECK,
        uaiType.ZENDESK_TICKET,
        uaiType.SERVER_BACKUP_FAILURE,
      ])
    );

    const app = getApp();
    subscribeToTopic(getMessaging(app), getReleaseTopic(DeviceInfo.getVersion()));

    if (isCurrent()) yield put(connectToNode());
  } catch {
    // A later startup failure must not turn a committed credential into a retry.
    if (stored && isCurrent())
      payload.callback?.('Passcode saved, but some startup tasks could not finish.');
  } finally {
    active = false;
    signupInFlight = false;
    if (!stored) {
      yield put(finishStoringCreds());
      if (isCurrent()) payload.callback?.(failure, recover);
    }
  }
}

export const credentialStorageWatcher = createWatcher(credentialsStorageWorker, STORE_CREDS);

let loginAttempt: { session: number } | undefined;

function* credentialsAuthWorker({ payload }) {
  // An older authentication can finish after the selected account cycles
  // A -> B -> A. Preserve its original session before the first async effect.
  const originSession = currentBackupAccountSession();
  if (loginAttempt?.session === originSession) {
    if (payload.biometricChallenge) SecureStore.cancelBiometricChallenge(payload.biometricChallenge);
    return;
  }
  const attempt = { session: originSession };
  loginAttempt = attempt;
  const isCurrent = () =>
    loginAttempt === attempt && attempt.session === currentBackupAccountSession();
  try {
    const appId = yield select((state: RootState) => state.storage.appId);
    if (!isCurrent()) return;
    yield put(credsAuthenticatedError(''));
    if (!payload.reLogin) yield put(setPendingSetupResume(null));
    yield put(setRecepitVerificationError(false));
    yield put(setRecepitVerificationFailed(false));
    const { method } = payload;
    yield put(setupLoading('authenticating'));
    if (!payload.reLogin) {
      const credential: Awaited<ReturnType<typeof SecureStore.unlockWithPin>> =
        method === LoginMethod.PIN
          ? yield call(SecureStore.unlockWithPin, payload.passcode)
          : method === LoginMethod.BIOMETRIC
          ? yield call(
              SecureStore.unlockWithBiometric,
              payload.passcode,
              payload.appId,
              payload.biometricChallenge
            )
          : undefined;
      if (!isCurrent()) return;
      if (!credential?.key || !(yield call(credential.isCurrent)))
        throw new Error('Credential unavailable');
      if (!isCurrent()) return;
      const { key, account: currentAccount, pending } = credential;
      const { allAccounts, biometricEnabledAppId, backupMethodByAppId } = yield select(
        (state: RootState) => state.account
      );
      const accountStillMatches = () => {
        const accounts = store.getState().account.allAccounts;
        if (!currentAccount) {
          const temp = store.getState().account.tempDetails;
          return pending
            ? accounts === allAccounts && temp?.realmId === pending.realmId &&
                temp?.accountIdentifier === pending.accountIdentifier &&
                temp?.setupId === pending.setupId &&
                temp?.startsForgotRecovery === pending.startsForgotRecovery &&
                temp?.recoveryMode === pending.recoveryMode &&
                temp?.recoveryAppId === pending.recoveryAppId
            : accounts.length === 0 && !temp;
        }
        if (
          !currentAccount.appId ||
          !currentAccount.realmId ||
          typeof currentAccount.accountIdentifier !== 'string'
        )
          return false;
        const matches = accounts.filter(
          (account) =>
            account.appId === currentAccount.appId ||
            account.realmId === currentAccount.realmId ||
            account.accountIdentifier === currentAccount.accountIdentifier
        );
        return (
          matches.length === 1 &&
          matches[0].appId === currentAccount.appId &&
          matches[0].realmId === currentAccount.realmId &&
          matches[0].accountIdentifier === currentAccount.accountIdentifier
        );
      };
      if (!accountStillMatches()) throw new Error('Saved account changed during authentication');
      const uint8array = yield call(stringToArrayBuffer, key);
      const canOpen = () => isCurrent() && accountStillMatches();
      if (!canOpen()) return;
      const { success, error, isActive } = yield call(
        dbManager.initializeRealm,
        uint8array,
        currentAccount?.realmId ?? pending?.realmId ?? REALM_FILE,
        {
          existingOnly: !pending?.setupId,
          isCurrent: canOpen,
          expectedAppId: currentAccount?.appId ?? (pending ? pending.recoveryAppId : appId || undefined),
          allowEmpty: !!pending,
          disallowedAppIds: pending ? allAccounts
            .filter((account) => pending.recoveryMode !== 'forgot' || account.appId !== pending.recoveryAppId)
            .map((account) => account.appId) : undefined,
        }
      );
      if (!canOpen()) return;

      if (!success) {
        throw Error(`Failed to load the database: ${error}`);
      }

      const ownsOpenedRealm = () => canOpen() && (!isActive || isActive());
      const persistedVersion = yield select((state) => state.storage.appVersion);
      const { defaultWalletCreated } = yield select((state) => state.storage);

      // setting correct app id from realm at login
      const keeperApp = yield call(dbManager.getObjectByIndex, RealmSchema.KeeperApp);
      if (!ownsOpenedRealm()) return;
      if (pending) {
        if (keeperApp?.id && ((pending.startsForgotRecovery && !pending.recoveryAppId) ||
            (pending.recoveryAppId && keeperApp.id !== pending.recoveryAppId) ||
            (allAccounts.some((account) => account.appId === keeperApp.id) &&
              !(pending.recoveryMode === 'forgot' && keeperApp.id === pending.recoveryAppId))))
          throw new Error('Pending setup owner is unavailable');
        if (!(yield call(credential.isCurrent)) || !ownsOpenedRealm()) return;
        const nextSession = originSession + Number(!!appId);
        if (appId) yield put(setAppId(''));
        if (loginAttempt !== attempt || currentBackupAccountSession() !== nextSession ||
            store.getState().storage.appId || (isActive && !isActive())) return;
        attempt.session = nextSession;
        yield put(setAppCreated(false));
        // Fresh R6 rows carry an app name (possibly empty) and no backup method.
        // An interrupted restore needs seed verification before writing any rows.
        const legacyRecovery = !pending.setupId && keeperApp &&
          (typeof keeperApp.appName !== 'string' || !keeperApp.backup || keeperApp.backup.method != null);
        yield put(setPendingSetupResume(pending.recoveryMode ??
          (pending.startsForgotRecovery ? 'forgot' : legacyRecovery ? 'restore' : 'new')));
        yield put(setKey(key));
        if (isCurrent() && (!isActive || isActive())) yield put(credsAuthenticated(true));
        return;
      }
      if (
        currentAccount
          ? keeperApp?.id !== currentAccount.appId
          : keeperApp?.id
          ? !!appId && keeperApp.id !== appId
          : !pending
      )
        throw new Error('Saved account does not match the opened KeeperApp');
      if (keeperApp?.id && method === LoginMethod.PIN)
        yield call(SecureStore.migrateCredential, credential, payload.passcode, ownsOpenedRealm);
      if (!ownsOpenedRealm()) return;
      if (!(yield call(credential.isCurrent))) throw new Error('Credential changed during login');
      if (!ownsOpenedRealm()) return;
      if (keeperApp?.id) {
        const onlyKnownAccount =
          allAccounts.length <= 1 && (!allAccounts.length || allAccounts[0].appId === keeperApp.id);
        yield put(
          migrateLegacyAutomaticCloudBackup({
            appId: keeperApp.id,
            canAttributeConsent: onlyKnownAccount && appId === keeperApp.id,
          })
        );
      }
      if (!ownsOpenedRealm()) return;
      const expectedAppId = keeperApp?.id ?? '';
      const loginAccountSession = originSession + Number(appId !== expectedAppId);
      if (appId !== expectedAppId) yield put(setAppId(expectedAppId));
      if (
        loginAttempt !== attempt ||
        currentBackupAccountSession() !== loginAccountSession ||
        store.getState().storage.appId !== expectedAppId
      )
        return;
      attempt.session = loginAccountSession;
      const canPublish = () => isCurrent() && (!isActive || isActive());
      if (!canPublish()) return;
      yield put(setKey(key));
      // Account selection establishes a new session. Preserve only a verified
      // base for that session before the remaining login/upgrade awaits.
      const loginBackupWriteIntent = keeperApp?.id
        ? captureBackupWriteIntent(keeperApp.id)
        : undefined;
      // Store temporary account details
      if (!currentAccount && !pending) {
        if (!canPublish()) return;
        yield put(setTempDetails({ realmId: REALM_FILE, accountIdentifier: '' }));
      }

      const newVersion = DeviceInfo.getVersion();
      const currentVersionCode = DeviceInfo.getBuildNumber();
      if (!canPublish() || store.getState().storage.appId !== expectedAppId) return;
      if (keeperApp?.id) {
        // Redux's version is shared by accounts. A different account may have
        // upgraded already; migrations must follow this selected Realm account.
        const previousVersion = keeperApp.version ?? persistedVersion;
        if (!semver.valid(previousVersion)) throw new Error('Account version unavailable');
        let current = keeperApp.version === newVersion;
        if (semver.lt(previousVersion, newVersion)) {
          current =
            (yield call(applyUpgradeSequence, {
              previousVersion,
              newVersion,
              originBackupAccountSession: loginAccountSession,
              originBackupWriteIntent: loginBackupWriteIntent,
            })) === true;
        }
        if (current && canPublish())
          yield call(
            observeCurrentVersionHistory,
            keeperApp.id,
            newVersion,
            currentVersionCode,
            loginAccountSession
          );
      }
      if (!canPublish() || store.getState().storage.appId !== expectedAppId) return;
      if (keeperApp?.id) {
        const currentKeeperApp: KeeperApp = yield call(
          dbManager.getObjectByIndex,
          RealmSchema.KeeperApp
        );
        if (!canPublish()) return;
        if (currentKeeperApp?.id !== keeperApp.id)
          throw new Error('Database owner changed during login');
        const { id } = currentKeeperApp;
        try {
          yield put(connectToNode());
          // const response = yield call(Relay.verifyReceipt, id, publicId);
          yield put(credsAuthenticatedError(''));

          yield put(fetchExchangeRates());
          yield put(fetchSignedDelayedTransaction());
          yield put(fetchDelayedPolicyUpdate());
          // Wallet/node refresh runs through its watcher after local unlock.
          // Waiting for network work here can hold the success modal for 15s.
          yield put(resetSyncing());
          yield put(autoSyncWallets(false, false, true, id));

          yield put(
            uaiChecks([
              uaiType.SIGNING_DEVICES_HEALTH_CHECK,
              uaiType.SECURE_VAULT,
              uaiType.RECOVERY_PHRASE_HEALTH_CHECK,
              uaiType.ZENDESK_TICKET,
              uaiType.SIGNING_DELAY,
              uaiType.POLICY_DELAY,
            ])
          );

          if (!currentAccount) {
            // upgraded app
            yield put(addAccount(keeperApp.id));
            const { loginMethod: existingLoginMethod, oneTimeBackupStatus } = yield select(
              (state) => state.settings
            );
            if (!canPublish()) return;
            if (existingLoginMethod == LoginMethod.BIOMETRIC)
              yield put(setBiometricEnabledAppId(keeperApp?.id));
            yield put(saveBackupMethodByAppId());
            yield put(
              updateOneTimeBackupStatus({
                appId: keeperApp.id,
                status: oneTimeBackupStatus.signingServer,
              })
            );
            yield put(saveDefaultWalletState({ appId: keeperApp.id, data: defaultWalletCreated }));
          }
          yield put(loadConciergeUserOnLogin({ appId: keeperApp.id }));
          yield put(
            setLoginMethod(
              keeperApp.id === biometricEnabledAppId ? LoginMethod.BIOMETRIC : LoginMethod.PIN
            )
          );
          if (backupMethodByAppId[keeperApp.id])
            yield put(setBackupType(backupMethodByAppId[keeperApp.id]));
        } catch (error) {
          if (!canPublish()) return;
          yield put(setRecepitVerificationError(true));
          yield put(credsAuthenticatedError(error));
          console.log(error);
        }
      }
      if (canPublish()) yield put(credsAuthenticated(true));
    } else {
      const result =
        method === LoginMethod.PIN
          ? yield call(SecureStore.checkSelectedPin, payload.passcode, appId)
          : method === LoginMethod.BIOMETRIC &&
            (yield call(
              SecureStore.verifySelectedBiometric,
              payload.passcode,
              appId,
              payload.biometricChallenge,
              'relogin'
            ))
          ? 'verified'
          : 'unavailable';
      if (!isCurrent()) return;
      if (result !== 'verified') {
        const message =
          result === 'incorrect'
            ? 'Incorrect Passcode'
            : method === LoginMethod.BIOMETRIC
            ? 'Biometric Auth Failed'
            : 'Saved credential is unavailable';
        throw new Error(message);
      }
      yield put(credsAuthenticated(true));
    }
  } catch (err) {
    if (!isCurrent()) return;
    yield put(credsAuthenticatedError(err));
    if (isCurrent()) yield put(credsAuthenticated(false));
  } finally {
    if (payload.biometricChallenge) SecureStore.cancelBiometricChallenge(payload.biometricChallenge);
    if (loginAttempt === attempt) loginAttempt = undefined;
  }
}

async function downgradeToPleb() {
  const app: KeeperApp = await dbManager.getObjectByIndex(RealmSchema.KeeperApp);
  const updatedSubscription: SubScription = {
    receipt: '',
    productId: SubscriptionTier.L1,
    name: SubscriptionTier.L1,
    level: AppSubscriptionLevel.L1,
    icon: 'assets/ic_pleb.svg',
  };
  dbManager.updateObjectById(RealmSchema.KeeperApp, app.id, {
    subscription: updatedSubscription,
  });
  store.dispatch(setSubscription(updatedSubscription.name));
  store.dispatch(setAutomaticCloudBackup({ appId: app.id, enabled: false }));
  await Relay.updateSubscription(app.id, app.publicId, {
    productId: SubscriptionTier.L1.toLowerCase(),
  });
}

async function updateSubscriptionFromRelayData(data) {
  const app: KeeperApp = await dbManager.getObjectByIndex(RealmSchema.KeeperApp);
  const wasAutoUpdateEnabledBeforeDowngrade =
    store.getState().storage.wasAutoUpdateEnabledBeforeDowngradeByAppId?.[app.id] === true;
  const isBtcPayment = data?.paymentType == 'btc_payment';
  let updatedSubscription: SubScription;
  if (isBtcPayment) {
    updatedSubscription = {
      receipt: data.transactionReceipt,
      productId: manipulateIosProdProductId(data.productId),
      name: data.plan,
      level: data.level,
      icon: data.icon,
      isDesktopPurchase: true,
    };
  } else {
    if (data.subscription?.paymentType) delete data.subscription?.paymentType;
    updatedSubscription = {
      ...data.subscription,
      isDesktopPurchase: false,
    };
  }
  dbManager.updateObjectById(RealmSchema.KeeperApp, app.id, {
    subscription: updatedSubscription,
  });
  store.dispatch(setSubscription(updatedSubscription.name));
  store.dispatch(
    setAutomaticCloudBackup({ appId: app.id, enabled: wasAutoUpdateEnabledBeforeDowngrade })
  );
  store.dispatch(setPlebDueToOffline(false));
  store.dispatch(setAutoUpdateEnabledBeforeDowngrade({ appId: app.id, enabled: false }));
}

export const credentialsAuthWatcher = createWatcher(credentialsAuthWorker, CREDS_AUTH);

let pinRotationSession: number | undefined;

function* changeAuthCredWorker({ payload }) {
  const { oldPasscode, newPasscode } = payload;
  const originSession = currentBackupAccountSession();
  if (pinRotationSession === originSession) return;
  pinRotationSession = originSession;
  const appId = store.getState().storage.appId;
  const isCurrent = () =>
    originSession === currentBackupAccountSession() && store.getState().storage.appId === appId;
  try {
    const origin = yield call(SecureStore.captureCredentialMutation, appId);
    if (!isCurrent()) return;
    const keeperApp = origin
      ? yield call(dbManager.getObjectByIndex, RealmSchema.KeeperApp)
      : undefined;
    if (!isCurrent()) return;
    const saved =
      appId && keeperApp?.id === appId
        ? yield call(
            SecureStore.rotateCredential,
            oldPasscode,
            newPasscode,
            appId,
            isCurrent,
            origin
          )
        : false;
    if (!isCurrent()) return;
    if (saved !== true) yield put(pinChangedFailed(true));
    if (isCurrent()) yield put(credsChanged(saved === true ? 'changed' : 'not-changed'));
  } catch {
    if (!isCurrent()) return;
    yield put(pinChangedFailed(true));
    if (isCurrent()) yield put(credsChanged('not-changed'));
  } finally {
    if (pinRotationSession === originSession) pinRotationSession = undefined;
  }
}

export const changeAuthCredWatcher = createWatcher(changeAuthCredWorker, CHANGE_AUTH_CRED);

function* changeLoginMethodWorker({
  payload,
}: {
  payload: { method: LoginMethod; pubKey: string; origin?: SecureStore.CredentialMutation };
}) {
  const originSession = currentBackupAccountSession();
  const initial = store.getState();
  const requestedAppId = initial.storage.appId;
  const requestedAccount = requestedAppId
    ? initial.account.allAccounts.find((entry) => entry.appId === requestedAppId)
    : initial.account.allAccounts.length === 0
    ? initial.account.tempDetails
    : undefined;
  const isCurrent = () => {
    const state = store.getState();
    const account = requestedAppId
      ? state.account.allAccounts.find((entry) => entry.appId === requestedAppId)
      : state.account.allAccounts.length === 0
      ? state.account.tempDetails
      : undefined;
    return (
      !!requestedAccount &&
      originSession === currentBackupAccountSession() &&
      state.storage.appId === requestedAppId &&
      account?.accountIdentifier === requestedAccount.accountIdentifier &&
      account?.realmId === requestedAccount.realmId
    );
  };
  try {
    const { method, pubKey } = payload;
    if (!isCurrent()) return;
    const revisionCheck =
      method === LoginMethod.BIOMETRIC
        ? payload.origin ??
          (yield call(SecureStore.captureCredentialMutation, requestedAppId || undefined))
        : undefined;
    if (!isCurrent() || (method === LoginMethod.BIOMETRIC && !revisionCheck)) return;
    const keeperApp = yield call(dbManager.getObjectByIndex, RealmSchema.KeeperApp);
    if (!isCurrent() || (keeperApp?.id ?? '') !== requestedAppId) return;
    if (method === LoginMethod.BIOMETRIC) {
      const savePubKey = yield call(
        SecureStore.storeBiometricPubKey,
        pubKey,
        keeperApp?.id,
        isCurrent,
        revisionCheck
      );
      if (!isCurrent()) return;
      if (savePubKey) {
        yield put(setLoginMethod(method));
        if (!isCurrent()) return;
        if (keeperApp?.id) yield put(setBiometricEnabledAppId(keeperApp?.id));
      }
    } else {
      yield put(setLoginMethod(method));
      yield put(setBiometricEnabledAppId(null));
    }
  } catch (err) {
    console.log('🚀 ~ changeLoginMethodWorker:', err);
  }
}

export const changeLoginMethodWatcher = createWatcher(changeLoginMethodWorker, CHANGE_LOGIN_METHOD);
