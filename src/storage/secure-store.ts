import * as Keychain from 'react-native-keychain';
import { Buffer } from 'buffer';
import NodeRSA from 'node-rsa';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import type { Account, TempDetails } from 'src/store/reducers/account';
import { store as reduxStore } from 'src/store/store';
import config from '../utils/service-utilities/config';
import { isStagedSetup, readPersistedLegacySetup, readPersistedSetupIntent, sameSetupIntent, type SetupIntent } from './setupIntent';
import {
  credentialFingerprint,
  generateRealmKey,
  isAppPin,
  isBiometricPublicKey,
  isLegacyCredential,
  isRealmKey,
  matchesPin,
  newCredential,
  parseCredential,
  realmKey,
  type CredentialRecord,
} from './credential-record';
import {
  reportStartupFailure,
  StartupFailureObserver,
  StartupFailurePhase,
} from './startup-failure-observer';

export { generateRealmKey, generateSetupId } from './credential-record';

type PendingOwner = TempDetails;
type Target = {
  service: string | undefined;
  account?: Account;
  pending?: PendingOwner;
};
type NativeCredential = {
  username: string;
  password: string;
  storage?: string;
  service?: string;
};
type Snapshot = { raw: NativeCredential; record: CredentialRecord; revision: number };

// One process-local queue bounds concurrent work and orders authentication with
// read/modify/write operations. Existing native record replacement is value-only.
let credentialQueue = Promise.resolve();
let queued = 0;
const MAX_QUEUED = 6;
const MAX_ACCOUNTS = 10; // Matches the supported account count in MultiUserScreen.
const revisions = new Map<string | undefined, number>();
const unavailable = () => new Error('Saved credential is unavailable');
class IncorrectPinError extends Error {
  constructor() {
    super('Incorrect Passcode');
  }
}
const duplicatePin = 'Passcode already exists';
const runCredentialWork = <T>(work: () => Promise<T>): Promise<T> => {
  if (queued >= MAX_QUEUED) return Promise.reject(unavailable());
  queued += 1;
  const result = credentialQueue.then(work);
  const release = () => {
    queued -= 1;
  };
  credentialQueue = result.then(release, release);
  return result;
};

const serviceFor = (identifier: string) => (identifier === '' ? undefined : identifier);
const read = async (service: Target['service']) => {
  try {
    return await Keychain.getGenericPassword({ service });
  } catch {
    throw unavailable();
  }
};
const same = (actual: NativeCredential | false, expected: NativeCredential | false) =>
  actual === false || expected === false
    ? actual === expected
    : actual.username === expected.username &&
      actual.password === expected.password &&
      (expected.storage === undefined || actual.storage === expected.storage) &&
      (expected.service === undefined || actual.service === expected.service);
const revisionFor = (service: Target['service']) => revisions.get(service) ?? 0;

