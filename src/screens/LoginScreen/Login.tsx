/* eslint-disable react/no-unstable-nested-components */
import Text from 'src/components/KeeperText';
import { Box, StatusBar, useColorMode } from '@gluestack-ui/themed-native-base';
import React, { useContext, useEffect, useState, useMemo, useRef } from 'react';
import { Pressable, StyleSheet } from 'react-native';
import { widthPercentageToDP } from 'react-native-responsive-screen';
import { hp, windowWidth, wp } from 'src/constants/responsive';
import { useAppDispatch, useAppSelector } from 'src/store/hooks';
import TorAsset from 'src/components/Loader';
import KeeperModal from 'src/components/KeeperModal';
import LoginMethod from 'src/models/enums/LoginMethod';
import ReactNativeBiometrics from 'react-native-biometrics';
import { getApp } from '@react-native-firebase/app';
import {
  AuthorizationStatus,
  getMessaging,
  getToken,
  requestPermission,
} from '@react-native-firebase/messaging';
import { updateFCMTokens } from 'src/store/sagaActions/notifications';
import DowngradeToPleb from 'src/assets/images/downgradetopleb.svg';
import DowngradeToPlebDark from 'src/assets/images/downgradetoplebDark.svg';
import TestnetIndicator from 'src/components/TestnetIndicator';
import { isTestnet } from 'src/constants/Bitcoin';
import { getSecurityTip } from 'src/constants/defaultData';
import RestClient, { TorStatus } from 'src/services/rest/RestClient';
import { setSubscription } from 'src/store/sagaActions/settings';
import { AppSubscriptionLevel, SubscriptionTier } from 'src/models/enums/SubscriptionTier';
import SubScription from 'src/models/interfaces/Subscription';
import dbManager from 'src/storage/realm/dbManager';
import { RealmSchema } from 'src/storage/realm/enum';
import { KeeperApp } from 'src/models/interfaces/KeeperApp';
import { credsAuth } from 'src/store/sagaActions/login';
import {
  clearHasCreds,
  credsAuthenticated,
  setOfflineStatus,
  setRecepitVerificationError,
} from 'src/store/reducers/login';
import KeyPadView from 'src/components/AppNumPad/KeyPadView';
import {
  increasePinFailAttempts,
  setAppCreated,
  setAutoUpdateEnabledBeforeDowngrade,
  setPlebDueToOffline,
} from 'src/store/reducers/storage';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import BounceLoader from 'src/components/BounceLoader';
import { formatCoolDownTime, PasswordTimeout } from 'src/utils/PasswordTimeout';
import Buttons from 'src/components/Buttons';
import PinDotView from 'src/components/AppPinInput/PinDotView';
import {
  setAutomaticCloudBackup,
  setBackupType,
  isAutomaticCloudBackupEnabled,
} from 'src/store/reducers/bhr';
import Relay from 'src/services/backend/Relay';
import { setAccountManagerDetails } from 'src/store/reducers/concierge';
import Fonts from 'src/constants/Fonts';
import ThemedColor from 'src/components/ThemedColor/ThemedColor';
import ThemedSvg from 'src/components/ThemedSvg.tsx/ThemedSvg';
import { setInitialNodesSaved } from 'src/store/reducers/network';
import { saveBackupMethodByAppId } from 'src/store/sagaActions/account';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import {
  beginBiometricChallenge,
  cancelBiometricChallenge,
  type BiometricChallenge,
} from 'src/storage/secure-store';

const RNBiometrics = new ReactNativeBiometrics();

