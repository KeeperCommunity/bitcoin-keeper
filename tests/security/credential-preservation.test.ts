import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import CryptoJS from 'crypto-js';

// Exercise the release KDF even when suites share a throttled CI CPU.
jest.setTimeout(60_000);

type NativeRecord = { username: string; password: string; storage?: string; service?: string };
type Options = {
  service?: string;
  accessible?: string;
  keeperPreserveExisting?: boolean;
  storage?: string;
};
type Owner = { appId: string; accountIdentifier: string; realmId: string };

const OWNER_A: Owner = {
  appId: 'fixture-a',
  accountIdentifier: 'fixture-service-a',
  realmId: 'fixture-realm-a',
};
const OWNER_B: Owner = {
  appId: 'fixture-b',
  accountIdentifier: 'fixture-service-b',
  realmId: 'fixture-realm-b',
};
const OLD_PIN = '1111';
const NEW_PIN = '2222';
const OTHER_PIN = '3333';
const KEY = 'ab'.repeat(32);
const OTHER_KEY = 'cd'.repeat(32);
const USERNAME = 'fixture-original-user';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const signatureFor = (payload: string) =>
  sign('sha256', Buffer.from(payload), privateKey).toString('base64');
const biometricChallenge = async (
  boundary: typeof import('src/storage/secure-store'),
  appId: string,
  purpose: Parameters<typeof boundary.beginBiometricChallenge>[1]
) => {
  const challenge = await boundary.beginBiometricChallenge(appId, purpose);
  expect(challenge).toBeDefined();
  return challenge!;
};

const mockGet = jest.fn<Promise<NativeRecord | false>, [Options]>();
const mockSet = jest.fn<Promise<false | { service?: string }>, [string, string, Options]>();
const mockDelete = jest.fn();
const mockDispatch = jest.fn();
let mockState: {
  storage: { appId: string };
  account: {
    allAccounts: Owner[];
    tempDetails?: Omit<Owner, 'appId'> & { setupId?: string; startsForgotRecovery?: true; unwritten?: true };
    biometricEnabledAppId?: string;
  };
  settings?: { loginMethod: string };
};
let mockEpoch: number;
let mockPersistedAccount: string | undefined;
let mockStoreListeners: Set<() => void>;
let records: Map<string | undefined, NativeRecord>;

// Run the same OpenSSL KDF without a mobile runtime. Copy Node's Buffer
// into the Jest realm to match the native module's Uint8Array result.
jest.mock('react-native-quick-crypto', () => ({
  scrypt(pin: Uint8Array, salt: Uint8Array, length: number, options: import('crypto').ScryptOptions,
    done: (error: Error | null, bytes?: Uint8Array) => void) {
    const { scrypt } = require('node:crypto') as typeof import('crypto');
    scrypt(pin, salt, length, options, (error, bytes) =>
      error ? done(error) : done(null, new Uint8Array(bytes))
    );
  },
}));
jest.mock('react-native-keychain', () => ({
  ACCESSIBLE: { WHEN_UNLOCKED: 'WhenUnlocked' },
  STORAGE_TYPE: { AES_CBC: 'KeystoreAESCBC', AES_GCM_NO_AUTH: 'KeystoreAESGCM_NoAuth' },
  getGenericPassword: (options: Options) => mockGet(options),
  setGenericPassword: (username: string, password: string, options: Options) =>
    mockSet(username, password, options),
  resetGenericPassword: (options: Options) => mockDelete(options),
}));
jest.mock('src/storage', () => ({ getString: () => mockPersistedAccount }));
jest.mock('src/store/store', () => ({
  store: {
    getState: () => mockState,
    dispatch: (action: unknown) => mockDispatch(action),
    subscribe: (listener: () => void) => {
      mockStoreListeners.add(listener);
      return () => mockStoreListeners.delete(listener);
    },
  },
}));
jest.mock('src/services/backup/transport', () => ({
  currentBackupAccountSession: () => mockEpoch,
}));
jest.mock('src/utils/service-utilities/config', () => ({
  __esModule: true,
  default: { ENC_KEY_STORAGE_IDENTIFIER: 'fixture-config-user' },
}));
jest.mock('react-native-rsa-native', () => ({ RSA: {} }));
jest.mock('react-native', () => ({
  TurboModuleRegistry: {
    getEnforcing(name: string) {
      if (name !== 'RNGetRandomValues') throw new Error('Unexpected synthetic native module');
      return {
        getRandomBase64: (length: number) =>
          require('node:crypto').randomBytes(length).toString('base64'),
      };
    },
  },
}));

