export const ROOT_PERSIST_KEY = 'persist:root';

type RecordValue = Record<string, unknown>;
const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const removeField = (value: unknown, key: string): boolean =>
  isRecord(value) && Object.prototype.hasOwnProperty.call(value, key) && delete value[key];

const parse = (serialized: string): unknown => {
  try {
    return JSON.parse(serialized);
  } catch {
    throw new Error('Invalid persisted state');
  }
};

// Redux Persist encodes the root and then each of its slices separately.
export function scrubPersistedPinFields(serialized: string): string {
  const root = parse(serialized);
  if (!isRecord(root)) throw new Error('Invalid persisted root');

  let changed = false;
  if (typeof root.storage === 'string') {
    const storage = parse(root.storage);
    if (removeField(storage, 'pinHash')) {
      root.storage = JSON.stringify(storage);
      changed = true;
    }
  }
  if (typeof root.account === 'string') {
    const account = parse(root.account);
    if (isRecord(account)) {
      let accountChanged = removeField(account.tempDetails, 'hash');
      if (Array.isArray(account.allAccounts)) {
        for (const entry of account.allAccounts) {
          if (removeField(entry, 'hash')) accountChanged = true;
        }
      }
      if (accountChanged) {
        root.account = JSON.stringify(account);
        changed = true;
      }
    }
  }
  return changed ? JSON.stringify(root) : serialized;
}