const captureScope = () => {
  const session = currentBackupAccountSession();
  const initial = reduxStore.getState();
  const selected = initial.storage.appId;
  const { allAccounts, tempDetails } = initial.account;
  if (!Array.isArray(allAccounts) || allAccounts.length > MAX_ACCOUNTS) throw unavailable();

  const services = new Set<string | undefined>();
  const appIds = new Set<string>();
  const realmIds = new Set<string>();
  const validateOwner = ({ accountIdentifier, realmId }: PendingOwner) => {
    if (
      typeof accountIdentifier !== 'string' ||
      typeof realmId !== 'string' ||
      !realmId ||
      services.has(serviceFor(accountIdentifier)) ||
      realmIds.has(realmId)
    )
      throw unavailable();
    services.add(serviceFor(accountIdentifier));
    realmIds.add(realmId);
  };
  const accounts: Target[] = allAccounts.map((account) => {
    validateOwner(account);
    if (typeof account.appId !== 'string' || !account.appId || appIds.has(account.appId))
      throw unavailable();
    appIds.add(account.appId);
    const { appId, accountIdentifier, realmId, isDefault } = account;
    return {
      service: serviceFor(accountIdentifier),
      account: { appId, accountIdentifier, realmId, isDefault },
    };
  });
  let pending: Target | undefined;
  if (tempDetails) {
    validateOwner(tempDetails);
    const { accountIdentifier, realmId, setupId, startsForgotRecovery, recoveryMode, recoveryAppId, unwritten } = tempDetails;
    if (setupId !== undefined && !isStagedSetup(tempDetails)) throw unavailable();
    if ((recoveryMode !== undefined || recoveryAppId !== undefined) &&
        (!isStagedSetup(tempDetails) || (recoveryMode !== 'restore' && recoveryMode !== 'forgot') ||
          typeof recoveryAppId !== 'string' || !recoveryAppId)) throw unavailable();
    pending = { service: serviceFor(accountIdentifier), pending: { accountIdentifier, realmId, setupId, startsForgotRecovery, recoveryMode, recoveryAppId, unwritten } };
  }
  let unchanged = true;
  const isCurrent = () => {
    if (!unchanged || session !== currentBackupAccountSession()) return false;
    const state = reduxStore.getState();
    const current = state.account.allAccounts;
    const currentPending = state.account.tempDetails;
    unchanged =
      state.storage.appId === selected &&
      current.length === accounts.length &&
      !!currentPending === !!pending &&
      (!pending ||
        (currentPending?.accountIdentifier === pending.pending.accountIdentifier &&
          currentPending?.realmId === pending.pending.realmId &&
          currentPending?.setupId === pending.pending.setupId &&
          currentPending?.startsForgotRecovery === pending.pending.startsForgotRecovery &&
          currentPending?.recoveryMode === pending.pending.recoveryMode &&
          currentPending?.recoveryAppId === pending.pending.recoveryAppId)) &&
      accounts.every(
        ({ account }, index) =>
          account.appId === current[index]?.appId &&
          account.accountIdentifier === current[index]?.accountIdentifier &&
          account.realmId === current[index]?.realmId
      );
    return unchanged;
  };

  return { selected, accounts, pending, isCurrent };
};
type Scope = ReturnType<typeof captureScope>;

const allTargets = ({ accounts, pending }: Scope): Target[] =>
  pending ? [...accounts, pending] : accounts.length ? accounts : [{ service: undefined }];
const selectedTarget = (scope: Scope, appId?: string) => {
  if (appId) {
    return scope.selected === appId
      ? scope.accounts.find(({ account }) => account.appId === appId)
      : undefined;
  }
  return !scope.selected && !scope.accounts.length ? scope.pending : undefined;
};

const load = async (target: Target): Promise<Snapshot | undefined> => {
  const revision = revisionFor(target.service);
  const raw = await read(target.service);
  if (!raw) return undefined;
  if (
    typeof raw.username !== 'string' ||
    !raw.username ||
    (target.service !== undefined && raw.service !== undefined && raw.service !== target.service)
  )
    throw unavailable();
  return { raw: { ...raw }, record: parseCredential(raw.password), revision };
};

const check = async (target: Target, snapshot: Snapshot, isCurrent: () => boolean) =>
  isCurrent() &&
  snapshot.revision === revisionFor(target.service) &&
  same(await read(target.service), snapshot.raw) &&
  isCurrent();

// Keep an unacknowledged setup write locked until cold startup, even if
// a later read reports absence. Only the write's own readback can clear it.
const reservedWrites = new Map<Target['service'], string>();