function stageSetup(accountIdentifier: string, setupId = 'c'.repeat(32), startsForgotRecovery?: true) {
  const pending = { accountIdentifier, realmId: 'keeper.realm' + accountIdentifier, setupId,
    ...(startsForgotRecovery && { startsForgotRecovery }) };
  mockState.account.tempDetails = pending;
  mockPersistedAccount = JSON.stringify({ account: JSON.stringify(mockState.account) });
  return pending;
}

function restart(): typeof import('src/storage/secure-store') {
  let boundary: typeof import('src/storage/secure-store');
  jest.isolateModules(() => {
    boundary = require('src/storage/secure-store');
  });
  return boundary!;
}

function installLegacy(service: string | undefined, pin = OLD_PIN, key = KEY, pubKey?: string) {
  const hash = createHash('sha512').update(pin).digest('hex');
  const record = {
    username: USERNAME,
    password: JSON.stringify({
      hash,
      enc_key: CryptoJS.AES.encrypt(key, hash).toString(),
      ...(pubKey ? { pubKey } : {}),
      label: 'fixture-retained',
    }),
  };
  records.set(service, record);
  return record;
}

function readRecord(service = OWNER_A.accountIdentifier) {
  return JSON.parse(records.get(service)!.password);
}

const commit = async (username: string, password: string, options: Options) => {
  records.set(options.service, { username, password });
  return { service: options.service };
};

function switchTo(appId: string) {
  mockEpoch += 1;
  mockState.storage.appId = appId;
}

function pauseFirstRead() {
  let ready!: () => void;
  let resume!: () => void;
  const started = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  mockGet.mockImplementationOnce(async ({ service }) => {
    const before = records.get(service);
    ready();
    await gate;
    return before ?? false;
  });
  return { started, resume };
}

beforeEach(() => {
  mockState = {
    storage: { appId: OWNER_A.appId },
    account: { allAccounts: [{ ...OWNER_A }], biometricEnabledAppId: OWNER_A.appId },
    settings: { loginMethod: 'BIOMETRIC' },
  };
  mockEpoch = 1;
  mockPersistedAccount = undefined;
  mockStoreListeners = new Set();
  records = new Map();
  mockGet.mockReset().mockImplementation(async ({ service }) => records.get(service) ?? false);
  mockSet.mockReset().mockImplementation(commit);
  mockDispatch.mockClear();
  mockDelete.mockClear();
});

afterEach(() => {
  expect(mockDelete).not.toHaveBeenCalled();
  expect(mockDispatch).not.toHaveBeenCalled();
});

test('a legacy default service unlocks before and after restart and converts only on verified request', async () => {
  mockState.account.allAccounts = [];
  const original = installLegacy(undefined, OLD_PIN, KEY, PUBLIC_KEY);
  const boundary = restart();
  const initialChallenge = await biometricChallenge(boundary, OWNER_A.appId, 'login');
  const biometric = await boundary.unlockWithBiometric(
    signatureFor(initialChallenge.payload),
    OWNER_A.appId,
    initialChallenge
  );
  expect(biometric.key).toBe(KEY);
  const recovered = await boundary.unlockWithPin(OLD_PIN);
  expect(recovered.key).toBe(KEY);
  expect(records.get(undefined)).toEqual(original);
  expect(await boundary.migrateCredential(recovered, OLD_PIN, () => false)).toBe(false);
  expect(records.get(undefined)).toEqual(original);
  expect(await boundary.migrateCredential(recovered, OLD_PIN, () => true)).toBe(true);
  expect(records.get(undefined)!.username).toBe(USERNAME);
  expect(JSON.parse(records.get(undefined)!.password)).toMatchObject({
    version: 1,
    pubKey: PUBLIC_KEY,
    metadata: { label: 'fixture-retained' },
  });
  expect(JSON.parse(records.get(undefined)!.password)).not.toHaveProperty('hash');
  const afterRestart = restart();
  expect((await afterRestart.unlockWithPin(OLD_PIN)).key).toBe(KEY);
  const restartedChallenge = await biometricChallenge(afterRestart, OWNER_A.appId, 'login');
  expect(
    (
      await afterRestart.unlockWithBiometric(
        signatureFor(restartedChallenge.payload),
        OWNER_A.appId,
        restartedChallenge
      )
    ).key
  ).toBe(KEY);
});

