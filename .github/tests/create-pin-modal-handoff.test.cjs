'use strict';
// Render the production screen and KeeperModal together. Only native hosts are
// synthetic; callbacks, state, refs, hide retention and unmount effects are real.
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const renderer = require('react-test-renderer');
global.IS_REACT_ACT_ENVIRONMENT = true;
const root = process.env.KEEPER_MODAL_HANDOFF_SOURCE_ROOT || path.resolve(__dirname, '../..');

function fixture(hasCreds = true) {
  const calls = [], writes = [];
  let session = 1;
  const state = {
    login: { hasCreds, loading: { storingCreds: false } },
    settings: { loginMethod: 'PIN' }, account: { allAccounts: [] }, storage: { appId: null },
  };
  const translations = { common: { back: 'Back', cancel: 'Cancel', continue: 'Continue' }, login: { resumePasscodeSetup: 'Cold unlock guidance' }, error: {} };
  const context = React.createContext({ translations });
  const nativeBase = { Box: 'Box', StatusBar: 'StatusBar',
    Modal: { Header: 'Modal.Header', Body: 'Modal.Body' }, useColorMode: () => ({ colorMode: 'light' }) };
  const native = { StyleSheet: { create: value => value }, ScrollView: 'ScrollView',
    TouchableOpacity: 'TouchableOpacity', useWindowDimensions: () => ({ height: 800 }) };
  let KeeperModal;
  function load(name) {
    const exports = {};
    const source = fs.readFileSync(path.join(root, name), 'utf8');
    const compiled = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React,
    } }).outputText;
    vm.runInNewContext(compiled, { exports,
      setTimeout() { throw Error('The Cancel handoff must not use a timer'); },
      require(name) {
        if (name === 'react') return { ...React, default: React };
        if (name === 'react-native') return native;
        if (name === '@gluestack-ui/themed-native-base') return nativeBase;
        if (name === 'src/context/Localization/LocContext') return { LocalizationContext: context };
        if (name === 'src/services/backup/transport') return { currentBackupAccountSession: () => session };
        if (name === 'src/store/reducers/login') return { setIsInitialLogin: () => ({}) };
        if (name === 'src/store/sagaActions/login') return { storeCreds: (_, callback) => ({ callback }) };
        if (name === 'src/store/hooks') return {
          useAppSelector: selector => selector(state),
          useAppDispatch: () => action => {
            if (action.callback) {
              state.login.loading.storingCreds = true;
              writes.push(action.callback);
            }
          },
        };
        if (name === 'react-native-responsive-screen') return { heightPercentageToDP: value => value, widthPercentageToDP: value => value };
        if (name === 'src/constants/responsive') return { hp: value => value, wp: value => value, windowWidth: 400 };
        if (name === 'src/components/KeeperModal') return { default: KeeperModal };
        if (name === 'react-native-modal') return { default: 'RNModal' };
        if (name === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ bottom: 0 }) };
        if (name === 'src/hooks/useKeyboard') return { useKeyboard: () => false };
        if (name === 'src/hooks/useToastMessage') return { default: () => ({ showToast() {} }) };
        if (name === 'src/components/ThemedColor/ThemedColor') return { default: () => '' };
        if (name === 'react-native-biometrics') return { default: class {} };
        if (name === 'src/utils/startup-boundary-observer') return { observeStartupBoundary() {} };
        if (name === 'src/constants/Fonts' || name === 'src/models/enums/LoginMethod') return { default: {} };
        return { default: name };
      } });
    return exports.default;
  }
  KeeperModal = load('src/components/KeeperModal.tsx');
  const CreatePin = load('src/screens/LoginScreen/CreatePin.tsx');
  let view;
  const screen = () => React.createElement(CreatePin,
    { route: { params: {} }, navigation: { replace: (...args) => calls.push(args) } });
  return { calls, writes,
    async mount() {
      await renderer.act(async () => { view = renderer.create(screen()); });
    },
    async openReminder() {
      const press = view.root.findByType('src/components/AppNumPad/KeyPadView').props.onPressNumber;
      await renderer.act(async () => { for (let i = 0; i < 8; i++) press('1'); });
      await renderer.act(async () => view.root.findByType('src/components/Buttons').props.primaryCallback());
    },
    async fail(recover) {
      state.login.loading.storingCreds = false;
      await renderer.act(async () => {
        writes[0]('failed', recover);
        view.update(screen());
      });
    },
    guidance() { return view.root.findAllByProps({ accessibilityRole: 'alert' }).map(node => node.props.children); },
    pads() { return view.root.findAllByType('src/components/AppNumPad/KeyPadView'); },
    async succeed() {
      state.login.loading.storingCreds = false;
      state.login.hasCreds = true;
      await renderer.act(async () => view.update(screen()));
    },
    switchSession() { session += 2; },
    reminder() { return view.root.findAllByType(KeeperModal).find(node => node.props.secondaryButtonText === 'Back'); },
    nativeCount() { return view.root.findAllByType('RNModal').length; },
    biometric() { return view.root.findAllByType(KeeperModal).find(node => node.props.secondaryButtonText === 'Cancel'); },
    native() { return view.root.findByType('RNModal'); },
    async unmount() { await renderer.act(async () => view.unmount()); },
  };
}