const replace = async (
  target: Target,
  prior: Snapshot | undefined,
  record: CredentialRecord,
  isCurrent: () => boolean,
  reserveWrite?: () => Promise<boolean>
): Promise<Snapshot | undefined> => {
  if (!isCurrent() || (prior && prior.revision !== revisionFor(target.service))) return undefined;
  const expected = {
    username: prior?.raw.username ?? config.ENC_KEY_STORAGE_IDENTIFIER,
    password: JSON.stringify(record),
    storage: prior?.raw.storage,
    service: prior?.raw.service,
  };
  // Android's setter otherwise selects its current default cipher. Preserve the
  // cipher that supplied this credential, including a legacy supported cipher.
  const storage =
    expected.storage === undefined || expected.storage === 'keychain'
      ? undefined
      : Object.values(Keychain.STORAGE_TYPE).find((cipher) => cipher === expected.storage);
  if (expected.storage && expected.storage !== 'keychain' && !storage) return undefined;
  // Keep all checks and allocations before the final service-specific reread.
  parseCredential(expected.password);
  const before = await read(target.service);
  if (!isCurrent() || !same(before, prior?.raw ?? false)) return undefined;
  if (same(before, expected)) return prior;
  if (reserveWrite && (!(await reserveWrite()) || !isCurrent() ||
      !same(await read(target.service), before) || !isCurrent())) return undefined;
  const setupId = !prior && target.pending?.setupId;
  if (setupId) reservedWrites.set(target.service, setupId);
  let acknowledged = false;
  try {
    acknowledged = !!(await Keychain.setGenericPassword(expected.username, expected.password, {
      service: target.service,
      accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED,
      keeperPreserveExisting: true,
      ...(storage ? { storage } : {}),
    }));
  } catch {
    // Native may commit before rejecting its acknowledgment.
  }

  let saved: NativeCredential | false | undefined;
  try {
    try {
      saved = await read(target.service);
    } catch {
      // One retry distinguishes a transient read failure from an unknown commit.
      saved = await read(target.service);
    }
  } finally {
    if (setupId && !acknowledged && saved === false) reservedWrites.delete(target.service);
    if (saved === undefined || !same(saved, before))
      revisions.set(target.service, revisionFor(target.service) + 1);
  }
  if (
    !saved ||
    !same(saved, expected) ||
    (target.service !== undefined &&
      saved.service !== undefined &&
      saved.service !== target.service)
  )
    return undefined;
  return { raw: { ...saved }, record, revision: revisionFor(target.service) };
};

const pinAlreadyUsed = async (
  scope: Scope,
  pin: string,
  isCurrent: () => boolean,
  excluded?: Target
) => {
  // Scan sequentially to bound peak KDF memory to a single account.
  for (const target of allTargets(scope).filter((entry) => entry !== excluded)) {
    if (!isCurrent()) throw unavailable();
    // eslint-disable-next-line no-await-in-loop
    const snapshot = await load(target);
    // eslint-disable-next-line no-await-in-loop
    const matched = snapshot && (await matchesPin(snapshot.record, pin, isCurrent));
    if (!isCurrent()) throw unavailable();
    if (matched) return true;
  }
  return false;
};

export const canStageCredential = async (identifier: string) => {
  try {
    if (typeof identifier !== 'string') return false;
    const scope = captureScope();
    const service = serviceFor(identifier);
    const firstSetup = !scope.accounts.length;
    if (scope.pending || scope.accounts.length >= MAX_ACCOUNTS ||
        (firstSetup ? !!scope.selected || service !== undefined : service === undefined) ||
        scope.accounts.some((candidate) => candidate.service === service)) return false;
    return await runCredentialWork(async () =>
      scope.isCurrent() && !(await read(service)) && scope.isCurrent());
  } catch {
    return false;
  }
};

export const replaceUnwrittenSetup = async (intent: SetupIntent, replaceIntent: () => boolean) => {
  try {
    const scope = captureScope();
    const target = scope.pending;
    const isCurrent = () => scope.isCurrent() &&
      reduxStore.getState().account.tempDetails?.unwritten === true && readPersistedSetupIntent(intent);
    if (intent.unwritten !== true || !sameSetupIntent(target?.pending, intent) || intent.recoveryMode)
      return false;
    return await runCredentialWork(async () =>
      isCurrent() && (await read(target.service)) === false && isCurrent() && replaceIntent());
  } catch {
    return false;
  }
};