test('legacy enrollment preserves the exact wrapping fields, extra metadata, native policy and username', async () => {
  const original = installLegacy(OWNER_A.accountIdentifier);
  expect(await restart().storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(true);
  const saved = records.get(OWNER_A.accountIdentifier)!;
  expect(saved.username).toBe(USERNAME);
  expect(JSON.parse(saved.password)).toEqual({
    ...JSON.parse(original.password),
    pubKey: PUBLIC_KEY,
  });
  expect(mockSet).toHaveBeenCalledWith(USERNAME, saved.password, {
    service: OWNER_A.accountIdentifier,
    accessible: 'WhenUnlocked',
    keeperPreserveExisting: true,
  });
  expect(
    mockGet.mock.invocationCallOrder[mockGet.mock.invocationCallOrder.length - 1]
  ).toBeGreaterThan(mockSet.mock.invocationCallOrder[0]);
});

test.each(['reject', 'false'] as const)(
  'native %s before commit preserves the prior credential for enrollment, rotation and migration',
  async (fault) => {
    const original = installLegacy(OWNER_A.accountIdentifier);
    mockSet.mockImplementation(async () => {
      if (fault === 'reject') throw new Error('synthetic native fault');
      return false;
    });
    const boundary = restart();
    expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(false);
    expect(await boundary.rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true)).toBe(
      false
    );
    const credential = await boundary.unlockWithPin(OLD_PIN, OWNER_A.appId);
    expect(await boundary.migrateCredential(credential, OLD_PIN, () => true)).toBe(false);
    expect(records.get(OWNER_A.accountIdentifier)).toEqual(original);
    expect((await restart().unlockWithPin(OLD_PIN, OWNER_A.appId)).key).toBe(KEY);
    expect(mockSet).toHaveBeenCalledTimes(3);
    for (const [, , options] of mockSet.mock.calls) {
      expect(options.keeperPreserveExisting).toBe(true);
      expect(options.service).toBe(OWNER_A.accountIdentifier);
    }
  }
);

test.each(['reject', 'false'] as const)(
  'native commit before %s is recovered by exact readback and survives process restart',
  async (fault) => {
    installLegacy(OWNER_A.accountIdentifier, OLD_PIN, KEY, PUBLIC_KEY);
    mockSet.mockImplementationOnce(async (...args) => {
      await commit(...args);
      if (fault === 'reject') throw new Error('synthetic lost acknowledgment');
      return false;
    });
    expect(await restart().rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true)).toBe(
      true
    );
    expect(mockSet).toHaveBeenCalledTimes(1);
    expect(records.get(OWNER_A.accountIdentifier)!.username).toBe(USERNAME);
    expect(readRecord()).toMatchObject({ version: 1, pubKey: PUBLIC_KEY });
    const afterRestart = restart();
    expect(await afterRestart.verifySelectedPin(OLD_PIN, OWNER_A.appId)).toBe(false);
    expect(await afterRestart.verifySelectedPin(NEW_PIN, OWNER_A.appId)).toBe(true);
    expect((await afterRestart.unlockWithPin(NEW_PIN, OWNER_A.appId)).key).toBe(KEY);
  }
);

test('readback mismatch does not acknowledge or roll back a subsequent native value', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const otherOwner = installLegacy(OWNER_B.accountIdentifier, OTHER_PIN, OTHER_KEY);
  mockSet.mockImplementationOnce(async (username, _password, options) =>
    commit(username, otherOwner.password, options)
  );
  expect(await restart().storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(false);
  expect(records.get(OWNER_A.accountIdentifier)?.password).toBe(otherOwner.password);
  expect(mockSet).toHaveBeenCalledTimes(1);
});

test('indeterminate native readback cannot acknowledge a write and restart uses the committed record', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  mockSet.mockImplementationOnce(async (...args) => {
    const result = await commit(...args);
    mockGet.mockImplementation(async () => {
      throw new Error('synthetic unreadable record');
    });
    return result;
  });
  expect(await restart().rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true)).toBe(false);
  expect(mockSet).toHaveBeenCalledTimes(1);
  mockGet.mockImplementation(async ({ service }) => records.get(service) ?? false);
  expect((await restart().unlockWithPin(NEW_PIN, OWNER_A.appId)).key).toBe(KEY);
});

test('unknown and absent biometric owners cannot fall through to default service', async () => {
  installLegacy(undefined, OLD_PIN, KEY, PUBLIC_KEY);
  const boundary = restart();
  expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, 'fixture-unknown')).toBe(false);
  expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, undefined)).toBe(false);
  expect(await boundary.beginBiometricChallenge('fixture-unknown', 'relogin')).toBeUndefined();
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockSet).not.toHaveBeenCalled();
});

test('pending setup requires explicit routing and preserves the default native service identity', async () => {
  mockState = { storage: { appId: '' }, account: { allAccounts: [] } };
  installLegacy(undefined);
  const boundary = restart();
  expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, undefined)).toBe(false);
  expect(mockSet).not.toHaveBeenCalled();
  mockState.account.tempDetails = { accountIdentifier: '', realmId: 'keeper.realm' };
  expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, undefined)).toBe(true);
  expect(mockSet.mock.calls[0][2].service).toBeUndefined();
  expect(records.get(undefined)!.username).toBe(USERNAME);
});