test('Cancel closes the production native modal before replacing the route, exactly once', async () => {
  const f = fixture(); await f.mount();
  try {
    const shown = f.native().props;
    assert.equal(shown.isVisible, true);
    await renderer.act(async () => { f.biometric().props.secondaryCallback(); f.biometric().props.secondaryCallback(); });
    assert.equal(f.biometric().props.visible, false);
    assert.equal(f.native().props.isVisible, false, 'KeeperModal remains mounted to finish native hide');
    assert.deepEqual(f.calls, []);
    await renderer.act(async () => shown.onModalHide());
    assert.deepEqual(f.calls, [], 'stale visible callback cannot navigate');
    const hidden = f.native().props.onModalHide;
    await renderer.act(async () => hidden());
    assert.deepEqual(f.calls, [['OnBoardingSlides']]);
    await renderer.act(async () => hidden());
    assert.deepEqual(f.calls, [['OnBoardingSlides']], 'duplicate native callback cannot replace twice');
  } finally { await f.unmount(); }
});

test('Unmount while native hide is pending invalidates the deferred route', async () => {
  const f = fixture(); await f.mount();
  await renderer.act(async () => f.biometric().props.secondaryCallback());
  const hidden = f.native().props.onModalHide;
  await f.unmount();
  await renderer.act(async () => hidden());
  assert.deepEqual(f.calls, []);
});

test('An unrelated native hide callback cannot select onboarding without Cancel intent', async () => {
  const f = fixture(); await f.mount();
  try {
    await renderer.act(async () => f.biometric().props.onModalHide());
    assert.deepEqual(f.calls, []);
    assert.equal(f.native().props.isVisible, true);
  } finally { await f.unmount(); }
});

test('Delayed storage success presents biometrics only after the reminder is gone', async () => {
  const f = fixture(false); await f.mount();
  try {
    await f.openReminder();
    const submit = f.reminder().props.buttonCallback;
    await renderer.act(async () => { submit(); submit(); });
    assert.equal(f.writes.length, 1);
    const hidden = f.native().props.onModalHide;
    await renderer.act(async () => hidden());
    assert.equal(f.nativeCount(), 0);
    await f.succeed();
    assert.equal(f.nativeCount(), 1);
    assert.equal(f.biometric().props.visible, true);
    await renderer.act(async () => { submit(); hidden(); });
    assert.equal(f.writes.length, 1);
    assert.equal(f.native().props.isVisible, true);
    assert.deepEqual(f.calls, []);
  } finally { await f.unmount(); }
});

test('Only the current reminder dismissal can release an early success after Back', async () => {
  const f = fixture(false); await f.mount();
  try {
    await f.openReminder();
    const staleSubmit = f.reminder().props.buttonCallback;
    await renderer.act(async () => f.reminder().props.secondaryCallback());
    const previousHide = f.native().props.onModalHide;
    await renderer.act(async () => previousHide());
    await f.openReminder();
    const visibleHide = f.native().props.onModalHide;
    await renderer.act(async () => staleSubmit());
    assert.equal(f.writes.length, 0);
    await renderer.act(async () => f.reminder().props.buttonCallback());
    const currentHide = f.native().props.onModalHide;
    await f.succeed();
    await renderer.act(async () => { visibleHide(); previousHide(); });
    assert.equal(f.biometric().props.visible, false);
    assert.equal(f.native().props.isVisible, false);
    await renderer.act(async () => currentHide());
    assert.equal(f.nativeCount(), 1);
    assert.equal(f.biometric().props.visible, true);
    assert.deepEqual(f.calls, []);
  } finally { await f.unmount(); }
});

test('A session change during biometric dismissal invalidates Cancel', async () => {
  const f = fixture(); await f.mount();
  try {
    await renderer.act(async () => f.biometric().props.secondaryCallback());
    const hidden = f.native().props.onModalHide;
    f.switchSession();
    await renderer.act(async () => hidden());
    assert.deepEqual(f.calls, []);
  } finally { await f.unmount(); }
});

for (const recover of [true, false]) {
  test('settle PIN failure after native hide, recovery=' + recover, async () => {
    const f = fixture(false);
    await f.mount();
    try {
      await f.openReminder();
      await renderer.act(async () => f.reminder().props.buttonCallback());
      const hidden = f.native().props.onModalHide;
      await f.fail(recover);
      assert.deepEqual(f.guidance(), []);
      await renderer.act(async () => hidden());
      assert.deepEqual(f.guidance(), recover ? ['Cold unlock guidance'] : []);
      if (recover) assert.equal(f.pads().length, 0);
      else assert.equal(f.pads()[0].props.disabled, false);
      assert.deepEqual(f.calls, []);
      assert.equal(f.writes.length, 1);
    } finally { await f.unmount(); }
  });
}