// Serialize with native writes that may outlive a cancelled saga. Never
// infer absence from a different account, a read error or stale setup state.
export const canRetrySetup = async (intent: TempDetails) => {
  try {
    const scope = captureScope();
    const target = scope.pending;
    if (!target || !isStagedSetup(intent) || !sameSetupIntent(target.pending, intent) || intent.recoveryMode)
      return false;
    const current = () => scope.isCurrent() && reservedWrites.get(target.service) !== intent.setupId &&
      reduxStore.getState().account.tempDetails?.unwritten === intent.unwritten &&
      readPersistedSetupIntent(intent);
    return await runCredentialWork(async () =>
      current() && (await read(target.service)) === false && current());
  } catch {
    return false;
  }
};

export const createCredential = async (
  pin: string, key: string, identifier: string, reserveSetupWrite?: () => Promise<boolean>
) => {
  try {
    if (!isAppPin(pin) || !isRealmKey(key) || typeof identifier !== 'string') return false;
    const scope = captureScope();
    const service = serviceFor(identifier);
    const firstSetup = scope.accounts.length === 0;
    if (
      (firstSetup ? !!scope.selected || service !== undefined : service === undefined) ||
      scope.pending?.service !== service ||
      !isStagedSetup(scope.pending?.pending) ||
      scope.accounts.length >= MAX_ACCOUNTS ||
      scope.accounts.some((candidate) => candidate.service === service)
    )
      return false;
    const intent = scope.pending.pending;
    const { isCurrent } = scope;
    let durableIntent = intent;
    const isDurable = () => isCurrent() && readPersistedSetupIntent(durableIntent);
    const reserveWrite = intent.unwritten === true ? async () => {
      if (!reserveSetupWrite || !isDurable() || !(await reserveSetupWrite())) return false;
      durableIntent = { ...intent, unwritten: undefined };
      return isDurable();
    } : undefined;
    return await runCredentialWork(async () => {
      if (!isDurable() || reservedWrites.get(service) === intent.setupId) return false;
      // A retry uses the same staged service and never overwrites a committed record.
      if ((await read(service)) !== false) {
        reservedWrites.set(service, intent.setupId);
        return false;
      }
      if (await pinAlreadyUsed(scope, pin, isCurrent, scope.pending)) return duplicatePin;
      if (!isCurrent()) return false;
      const candidate = await newCredential(pin, key, isCurrent);
      candidate.metadata = { setupIntent: {
        setupId: intent.setupId, realmId: intent.realmId, accountIdentifier: intent.accountIdentifier,
        ...(intent.startsForgotRecovery && { startsForgotRecovery: true }),
      } };
      return !!(await replace(scope.pending, undefined, candidate, isDurable, reserveWrite)) && isDurable();
    });
  } catch {
    return false;
  }
};

type Proof = {
  target: Target;
  snapshot: Snapshot;
  scope: Scope;
};

type UnlockedCredential = {
  key: string;
  account?: Account;
  pending?: PendingOwner;
  isCurrent: () => Promise<boolean>;
};
const proofs = new WeakMap<UnlockedCredential, Proof>();

const unlocked = (proof: Proof): UnlockedCredential => {
  const { pending, account } = proof.target;
  const { record } = proof.snapshot;
  const nativeIntent = isLegacyCredential(record) ? undefined : record.metadata?.setupIntent;
  const isPendingIntact = () => !pending
    ? !!account || nativeIntent === undefined
    : pending.setupId === undefined
      ? isLegacyCredential(record) && readPersistedLegacySetup(pending)
      : isStagedSetup(pending) && sameSetupIntent(pending, nativeIntent) &&
        readPersistedSetupIntent(pending, pending.recoveryMode, pending.recoveryAppId);
  if (!isPendingIntact()) throw unavailable();
  const credential = {
    key: realmKey(proof.snapshot.record),
    account: proof.target.account,
    pending: proof.target.pending,
    isCurrent: async () => {
      try {
        return await runCredentialWork(() =>
          check(proof.target, proof.snapshot,
            () => proof.scope.isCurrent() && isPendingIntact())
        );
      } catch {
        return false;
      }
    },
  };
  proofs.set(credential, proof);
  return credential;
};