function LoginScreen({ navigation, route }) {
  const { colorMode } = useColorMode();
  const { relogin, title, screen, internalCheck } = route.params;
  const dispatch = useAppDispatch();
  const [passcode, setPasscode] = useState('');
  const [loginError, setLoginError] = useState(false);
  const [loginModal, setLoginModal] = useState(false);
  const [errMessage, setErrMessage] = useState('');
  const existingFCMToken = useAppSelector((state) => state.notifications.fcmToken);
  const { loginMethod } = useAppSelector((state) => state.settings);
  const pendingSetupResume = useAppSelector((state) => state.login.pendingSetupResume);
  const torEnbled = false;
  const { appId, failedAttempts, lastLoginFailedAt } = useAppSelector((state) => state.storage);
  const [loggingIn, setLogging] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [isBiometric, setIsBiometric] = useState(false);
  const [incorrectPassword, setIncorrectPassword] = useState(false);
  const [loginData] = useState(getSecurityTip());
  const [torStatus, settorStatus] = useState<TorStatus>(RestClient.getTorStatus());
  const cooldownUntil =
    failedAttempts > 0 ? lastLoginFailedAt + PasswordTimeout(failedAttempts) * 1000 : 0;
  // const isOnPleb = useAppSelector((state) => state.settings.subscription) === SubscriptionTier.L1;
  // const isKeeperPrivate =
  //   useAppSelector((state) => state.settings.subscription) === SubscriptionTier.L4;
  const isOnPleb = false;
  const isKeeperPrivate = false;
  const automaticCloudBackup = useAppSelector((state) =>
    isAutomaticCloudBackupEnabled(state.bhr, appId)
  );

  const login_button_backGround = ThemedColor({ name: 'login_button_backGround' });
  const slider_background = ThemedColor({ name: 'slider_background' });
  const login_text_color = ThemedColor({ name: 'login_text_color' });
  const login_button_text_color = ThemedColor({ name: 'login_button_text_color' });

  const [canLogin, setCanLogin] = useState(false);
  const {
    isAuthenticated,
    authenticationFailed,
    credsAuthenticatedError,
    recepitVerificationError,
  } = useAppSelector((state) => state.login);

  const { translations } = useContext(LocalizationContext);
  const { login } = translations;
  const { common } = translations;
  const { allAccounts, biometricEnabledAppId } = useAppSelector((state) => state.account);
  const [forgotModal, setForgotModal] = useState(false);
  const completedLogin = useRef(false);
  const biometricAttemptScope = useRef<string | null>(null);
  const renderedAccountSession = currentBackupAccountSession();

  const onChangeTorStatus = (status: TorStatus) => {
    settorStatus(status);
  };

  async function requestUserPermission() {
    const app = getApp();
    const authStatus = await requestPermission(getMessaging(app));
    const enabled =
      authStatus === AuthorizationStatus.AUTHORIZED ||
      authStatus === AuthorizationStatus.PROVISIONAL;

    if (enabled) {
      console.log('Authorization status:', authStatus);
    }
  }

  useEffect(() => {
    RestClient.subToTorStatus(onChangeTorStatus);
    if (loggingIn && !isBiometric) {
      attemptLogin(passcode);
    }
    return () => {
      RestClient.unsubscribe(onChangeTorStatus);
    };
  }, [loggingIn, isBiometric]);

  useEffect(() => {
    const remaining = cooldownUntil - Date.now();
    if (remaining <= 0) {
      setCanLogin(true);
      return undefined;
    }
    setLoginError(true);
    setErrMessage(`Please try after ${formatCoolDownTime(PasswordTimeout(failedAttempts))}`);
    setCanLogin(false);
    let timer: ReturnType<typeof setTimeout>;
    const waitForCooldown = () => {
      const delay = cooldownUntil - Date.now();
      if (delay > 0) {
        timer = setTimeout(waitForCooldown, Math.min(delay, 2_147_483_647));
        return;
      }
      setCanLogin(true);
      setErrMessage('');
      setLoginError(false);
    };
    waitForCooldown();
    return () => clearTimeout(timer);
  }, [cooldownUntil, failedAttempts]);

  useEffect(() => {
    const biometricEnabled =
      (allAccounts.length === 0 && loginMethod === LoginMethod.BIOMETRIC) ||
      (allAccounts.length > 0 && biometricEnabledAppId !== null);
    if (!biometricEnabled || !canLogin) {
      biometricAttemptScope.current = null;
      return undefined;
    }

    const scope = JSON.stringify([
      appId,
      biometricEnabledAppId,
      loginMethod,
      allAccounts.length,
      renderedAccountSession,
    ]);
    if (isAuthenticated || loggingIn) {
      // An explicit PIN attempt owns this login; failure must keep its fallback
      // available rather than reopening the biometric prompt automatically.
      biometricAttemptScope.current = scope;
      return undefined;
    }
    if (biometricAttemptScope.current === scope) return undefined;

    const originAppId = relogin ? appId : biometricEnabledAppId ?? appId;
    const purpose = relogin ? 'relogin' : 'login';
    let active = true;
    let challenge: BiometricChallenge | undefined;
    let handedOff = false;
    const isCurrent = () => active && currentBackupAccountSession() === renderedAccountSession;
    const timer = setTimeout(async () => {
      if (!isCurrent()) return;
      biometricAttemptScope.current = scope;
      try {
        challenge = await beginBiometricChallenge(originAppId, purpose);
        if (!challenge || !isCurrent()) return;
        const { success, signature } = await RNBiometrics.createSignature({
          promptMessage: 'Authenticate',
          payload: challenge.payload,
          cancelButtonText: common.usePin,
        });
        if (!success || !isCurrent()) return;
        handedOff = true;
        setIsBiometric(true);
        setLoginModal(true);
        setLogging(true);
        setLoginError(false);
        dispatch(credsAuth(signature, LoginMethod.BIOMETRIC, relogin, originAppId, challenge));
      } catch {
        // A failed/cancelled native prompt leaves PIN login available.
        handedOff = false;
      } finally {
        if (!handedOff) cancelBiometricChallenge(challenge);
      }
    }, 200);
    return () => {
      active = false;
      if (!handedOff) cancelBiometricChallenge(challenge);
      clearTimeout(timer);
    };
  }, [
    allAccounts.length,
    appId,
    biometricEnabledAppId,
    canLogin,
    common.usePin,
    dispatch,
    isAuthenticated,
    loggingIn,
    loginMethod,
    renderedAccountSession,
    relogin,
  ]);

  useEffect(() => {
    requestUserPermission();
  }, []);

  useEffect(() => {
    if (recepitVerificationError && isOnPleb) {
      setLoginError(false);
      setLogging(false);
      dispatch(setRecepitVerificationError(false));
      dispatch(setOfflineStatus(true));
      navigation.replace('App');
    }
  }, [recepitVerificationError]);

  const onPressNumber = (text) => {
    if (text === 'x') {
      setPasscode((current) => current.slice(0, -1));
      setLoginError(false);
    } else {
      setPasscode((current) => (current.length < 4 ? current + text : current));
    }
  };

  const onDeletePressed = () => {
    setPasscode((current) => current.slice(0, -1));
  };

  useEffect(() => {
    if (attempts >= 3 && authenticationFailed) {
      setAttempts(1);
      dispatch(increasePinFailAttempts());
      setIncorrectPassword(true);
    }
  }, [attempts, authenticationFailed]);

  useEffect(() => {
    if (loggingIn && authenticationFailed) {
      setLoginModal(false);
      setIsBiometric(false);
      setPasscode('');

      setAttempts(attempts + 1);

      setLoginError(true);

      if (credsAuthenticatedError) {
        if (credsAuthenticatedError.toString().includes('Incorrect Passcode')) {
          setErrMessage(login.Incorrect);
        } else {
          setErrMessage(credsAuthenticatedError + '\n\n' + login.closeAndReopen);
        }
      }

      setLogging(false);
    }
  }, [authenticationFailed, credsAuthenticatedError, passcode]);

  useEffect(() => {
    if (isAuthenticated && internalCheck) {
      navigation.navigate({
        name: screen,
        params: { isAuthenticated: true },
        merge: true,
      });
      dispatch(credsAuthenticated(false));
    }
  }, [isAuthenticated, internalCheck]);

  useEffect(() => {
    if (isAuthenticated && !internalCheck) void loginModalAction();
  }, [isAuthenticated, internalCheck]);

  const loginModalAction = async () => {
    if (isAuthenticated && !completedLogin.current) {
      completedLogin.current = true;
      setLogging(false);
      setLoginModal(false);
      if (relogin) {
        navigation.navigate({
          name: screen,
          params: { isAuthenticated: true },
          merge: true,
        });
      } else if (pendingSetupResume === 'restore' || pendingSetupResume === 'forgot') {
        navigation.reset({
          index: 0,
          routes: [{ name: 'EnterSeedScreen', params: { isForgot: pendingSetupResume === 'forgot' } }],
        });
      } else if (pendingSetupResume === 'new') {
        navigation.reset({ index: 0, routes: [{ name: 'NewKeeperApp' }] });
      } else if (appId !== '') {
        updateFCM();
        navigation.replace('App');
      } else {
        navigation.reset({ index: 0, routes: [{ name: 'NewKeeperApp' }] });
      }
      dispatch(credsAuthenticated(false));
      if (pendingSetupResume) return;
      try {
        const res = await Relay.getAccountManagerDetails(appId);
        dispatch(setAccountManagerDetails(res || null));
      } catch {
        dispatch(setAccountManagerDetails(null));
      }
    }
  };

  const updateFCM = async () => {
    try {
      const app = getApp();
      const token = await getToken(getMessaging(app));
      if (!existingFCMToken || existingFCMToken !== token) dispatch(updateFCMTokens([token]));
    } catch (error) {
      console.log(error);
    }
  };

  const attemptLogin = (passcode: string) => {
    setLoginModal(true);

    dispatch(credsAuth(passcode, LoginMethod.PIN, relogin));
  };

  const modelAsset = useMemo(() => {
    if (torEnbled) {
      return <TorAsset />;
    }
    return loginData.assert;
  }, [torEnbled, torStatus]);

  const modelMessage = useMemo(() => {
    if (torEnbled) {
      if (torStatus === TorStatus.CONNECTED) {
        return loginData.message;
      }
      if (torStatus === TorStatus.ERROR) {
        return '';
      }
      return login.takeUptoMin;
    }
    return loginData.message;
  }, [torEnbled, torStatus]);

  const modelTitle = useMemo(() => {
    if (torEnbled) {
      if (torStatus === TorStatus.CONNECTED) {
        return loginData.title;
      }
      if (torStatus === TorStatus.ERROR) {
        return 'Error';
      }
      return login.connectingToTor;
    }
    return loginData.title;
  }, [torEnbled, torStatus]);

  const modelSubTitle = useMemo(() => {
    if (torEnbled) {
      if (torStatus === TorStatus.CONNECTED) {
        return loginData.subTitle;
      }
      if (torStatus === TorStatus.ERROR) {
        return login.failedToConnectTor;
      }
      return login.networkCallsAndTor;
    }
    return loginData.subTitle;
  }, [torEnbled, torStatus]);

  const modelButtonText = useMemo(() => {
    if (isAuthenticated) {
      if (torEnbled) {
        if (torStatus === TorStatus.CONNECTED) {
          return common.next;
        }
        if (torStatus === TorStatus.ERROR) {
          return 'Login w/o tor';
        }
        return null;
      }
      return common.next;
    }
    return null;
  }, [torEnbled, torStatus, isAuthenticated]);

  function LoginModalContent() {
    return (
      <Box style={{ width: wp(280) }}>
        <Box style={styles.modalAssetsWrapper}>{modelAsset}</Box>
        <Text color={`${colorMode}.primaryText`} style={styles.modalMessageText}>
          {modelMessage}
        </Text>
        {modelButtonText === null ? (
          <Box style={styles.modalMessageWrapper}>
            <Box style={{ width: '80%' }}>
              <Text
                color={`${colorMode}.primaryText`}
                style={[styles.modalMessageText, { paddingTop: hp(20) }]}
              >
                {login.Wait}
              </Text>
            </Box>
            <Box style={{ width: '20%' }}>
              <BounceLoader />
            </Box>
          </Box>
        ) : null}
      </Box>
    );
  }

  function resetToPleb() {
    const app: KeeperApp = dbManager.getCollection(RealmSchema.KeeperApp)[0];
    const updatedSubscription: SubScription = {
      receipt: '',
      productId: SubscriptionTier.L1,
      name: SubscriptionTier.L1,
      level: AppSubscriptionLevel.L1,
      icon: 'assets/ic_pleb.svg',
    };
    dbManager.updateObjectById(RealmSchema.KeeperApp, app.id, {
      subscription: updatedSubscription,
    });
    dispatch(setSubscription(updatedSubscription.name));
    dispatch(setOfflineStatus(true));
    // disable assisted server backup for pleb
    dispatch(setAutomaticCloudBackup({ appId: app.id, enabled: false }));
    dispatch(setPlebDueToOffline(true));
    dispatch(setAutoUpdateEnabledBeforeDowngrade({ appId: app.id, enabled: automaticCloudBackup }));
    navigation.replace('App');
  }

  function NoInternetModalContent() {
    return (
      <Box style={styles.noInternetModalContainer}>
        {colorMode === 'light' ? <DowngradeToPleb /> : <DowngradeToPlebDark />}
      </Box>
    );
  }

  const inlineError = loginError ? errMessage : '';

  return (
    <Box style={styles.content} safeAreaTop backgroundColor={slider_background}>
      <Box flex={1}>
        <StatusBar />
        <Box flex={1}>
          <Box>
            <Box style={styles.testnetIndicatorWrapper}>{isTestnet() && <TestnetIndicator />}</Box>
            <Text color={login_text_color} fontSize={25} style={styles.welcomeText}>
              {relogin ? title : login.welcomeback}
            </Text>
            <Box>
              <Box style={styles.passcodeWrapper}>
                <Text fontSize={14} color={login_text_color}>
                  {login.enter_your}
                  {login.passcode}
                </Text>
                <PinDotView
                  passCode={passcode}
                  dotColor={login_text_color}
                  borderColor={login_text_color}
                />
              </Box>
            </Box>
            <Box collapsable={false}>
              <Text
                style={inlineError ? styles.errorMessage : styles.emptyErrorMessage}
                color={`${colorMode}.error`}
                accessible={!!inlineError}
                accessibilityLabel={inlineError || undefined}
              >
                {inlineError}
              </Text>
            </Box>
          </Box>
          {!canLogin && (
            <Box style={styles.forgotCtr}>
              <Pressable style={styles.forgotTxt} onPress={() => setForgotModal(true)}>
                <Text fontSize={14} medium color={login_text_color}>
                  {login.forgotPasscode}
                </Text>
              </Pressable>
            </Box>
          )}
          <KeyPadView
            disabled={!canLogin}
            onDeletePressed={onDeletePressed}
            onPressNumber={onPressNumber}
            ClearIcon={<ThemedSvg name="delete_icon" />}
            bubbleEffect
            keyColor={login_text_color}
          />
          <Box style={styles.btnWrapper}>
            <Buttons
              primaryCallback={() => {
                if (!canLogin || Date.now() < cooldownUntil || loggingIn || passcode.length !== 4)
                  return;
                setLoginError(false);
                setLogging(true);
              }}
              primaryText={common.proceed}
              primaryDisable={
                !canLogin || Date.now() < cooldownUntil || loggingIn || passcode.length !== 4
              }
              primaryBackgroundColor={login_button_backGround}
              primaryTextColor={login_button_text_color}
              fullWidth
            />
          </Box>
        </Box>
      </Box>
      <KeeperModal
        visible={loginModal && !internalCheck}
        close={() => {}}
        title={modelTitle}
        subTitle={modelSubTitle}
        modalBackground={`${colorMode}.modalWhiteBackground`}
        textColor={`${colorMode}.textGreen`}
        subTitleColor={`${colorMode}.modalSubtitleBlack`}
        buttonBackground={`${colorMode}.pantoneGreen`}
        showCloseIcon={false}
        buttonText={modelButtonText}
        buttonCallback={loginModalAction}
        buttonTextColor={`${colorMode}.buttonText`}
        Content={LoginModalContent}
        subTitleWidth={wp(280)}
      />

      <KeeperModal
        dismissible={false}
        close={() => {}}
        visible={!isOnPleb && recepitVerificationError}
        title={common.somethingWrong}
        subTitle={login.checkConnection}
        Content={NoInternetModalContent}
        modalBackground={`${colorMode}.modalWhiteBackground`}
        textColor={`${colorMode}.textGreen`}
        subTitleColor={`${colorMode}.modalSubtitleBlack`}
        subTitleWidth={wp(230)}
        showCloseIcon={false}
        buttonText={common.retry}
        buttonCallback={() => {
          setLoginError(false);
          setLogging(true);
          dispatch(setRecepitVerificationError(false));
          dispatch(credsAuth(passcode, LoginMethod.PIN, relogin));
        }}
        secondaryButtonText={login.continueOffline}
        secondaryCallback={() => {
          setLoginError(false);
          setLogging(false);
          dispatch(setRecepitVerificationError(false));
          // resetToPleb();
        }}
      />
      <KeeperModal
        visible={incorrectPassword}
        close={() => {}}
        title={login.incorrectPassword}
        subTitle={login.youEnteredIncorrectPasscode}
        modalBackground={`${colorMode}.modalWhiteBackground`}
        subTitleColor={`${colorMode}.secondaryText`}
        textColor={`${colorMode}.modalGreenTitle`}
        showCloseIcon={false}
        buttonText={common.retry}
        buttonCallback={() => setIncorrectPassword(false)}
        subTitleWidth={wp(250)}
      />
      <KeeperModal
        visible={forgotModal}
        close={() => setForgotModal(false)}
        title={login.resetPasscodeTitle}
        subTitle={login.resetPasscodeDec1}
        modalBackground={`${colorMode}.modalWhiteBackground`}
        subTitleColor={`${colorMode}.secondaryText`}
        textColor={`${colorMode}.modalGreenTitle`}
        buttonText={common.continue}
        buttonCallback={() => {
          dispatch(clearHasCreds());
          dispatch(setAppCreated(false));
          dispatch(setInitialNodesSaved(false));
          dispatch(saveBackupMethodByAppId());
          dispatch(setBackupType(null));
          navigation.replace('LoginStack', {
            screen: 'CreatePin',
            params: {
              isForgot: true,
            },
          });
        }}
        subTitleWidth={wp(250)}
        Content={() => {
          return (
            <Box>
              <Text color={`${colorMode}.primaryText`} style={styles.modalMessageText}>
                {login.resetPasscodeDec2}
              </Text>
            </Box>
          );
        }}
      />
    </Box>
  );
}