test('first setup uses the default service and restarts with its explicit pending owner', async () => {
  mockState = { storage: { appId: '' }, account: { allAccounts: [] } };
  const pending = stageSetup('');
  const boundary = restart();
  expect(await boundary.createCredential(OLD_PIN, KEY, 'fixture-unknown-service')).toBe(false);
  expect(await boundary.createCredential(OLD_PIN, KEY, '')).toBe(true);
  expect(mockSet).toHaveBeenCalledTimes(1);
  expect(mockSet.mock.calls[0][2].service).toBeUndefined();
  const afterRestart = restart();
  expect(await afterRestart.hasPin({ throwOnError: true })).toBe(true);
  const unlocked = await afterRestart.unlockWithPin(OLD_PIN);
  expect(unlocked.pending).toEqual(pending);
  expect(unlocked.key).toBe(KEY);
  mockState.account.tempDetails = { accountIdentifier: '', realmId: 'keeper.realm' };
  await expect(restart().unlockWithPin(OLD_PIN)).rejects.toThrow('Saved credential is unavailable');
  delete mockState.account.tempDetails;
  await expect(restart().unlockWithPin(OLD_PIN)).rejects.toThrow('Saved credential is unavailable');
});

test('missing, malformed and unsupported credentials never get recreated or treated as a valid empty startup', async () => {
  const boundary = restart();
  await expect(boundary.hasPin({ throwOnError: true })).rejects.toThrow();
  expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(false);
  const legacy = installLegacy(OWNER_A.accountIdentifier);
  for (const password of [
    'invalid-json',
    'null',
    JSON.stringify({ version: 42 }),
    JSON.stringify({ ...JSON.parse(legacy.password), version: 42 }),
    JSON.stringify({ ...JSON.parse(legacy.password), verifier: 'aa'.repeat(32) }),
    JSON.stringify({ hash: JSON.parse(legacy.password).hash }),
  ]) {
    records.set(OWNER_A.accountIdentifier, { username: USERNAME, password });
    expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(false);
    expect(await boundary.verifySelectedPin(OLD_PIN, OWNER_A.appId)).toBe(false);
    if (password === 'invalid-json') {
      await expect(boundary.hasPin({ throwOnError: true })).rejects.toThrow();
    } else {
      expect(await boundary.hasPin({ throwOnError: true })).toBe(true);
    }
  }
  expect(mockSet).not.toHaveBeenCalled();
});

test('only a stable existing credential can report an incorrect PIN', async () => {
  const boundary = restart();
  expect(await boundary.checkSelectedPin(OLD_PIN, OWNER_A.appId)).toBe('unavailable');
  installLegacy(OWNER_A.accountIdentifier);
  expect(await boundary.checkSelectedPin(NEW_PIN, OWNER_A.appId)).toBe('incorrect');
  expect(await boundary.checkSelectedPin(OLD_PIN, OWNER_A.appId)).toBe('verified');
  const read = pauseFirstRead();
  const checking = boundary.checkSelectedPin(NEW_PIN, OWNER_A.appId);
  await read.started;
  installLegacy(OWNER_A.accountIdentifier, NEW_PIN);
  read.resume();
  expect(await checking).toBe('unavailable');
  records.set(OWNER_A.accountIdentifier, { username: USERNAME, password: 'null' });
  expect(await boundary.checkSelectedPin(OLD_PIN, OWNER_A.appId)).toBe('unavailable');
});

test.each(['enrollment', 'rotation', 'auth'] as const)(
  'A to B to A during the native read blocks stale %s',
  async (operation) => {
    installLegacy(OWNER_A.accountIdentifier);
    const boundary = restart();
    const read = pauseFirstRead();
    const result =
      operation === 'enrollment'
        ? boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)
        : operation === 'rotation'
        ? boundary.rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true)
        : boundary.verifySelectedPin(OLD_PIN, OWNER_A.appId);
    await read.started;
    switchTo(OWNER_B.appId);
    switchTo(OWNER_A.appId);
    read.resume();
    expect(await result).toBe(false);
    expect(mockSet).not.toHaveBeenCalled();
  }
);

test.each(['accountIdentifier', 'realmId', 'appId'] as const)(
  'a change in %s during enrollment blocks native write',
  async (field) => {
    installLegacy(OWNER_A.accountIdentifier);
    const boundary = restart();
    const read = pauseFirstRead();
    const enrollment = boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId);
    await read.started;
    mockState.account.allAccounts = [{ ...OWNER_A, [field]: 'fixture-replaced' }];
    read.resume();
    expect(await enrollment).toBe(false);
    expect(mockSet).not.toHaveBeenCalled();
  }
);

