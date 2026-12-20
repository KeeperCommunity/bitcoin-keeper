// https://github.com/mrousavy/react-native-mmkv#documentation
import { createMMKV } from 'react-native-mmkv';
import type { Storage as ReduxPersistStorage } from 'redux-persist';
import { ROOT_PERSIST_KEY, scrubPersistedPinFields } from './pinPersistence';

type KVStore = {
  set: (key: string, value: string | number | boolean) => void;
  getString: (key: string) => string | undefined;
  getNumber: (key: string) => number | undefined;
  getBoolean: (key: string) => boolean | undefined;
  getAllKeys: () => string[];
  contains: (key: string) => boolean;
  remove: (key: string) => boolean;
  clearAll: () => void;
  trim: () => void;
};

export const Storage: KVStore = (() => {
  try {
    return createMMKV();
  } catch (error) {
    console.log('MMKV unavailable in current runtime, using in-memory fallback:', error);
    throw error;
  }
})();

export const setItem = (key: string, value: string | number | boolean): void =>
  Storage.set(key, value);

export const getString = (key: string): string | undefined => Storage.getString(key);

export const getNumber = (key: string): number => Storage.getNumber(key) ?? 0;

export const getBoolean = (key: string): boolean => Storage.getBoolean(key) ?? false;

export const getEverything = (): string[] => Storage.getAllKeys();

export const hasItem = (key: string): boolean => Storage.contains(key);

export const deleteItem = (key: string): void => {
  Storage.remove(key);
};

export const clearStorage = (): void => Storage.clearAll();

const PIN_COMPACTION_PENDING = 'migration:pin-compaction-pending';
let pinCompactionNeeded = false;
let pinCompactionAttempted = false;

function tryPinCompaction(expectedRoot: string): void {
  if (pinCompactionAttempted) return;
  try {
    if (!Storage.getBoolean(PIN_COMPACTION_PENDING)) return;
    if (Storage.getString(ROOT_PERSIST_KEY) !== expectedRoot) return;
    pinCompactionAttempted = true;
    // Nitro's trim() returns void. Treat an explicit false as failure as well.
    const result: unknown = Storage.trim();
    if (result === false || Storage.getString(ROOT_PERSIST_KEY) !== expectedRoot) return;
    Storage.remove(PIN_COMPACTION_PENDING);
  } catch {
    // A native failure leaves the marker for the next launch.
  }
}

function writeRoot(value: string): void {
  if (pinCompactionNeeded) {
    // Record the need before rewriting the root so a restart can resume compaction.
    Storage.set(PIN_COMPACTION_PENDING, true);
    if (Storage.getBoolean(PIN_COMPACTION_PENDING) !== true) {
      throw new Error('Could not stage persisted PIN cleanup');
    }
  }
  Storage.set(ROOT_PERSIST_KEY, value);
  if (pinCompactionNeeded) {
    if (Storage.getString(ROOT_PERSIST_KEY) !== value) {
      throw new Error('Could not verify persisted PIN cleanup');
    }
    pinCompactionNeeded = false;
  }
  tryPinCompaction(value);
}

export const reduxStorage: ReduxPersistStorage = {
  setItem: async (key, value) => {
    if (key === ROOT_PERSIST_KEY) {
      const clean = scrubPersistedPinFields(value);
      if (clean !== value) pinCompactionNeeded = true;
      writeRoot(clean);
    } else {
      Storage.set(key, value);
    }
    return true;
  },
  getItem: async (key) => {
    const value = Storage.getString(key);
    if (key !== ROOT_PERSIST_KEY || value === undefined) return value;

    const clean = scrubPersistedPinFields(value);
    if (clean !== value) {
      pinCompactionNeeded = true;
      try {
        writeRoot(clean);
      } catch {
        // Rehydrate only the scrubbed state and retry on a later persist write.
      }
    } else {
      tryPinCompaction(clean);
    }
    return clean;
  },
  removeItem: async (key) => {
    Storage.remove(key);
  },
};

// encrypt all data with a private key
// Storage.recrypt('hunter2')

// remove encryption
// Storage.recrypt(undefined)