const authenticatePin = async (
  scope: Scope,
  pin: string,
  targets: Target[],
  requireRecord = false
) => {
  if (!scope.isCurrent()) throw unavailable();
  if (!isAppPin(pin)) throw new IncorrectPinError();
  let proof: Proof | undefined;
  let recordFound = false;
  // A full scan detects ambiguous PIN matches across legacy and new accounts.
  for (const target of targets) {
    if (!scope.isCurrent()) throw unavailable();
    // eslint-disable-next-line no-await-in-loop
    const snapshot = await load(target);
    if (!snapshot && requireRecord) throw unavailable();
    if (snapshot) {
      recordFound = true;
      // eslint-disable-next-line no-await-in-loop
      const matched = await matchesPin(snapshot.record, pin, scope.isCurrent);
      // The selected-account result must observe a conclusive mismatch even
      // when the native record changes while the PIN check is in flight.
      // eslint-disable-next-line no-await-in-loop
      if (requireRecord && !(await check(target, snapshot, scope.isCurrent))) throw unavailable();
      if (matched) {
        if (proof) throw unavailable();
        proof = { target, snapshot, scope };
      }
    }
  }
  if (!recordFound || !scope.isCurrent()) throw unavailable();
  if (!proof) throw new IncorrectPinError();
  if (!requireRecord && !(await check(proof.target, proof.snapshot, scope.isCurrent)))
    throw unavailable();
  return proof;
};

export const unlockWithPin = async (pin: string, appId?: string): Promise<UnlockedCredential> => {
  const scope = captureScope();
  const selected = appId === undefined ? undefined : selectedTarget(scope, appId);
  if (appId !== undefined && !selected) throw unavailable();
  return runCredentialWork(async () =>
    unlocked(
      await authenticatePin(scope, pin, selected ? [selected] : allTargets(scope), !!selected)
    )
  );
};

export const checkSelectedPin = async (
  pin: string,
  appId: string
): Promise<'verified' | 'incorrect' | 'unavailable'> => {
  try {
    if (!isAppPin(pin)) return 'unavailable';
    const scope = captureScope();
    const selected = appId && selectedTarget(scope, appId);
    if (!selected) return 'unavailable';
    await runCredentialWork(() => authenticatePin(scope, pin, [selected], true));
    return 'verified';
  } catch (error) {
    return error instanceof IncorrectPinError ? 'incorrect' : 'unavailable';
  }
};

export const verifySelectedPin = async (pin: string, appId: string) =>
  (await checkSelectedPin(pin, appId)) === 'verified';

export type BiometricPurpose = 'login' | 'relogin' | 'sign-transaction' | 'add-mobile-key';
type SelectedBiometricPurpose = Exclude<BiometricPurpose, 'login'>;
export type BiometricChallenge = Readonly<{ payload: string }>;

type ChallengeState = {
  appId: string;
  purpose: BiometricPurpose;
  target: Target;
  scope: Scope;
  deadline: number;
  enabled: () => boolean;
  fingerprint?: string;
  revision?: number;
  claimed: boolean;
};

const CHALLENGE_TTL_MS = 120_000;
const MAX_CHALLENGES = 6;
const biometricChallenges = new Map<BiometricChallenge, ChallengeState>();
const biometricNow = () => globalThis.performance.now();
const fingerprint = ({ username, password, service, storage }: NativeCredential) =>
  credentialFingerprint(JSON.stringify([username, password, service, storage]));
const isSelectedBiometricPurpose = (purpose: unknown): purpose is SelectedBiometricPurpose =>
  purpose === 'relogin' || purpose === 'sign-transaction' || purpose === 'add-mobile-key';