test('a changed native record revision invalidates earlier verified work', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const boundary = restart();
  const credential = await boundary.unlockWithPin(OLD_PIN, OWNER_A.appId);
  const enrollment = await boundary.captureCredentialMutation(OWNER_A.appId);
  expect(await credential.isCurrent()).toBe(true);
  installLegacy(OWNER_A.accountIdentifier, NEW_PIN);
  expect(await credential.isCurrent()).toBe(false);
  expect(await boundary.migrateCredential(credential, OLD_PIN, () => true)).toBe(false);
  expect(
    await boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId, () => true, enrollment)
  ).toBe(false);
  expect(mockSet).not.toHaveBeenCalled();
});

test('a fresh rotation request cannot overwrite enrollment that invalidated its captured revision', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const boundary = restart();
  const rotation = await boundary.captureCredentialMutation(OWNER_A.appId);
  expect(rotation).toBeDefined();
  expect(await boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(true);
  const enrolled = records.get(OWNER_A.accountIdentifier);
  expect(
    await boundary.rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true, rotation)
  ).toBe(false);
  expect(records.get(OWNER_A.accountIdentifier)).toEqual(enrolled);
  expect(mockSet).toHaveBeenCalledTimes(1);
  expect(await boundary.verifySelectedPin(OLD_PIN, OWNER_A.appId)).toBe(true);
});

test.each([
  ['KeystoreAESCBC', 'KeystoreAESCBC'],
  ['keychain', undefined],
] as const)(
  'existing native storage %s is preserved without altering iOS options',
  async (storage, option) => {
    const service = OWNER_A.accountIdentifier;
    const record = installLegacy(service);
    records.set(service, { ...record, service, storage });
    mockSet.mockImplementation(async (username, password, options) => {
      records.set(options.service, { username, password, service, storage: option ?? storage });
      return { service };
    });
    expect(await restart().storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(true);
    const [, , options] = mockSet.mock.calls[0];
    expect(options.keeperPreserveExisting).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(options, 'storage')).toBe(option !== undefined);
    expect(options.storage).toBe(option);
    expect(records.get(service)?.storage).toBe(storage);
  }
);

test('a different reported native storage backend cannot acknowledge readback', async () => {
  const service = OWNER_A.accountIdentifier;
  const record = installLegacy(service);
  records.set(service, { ...record, service, storage: 'KeystoreAESCBC' });
  mockSet.mockImplementationOnce(async (username, password) => {
    records.set(service, { username, password, service, storage: 'KeystoreAESGCM_NoAuth' });
    return { service };
  });
  expect(await restart().storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId)).toBe(false);
  expect(mockSet).toHaveBeenCalledTimes(1);
});

test('new services preserve existing accounts, use distinct salts and reject service collisions', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const first = stageSetup('abc123');
  const boundary = restart();
  expect(await boundary.createCredential(NEW_PIN, OTHER_KEY, first.accountIdentifier)).toBe(true);
  expect(records.get(first.accountIdentifier)?.username).toBe('fixture-config-user');
  expect(await boundary.createCredential(NEW_PIN, OTHER_KEY, first.accountIdentifier)).toBe(false);
  mockState.account.allAccounts.push({ ...first, appId: OWNER_B.appId });
  const other = stageSetup('def456');
  expect(await boundary.createCredential(OTHER_PIN, OTHER_KEY, other.accountIdentifier)).toBe(true);
  expect(readRecord(first.accountIdentifier).salt).not.toBe(readRecord(other.accountIdentifier).salt);
  expect((await boundary.unlockWithPin(OLD_PIN, OWNER_A.appId)).key).toBe(KEY);
  expect(mockSet).toHaveBeenCalledTimes(2);
});

test('mixed accounts preserve PIN uniqueness and selected-account isolation across restart', async () => {
  installLegacy(OWNER_A.accountIdentifier, OLD_PIN);
  const pending = stageSetup('abc123');
  const setup = restart();
  expect(await setup.createCredential(OTHER_PIN, OTHER_KEY, pending.accountIdentifier)).toBe(true);
  mockState.account.allAccounts = [{ ...OWNER_A }, { ...pending, appId: OWNER_B.appId }];
  delete mockState.account.tempDetails;
  const boundary = restart();
  expect(await boundary.verifySelectedPin(OTHER_PIN, OWNER_A.appId)).toBe(false);
  expect(await boundary.verifySelectedPin(OTHER_PIN, OWNER_B.appId)).toBe(false);
  expect(await boundary.rotateCredential(OLD_PIN, OTHER_PIN, OWNER_A.appId, () => true)).toBe(
    'Passcode already exists'
  );
  const nextPending = stageSetup('def456');
  expect(await boundary.createCredential(OLD_PIN, OTHER_KEY, nextPending.accountIdentifier)).toBe(
    'Passcode already exists'
  );
  expect((await boundary.unlockWithPin(OTHER_PIN)).account?.appId).toBe(OWNER_B.appId);
  expect(mockSet).toHaveBeenCalledTimes(1);
});

