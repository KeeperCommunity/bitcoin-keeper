/* eslint-disable react/no-unstable-nested-components */
import { Box, StatusBar, useColorMode } from '@gluestack-ui/themed-native-base';
import { StyleSheet } from 'react-native';
import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  heightPercentageToDP as hp,
  widthPercentageToDP as wp,
} from 'react-native-responsive-screen';
import Text from 'src/components/KeeperText';
import { useAppDispatch, useAppSelector } from 'src/store/hooks';
import ToastErrorIcon from 'src/assets/images/toast_error.svg';
import KeyPadView from 'src/components/AppNumPad/KeyPadView';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import BiometricIcon from 'src/assets/images/biometric-icon.svg';
import { changeLoginMethod, storeCreds, switchCredsChanged } from 'src/store/sagaActions/login';
import KeeperModal from 'src/components/KeeperModal';
import { setIsInitialLogin } from 'src/store/reducers/login';
import Buttons from 'src/components/Buttons';
import PinDotView from 'src/components/AppPinInput/PinDotView';
import ReactNativeBiometrics from 'react-native-biometrics';
import { canRetrySetup, captureCredentialMutation } from 'src/storage/secure-store';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import LoginMethod from 'src/models/enums/LoginMethod';
import useToastMessage from 'src/hooks/useToastMessage';
import Fonts from 'src/constants/Fonts';
import ThemedColor from 'src/components/ThemedColor/ThemedColor';
import ThemedSvg from 'src/components/ThemedSvg.tsx/ThemedSvg';
import { observeStartupBoundary } from 'src/utils/startup-boundary-observer';

enum PasscodeStages {
  CREATE = 'CREATE',
  CONFIRM = 'CONFIRM',
}

type Step = 'edit' | 'reminder' | 'saving' | 'biometric' | 'skip' | 'enroll' | 'recover' | 'done';