let enablementEpoch = 0;
let observingEnablement = false;
const observeBiometricEnablement = () => {
  if (observingEnablement) return;
  const readEnablement = () => {
    const state = reduxStore.getState();
    return [state.account.biometricEnabledAppId, state.settings?.loginMethod];
  };
  let [appId, method] = readEnablement();
  // Observe every enablement transition, including disable followed by
  // re-enable before the native prompt or a subsequent Realm open resolves.
  reduxStore.subscribe(() => {
    const [nextAppId, nextMethod] = readEnablement();
    if (nextAppId === appId && nextMethod === method) return;
    appId = nextAppId;
    method = nextMethod;
    enablementEpoch += 1;
  });
  observingEnablement = true;
};

export const cancelBiometricChallenge = (challenge?: BiometricChallenge) => {
  if (challenge) biometricChallenges.delete(challenge);
};

const biometricChallengeCurrent = (pending: ChallengeState) =>
  biometricNow() < pending.deadline && pending.scope.isCurrent() && pending.enabled();

export const beginBiometricChallenge = async (
  appId: string,
  purpose: BiometricPurpose
): Promise<BiometricChallenge | undefined> => {
  let challenge: BiometricChallenge | undefined;
  try {
    if (purpose !== 'login' && !isSelectedBiometricPurpose(purpose)) return undefined;
    const scope = captureScope();
    const target =
      purpose === 'login'
        ? scope.accounts.find(({ account }) => account.appId === appId) ??
          (!scope.accounts.length && scope.selected === appId
            ? scope.pending ?? { service: undefined }
            : undefined)
        : appId && selectedTarget(scope, appId);
    if (!target) return undefined;

    observeBiometricEnablement();
    const originEnablement = enablementEpoch;
    const method = reduxStore.getState().settings?.loginMethod;
    const enabled = () => {
      const state = reduxStore.getState();
      if (enablementEpoch !== originEnablement || state.settings?.loginMethod !== method)
        return false;
      if (purpose === 'login' && scope.accounts.length === 0) return method === 'BIOMETRIC';
      return (
        state.account.biometricEnabledAppId === appId &&
        (purpose === 'login' || method === 'BIOMETRIC')
      );
    };
    if (!enabled()) return undefined;
    for (const [token, pending] of biometricChallenges) {
      if (!biometricChallengeCurrent(pending)) cancelBiometricChallenge(token);
    }
    if (biometricChallenges.size >= MAX_CHALLENGES) return undefined;

    const token = Object.freeze({ payload: `keeper-biometric-v1:${generateRealmKey()}` });
    challenge = token;
    const pending: ChallengeState = {
      appId,
      purpose,
      target,
      scope,
      enabled,
      deadline: biometricNow() + CHALLENGE_TTL_MS,
      claimed: false,
    };
    const isCurrent = () =>
      biometricChallenges.get(token) === pending && biometricChallengeCurrent(pending);
    biometricChallenges.set(token, pending);

    const loaded = await runCredentialWork(async () => {
      if (!isCurrent()) return false;
      const snapshot = await load(target);
      if (!snapshot?.record.pubKey || !isCurrent()) return false;
      pending.fingerprint = fingerprint(snapshot.raw);
      pending.revision = snapshot.revision;
      return true;
    });
    if (loaded && isCurrent()) return token;
  } catch {
    // Native enrollment, randomness and read errors fail through the same path.
  }
  cancelBiometricChallenge(challenge);
  return undefined;
};

