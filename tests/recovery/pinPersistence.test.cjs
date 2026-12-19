const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');

const rootKey = 'persist:root';
const markerKey = 'migration:pin-compaction-pending';
const pack = (state) => JSON.stringify(Object.fromEntries(
  Object.entries(state).map(([key, value]) => [key, JSON.stringify(value)])
));
const unpack = (raw) => Object.fromEntries(
  Object.entries(JSON.parse(raw)).map(([key, value]) => [key, JSON.parse(value)])
);

const clean = {
  storage: { appId: 'A', failedAttempts: 4, lastLoginFailedAt: 50 },
  account: {
    allAccounts: [
      { appId: 'A', accountIdentifier: 'service A', realmId: 'realm A', isDefault: true },
      { appId: 'B', accountIdentifier: '', realmId: 'realm B', isDefault: false },
    ],
    tempDetails: { accountIdentifier: 'pending service', realmId: 'pending realm' },
    biometricEnabledAppId: 'B',
  },
  settings: { language: 'es', hash: 'unrelated setting' },
  _persist: { version: 4, rehydrated: true },
};
const legacy = {
  ...clean,
  storage: { ...clean.storage, pinHash: 'synthetic old verifier' },
  account: {
    ...clean.account,
    allAccounts: clean.account.allAccounts.map((account) => ({ ...account, hash: 'synthetic' })),
    tempDetails: { ...clean.account.tempDetails, hash: 'synthetic pending verifier' },
  },
};

function load(file, dependencies = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/storage', file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, { exports, require: (name) => {
    assert.ok(name in dependencies, 'unexpected production dependency');
    return dependencies[name];
  } });
  return exports;
}

function nativeFixture() {
  const values = new Map([
    [rootKey, pack(legacy)],
    ['persist:bhr', pack({ pending: true })],
    ['language', 'es'],
  ]);
  const events = [];
  const native = {
    getString: (key) => values.get(key),
    getBoolean: (key) => values.get(key) === true,
    set: (key, value) => {
      events.push(['set', key]);
      values.set(key, value);
    },
    remove: (key) => {
      events.push(['remove', key]);
      return values.delete(key);
    },
    trim: () => { events.push(['trim']); },
  };
  return {
    values, events, native,
    boot: () => load('index.ts', {
      'react-native-mmkv': { createMMKV: () => native },
      './pinPersistence': load('pinPersistence.ts'),
    }).reduxStorage,
  };
}

test('rehydration removes only legacy PIN fields and compacts only after a verified rewrite', async () => {
  const fixture = nativeFixture();
  const adapter = fixture.boot();
  assert.deepEqual(unpack(await adapter.getItem(rootKey)), clean);
  assert.deepEqual(unpack(fixture.values.get(rootKey)), clean);
  assert.equal(await adapter.getItem('persist:bhr'), pack({ pending: true }));
  assert.equal(fixture.values.get('language'), 'es');
  assert.deepEqual(fixture.events, [
    ['set', markerKey], ['set', rootKey], ['trim'], ['remove', markerKey],
  ]);
  assert.deepEqual(unpack(await fixture.boot().getItem(rootKey)), clean);
  assert.equal(fixture.events.length, 4);
});

test('outgoing root sanitizes old and current schema versions and leaves unrelated keys alone', async () => {
  const fixture = nativeFixture();
  const adapter = fixture.boot();
  const future = { ...legacy, _persist: { version: 99 } };
  await adapter.setItem(rootKey, pack(future));
  assert.deepEqual(unpack(fixture.values.get(rootKey)), { ...clean, _persist: future._persist });
  await adapter.setItem('persist:bhr', pack({ storage: { pinHash: 'opaque nested fixture' } }));
  assert.deepEqual(unpack(await adapter.getItem('persist:bhr')), {
    storage: { pinHash: 'opaque nested fixture' },
  });
});

test('a rejected native write still rehydrates cleanly and retries before compacting', async () => {
  const fixture = nativeFixture();
  const adapter = fixture.boot();
  const set = fixture.native.set;
  fixture.native.set = (key, value) => {
    if (key === rootKey) throw new Error('disposable storage fault');
    set(key, value);
  };
  assert.deepEqual(unpack(await adapter.getItem(rootKey)), clean);
  assert.equal(fixture.values.get(markerKey), true);
  assert.deepEqual(fixture.events, [['set', markerKey]]);
  fixture.native.set = set;
  await adapter.setItem(rootKey, pack(clean));
  assert.deepEqual(unpack(fixture.values.get(rootKey)), clean);
  assert.equal(fixture.values.has(markerKey), false);
  assert.equal(fixture.events.filter(([action]) => action === 'trim').length, 1);
});

test('a committed write that throws before acknowledgment is compacted on restart', async () => {
  const fixture = nativeFixture();
  const adapter = fixture.boot();
  const set = fixture.native.set;
  fixture.native.set = (key, value) => {
    set(key, value);
    if (key === rootKey) throw new Error('disposable acknowledgment fault');
  };
  assert.deepEqual(unpack(await adapter.getItem(rootKey)), clean);
  assert.deepEqual(unpack(fixture.values.get(rootKey)), clean);
  assert.deepEqual(fixture.events, [['set', markerKey], ['set', rootKey]]);
  fixture.native.set = set;
  assert.deepEqual(unpack(await fixture.boot().getItem(rootKey)), clean);
  assert.deepEqual(fixture.events.slice(2), [['trim'], ['remove', markerKey]]);
});

test('readback mismatch leaves compaction pending without rewriting the last known root', async () => {
  const fixture = nativeFixture();
  const adapter = fixture.boot();
  const getString = fixture.native.getString;
  let rootReads = 0;
  fixture.native.getString = (key) => {
    if (key === rootKey && ++rootReads === 2) return undefined;
    return getString(key);
  };
  assert.deepEqual(unpack(await adapter.getItem(rootKey)), clean);
  assert.deepEqual(fixture.events, [['set', markerKey], ['set', rootKey]]);
  assert.deepEqual(unpack(fixture.values.get(rootKey)), clean);
  fixture.native.getString = getString;
  await fixture.boot().getItem(rootKey);
  assert.deepEqual(fixture.events.slice(2), [['trim'], ['remove', markerKey]]);
});

test('native compaction false and throw are each retried at most once per process', async () => {
  const fixture = nativeFixture();
  const trim = fixture.native.trim;
  fixture.native.trim = () => { trim(); return false; };
  const first = fixture.boot();
  await first.getItem(rootKey);
  await first.setItem(rootKey, pack(clean));
  assert.equal(fixture.values.get(markerKey), true);
  assert.equal(fixture.events.filter(([action]) => action === 'trim').length, 1);

  fixture.native.trim = () => { trim(); throw new Error('disposable trim fault'); };
  const second = fixture.boot();
  await second.getItem(rootKey);
  await second.getItem(rootKey);
  assert.equal(fixture.values.get(markerKey), true);
  assert.equal(fixture.events.filter(([action]) => action === 'trim').length, 2);

  fixture.native.trim = trim;
  await fixture.boot().getItem(rootKey);
  assert.equal(fixture.values.has(markerKey), false);
  assert.equal(fixture.events.filter(([action]) => action === 'trim').length, 3);
});