export default function CreatePin(props) {
  const { navigation } = props;
  useEffect(() => {
    observeStartupBoundary('CREATE_PIN_COMMITTED');
  }, []);
  const { colorMode } = useColorMode();
  const [pinState, setPinState] = useState({
    value: '',
    stage: PasscodeStages.CREATE,
  });
  const [phase, setPhase] = useState<{ step: Step }>({ step: 'edit' });
  const { step } = phase;
  // Lock synchronously: multiple taps can use the same render's callbacks.
  const phaseRef = useRef(phase);
  const mounted = useRef(false);
  const [session, setSession] = useState(currentBackupAccountSession);
  const activeSession = currentBackupAccountSession();
  const isCurrent = () => mounted.current && session === currentBackupAccountSession();
  const move = (from: Step, to: Step) => {
    if (!isCurrent() || phaseRef.current !== phase || step !== from) return false;
    phaseRef.current = { step: to };
    setPhase(phaseRef.current);
    return true;
  };
  const [reminderHidden, setReminderHidden] = useState(true);
  const [notice, setNotice] = useState<{ message: string; recover: boolean } | null>(null);
  const attempt = useRef(0);
  const { oldPasscode, isForgot = false } = props.route.params || {};
  const dispatch = useAppDispatch();
  const { credsChanged, hasCreds, loading } = useAppSelector((state) => state.login);
  // A remounted screen may already have a pending or completed setup.
  const resumeSession = useRef(hasCreds || loading?.storingCreds ? session : null);
  const { translations } = useContext(LocalizationContext);
  const { login, common, error: errorText } = translations;
  const { showToast } = useToastMessage();

  const createPin = pinState.value.slice(0, 4);
  const confirmPin = pinState.value.slice(4, 8);
  const isCreateComplete = createPin.length === 4;
  const isConfirmComplete = confirmPin.length === 4;
  const isPinMatch = isConfirmComplete && createPin === confirmPin;
  const saving = !!loading?.storingCreds || (step === 'saving' && session === activeSession);
  const pending = useAppSelector((state) => state.account.tempDetails);
  const [checked, setChecked] = useState<typeof pending>(null);
  const checking = !!pending?.setupId && !pending.unwritten && checked !== pending && !hasCreds;
  const locked = checking || saving || step !== 'edit' || !reminderHidden || hasCreds;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    // Never reuse input or callbacks across an account change, including A -> B -> A.
    if (session === activeSession || hasCreds || loading?.storingCreds) return;
    phaseRef.current = { step: 'edit' };
    setPhase(phaseRef.current);
    setPinState({ value: '', stage: PasscodeStages.CREATE });
    setNotice(null);
    setChecked(null);
    setSession(activeSession);
  }, [session, activeSession, hasCreds, loading?.storingCreds]);

  // A remount can miss the writer's callback. Check only the staged service,
  // after any outstanding native write, before enabling another submission.
  useEffect(() => {
    if (!checking || !pending?.setupId || saving || step !== 'edit' || !isCurrent()) return undefined;
    let current = true;
    canRetrySetup(pending).then((empty) => {
      if (!current || !isCurrent()) return;
      if (empty) setChecked(pending);
      else move('edit', 'recover');
    });
    return () => { current = false; };
  }, [checking, pending, saving, step, session, activeSession]);

  const { loginMethod }: { loginMethod: LoginMethod } = useAppSelector((state) => state.settings);
  const { allAccounts } = useAppSelector((state) => state.account);
  const RNBiometrics = new ReactNativeBiometrics();
  const slider_background = ThemedColor({ name: 'slider_background' });
  const login_button_backGround = ThemedColor({ name: 'login_button_backGround' });
  const login_button_text_color = ThemedColor({ name: 'login_button_text_color' });
  const login_text_color = ThemedColor({ name: 'login_text_color' });

  useEffect(() => {
    // Storage can settle before the native reminder finishes closing.
    if (!reminderHidden || !isCurrent()) return;
    if (notice) {
      setNotice(null);
      if (notice.recover && !hasCreds) {
        setPinState({ value: '', stage: PasscodeStages.CREATE });
        move('saving', 'recover');
        return;
      }
      showToast(notice.message);
      if (!hasCreds) move('saving', 'edit');
    }
    const resuming = step === 'edit' && resumeSession.current === session;
    if (!hasCreds || (step !== 'saving' && !resuming)) return;
    if (!isForgot && !allAccounts.length) {
      move(step, 'biometric');
    } else if (move(step, 'done')) {
      if (isForgot)
        navigation.replace('LoginStack', { screen: 'EnterSeedScreen', params: { isForgot } });
      else navigation.replace('OnBoardingSlides');
    }
  }, [hasCreds, reminderHidden, step, notice]);

  useEffect(() => {
    if (isCurrent() && credsChanged === 'changed') {
      if (oldPasscode === '') {
        dispatch(switchCredsChanged());
        props.navigation.goBack();
        if (props.navigation.state.params?.onPasscodeReset) {
          props.navigation.state.params.onPasscodeReset();
        }
      } else {
        props.navigation.navigate('PasscodeChangeSuccessPage');
      }
    }
  }, [credsChanged]);

  const onPressNumber = (text) => {
    if (locked || !isCurrent() || phaseRef.current !== phase) return;
    setPinState((currentState) => {
      const currentLength = currentState.value.length;

      if (currentLength === 4) {
        return {
          value: currentState.value + text,
          stage: PasscodeStages.CONFIRM,
        };
      }

      if (currentLength < 8) {
        return {
          ...currentState,
          value: currentState.value + text,
          stage: currentLength < 4 ? PasscodeStages.CREATE : PasscodeStages.CONFIRM,
        };
      }

      return currentState;
    });
  };

  const onDeletePressed = () => {
    if (locked || !isCurrent() || phaseRef.current !== phase) return;
    setPinState((currentState) => {
      const currentLength = currentState.value.length;

      if (currentLength === 0) return currentState;
      if (currentLength === 5) {
        return {
          value: currentState.value.slice(0, 4),
          stage: PasscodeStages.CREATE,
        };
      }
      return {
        ...currentState,
        value: currentState.value.slice(0, -1),
        stage: currentLength <= 5 ? PasscodeStages.CREATE : PasscodeStages.CONFIRM,
      };
    });
  };

  const handleNext = () => {
    if (!isPinMatch || saving || !move('reminder', 'saving')) return;
    setChecked(null);
    const id = ++attempt.current;
    dispatch(setIsInitialLogin(true));
    dispatch(
      storeCreds(
        createPin,
        (message: string, recover = false) => {
          if (!isCurrent() || id !== attempt.current) return;
          attempt.current++;
          setNotice({ message, recover });
        },
        !!isForgot
      )
    );
  };

  function CreatePassModalContent() {
    return (
      <Box>
        <Box style={styles.passImg}>
          <ThemedSvg name={'AdditonalUserIcon'} />
        </Box>
        <Text color={`${colorMode}.secondaryText`} style={styles.modalMessageText}>
          {login.lockedOutOfApp}
        </Text>
      </Box>
    );
  }
  function BiometricContent() {
    return (
      <Box>
        <Box style={styles.passImg}>
          <BiometricIcon />
        </Box>
      </Box>
    );
  }

  const selectedAppId = useAppSelector((state) => state.storage.appId);
  const onChangeLoginMethod = async () => {
    try {
      const { available } = await RNBiometrics.isSensorAvailable();
      if (!isCurrent()) return;
      if (available) {
        if (loginMethod === LoginMethod.PIN) {
          const origin = await captureCredentialMutation(selectedAppId || undefined);
          if (!isCurrent()) return;
          if (!origin) throw new Error('Unavailable credential');
          const { success } = await RNBiometrics.simplePrompt({
            promptMessage: errorText.confirmIdentity,
          });

          if (!isCurrent()) return;
          if (success) {
            const { keysExist } = await RNBiometrics.biometricKeysExist();
            if (!isCurrent()) return;
            if (keysExist) await RNBiometrics.deleteKeys();
            if (!isCurrent()) return;
            const { publicKey } = await RNBiometrics.createKeys();
            if (!isCurrent()) return;
            dispatch(changeLoginMethod(LoginMethod.BIOMETRIC, publicKey, origin));
            if (isCurrent()) props.navigation.replace('OnBoardingSlides');
          } else {
            showToast(errorText.biometicAuthFailed, <ToastErrorIcon />);
            setTimeout(() => {
              if (isCurrent()) props.navigation.replace('OnBoardingSlides');
            }, 2000);
          }
        } else {
          dispatch(changeLoginMethod(LoginMethod.PIN));
          if (isCurrent()) navigation.replace('OnBoardingSlides');
        }
      } else {
        showToast(errorText.biometricNotEnabled, <ToastErrorIcon />);
        setTimeout(() => {
          if (isCurrent()) props.navigation.replace('OnBoardingSlides');
        }, 2000);
      }
    } catch {
      if (!isCurrent()) return;
      showToast(errorText.errorWithBiometrics, <ToastErrorIcon />);
      setTimeout(() => {
        if (isCurrent()) props.navigation.replace('OnBoardingSlides');
      }, 2000);
    }
  };

  if (step === 'recover' && session === activeSession) {
    return (
      <Box safeAreaTop style={styles.container} backgroundColor={slider_background}>
        <Box style={styles.titleWrapper}>
          <Text accessibilityRole="alert" color={login_text_color} style={styles.labelText}>
            {login.resumePasscodeSetup}
          </Text>
        </Box>
      </Box>
    );
  }

  return (
    <Box safeAreaTop testID="main" style={styles.container} backgroundColor={slider_background}>
      <Box style={styles.wrapper}>
        <StatusBar barStyle="light-content" />
        <Box style={styles.wrapper}>
          <Box style={styles.titleWrapper}>
            <Box>
              <Text style={styles.welcomeText} medium color={login_text_color}>
                {login.welcome}
              </Text>
            </Box>
            <Box style={styles.passCodeWrapper}>
              <Box style={styles.createPasscodeWrapper}>
                <Text
                  color={login_text_color}
                  style={styles.labelText}
                  accessibilityLiveRegion="polite"
                  numberOfLines={1}
                >
                  {saving ? login.savingPasscode : login.Createpasscode}
                </Text>
                <PinDotView
                  passCode={createPin}
                  dotColor={login_text_color}
                  borderColor={login_text_color}
                />
              </Box>
              {isCreateComplete && (
                <Box style={styles.confirmPasscodeWrapper}>
                  <Text color={login_text_color} style={styles.labelText}>
                    {login.Confirmyourpasscode}
                  </Text>
                  <Box>
                    <PinDotView
                      passCode={confirmPin}
                      dotColor={login_text_color}
                      borderColor={login_text_color}
                    />
                    {isConfirmComplete && !isPinMatch && (
                      <Text color={`${colorMode}.error`} italic style={styles.errorText}>
                        {login.MismatchPasscode}
                      </Text>
                    )}
                  </Box>
                </Box>
              )}
            </Box>
          </Box>
          <KeyPadView
            disabled={locked}
            onDeletePressed={onDeletePressed}
            onPressNumber={onPressNumber}
            ClearIcon={<ThemedSvg name="delete_icon" />}
            bubbleEffect
            keyColor={login_text_color}
          />
          <Box style={styles.btnWrapper}>
            <Buttons
              primaryCallback={() => {
                if (!locked && isPinMatch && move('edit', 'reminder')) setReminderHidden(false);
              }}
              primaryText={saving ? login.savingPasscode : common.create}
              primaryLoading={saving}
              primaryDisable={locked || !isPinMatch}
              primaryBackgroundColor={login_button_backGround}
              primaryTextColor={login_button_text_color}
              fullWidth
            />
          </Box>
        </Box>
      </Box>
      {/* Retire native hide callbacks before the next reminder can open. */}
      <KeeperModal
        key={reminderHidden ? 'idle' : 'reminder'}
        visible={step === 'reminder' && session === activeSession}
        close={() => {}}
        loading={saving}
        title={login.rememberPasscode}
        subTitle={login.storingDeviceSecure}
        modalBackground={`${colorMode}.modalWhiteBackground`}
        textColor={`${colorMode}.textGreen`}
        subTitleColor={`${colorMode}.modalSubtitleBlack`}
        showCloseIcon={false}
        buttonText={common.continue}
        secondaryButtonText={common.back}
        buttonCallback={handleNext}
        secondaryCallback={() => {
          move('reminder', 'edit');
        }}
        onModalHide={() => {
          if (mounted.current && phaseRef.current === phase && step !== 'reminder')
            setReminderHidden(true);
        }}
        Content={CreatePassModalContent}
        subTitleWidth={wp(80)}
      />
      <KeeperModal
        visible={step === 'biometric' && session === activeSession}
        close={() => {}}
        title={login.enableBiometric}
        subTitle={login.fingerprintOrFace}
        modalBackground={`${colorMode}.modalWhiteBackground`}
        textColor={`${colorMode}.textGreen`}
        subTitleColor={`${colorMode}.modalSubtitleBlack`}
        showCloseIcon={false}
        buttonText={common.continue}
        secondaryButtonText={common.cancel}
        buttonCallback={() => {
          move('biometric', 'enroll');
        }}
        secondaryCallback={() => {
          move('biometric', 'skip');
        }}
        onModalHide={() => {
          if (move('skip', 'done')) navigation.replace('OnBoardingSlides');
          else if (move('enroll', 'done')) onChangeLoginMethod();
        }}
        Content={BiometricContent}
      />
    </Box>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 10,
  },
  wrapper: {
    flex: 1,
  },
  titleWrapper: {
    paddingTop: hp(6.7),
    alignItems: 'center',
    flex: 1,
    gap: hp(6),
  },
  welcomeText: {
    fontSize: 25,
    lineHeight: 27,
    fontFamily: Fonts.LoraMedium,
  },
  labelText: {
    fontSize: 14,
  },
  passCodeWrapper: {
    gap: hp(4.7),
  },
  createPasscodeWrapper: {
    gap: hp(1.8),
    alignItems: 'center',
  },
  confirmPasscodeWrapper: {
    alignItems: 'center',
    gap: hp(1.8),
  },
  errorText: {
    fontSize: 11,
    letterSpacing: 0.22,
    width: wp('68%'),
    textAlign: 'center',
    marginTop: 18,
  },
  modalMessageText: {
    fontSize: 13,
    letterSpacing: 0.13,
  },
  passImg: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  btnWrapper: {
    marginTop: 25,
    marginBottom: 30,
    alignSelf: 'center',
    width: '90%',
  },
});