const authenticateBiometric = async (
  signature: string,
  appId: string,
  challenge: BiometricChallenge | undefined,
  purpose: BiometricPurpose
): Promise<Proof> => {
  const pending = challenge && biometricChallenges.get(challenge);
  if (!pending || pending.claimed || !pending.fingerprint) throw unavailable();
  pending.claimed = true;
  const { target, scope } = pending;
  const isCurrent = () =>
    biometricChallenges.get(challenge) === pending && biometricChallengeCurrent(pending);
  try {
    if (
      pending.appId !== appId ||
      pending.purpose !== purpose ||
      typeof signature !== 'string' ||
      !signature ||
      signature.length > 4096 ||
      !isCurrent()
    )
      throw unavailable();

    return await runCredentialWork(async () => {
      if (!isCurrent()) throw unavailable();
      const snapshot = await load(target);
      if (
        !snapshot?.record.pubKey ||
        !isCurrent() ||
        snapshot.revision !== pending.revision ||
        fingerprint(snapshot.raw) !== pending.fingerprint
      )
        throw unavailable();

      const signer = new NodeRSA();
      signer.importKey(Buffer.from(snapshot.record.pubKey, 'base64'), 'public-der');
      if (
        !signer.verify(Buffer.from(challenge.payload), signature, 'utf8', 'base64') ||
        !(await check(target, snapshot, isCurrent))
      )
        throw unavailable();
      return {
        target,
        snapshot,
        scope: { ...scope, isCurrent: () => scope.isCurrent() && pending.enabled() },
      };
    });
  } catch {
    throw unavailable();
  } finally {
    cancelBiometricChallenge(challenge);
  }
};

export const unlockWithBiometric = async (
  signature: string,
  appId: string,
  challenge?: BiometricChallenge
): Promise<UnlockedCredential> =>
  unlocked(await authenticateBiometric(signature, appId, challenge, 'login'));

export const verifySelectedBiometric = async (
  signature: string,
  appId: string,
  challenge?: BiometricChallenge,
  purpose: SelectedBiometricPurpose = 'relogin'
) => {
  try {
    return (
      isSelectedBiometricPurpose(purpose) &&
      !!(await authenticateBiometric(signature, appId, challenge, purpose))
    );
  } catch {
    return false;
  }
};

export const migrateCredential = async (
  credential: UnlockedCredential,
  pin: string,
  stillVerified: () => boolean
) => {
  try {
    const proof = proofs.get(credential);
    if (!proof) return false;
    const { target, snapshot, scope } = proof;
    if (!isLegacyCredential(snapshot.record)) return false;
    const isCurrent = () => scope.isCurrent() && stillVerified();
    return await runCredentialWork(async () => {
      if (
        !(await check(target, snapshot, isCurrent)) ||
        !(await matchesPin(snapshot.record, pin, isCurrent))
      )
        return false;
      const next = await newCredential(pin, realmKey(snapshot.record), isCurrent, snapshot.record);
      const saved = await replace(target, snapshot, next, isCurrent);
      if (!saved) return false;
      proof.snapshot = saved;
      return isCurrent();
    });
  } catch {
    return false;
  }
};

export const rotateCredential = async (
  oldPin: string,
  newPin: string,
  appId: string,
  stillVerified: () => boolean,
  origin?: CredentialMutation
) => {
  try {
    if (!isAppPin(oldPin) || !isAppPin(newPin)) return false;
    const proof = origin ? mutationProofs.get(origin) : undefined;
    if (origin && (!proof || origin.appId !== appId)) return false;
    const scope = proof?.scope ?? captureScope();
    const target = appId && (proof?.target ?? selectedTarget(scope, appId));
    if (!target) return false;
    const isCurrent = () => scope.isCurrent() && stillVerified();
    return await runCredentialWork(async () => {
      if (!isCurrent()) return false;
      const snapshot =
        proof?.snapshot ?? (await authenticatePin(scope, oldPin, [target], true)).snapshot;
      if (
        proof &&
        (!(await check(target, snapshot, isCurrent)) ||
          !(await matchesPin(snapshot.record, oldPin, isCurrent)))
      )
        return false;
      if (!isCurrent()) return false;
      if (oldPin === newPin || (await pinAlreadyUsed(scope, newPin, isCurrent, target)))
        return duplicatePin;
      if (!isCurrent()) return false;
      const next = await newCredential(
        newPin,
        realmKey(snapshot.record),
        isCurrent,
        snapshot.record
      );
      return !!(await replace(target, snapshot, next, isCurrent)) && isCurrent();
    });
  } catch {
    return false;
  }
};

