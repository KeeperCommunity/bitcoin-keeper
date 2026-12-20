const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const packageRoot = process.env.NFC_MANAGER_PACKAGE || path.join('node_modules', 'react-native-nfc-manager');
const androidSource = fs.readFileSync(path.join(packageRoot, 'src/NfcManagerAndroid.js'), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

function managerHarness(overrides = {}) {
  const calls = [];
  const native = overrides.native || (async (name) => {
    calls.push(name);
    if (name === 'hasTagEventRegistration') return false;
  });
  class Base {
    registerTagEvent() { calls.push('registerTagEvent'); return Promise.resolve(); }
    unregisterTagEvent() { calls.push('unregisterTagEvent'); return Promise.resolve(); }
  }
  let source = androidSource.replace(/^import[\s\S]*?;\n/gm, '');
  source = source.replace(/export \{NfcAdapter, NfcManagerAndroid\};/, 'globalThis.Manager = NfcManagerAndroid;');
  const context = {
    callNative: native,
    NfcManagerBase: Base,
    handleNativeException: (value) => value,
    buildNfcExceptionAndroid: (error) => error,
    MifareClassicHandlerAndroid: class {},
    MifareUltralightHandlerAndroid: class {},
    NdefFormatableHandlerAndroid: class {},
    setTimeout,
    Promise,
    Error,
  };
  vm.runInNewContext(source, context);
  return {manager: new context.Manager(), calls};
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('cancel held prerequisite fences native requestTechnology', async () => {
  const held = deferred();
  const {manager, calls} = managerHarness({native: async (name) => {
    calls.push(name);
    if (name === 'hasTagEventRegistration') return held.promise;
  }});
  const request = manager.requestTechnology('Ndef');
  await tick();
  await manager.cancelTechnologyRequest({delayMsAndroid: 0});
  held.resolve(false);
  await assert.rejects(request, /cancelled/);
  assert.equal(calls.includes('requestTechnology'), false);
  assert.equal(calls.includes('registerTagEvent'), false);
});

test('late owned registration is removed before reopen requests a listener', async () => {
  const registration = deferred();
  const {manager, calls} = managerHarness();
  manager.registerTagEvent = () => { calls.push('registerTagEvent'); return registration.promise; };
  const first = manager.requestTechnology('Ndef');
  await tick();
  const cancel = manager.cancelTechnologyRequest({delayMsAndroid: 0});
  const second = manager.requestTechnology('Ndef');
  registration.resolve();
  await assert.rejects(first, /cancelled/);
  await cancel;
  await second;
  assert.deepEqual(calls.filter((x) => ['registerTagEvent', 'unregisterTagEvent', 'requestTechnology'].includes(x)),
    ['registerTagEvent', 'unregisterTagEvent', 'registerTagEvent', 'requestTechnology']);
});

test('external listener is never unregistered', async () => {
  const {manager, calls} = managerHarness({native: async (name) => {
    calls.push(name);
    if (name === 'hasTagEventRegistration') return true;
  }});
  await manager.requestTechnology('Ndef');
  await manager.cancelTechnologyRequest({delayMsAndroid: 0});
  assert.equal(calls.includes('unregisterTagEvent'), false);
});

test('repeated cancel coalesces native cleanup', async () => {
  const cancel = deferred();
  const {manager, calls} = managerHarness({native: (name) => {
    calls.push(name);
    if (name === 'cancelTechnologyRequest') return cancel.promise;
    return Promise.resolve(true);
  }});
  const one = manager.cancelTechnologyRequest({delayMsAndroid: 0});
  const two = manager.cancelTechnologyRequest({delayMsAndroid: 0});
  cancel.resolve();
  await Promise.all([one, two]);
  assert.equal(calls.filter((x) => x === 'cancelTechnologyRequest').length, 1);
});

test('delayed owned teardown blocks replacement but not a pending native read result', async () => {
  const {manager, calls} = managerHarness();
  await manager.requestTechnology('Ndef');
  const cancel = manager.cancelTechnologyRequest({delayMsAndroid: 20});
  const replacement = manager.requestTechnology('Ndef');
  await cancel;
  await replacement;
  const unregister = calls.indexOf('unregisterTagEvent');
  assert.ok(unregister >= 0 && unregister < calls.lastIndexOf('registerTagEvent'));
});

test('iOS native patch holds cancellation acknowledgement for owning delegate close', () => {
  const source = fs.readFileSync(path.join(packageRoot, 'ios/NfcManager.m'), 'utf8');
  assert.match(source, /tagSessionCancellationCallbacks addObject/);
  assert.match(source, /invalidatedSession != tagSession/);
  assert.match(source, /for \(RCTResponseSenderBlock callback in cancellationCallbacks\)/);
  assert.match(source, /detectedSession != tagSession \|\| techRequestCallback == nil/);
  assert.match(source, /pendingCallback != self->techRequestCallback/);
  assert.match(source, /invalidatedSession != session/);
  const cancelMethod = source.slice(source.indexOf('RCT_EXPORT_METHOD(cancelTechnologyRequest'), source.indexOf('RCT_EXPORT_METHOD(registerTagEvent'));
  assert.doesNotMatch(cancelMethod, /tagSession = nil/);
});

test('app wrapper uses lazy bridge stages and a shared native cleanup barrier', () => {
  const source = fs.readFileSync('src/services/nfc/index.ts', 'utf8');
  assert.match(source, /private static nativeCleanup/);
  assert.match(source, /work: \(\) => Promise<T>/);
  assert.match(source, /NFC\.observe\(operation, \(\) => NfcManager\.isSupported\(\)\)/);
  const cancelMethod = source.slice(source.indexOf('public static cancelRequest'), source.indexOf('public static startTagSession'));
  assert.doesNotMatch(cancelMethod, /isEnabled/);
  assert.match(cancelMethod, /NFC\.cancelOperation/);
});

test('external-listener reopen waits for native cancellation completion', async () => {
  const nativeCancel = deferred();
  const trace = [];
  const {manager} = managerHarness({native: (name, args) => {
    if (name === 'hasTagEventRegistration') { trace.push('hasRegistered'); return Promise.resolve(true); }
    if (name === 'requestTechnology') { trace.push(`request:${args[0][0]}`); return Promise.resolve(); }
    if (name === 'cancelTechnologyRequest') { trace.push('cancel:start'); return nativeCancel.promise.then(() => trace.push('cancel:complete')); }
    return Promise.resolve();
  }});
  await manager.requestTechnology('Ndef');
  const close = manager.cancelTechnologyRequest({delayMsAndroid: 0});
  const reopen = manager.requestTechnology('NfcA');
  await tick();
  assert.deepEqual(trace, ['hasRegistered', 'request:Ndef', 'cancel:start']);
  nativeCancel.resolve();
  await Promise.all([close, reopen]);
  assert.deepEqual(trace, ['hasRegistered', 'request:Ndef', 'cancel:start', 'cancel:complete', 'hasRegistered', 'request:NfcA']);
});

test('owned-listener reopen waits for native cancellation and exactly one unregister', async () => {
  const nativeCancel = deferred();
  const trace = [];
  const {manager} = managerHarness({native: (name, args) => {
    if (name === 'hasTagEventRegistration') { trace.push('hasRegistered'); return Promise.resolve(false); }
    if (name === 'requestTechnology') { trace.push(`request:${args[0][0]}`); return Promise.resolve(); }
    if (name === 'cancelTechnologyRequest') { trace.push('cancel:start'); return nativeCancel.promise.then(() => trace.push('cancel:complete')); }
    return Promise.resolve();
  }});
  manager.registerTagEvent = () => { trace.push('register'); return Promise.resolve(); };
  manager.unregisterTagEvent = () => { trace.push('unregister'); return Promise.resolve(); };
  await manager.requestTechnology('Ndef');
  const close = manager.cancelTechnologyRequest({delayMsAndroid: 0});
  const repeated = manager.cancelTechnologyRequest({delayMsAndroid: 0});
  const reopen = manager.requestTechnology('NfcA');
  await tick();
  assert.deepEqual(trace, ['hasRegistered', 'register', 'request:Ndef', 'cancel:start', 'unregister']);
  nativeCancel.resolve();
  await Promise.all([close, repeated, reopen]);
  assert.deepEqual(trace, ['hasRegistered', 'register', 'request:Ndef', 'cancel:start', 'unregister', 'cancel:complete', 'hasRegistered', 'register', 'request:NfcA']);
});

function wrapperHarness() {
  const ts = require('typescript');
  const source = fs.readFileSync('src/services/nfc/index.ts', 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText;
  const calls = [];
  const controls = {close: null, supported: true, supportedQueue: []};
  const manager = {
    isSupported: () => {
      calls.push('supported');
      return controls.supportedQueue.length ? controls.supportedQueue.shift() : Promise.resolve(controls.supported);
    },
    start: () => { calls.push('start'); return Promise.resolve(); },
    requestTechnology: (tech) => { calls.push(`request:${tech}`); return Promise.resolve(); },
    getTag: () => new Promise(() => {}),
    cancelTechnologyRequest: () => {
      calls.push('close:start');
      return controls.close ? controls.close.promise.then(() => calls.push('close:complete')) : Promise.resolve();
    },
    setAlertMessageIOS: () => Promise.resolve(),
    restartTechnologyRequestIOS: () => Promise.resolve(),
    invalidateSessionWithErrorIOS: () => Promise.resolve(),
    ndefHandler: {writeNdefMessage: () => Promise.resolve()},
  };
  const module = {exports: {}};
  const fakeRequire = (name) => {
    if (name === 'react-native-nfc-manager') return {__esModule: true, default: manager, Ndef: {uri: {}, text: {}}, NfcTech: {}};
    if (name === 'react-native') return {Platform: {OS: 'ios'}};
    if (name === 'react-native-hce') return {HCESession: class {}, NFCTagType4: class {}, NFCTagType4NDEFContentType: {Text: 1}};
    if (name === '../sentry') return {captureError() {}};
    throw new Error(`unexpected require ${name}`);
  };
  vm.runInNewContext(`(function(require,module,exports){${code}\n})`, {Buffer, console, setTimeout, Promise, Error, Symbol})(fakeRequire, module, module.exports);
  return {NFC: module.exports.default, calls, controls};
}

test('wrapper holds native closure before replacement bridge stages', async () => {
  const {NFC, calls, controls} = wrapperHarness();
  controls.close = deferred();
  const first = NFC.read('Ndef');
  const firstSettled = first.catch((error) => error);
  await tick();
  const close = NFC.cancelRequest();
  const replacement = NFC.read('NfcA');
  await tick();
  assert.deepEqual(calls, ['supported', 'start', 'request:Ndef', 'close:start']);
  controls.close.resolve();
  await close;
  assert.match((await firstSettled).message, /cancelled/);
  await tick();
  assert.deepEqual(calls, ['supported', 'start', 'request:Ndef', 'close:start', 'close:complete', 'supported', 'start', 'request:NfcA']);
  void replacement.catch(() => {});
});

test('wrapper immediate dismiss has no unhandled rejection or post-cancel preflight', async () => {
  const {NFC, calls} = wrapperHarness();
  const unhandled = [];
  const listener = (error) => unhandled.push(error);
  process.on('unhandledRejection', listener);
  const read = NFC.read('Ndef');
  await NFC.cancelRequest();
  await assert.rejects(read, /cancelled/);
  await tick();
  process.off('unhandledRejection', listener);
  assert.deepEqual(unhandled, []);
  assert.deepEqual(calls, ['close:start']);
});


for (const outcome of ['success', 'failure']) {
  test(`wrapper ignores old ${outcome} completion after overlap`, async () => {
    const {NFC, calls, controls} = wrapperHarness();
    const oldStage = deferred();
    controls.supportedQueue.push(oldStage.promise, Promise.resolve(true));
    const old = NFC.read('Ndef');
    const oldSettled = old.catch((error) => error);
    await tick();
    const replacement = NFC.read('NfcA');
    await tick();
    if (outcome === 'success') oldStage.resolve(true);
    else oldStage.reject(new Error('old failure'));
    const oldError = await oldSettled;
    assert.equal(oldError.name, 'NfcOperationCancelled');
    await tick();
    assert.deepEqual(calls, ['supported', 'close:start', 'supported', 'start', 'request:NfcA']);
    void replacement.catch(() => {});
  });
}