test('setup requires durable readback and an interrupted committed write resumes only its intended service', async () => {
  installLegacy(OWNER_A.accountIdentifier, OLD_PIN);
  const pending = stageSetup('abc123', undefined, true);
  const snapshot = mockPersistedAccount;
  mockPersistedAccount = undefined;
  const before = restart();
  expect(await before.createCredential(NEW_PIN, OTHER_KEY, pending.accountIdentifier)).toBe(false);
  expect(mockSet).not.toHaveBeenCalled();

  mockPersistedAccount = snapshot;
  mockSet.mockImplementationOnce(async (username, password, options) => {
    await commit(username, password, options);
    throw new Error('Synthetic interruption after native commit');
  });
  expect(await before.createCredential(NEW_PIN, OTHER_KEY, pending.accountIdentifier)).toBe(true);
  const after = restart();
  expect((await after.unlockWithPin(OLD_PIN)).account?.appId).toBe(OWNER_A.appId);
  expect((await after.unlockWithPin(NEW_PIN)).pending).toEqual(pending);
  expect(await after.createCredential(NEW_PIN, OTHER_KEY, pending.accountIdentifier)).toBe(false);
  stageSetup(pending.accountIdentifier, pending.setupId);
  await expect(restart().unlockWithPin(NEW_PIN)).rejects.toThrow('Saved credential is unavailable');
  stageSetup(pending.accountIdentifier, 'd'.repeat(32), true);
  await expect(restart().unlockWithPin(NEW_PIN)).rejects.toThrow('Saved credential is unavailable');
  expect(mockSet).toHaveBeenCalledTimes(1);
});

test('enrollment and PIN rotation serialize without losing the Realm key or enrollment', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const boundary = restart();
  const read = pauseFirstRead();
  const enrollment = boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId);
  await read.started;
  const rotation = boundary.rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true);
  expect(mockSet).not.toHaveBeenCalled();
  read.resume();
  expect(await enrollment).toBe(true);
  expect(await rotation).toBe(true);
  const afterRestart = restart();
  expect((await afterRestart.unlockWithPin(NEW_PIN, OWNER_A.appId)).key).toBe(KEY);
  const current = await biometricChallenge(afterRestart, OWNER_A.appId, 'relogin');
  expect(
    await afterRestart.verifySelectedBiometric(
      signatureFor(current.payload),
      OWNER_A.appId,
      current
    )
  ).toBe(true);
  const wrong = await biometricChallenge(afterRestart, OWNER_A.appId, 'relogin');
  expect(
    await afterRestart.verifySelectedBiometric(signatureFor(OWNER_B.appId), OWNER_A.appId, wrong)
  ).toBe(false);
  expect(readRecord()).toMatchObject({ version: 1, pubKey: PUBLIC_KEY });
});

test('queued enrollment reads the committed value after an in-flight PIN rotation', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const boundary = restart();
  const read = pauseFirstRead();
  const rotation = boundary.rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true);
  await read.started;
  const enrollment = boundary.storeBiometricPubKey(PUBLIC_KEY, OWNER_A.appId);
  read.resume();
  expect(await rotation).toBe(true);
  expect(await enrollment).toBe(true);
  expect(mockSet).toHaveBeenCalledTimes(2);
  expect((await restart().unlockWithPin(NEW_PIN, OWNER_A.appId)).key).toBe(KEY);
  expect(readRecord()).toMatchObject({ version: 1, pubKey: PUBLIC_KEY });
});

test('overlapping authentication work is bounded and selected PIN checks return only a boolean', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const boundary = restart();
  const read = pauseFirstRead();
  const first = boundary.verifySelectedPin(OLD_PIN, OWNER_A.appId);
  await read.started;
  const pending = Array.from({ length: 6 }, () =>
    boundary.verifySelectedPin(OLD_PIN, OWNER_A.appId)
  );
  expect(await pending[5]).toBe(false);
  expect(mockGet).toHaveBeenCalledTimes(1);
  read.resume();
  expect(await first).toBe(true);
  expect(await Promise.all(pending.slice(0, 5))).toEqual([true, true, true, true, true]);
  expect(mockSet).not.toHaveBeenCalled();
});