const styles = StyleSheet.create({
  textBoxStyles: {
    height: widthPercentageToDP('13%'),
    width: widthPercentageToDP('13%'),
    borderRadius: 7,
    marginLeft: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F9F4F0',
  },
  textBoxActive: {
    height: widthPercentageToDP('13%'),
    width: widthPercentageToDP('13%'),
    borderRadius: 7,
    marginLeft: 20,
    elevation: 10,
    shadowOpacity: 1,
    shadowOffset: {
      width: 0,
      height: 3,
    },
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F9F4F0',
  },
  textStyles: {
    color: '#000000',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  textFocused: {
    color: '#000000',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
  },
  content: {
    flex: 1,
    padding: 10,
  },
  emptyErrorMessage: { height: 0 },
  errorMessage: {
    fontStyle: 'italic',
    fontSize: 12,
    textAlign: 'center',
    marginTop: 18,
  },
  forgotPassWrapper: {
    flex: 0.8,
    margin: 20,
    width: '65%',
    marginTop: 30,
  },
  btnWrapper: {
    marginTop: 25,
    marginBottom: 30,
    alignSelf: 'center',
    width: '90%',
  },
  createBtn: {
    paddingVertical: hp(15),
    borderRadius: 10,
    paddingHorizontal: 20,
  },
  cancelBtn: {
    marginRight: wp(20),
    borderRadius: 10,
  },
  btnText: {
    fontSize: 12,
    letterSpacing: 0.84,
  },
  modalAssetsWrapper: {
    width: windowWidth * 0.8,
    alignItems: 'center',
    paddingVertical: hp(20),
  },
  modalMessageText: {
    fontSize: 14,
    letterSpacing: 0.13,
  },
  modalMessageWrapper: {
    flexDirection: 'row',
    width: '100%',
    alignItems: 'center',
  },
  noInternetModalContainer: {
    width: wp(200),
    alignItems: 'center',
    marginTop: hp(20),
    marginBottom: hp(60),
  },
  testnetIndicatorWrapper: {
    flexDirection: 'row',
    justifyContent: 'center',
  },
  welcomeText: {
    marginTop: hp(47),
    textAlign: 'center',
    fontFamily: Fonts.LoraMedium,
  },
  passcodeWrapper: {
    alignItems: 'center',
    marginTop: hp(45),
    gap: hp(15),
  },
  forgotCtr: {
    flex: 1,
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    paddingBottom: hp(10),
  },
  forgotTxt: {
    padding: wp(15),
  },
});

export default LoginScreen;
