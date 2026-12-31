import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { Dimensions, TouchableOpacity } from 'react-native';
import LoginScreen from 'src/screens/LoginScreen/Login';
import CreatePin from 'src/screens/LoginScreen/CreatePin';
import PasscodeVerify from 'src/components/Modal/PasscodeVerify';
import KeyPadView from 'src/components/AppNumPad/KeyPadView';
import PinDotView from 'src/components/AppPinInput/PinDotView';
import PinInputsView from 'src/components/AppPinInput/PinInputsView';
import KeeperModal from 'src/components/KeeperModal';
import Buttons from 'src/components/Buttons';

const mockDispatch = jest.fn();
const mockToast = jest.fn();
const mockSensor = jest.fn();
const mockCreateSignature = jest.fn();
const mockBeginBiometricChallenge = jest.fn();
const mockCancelBiometricChallenge = jest.fn();
type PinResult = 'verified' | 'incorrect' | 'unavailable';
const mockCheckSelectedPin = jest.fn<Promise<PinResult>, [string, string]>();
let mockBackupSession = 0;
const mockState = {
  login: {
    hasCreds: false,
    loading: { storingCreds: false },
    authenticationFailed: false,
    isAuthenticated: false,
    credsAuthenticatedError: '',
    pendingSetupResume: null as 'new' | 'restore' | 'forgot' | null,
  },
  settings: { loginMethod: 'PIN' },
  account: { allAccounts: [], biometricEnabledAppId: null as string | null },
  storage: { appId: 'disposable-test', failedAttempts: 0, lastLoginFailedAt: 0 },
  notifications: {},
  bhr: {},
};
jest.mock('src/store/hooks', () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: (selector) => selector(mockState),
}));
jest.mock('src/services/backup/transport', () => ({
  currentBackupAccountSession: () => mockBackupSession,
}));
jest.mock('src/storage/secure-store', () => ({
  checkSelectedPin: (pin: string, appId: string) => mockCheckSelectedPin(pin, appId),
  verifySelectedBiometric: jest.fn(),
  beginBiometricChallenge: (...args: unknown[]) => mockBeginBiometricChallenge(...args),
  cancelBiometricChallenge: (...args: unknown[]) => mockCancelBiometricChallenge(...args),
  captureCredentialMutation: jest.fn(),
}));
jest.mock('src/context/Localization/LocContext', () => ({
  LocalizationContext: require('react').createContext({
    translations: {
      common: { proceed: 'Proceed', create: 'Create' },
      login: { Incorrect: 'Incorrect PIN', savingPasscode: 'Saving passcode…' },
      error: {},
    },
  }),
}));
jest.mock('@gluestack-ui/themed-native-base', () => ({
  Box: require('react-native').View,
  View: require('react-native').View,
  StatusBar: () => null,
  Modal: { Header: require('react-native').View, Body: require('react-native').View },
  useColorMode: () => ({ colorMode: 'light' }),
}));
jest.mock('src/assets/images/biometric-icon.svg', () => () => null);
jest.mock('src/components/KeeperText', () => require('react-native').Text);
jest.mock('src/components/AppNumPad/KeyPadView', () => jest.fn(() => null));
jest.mock('src/components/AppPinInput/PinDotView', () => jest.fn(() => null));
jest.mock('src/components/AppPinInput/PinInputsView', () => jest.fn(() => null));
jest.mock(
  'react-native-modal',
  () => (props) => require('react').createElement('NativeModal', props, props.children)
);
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
jest.mock('src/hooks/useKeyboard', () => ({ useKeyboard: () => false }));
jest.mock('src/components/Switch/CurrencyTypeSwitch', () => () => null);
jest.mock('src/components/ThemedColor/ThemedColor', () => () => '#000');
jest.mock('src/components/ThemedSvg.tsx/ThemedSvg', () => () => null);
jest.mock('src/components/Loader', () => () => null);
jest.mock('src/components/BounceLoader', () => () => null);
jest.mock('src/components/TestnetIndicator', () => () => null);
jest.mock('src/hooks/useToastMessage', () => () => ({ showToast: mockToast }));
jest.mock('src/constants/defaultData', () => ({ getSecurityTip: () => ({}) }));
jest.mock('src/constants/Bitcoin', () => ({ isTestnet: () => false }));
jest.mock('src/services/rest/RestClient', () => ({
  __esModule: true,
  default: { getTorStatus: () => 0, subToTorStatus: jest.fn(), unsubscribe: jest.fn() },
  TorStatus: {},
}));
jest.mock('src/storage/realm/dbManager', () => ({}));
jest.mock('src/services/backend/Relay', () => ({
  __esModule: true,
  default: { getAccountManagerDetails: jest.fn(async () => null) },
}));
jest.mock('react-native-biometrics', () =>
  jest.fn(() => ({
    isSensorAvailable: mockSensor,
    createSignature: (...args: unknown[]) => mockCreateSignature(...args),
  }))
);
jest.mock('@react-native-firebase/app', () => ({ getApp: jest.fn() }));
jest.mock('@react-native-firebase/messaging', () => ({
  AuthorizationStatus: { AUTHORIZED: 1, PROVISIONAL: 2 },
  getMessaging: jest.fn(),
  getToken: jest.fn(),
  requestPermission: jest.fn(async () => 0),
}));