export type CredentialMutation = { readonly appId?: string };
const mutationProofs = new WeakMap<CredentialMutation, Proof>();

export const captureCredentialMutation = async (
  appId?: string
): Promise<CredentialMutation | undefined> => {
  try {
    const scope = captureScope();
    const target = selectedTarget(scope, appId);
    if (!target) return undefined;
    return await runCredentialWork(async () => {
      if (!scope.isCurrent()) return undefined;
      const snapshot = await load(target);
      if (!snapshot || !scope.isCurrent()) return undefined;
      const origin = { appId };
      mutationProofs.set(origin, { scope, target, snapshot });
      return origin;
    });
  } catch {
    return undefined;
  }
};

export const storeBiometricPubKey = async (
  pubKey: string,
  appId?: string,
  stillVerified?: () => boolean,
  origin?: CredentialMutation
) => {
  try {
    if (!isBiometricPublicKey(pubKey)) return false;
    const proof = origin ? mutationProofs.get(origin) : undefined;
    if (origin && (!proof || origin.appId !== appId)) return false;
    const scope = proof?.scope ?? captureScope();
    const target = proof?.target ?? selectedTarget(scope, appId);
    if (!target) return false;
    const isCurrent = () => scope.isCurrent() && (stillVerified?.() ?? true);
    return await runCredentialWork(async () => {
      if (!isCurrent()) return false;
      const snapshot = proof?.snapshot ?? (await load(target));
      if (!snapshot || !isCurrent()) return false;
      const next = { ...snapshot.record, pubKey };
      return !!(await replace(target, snapshot, next, isCurrent)) && isCurrent();
    });
  } catch {
    return false;
  }
};

// Startup must distinguish an unreadable Keychain from a successfully empty
// one. Preserve legacy behavior unless the caller explicitly requests errors.
export const hasPin = async (
  { throwOnError = false }: { throwOnError?: boolean } = {},
  onFailure: StartupFailureObserver | undefined = undefined
) => {
  let phase: StartupFailurePhase = 'ACCOUNT_STATE';
  let reported = false;
  try {
    const state = reduxStore.getState();
    const { allAccounts, tempDetails } = state.account;
    const owners = tempDetails ? [...allAccounts, tempDetails] : allAccounts;
    // A legacy installation with no catalog or pending setup uses the default service.
    const candidates = owners.length ? owners : [{ accountIdentifier: '' }];
    for (const owner of candidates) {
      phase = 'ACCOUNT_STATE';
      if (typeof owner.accountIdentifier !== 'string') throw unavailable();
      const identifier = serviceFor(owner.accountIdentifier);
      phase = 'NATIVE_CREDENTIAL_READ';
      let pending;
      try {
        pending = Keychain.getGenericPassword({ service: identifier });
      } catch (err) {
        reported = true;
        reportStartupFailure(onFailure, phase, 'THREW', err);
        throw err;
      }
      let credentials;
      try {
        // eslint-disable-next-line no-await-in-loop
        credentials = await pending;
      } catch (err) {
        reported = true;
        reportStartupFailure(onFailure, phase, 'REJECTED', err);
        throw err;
      }
      phase = 'CREDENTIAL_JSON';
      if (credentials) {
        try {
          JSON.parse(credentials.password);
        } catch {
          throw new SyntaxError('Invalid credential JSON');
        }
        // An unrecognized but occupied service cannot authorize new setup.
        return true;
      }
    }
    phase = 'ACCOUNT_STATE';
    if (allAccounts.length || state.storage?.appId || (tempDetails && !isStagedSetup(tempDetails)))
      throw unavailable();
    return false;
  } catch (err) {
    if (!reported) reportStartupFailure(onFailure, phase, 'THREW', err);
    if (throwOnError) throw err;
    return false;
  }
};