test('a duplicate catalog service or unsupported catalog size fails before any native read', async () => {
  const boundary = restart();
  mockState.account.allAccounts.push({ ...OWNER_B, accountIdentifier: OWNER_A.accountIdentifier });
  expect(await boundary.verifySelectedPin(OLD_PIN, OWNER_A.appId)).toBe(false);
  await expect(boundary.unlockWithPin(OLD_PIN)).rejects.toThrow();
  mockState.account.allAccounts = Array.from({ length: 11 }, (_, index) => ({
    appId: 'fixture-app-' + index,
    accountIdentifier: 'fixture-service-' + index,
    realmId: 'fixture-realm-' + index,
  }));
  await expect(boundary.unlockWithPin(OLD_PIN)).rejects.toThrow();
  expect(mockGet).not.toHaveBeenCalled();
});

test('a committed A rotation cannot publish stale success, reselect A, or alter B', async () => {
  installLegacy(OWNER_A.accountIdentifier);
  const previousB = installLegacy(OWNER_B.accountIdentifier, OTHER_PIN, OTHER_KEY);
  mockState.account.allAccounts = [{ ...OWNER_A }, { ...OWNER_B }];
  mockSet.mockImplementationOnce(async (...args) => {
    const result = await commit(...args);
    switchTo(OWNER_B.appId);
    return result;
  });
  expect(await restart().rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true)).toBe(false);
  expect(mockState.storage.appId).toBe(OWNER_B.appId);
  expect(mockState.account.allAccounts).toEqual([OWNER_A, OWNER_B]);
  expect(records.get(OWNER_B.accountIdentifier)).toEqual(previousB);
  switchTo(OWNER_A.appId);
  expect((await restart().unlockWithPin(NEW_PIN, OWNER_A.appId)).key).toBe(KEY);
});

test.each(['remove', 'replace'] as const)(
  'a committed write cannot finalize after its owner is %sd or create a ghost account',
  async (change) => {
    installLegacy(OWNER_A.accountIdentifier);
    const owners = change === 'remove' ? [] : [{ ...OWNER_A, realmId: 'fixture-replaced-realm' }];
    mockSet.mockImplementationOnce(async (...args) => {
      const result = await commit(...args);
      mockState.account.allAccounts = owners;
      return result;
    });
    expect(await restart().rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true)).toBe(
      false
    );
    expect(mockState.account.allAccounts).toEqual(owners);
    expect(mockSet).toHaveBeenCalledTimes(1);
  }
);

test('biometric signatures are bound to the exact purpose, opaque handle, and one use', async () => {
  installLegacy(OWNER_A.accountIdentifier, OLD_PIN, KEY, PUBLIC_KEY);
  const boundary = restart();
  const challenge = await biometricChallenge(boundary, OWNER_A.appId, 'sign-transaction');
  const valid = signatureFor(challenge.payload);
  expect(
    await boundary.verifySelectedBiometric(
      valid,
      OWNER_A.appId,
      { ...challenge },
      'sign-transaction'
    )
  ).toBe(false);
  expect(
    await boundary.verifySelectedBiometric(valid, OWNER_A.appId, challenge, 'sign-transaction')
  ).toBe(true);
  expect(
    await boundary.verifySelectedBiometric(valid, OWNER_A.appId, challenge, 'sign-transaction')
  ).toBe(false);
  const other = await biometricChallenge(boundary, OWNER_A.appId, 'sign-transaction');
  expect(other.payload).not.toBe(challenge.payload);
  expect(
    await boundary.verifySelectedBiometric(valid, OWNER_A.appId, other, 'sign-transaction')
  ).toBe(false);
  const purpose = await biometricChallenge(boundary, OWNER_A.appId, 'add-mobile-key');
  await expect(
    boundary.unlockWithBiometric(signatureFor(purpose.payload), OWNER_A.appId, purpose)
  ).rejects.toThrow();
  const otherPurpose = await biometricChallenge(boundary, OWNER_A.appId, 'add-mobile-key');
  expect(
    await boundary.verifySelectedBiometric(
      signatureFor(otherPurpose.payload),
      OWNER_A.appId,
      otherPurpose,
      'sign-transaction'
    )
  ).toBe(false);
});