let screen: ReactTestRenderer;
const keypad = () => screen.root.findByType(KeyPadView).props;
const input = () => screen.root.findByType(PinDotView).props.passCode;
function enter(value: string) {
  // Deliberately retain one render's handler and queue taps in one batch.
  const press = keypad().onPressNumber;
  act(() => [...value].forEach(press));
}
function erase(count: number) {
  const press = keypad().onDeletePressed;
  act(() => {
    for (let i = 0; i < count; i++) press();
  });
}
function mount(component: React.ReactElement) {
  act(() => {
    screen = create(component);
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  const remove: () => void = jest.fn();
  jest
    .spyOn(Dimensions, 'addEventListener')
    .mockReturnValue({ remove } as ReturnType<typeof Dimensions.addEventListener>);
  mockDispatch.mockClear();
  mockToast.mockClear();
  mockState.login.hasCreds = false;
  mockState.login.loading.storingCreds = false;
  mockState.account.allAccounts = [];
  mockCreateSignature.mockReset();
  mockBeginBiometricChallenge.mockReset().mockImplementation(async (appId: string) => ({
    payload: `disposable-challenge:${appId}`,
  }));
  mockCancelBiometricChallenge.mockClear();
  mockCheckSelectedPin.mockReset().mockImplementation(() => new Promise(() => {}));
  mockState.login.isAuthenticated = false;
  mockState.login.authenticationFailed = false;
  mockState.login.credsAuthenticatedError = '';
  mockState.login.pendingSetupResume = null;
  mockState.storage.failedAttempts = 0;
  mockState.storage.lastLoginFailedAt = 0;
  mockBackupSession = 0;
  mockState.settings.loginMethod = 'PIN';
  mockState.storage.appId = 'disposable-test';
  mockState.account.biometricEnabledAppId = null;
});
afterEach(() => {
  act(() => screen?.unmount());
  jest.clearAllTimers();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('biometric login callback lifetime', () => {
  let timers: jest.SpyInstance;
  const navigation = { replace: jest.fn() };
  const route = { params: { relogin: false } };
  const authCalls = () =>
    mockDispatch.mock.calls.filter(([action]) => action.type === 'CREDS_AUTH');
  const startPrompt = () => {
    // Invoke the actual delayed production callback so its promise is observable.
    // Timer APIs otherwise discard asynchronous callback rejections.
    const callbacks = timers.mock.calls.filter(([, delay]) => delay === 200);
    expect(callbacks.length).toBeGreaterThan(0);
    return callbacks[callbacks.length - 1][0]();
  };
  beforeEach(() => {
    timers = jest.spyOn(global, 'setTimeout');
    mockCreateSignature.mockResolvedValue({ success: false });
    mockState.settings.loginMethod = 'BIOMETRIC';
    mount(<LoginScreen navigation={navigation} route={route} />);
  });

  test('native rejection is handled and leaves PIN login available', async () => {
    mockCreateSignature.mockRejectedValue(new Error('synthetic native cancellation'));
    await act(async () => {
      await expect(startPrompt()).resolves.toBeUndefined();
    });
    expect(authCalls()).toHaveLength(0);
    enter('1111');
    expect(input()).toBe('1111');
    expect(screen.root.findByType(Buttons).props.primaryDisable).toBe(false);
  });

  test('a successful current prompt authenticates its originating account once', async () => {
    mockCreateSignature.mockResolvedValue({ success: true, signature: 'synthetic-signature' });
    await act(async () => {
      await startPrompt();
    });
    expect(authCalls()).toHaveLength(1);
    const challenge = await mockBeginBiometricChallenge.mock.results[0].value;
    expect(mockBeginBiometricChallenge).toHaveBeenCalledWith('disposable-test', 'login');
    expect(mockCreateSignature.mock.calls[0][0].payload).toBe(challenge.payload);
    expect(authCalls()[0][0].payload).toEqual({
      passcode: 'synthetic-signature',
      method: 'BIOMETRIC',
      reLogin: false,
      appId: 'disposable-test',
      biometricChallenge: challenge,
    });
  });

  test('an unavailable challenge never invokes native biometrics and preserves PIN fallback', async () => {
    mockBeginBiometricChallenge.mockResolvedValue(undefined);
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).not.toHaveBeenCalled();
    expect(authCalls()).toHaveLength(0);
    enter('1111');
    expect(screen.root.findByType(Buttons).props.primaryDisable).toBe(false);
  });

  test('failed biometric authentication keeps PIN fallback without another automatic prompt', async () => {
    mockCreateSignature.mockResolvedValue({ success: true, signature: 'synthetic-signature' });
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).toHaveBeenCalledTimes(1);
    act(() => {
      mockState.login.authenticationFailed = true;
      (mockState.login as any).credsAuthenticatedError = 'Biometric Auth Failed';
      screen.update(<LoginScreen navigation={navigation} route={route} />);
    });
    await act(async () => jest.advanceTimersByTime(200));
    mockState.login.authenticationFailed = false;
    (mockState.login as any).credsAuthenticatedError = '';
    expect(mockCreateSignature).toHaveBeenCalledTimes(1);
  });

  test('cancelled native prompt preserves PIN fallback after an incorrect PIN', async () => {
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).toHaveBeenCalledTimes(1);
    enter('1111');
    act(() => screen.root.findByType(Buttons).props.primaryCallback());
    expect(authCalls()).toHaveLength(1);
    expect(authCalls()[0][0].payload.method).toBe('PIN');
    act(() => {
      mockState.login.authenticationFailed = true;
      mockState.login.credsAuthenticatedError = 'Incorrect Passcode';
      screen.update(<LoginScreen navigation={navigation} route={route} />);
    });
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).toHaveBeenCalledTimes(1);
    expect(screen.root.findByType(Buttons).props.primaryDisable).toBe(true);
  });

  test('a batched A to B to A session change invalidates a pending native result', async () => {
    let complete = (_result: { success: boolean; signature: string }) => {};
    mockCreateSignature.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).toHaveBeenCalledTimes(1);
    // Redux observes both transitions even if React only renders the final A.
    mockBackupSession += 2;
    await act(async () => complete({ success: true, signature: 'stale-synthetic-signature' }));
    expect(authCalls()).toHaveLength(0);
    expect(mockCancelBiometricChallenge).toHaveBeenCalledWith(
      await mockBeginBiometricChallenge.mock.results[0].value
    );
  });

  test('a batched session change cancels the queued prompt before invoking native biometrics', async () => {
    mockBackupSession += 2;
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).not.toHaveBeenCalled();
    expect(authCalls()).toHaveLength(0);
  });

  test('a real principal change permits one new automatic prompt', async () => {
    await act(async () => jest.advanceTimersByTime(200));
    act(() => {
      mockBackupSession += 1;
      mockState.storage.appId = 'other-disposable-account';
      screen.update(<LoginScreen navigation={navigation} route={route} />);
    });
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).toHaveBeenCalledTimes(2);
    expect(mockBeginBiometricChallenge.mock.calls[1][0]).toBe('other-disposable-account');
    expect(mockCreateSignature.mock.calls[1][0].payload).toBe(
      'disposable-challenge:other-disposable-account'
    );
  });

  test('a completed cooldown permits one new automatic prompt', async () => {
    await act(async () => jest.advanceTimersByTime(200));
    act(() => {
      mockState.storage.failedAttempts = 1;
      mockState.storage.lastLoginFailedAt = Date.now();
      screen.update(<LoginScreen navigation={navigation} route={route} />);
    });
    await act(async () => jest.advanceTimersByTime(1000));
    expect(mockCreateSignature).toHaveBeenCalledTimes(1);
    act(() => {
      mockState.storage.lastLoginFailedAt = Date.now() - 301000;
      screen.update(<LoginScreen navigation={navigation} route={route} />);
    });
    await act(async () => jest.advanceTimersByTime(200));
    expect(mockCreateSignature).toHaveBeenCalledTimes(2);
  });

  test('unmount cancels a queued prompt', async () => {
    act(() => screen.unmount());
    await act(async () => jest.runOnlyPendingTimers());
    expect(mockCreateSignature).not.toHaveBeenCalled();
    expect(authCalls()).toHaveLength(0);
  });

  test.each(['unmount', 'account change', 'PIN authentication'])(
    'late native success after %s cannot authenticate',
    async (transition) => {
      let complete = (_result: { success: boolean; signature: string }) => {};
      mockCreateSignature.mockImplementation(
        () =>
          new Promise((resolve) => {
            complete = resolve;
          })
      );
      let pending: Promise<void> = Promise.resolve();
      await act(async () => {
        pending = startPrompt();
      });
      expect(mockCreateSignature).toHaveBeenCalledTimes(1);
      act(() => {
        if (transition === 'unmount') screen.unmount();
        else {
          if (transition === 'account change') mockState.storage.appId = 'other-disposable-account';
          else mockState.login.isAuthenticated = true;
          screen.update(<LoginScreen navigation={navigation} route={route} />);
        }
      });
      await act(async () => {
        complete({ success: true, signature: 'stale-synthetic-signature' });
        await pending;
      });
      expect(authCalls()).toHaveLength(0);
    }
  );
});

