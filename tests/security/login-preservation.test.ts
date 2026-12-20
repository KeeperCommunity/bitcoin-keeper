import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

const source = fs.readFileSync(path.join(__dirname, '../../src/store/sagas/login.ts'), 'utf8');
const declarations = ts.createSourceFile('login.ts', source, ts.ScriptTarget.ESNext, true);
const wanted = ['pinRotationSession', 'changeAuthCredWorker', 'changeLoginMethodWorker'];
const testSource = declarations.statements
  .filter((node) => {
    if (ts.isFunctionDeclaration(node)) return wanted.includes(node.name?.text ?? '');
    return (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.some((entry) => wanted.includes(entry.name.getText()))
    );
  })
  .map((node) => node.getText())
  .join('\n');
const workers = ts.transpileModule(testSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

type Action = { type: string; payload: unknown };
type Call = {
  kind: string;
  oldPin?: string;
  newPin?: string;
  appId?: string;
  revision?: unknown;
};
type Owner = { appId: string; accountIdentifier: string; realmId: string };

function fixture({
  storeResult = true as boolean | string,
  afterWrite = (_control: Control) => {},
  afterRealm = (_control: Control) => {},
  afterCapture = (_control: Control) => {},
  realmAppId = 'fixture-a',
} = {}) {
  let epoch = 1;
  const state = {
    storage: { appId: 'fixture-a' },
    account: {
      allAccounts: [
        { appId: 'fixture-a', accountIdentifier: 'fixture-service-a', realmId: 'fixture-realm-a' },
        { appId: 'fixture-b', accountIdentifier: 'fixture-service-b', realmId: 'fixture-realm-b' },
      ],
    },
  };
  const calls: Call[] = [];
  const puts: Action[] = [];
  const revision = Symbol('native record snapshot');
  const effects = {
    call: (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => ({ kind: 'call', fn, args }),
    put: (action: Action) => ({ kind: 'put', action }),
  };
  const action = (type: string) => (payload: unknown) => ({ type, payload });
  const secure = {
    async rotateCredential(
      oldPin: string,
      newPin: string,
      appId: string,
      isCurrent: () => boolean,
      capturedRevision: unknown
    ) {
      calls.push({ kind: 'rotate', oldPin, newPin, appId, revision: capturedRevision });
      assert.equal(isCurrent(), true);
      if (oldPin !== 'pin-a') return false;
      await afterWrite(control);
      return storeResult;
    },
    captureCredentialMutation(appId: string) {
      calls.push({ kind: 'capture', appId });
      afterCapture(control);
      return revision;
    },
    storeBiometricPubKey(
      _pubKey: string,
      appId: string,
      isCurrent: () => boolean,
      capturedRevision: unknown
    ) {
      assert.equal(isCurrent(), true);
      calls.push({ kind: 'bio', appId, revision: capturedRevision });
      afterWrite(control);
      return true;
    },
  };
  const context = vm.createContext({
    ...effects,
    SecureStore: secure,
    store: { getState: () => state },
    currentBackupAccountSession: () => epoch,
    credsChanged: action('credsChanged'),
    pinChangedFailed: action('pinFailed'),
    dbManager: {
      getObjectByIndex: () => {
        calls.push({ kind: 'realm' });
        afterRealm(control);
        return { id: realmAppId };
      },
    },
    RealmSchema: { KeeperApp: 'fixture-schema' },
    LoginMethod: { PIN: 'pin', BIOMETRIC: 'bio' },
    setLoginMethod: action('loginMethod'),
    setBiometricEnabledAppId: action('biometricApp'),
    console: { log() {} },
  });
  const executeWorker = vm.runInContext(
    `${workers}\n({changeAuthCredWorker, changeLoginMethodWorker})`,
    context
  );
  async function execute(name: string, payload: object) {
    const generator = executeWorker[name]({ payload });
    let step = generator.next();
    while (!step.done) {
      const effect = step.value;
      try {
        if (effect.kind === 'call') {
          step = generator.next(await effect.fn(...effect.args));
        } else if (effect.kind === 'put') {
          puts.push(effect.action);
          step = generator.next();
        } else {
          throw new Error('Unexpected modeled effect');
        }
      } catch (error) {
        step = generator.throw(error);
      }
    }
  }
  const control = {
    state,
    calls,
    puts,
    revision,
    switchSession() {
      epoch += 1;
    },
    pin: (oldPasscode = 'pin-a', newPasscode = 'new-pin') =>
      execute('changeAuthCredWorker', { oldPasscode, newPasscode }),
    bio: () => execute('changeLoginMethodWorker', { method: 'bio', pubKey: 'fixture-public-key' }),
  };
  return control;
}

type Control = {
  state: { storage: { appId: string }; account: { allAccounts: Owner[] } };
  switchSession: () => void;
};

test('PIN caller binds old-PIN authentication to the selected owner', async () => {
  const f = fixture();
  await f.pin('pin-b');
  assert.deepEqual(f.calls, [
    { kind: 'capture', appId: 'fixture-a' },
    { kind: 'realm' },
    {
      kind: 'rotate',
      oldPin: 'pin-b',
      newPin: 'new-pin',
      appId: 'fixture-a',
      revision: f.revision,
    },
  ]);
  assert.deepEqual(f.puts, [
    { type: 'pinFailed', payload: true },
    { type: 'credsChanged', payload: 'not-changed' },
  ]);
});

test('successful rotation uses one native mutation and publishes only terminal status', async () => {
  const f = fixture();
  const previous = JSON.stringify(f.state);
  await f.pin();
  assert.deepEqual(f.calls, [
    { kind: 'capture', appId: 'fixture-a' },
    { kind: 'realm' },
    {
      kind: 'rotate',
      oldPin: 'pin-a',
      newPin: 'new-pin',
      appId: 'fixture-a',
      revision: f.revision,
    },
  ]);
  assert.equal(JSON.stringify(f.state), previous);
  assert.deepEqual(f.puts, [{ type: 'credsChanged', payload: 'changed' }]);
});

test.each(['Passcode already exists', false])(
  'native rotation result %s is failure without metadata publication or retry',
  async (storeResult) => {
    const f = fixture({ storeResult });
    await f.pin();
    assert.equal(f.calls.filter((c) => c.kind === 'rotate').length, 1);
    assert.deepEqual(f.puts, [
      { type: 'pinFailed', payload: true },
      { type: 'credsChanged', payload: 'not-changed' },
    ]);
  }
);

test('two concurrent PIN actions cannot duplicate mutation or terminal side effects', async () => {
  let release!: () => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const f = fixture({
    afterWrite: () => {
      started();
      return pending;
    },
  });
  const first = f.pin();
  await ready;
  await f.pin();
  assert.equal(f.calls.filter((c) => c.kind === 'rotate').length, 1);
  assert.equal(f.puts.length, 0);
  release();
  await first;
  assert.deepEqual(f.puts, [{ type: 'credsChanged', payload: 'changed' }]);
});

test('PIN rotation cannot write when the opened Realm belongs to another account', async () => {
  const f = fixture({ realmAppId: 'fixture-b' });
  await f.pin();
  assert.equal(
    f.calls.some((c) => c.kind === 'rotate'),
    false
  );
  assert.deepEqual(f.puts, [
    { type: 'pinFailed', payload: true },
    { type: 'credsChanged', payload: 'not-changed' },
  ]);
});

test('A to B to A after an issued PIN write suppresses stale completion', async () => {
  const f = fixture({
    afterWrite(c) {
      c.state.storage.appId = 'fixture-b';
      c.switchSession();
      c.state.storage.appId = 'fixture-a';
      c.switchSession();
    },
  });
  await f.pin();
  assert.equal(f.puts.length, 0);
});

test('biometric enrollment passes the native revision captured before checking Realm', async () => {
  const f = fixture();
  await f.bio();
  assert.deepEqual(f.calls, [
    { kind: 'capture', appId: 'fixture-a' },
    { kind: 'realm' },
    { kind: 'bio', appId: 'fixture-a', revision: f.revision },
  ]);
  assert.deepEqual(f.puts, [
    { type: 'loginMethod', payload: 'bio' },
    { type: 'biometricApp', payload: 'fixture-a' },
  ]);
});

test('session change after biometric write cannot enable login for the new account', async () => {
  const f = fixture({
    afterWrite(c) {
      c.state.storage.appId = 'fixture-b';
      c.switchSession();
    },
  });
  await f.bio();
  assert.equal(f.puts.length, 0);
});

test.each(['afterCapture', 'afterRealm'])(
  'account switch %s cannot bind biometric request to another account',
  async (stage) => {
    const f = fixture({
      [stage]: (c: Control) => {
        c.state.storage.appId = 'fixture-b';
        c.switchSession();
      },
    });
    await f.bio();
    assert.equal(
      f.calls.some((c) => c.kind === 'bio'),
      false
    );
    assert.equal(f.puts.length, 0);
  }
);

test('wrong Realm identity cannot enable biometric login for selected account', async () => {
  const f = fixture({ realmAppId: 'fixture-b' });
  await f.bio();
  assert.equal(
    f.calls.some((c) => c.kind === 'bio'),
    false
  );
  assert.equal(f.puts.length, 0);
});

test('same-app Realm identity change after biometric write suppresses completion', async () => {
  const f = fixture({
    afterWrite(c) {
      c.state.account.allAccounts = c.state.account.allAccounts.map((a) =>
        a.appId === 'fixture-a' ? { ...a, realmId: 'fixture-replaced-realm' } : a
      );
    },
  });
  await f.bio();
  assert.equal(f.puts.length, 0);
});