test('expired and explicitly cancelled biometric challenges reject valid signatures', async () => {
  installLegacy(OWNER_A.accountIdentifier, OLD_PIN, KEY, PUBLIC_KEY);
  const boundary = restart();
  const originalClock = Object.getOwnPropertyDescriptor(performance, 'now');
  let now = 0;
  Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
  try {
    const expired = await biometricChallenge(boundary, OWNER_A.appId, 'login');
    now = 120_001;
    await expect(
      boundary.unlockWithBiometric(signatureFor(expired.payload), OWNER_A.appId, expired)
    ).rejects.toThrow();
    const cancelled = await biometricChallenge(boundary, OWNER_A.appId, 'login');
    boundary.cancelBiometricChallenge(cancelled);
    await expect(
      boundary.unlockWithBiometric(signatureFor(cancelled.payload), OWNER_A.appId, cancelled)
    ).rejects.toThrow();
  } finally {
    if (originalClock) Object.defineProperty(performance, 'now', originalClock);
    else Reflect.deleteProperty(performance, 'now');
  }
});

test('a biometric challenge cannot survive A to B to A or a committed PIN rotation', async () => {
  installLegacy(OWNER_A.accountIdentifier, OLD_PIN, KEY, PUBLIC_KEY);
  installLegacy(OWNER_B.accountIdentifier, OTHER_PIN, OTHER_KEY);
  mockState.account.allAccounts = [{ ...OWNER_A }, { ...OWNER_B }];
  const boundary = restart();
  const beforeSwitch = await biometricChallenge(boundary, OWNER_A.appId, 'relogin');
  expect(
    await boundary.verifySelectedBiometric(
      signatureFor(beforeSwitch.payload),
      OWNER_B.appId,
      beforeSwitch
    )
  ).toBe(false);
  const sameAccount = await biometricChallenge(boundary, OWNER_A.appId, 'relogin');
  switchTo(OWNER_B.appId);
  switchTo(OWNER_A.appId);
  expect(
    await boundary.verifySelectedBiometric(
      signatureFor(sameAccount.payload),
      OWNER_A.appId,
      sameAccount
    )
  ).toBe(false);
  const beforeRotation = await biometricChallenge(boundary, OWNER_A.appId, 'relogin');
  expect(await boundary.rotateCredential(OLD_PIN, NEW_PIN, OWNER_A.appId, () => true)).toBe(true);
  expect(
    await boundary.verifySelectedBiometric(
      signatureFor(beforeRotation.payload),
      OWNER_A.appId,
      beforeRotation
    )
  ).toBe(false);
  const afterRotation = await biometricChallenge(boundary, OWNER_A.appId, 'relogin');
  expect(
    await boundary.verifySelectedBiometric(
      signatureFor(afterRotation.payload),
      OWNER_A.appId,
      afterRotation
    )
  ).toBe(true);
});

test('turning biometric login off and back on invalidates an earlier challenge', async () => {
  installLegacy(OWNER_A.accountIdentifier, OLD_PIN, KEY, PUBLIC_KEY);
  const boundary = restart();
  const beforeToggle = await biometricChallenge(boundary, OWNER_A.appId, 'relogin');
  for (const loginMethod of ['PIN', 'BIOMETRIC']) {
    mockState.settings = { loginMethod };
    mockStoreListeners.forEach((listener) => listener());
  }
  expect(
    await boundary.verifySelectedBiometric(
      signatureFor(beforeToggle.payload),
      OWNER_A.appId,
      beforeToggle
    )
  ).toBe(false);
  const afterToggle = await biometricChallenge(boundary, OWNER_A.appId, 'relogin');
  expect(
    await boundary.verifySelectedBiometric(
      signatureFor(afterToggle.payload),
      OWNER_A.appId,
      afterToggle
    )
  ).toBe(true);
});


test('setup replacement checks native absence and refuses an intent after the write boundary', async () => {
  const boundary = restart();
  mockState.account.allAccounts = [];
  mockState.storage.appId = '';
  const intent = { ...stageSetup(''), unwritten: true as const };
  mockState.account.tempDetails = intent;
  mockPersistedAccount = JSON.stringify({ account: JSON.stringify(mockState.account) });
  const replaceIntent = jest.fn(() => true);
  expect(await boundary.replaceUnwrittenSetup(intent, replaceIntent)).toBe(true);
  mockGet.mockRejectedValueOnce(new Error('synthetic native read failure'));
  expect(await boundary.replaceUnwrittenSetup(intent, replaceIntent)).toBe(false);
  mockSet.mockRejectedValueOnce(new Error('synthetic ambiguous write'));
  const reserve = async () => {
    mockState.account.tempDetails = { ...intent, unwritten: undefined };
    mockPersistedAccount = JSON.stringify({ account: JSON.stringify(mockState.account) });
    return true;
  };
  expect(await boundary.createCredential(OLD_PIN, KEY, '', reserve)).toBe(false);
  expect(mockSet).toHaveBeenCalledTimes(1);
  expect(await boundary.replaceUnwrittenSetup(intent, replaceIntent)).toBe(false);
  expect(replaceIntent).toHaveBeenCalledTimes(1);
});