test.each([
  ['new', { name: 'NewKeeperApp' }],
  ['restore', { name: 'EnterSeedScreen', params: { isForgot: false } }],
  ['forgot', { name: 'EnterSeedScreen', params: { isForgot: true } }],
] as const)('resuming %s opens its completion route even if the previous account is still rendered', async (mode, destination) => {
  const navigation = { replace: jest.fn(), reset: jest.fn() };
  const route = { params: {} };
  mount(<LoginScreen navigation={navigation} route={route} />);
  await act(async () => {
    mockState.login.pendingSetupResume = mode;
    mockState.login.isAuthenticated = true;
    screen.update(<LoginScreen navigation={navigation} route={route} />);
  });
  expect(navigation.reset).toHaveBeenCalledWith({ index: 0, routes: [destination] });
  expect(navigation.replace).not.toHaveBeenCalled();
});

describe('PIN entry under batched rapid taps', () => {
  test('successful local authentication enters the app without a second tap', async () => {
    const navigation = { replace: jest.fn() };
    const route = { params: {} };
    mount(<LoginScreen navigation={navigation} route={route} />);
    await act(async () => {
      mockState.login.isAuthenticated = true;
      screen.update(<LoginScreen navigation={navigation} route={route} />);
    });
    expect(navigation.replace).toHaveBeenCalledWith('App');
    await act(async () => {
      screen.update(<LoginScreen navigation={navigation} route={route} />);
    });
    expect(navigation.replace).toHaveBeenCalledTimes(1);
  });

  test('three failed PIN attempts record a cooldown', () => {
    const navigation = {};
    const route = { params: {} };
    const login = () => <LoginScreen navigation={navigation} route={route} />;
    const actions = (type: string) => mockDispatch.mock.calls.filter(([a]) => a.type === type);
    mount(login());

    for (let attempt = 1; attempt <= 3; attempt++) {
      act(() => {
        mockState.login.authenticationFailed = false;
        mockState.login.credsAuthenticatedError = '';
        screen.update(login());
      });
      enter('1111');
      act(() => screen.root.findByType(Buttons).props.primaryCallback());
      expect(actions('CREDS_AUTH')).toHaveLength(attempt);
      act(() => {
        mockState.login.authenticationFailed = true;
        mockState.login.credsAuthenticatedError = 'Incorrect Passcode';
        screen.update(login());
      });
      expect(actions('storage/increasePinFailAttempts')).toHaveLength(attempt === 3 ? 1 : 0);
    }
  });

  test('a persisted cooldown prevents submission of an already entered PIN until expiry', () => {
    const navigation = {};
    const route = { params: {} };
    const login = () => <LoginScreen navigation={navigation} route={route} />;
    const proceed = () => screen.root.findByType(Buttons).props;
    const authCalls = () => mockDispatch.mock.calls.filter(([a]) => a.type === 'CREDS_AUTH');
    mount(login());
    enter('1111');
    act(() => {
      mockState.storage.failedAttempts = 1;
      mockState.storage.lastLoginFailedAt = Date.now();
      screen.update(login());
    });
    expect(keypad().disabled).toBe(true);
    expect(proceed().primaryDisable).toBe(true);
    act(() => proceed().primaryCallback());
    expect(authCalls()).toHaveLength(0);
    act(() => jest.advanceTimersByTime(299_999));
    expect(proceed().primaryDisable).toBe(true);
    act(() => jest.advanceTimersByTime(1));
    expect(keypad().disabled).toBe(false);
    expect(proceed().primaryDisable).toBe(false);
    act(() => proceed().primaryCallback());
    expect(authCalls()).toHaveLength(1);
  });

  test('login keeps every digit, caps at four and deletes in order', () => {
    mount(<LoginScreen navigation={{}} route={{ params: {} }} />);
    enter('123456');
    expect(input()).toBe('1234');
    erase(2);
    expect(input()).toBe('12');
    enter('98');
    expect(input()).toBe('1298');
    erase(6);
    expect(input()).toBe('');
  });

  test('creation accepts rapid confirmation and repeated digits without throttling', () => {
    mount(<CreatePin navigation={{}} route={{ params: {} }} />);
    enter('11111111');
    const dots = screen.root.findAllByType(PinDotView);
    expect(dots.map((dot) => dot.props.passCode)).toEqual(['1111', '1111']);
    expect(screen.root.findByType(Buttons).props.primaryDisable).toBe(false);
    enter('9');
    expect(screen.root.findAllByType(PinDotView)[1].props.passCode).toBe('1111');
    erase(5);
    expect(input()).toBe('111');
    expect(screen.root.findByType(Buttons).props.primaryDisable).toBe(true);
  });

  test('creation mismatch stays disabled and can be corrected by rapid deletion', () => {
    mount(<CreatePin navigation={{}} route={{ params: {} }} />);
    enter('12345678');
    expect(screen.root.findByType(Buttons).props.primaryDisable).toBe(true);
    erase(4);
    enter('1234');
    expect(screen.root.findByType(Buttons).props.primaryDisable).toBe(false);
  });

  test('confirmation keeps Proceed mounted, blocks partial PINs and submits exactly four digits', () => {
    mount(<PasscodeVerify useBiometrics={false} />);
    const button = screen.root.findByType(Buttons);
    const nativeButton = () => screen.root.findByType(TouchableOpacity);
    expect(button.props.primaryText).toBe('Proceed');
    expect(nativeButton().props.disabled).toBe(true);
    act(() => nativeButton().props.onPress());
    expect(mockCheckSelectedPin).not.toHaveBeenCalled();
    enter('123');
    expect(screen.root.findByType(Buttons)).toBe(button);
    expect(nativeButton().props.disabled).toBe(true);
    enter('45');
    expect(screen.root.findByType(PinInputsView).props.passCode).toBe('1234');
    expect(screen.root.findByType(Buttons)).toBe(button);
    expect(nativeButton().props.disabled).toBe(false);
    act(() => nativeButton().props.onPress());
    expect(mockCheckSelectedPin).toHaveBeenCalledTimes(1);
    expect(mockCheckSelectedPin).toHaveBeenCalledWith('1234', mockState.storage.appId);
    expect(mockDispatch).not.toHaveBeenCalled();
    expect(nativeButton().props.disabled).toBe(true);
    erase(2);
    expect(screen.root.findByType(PinInputsView).props.passCode).toBe('12');
  });

  test('concurrent confirmation taps publish one success for the original entered PIN', async () => {
    let complete!: (result: PinResult) => void;
    mockCheckSelectedPin.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    const onSuccess = jest.fn();
    const close = jest.fn();
    mount(<PasscodeVerify useBiometrics={false} onSuccess={onSuccess} close={close} />);
    enter('1111');
    const submit = screen.root.findByType(Buttons).props.primaryCallback;
    act(() => {
      submit();
      submit();
    });
    expect(mockCheckSelectedPin).toHaveBeenCalledTimes(1);
    await act(async () => complete('verified'));
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledWith('1111');
    expect(close).toHaveBeenCalledTimes(1);
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  test('a late modal result cannot complete after an A to B to A switch', async () => {
    let complete!: (result: PinResult) => void;
    mockCheckSelectedPin.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        })
    );
    const onSuccess = jest.fn();
    const close = jest.fn();
    mount(<PasscodeVerify useBiometrics={false} onSuccess={onSuccess} close={close} />);
    enter('1111');
    act(() => {
      screen.root.findByType(Buttons).props.primaryCallback();
    });
    expect(mockCheckSelectedPin).toHaveBeenCalledTimes(1);
    mockBackupSession += 2;
    await act(async () => complete('verified'));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  test('modal PIN failures keep the two-second retry delay and record aggregate attempts', async () => {
    mockCheckSelectedPin.mockResolvedValue('incorrect');
    mount(<PasscodeVerify useBiometrics={false} />);
    const proceed = () => screen.root.findByType(Buttons).props;
    const submit = async () => act(async () => proceed().primaryCallback());
    const failed = () =>
      mockDispatch.mock.calls.filter(([a]) => a.type === 'storage/increasePinFailAttempts');
    for (let attempt = 1; attempt <= 3; attempt++) {
      enter('1111');
      await submit();
      expect(mockCheckSelectedPin).toHaveBeenCalledTimes(attempt);
      expect(failed()).toHaveLength(attempt === 3 ? 1 : 0);
      if (attempt < 3) {
        enter('1111');
        act(() => jest.advanceTimersByTime(1999));
        expect(proceed().primaryDisable).toBe(true);
        await submit();
        expect(mockCheckSelectedPin).toHaveBeenCalledTimes(attempt);
        act(() => jest.advanceTimersByTime(1));
        expect(proceed().primaryDisable).toBe(false);
      }
    }
  });

  test.each(['incorrect', 'unavailable'] as const)(
    'forced modal handles credential result %s',
    async (result) => {
      mockCheckSelectedPin.mockResolvedValue(result);
      const onSuccess = jest.fn();
      const onForceSuccess = jest.fn();
      const close = jest.fn();
      mount(
        <PasscodeVerify
          forcedMode
          onSuccess={onSuccess}
          onForceSuccess={onForceSuccess}
          close={close}
          useBiometrics={false}
        />
      );
      enter('1111');
      await act(async () => screen.root.findByType(Buttons).props.primaryCallback());
      expect(onSuccess).not.toHaveBeenCalled();
      const forced = result === 'incorrect' ? 1 : 0;
      expect(onForceSuccess).toHaveBeenCalledTimes(forced);
      expect(close).toHaveBeenCalledTimes(forced);
    }
  );
});

describe('CreatePin save lifetime', () => {
  const navigation = { replace: jest.fn() };
  const view = (isForgot = false) => (
    <CreatePin navigation={navigation} route={{ params: { isForgot } }} />
  );
  const createButton = () => screen.root.findAllByType(Buttons)[0].props;
  const hideModal = () => {
    const native = screen.root.findByType('NativeModal' as any);
    expect(native.props.isVisible).toBe(false);
    native.props.onModalHide();
  };
  const reminder = () => screen.root.findAllByType(KeeperModal)[0].props;
  const biometric = () => screen.root.findAllByType(KeeperModal)[1].props;
  const writes = () => mockDispatch.mock.calls.filter(([a]) => a.type === 'STORE_CREDS');
  const open = (forgot = false) => {
    navigation.replace.mockClear();
    mount(view(forgot));
    enter('11111111');
    const press = createButton().primaryCallback;
    act(() => {
      press();
      press();
    });
    expect(reminder().visible).toBe(true);
    return reminder().buttonCallback;
  };
  const success = (forgot = false) => {
    mockState.login.hasCreds = true;
    screen.update(view(forgot));
  };

  test('deferred storage locks Create, Continue, Back and keypad, then cancel waits for hide', async () => {
    let finish!: () => void;
    const storage = new Promise<void>((resolve) => { finish = resolve; }).then(() => success());
    const submit = open();
    const back = reminder().secondaryCallback;
    act(() => {
      submit();
      submit();
      back();
    });
    expect(reminder().visible).toBe(false);
    expect(screen.root.findAllByProps({ testID: 'btn_primaryText' })[0].props).toMatchObject({
      disabled: true,
      accessibilityLabel: 'Saving passcode…',
      accessibilityState: { busy: true },
    });
    expect(screen.root.findAllByProps({ testID: 'activityIndicator' }).length).toBeGreaterThan(0);
    act(hideModal);
    const status = () => screen.root.findByProps({ accessibilityLiveRegion: 'polite' });
    expect(status().props.children).toBe('Saving passcode…');
    expect(status().props.numberOfLines).toBe(1);
    expect(screen.root.findByProps({ testID: 'activityIndicator' })).toBeTruthy();
    act(() => {
      createButton().primaryCallback();
      submit();
    });
    erase(2);
    enter('22');
    expect(screen.root.findAllByType(PinDotView)[1].props.passCode).toBe('1111');
    expect(keypad().disabled).toBe(true);
    expect(writes()).toHaveLength(1);
    expect(reminder().visible).toBe(false);
    await act(async () => {
      finish();
      await storage;
    });
    expect(createButton().primaryLoading).toBe(false);
    expect(status().props.children).not.toBe('Saving passcode…');
    expect(biometric().visible).toBe(true);
    const cancel = biometric().secondaryCallback;
    act(() => {
      cancel();
      cancel();
      biometric().buttonCallback();
    });
    expect(navigation.replace).not.toHaveBeenCalled();
    act(() => {
      hideModal();
      hideModal();
    });
    expect(navigation.replace).toHaveBeenCalledTimes(1);
    expect(navigation.replace).toHaveBeenCalledWith('OnBoardingSlides');
  });

  test('immediate success waits for both native dismissals before enrollment', async () => {
    const submit = open();
    act(() => {
      submit();
      success();
    });
    expect(biometric().visible).toBe(false);
    act(hideModal);
    expect(biometric().visible).toBe(true);
    mockSensor.mockResolvedValue({ available: false });
    act(() => biometric().buttonCallback());
    expect(mockSensor).not.toHaveBeenCalled();
    await act(async () => {
      hideModal();
      hideModal();
    });
    expect(mockSensor).toHaveBeenCalledTimes(1);
    act(() => screen.unmount());
    act(() => jest.runOnlyPendingTimers());
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  test('a startup warning after commit cannot reopen passcode entry', () => {
    const submit = open();
    act(() => submit());
    act(hideModal);
    act(() => success());
    const report = writes()[0][0].payload.callback;
    act(() => {
      report('Passcode saved, but some startup tasks could not finish.');
      report('Late');
      createButton().primaryCallback();
      submit();
    });
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith('Passcode saved, but some startup tasks could not finish.');
    expect(biometric().visible).toBe(true);
    expect(createButton().primaryDisable).toBe(true);
    expect(writes()).toHaveLength(1);
  });

  test('Back cannot submit and a fast failure permits one retry, ignoring old callbacks', () => {
    const submit = open();
    act(() => {
      reminder().secondaryCallback();
      submit();
    });
    expect(writes()).toHaveLength(0);
    act(hideModal);
    act(() => createButton().primaryCallback());
    act(() => submit());
    expect(writes()).toHaveLength(0);
    act(() => reminder().buttonCallback());
    const fail = writes()[0][0].payload.callback;
    act(() => fail('Duplicate'));
    expect(mockToast).not.toHaveBeenCalled();
    act(hideModal);
    expect(mockToast).toHaveBeenCalledWith('Duplicate');
    expect(createButton().primaryDisable).toBe(false);
    act(() => createButton().primaryCallback());
    act(() => reminder().buttonCallback());
    act(hideModal);
    act(() => fail('Late'));
    expect(writes()).toHaveLength(2);
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(createButton().primaryLoading).toBe(true);
    act(() => writes()[1][0].payload.callback('Unavailable'));
    expect(createButton().primaryDisable).toBe(false);
    expect(mockToast).toHaveBeenCalledTimes(2);
  });

  test.each([true, false])(
    'routes once after hide for an existing profile, forgot=%s',
    (forgot) => {
      mockState.account.allAccounts = [{}] as any;
      const submit = open(forgot);
      act(() => {
        submit();
        success(forgot);
      });
      expect(writes()[0][0].payload.startsForgotRecovery).toBe(forgot);
      expect(navigation.replace).not.toHaveBeenCalled();
      act(() => {
        hideModal();
        hideModal();
      });
      expect(biometric().visible).toBe(false);
      expect(navigation.replace).toHaveBeenCalledTimes(1);
      expect(navigation.replace.mock.calls[0][0]).toBe(forgot ? 'LoginStack' : 'OnBoardingSlides');
    }
  );

  test('a remount reflects an existing write and resumes without a second submission', () => {
    mockState.login.loading.storingCreds = true;
    mount(view());
    expect(createButton().primaryLoading).toBe(true);
    expect(keypad().disabled).toBe(true);
    mockState.login.loading.storingCreds = false;
    act(() => success());
    expect(biometric().visible).toBe(true);
    expect(writes()).toHaveLength(0);
  });

  test('session change discards input and stale callbacks after the writer exits', () => {
    const submit = open();
    act(() => submit());
    act(hideModal);
    mockBackupSession += 2;
    mockState.login.loading.storingCreds = true;
    act(() => screen.update(view()));
    expect(keypad().disabled).toBe(true);
    mockState.login.loading.storingCreds = false;
    act(() => screen.update(view()));
    act(() => writes()[0][0].payload.callback('Late'));
    expect(input()).toBe('');
    expect(keypad().disabled).toBe(false);
    expect(mockToast).not.toHaveBeenCalled();
  });

  test.each(['unmount', 'session'])('ignores late completion after %s', (reason) => {
    const submit = open();
    act(() => submit());
    const hide = reminder().onModalHide;
    if (reason === 'unmount') act(() => screen.unmount());
    else mockBackupSession += 2;
    act(() => {
      hide();
      writes()[0][0].payload.callback('Late');
    });
    if (reason === 'session') {
      act(() => success());
      expect(biometric().visible).toBe(false);
      expect(createButton().primaryLoading).toBe(false);
    }
    expect(mockToast).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
  });
});
