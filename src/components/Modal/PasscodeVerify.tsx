import React, { useContext, useState, useEffect, useRef } from 'react';
import { Box, useColorMode } from '@gluestack-ui/themed-native-base';
import { useAppDispatch, useAppSelector } from 'src/store/hooks';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import { increasePinFailAttempts } from 'src/store/reducers/storage';
import {
  beginBiometricChallenge,
  cancelBiometricChallenge,
  checkSelectedPin,
  verifySelectedBiometric,
  type BiometricChallenge,
} from 'src/storage/secure-store';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import LoginMethod from 'src/models/enums/LoginMethod';
import DeleteDarkIcon from 'src/assets/images/delete.svg';
import DeleteIcon from 'src/assets/images/deleteLight.svg';
import Buttons from 'src/components/Buttons';
import ReactNativeBiometrics from 'react-native-biometrics';
import { StyleSheet } from 'react-native';
import KeyPadView from '../AppNumPad/KeyPadView';
import PinInputsView from '../AppPinInput/PinInputsView';
import Text from '../KeeperText';

const RNBiometrics = new ReactNativeBiometrics();
let processing = false;

interface Props {
  useBiometrics: boolean;
  close?: Function;
  onSuccess?: Function;
  primaryText?: string;
  forcedMode?: boolean;
  onForceSuccess?: Function;
}

function PasscodeVerifyModal({
  useBiometrics = false,
  close,
  onSuccess,
  primaryText,
  forcedMode = false,
  onForceSuccess,
}: Props) {
  const { colorMode } = useColorMode();
  const { translations } = useContext(LocalizationContext);
  const { common, login, error: bioError } = translations;
  const dispatch = useAppDispatch();
  const [passcode, setPasscode] = useState('');
  const [loginError, setLoginError] = useState(false);
  const [btnDisable, setBtnDisable] = useState(false);
  const attempts = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { loginMethod } = useAppSelector((state) => state.settings);
  const appId = useAppSelector((state) => state.storage.appId);
  const origin = useRef({ appId, session: currentBackupAccountSession() }).current;
  const active = useRef(false);
  const requested = useRef(false);
  const complete = useRef(false);
  const biometricChallenge = useRef<BiometricChallenge | undefined>(undefined);
  const isCurrent = () =>
    active.current && origin.appId === appId && origin.session === currentBackupAccountSession();
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      cancelBiometricChallenge(biometricChallenge.current);
      clearTimeout(retryTimer.current);
    };
  }, []);

  useEffect(() => {
    if (useBiometrics) {
      if (processing) return;
      processing = true;
      biometricAuth();
    }
  }, [useBiometrics]);

  const biometricAuth = async () => {
    try {
      if (isCurrent() && loginMethod === LoginMethod.BIOMETRIC) {
        const challenge = await beginBiometricChallenge(appId, 'relogin');
        biometricChallenge.current = challenge;
        if (!challenge || !isCurrent() || requested.current || complete.current) return;
        const { success, signature } = await RNBiometrics.createSignature({
          promptMessage: common.Authenticate,
          payload: challenge.payload,
          cancelButtonText: common.usePin,
        });
        if (!success || !isCurrent() || requested.current || complete.current) return;
        requested.current = true;
        try {
          if (await verifySelectedBiometric(signature, appId, challenge, 'relogin'))
            finish(() => onSuccess?.(passcode));
        } finally {
          requested.current = false;
        }
      }
    } catch (error) {
      console.log(bioError.biometricAuth, error);
    } finally {
      cancelBiometricChallenge(biometricChallenge.current);
      biometricChallenge.current = undefined;
      processing = false;
    }
  };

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

  const finish = (callback: () => void) => {
    if (!isCurrent() || complete.current) return;
    complete.current = true;
    callback();
    close?.();
  };

  const attemptLogin = async (enteredPin: string) => {
    if (
      !isCurrent() ||
      requested.current ||
      complete.current ||
      btnDisable ||
      enteredPin.length !== 4
    )
      return;
    requested.current = true;
    setBtnDisable(true);
    setLoginError(false);
    try {
      const result = await checkSelectedPin(enteredPin, appId);
      if (!isCurrent()) return;
      if (result === 'verified') {
        finish(() => onSuccess?.(enteredPin));
      } else if (result === 'incorrect' && forcedMode) {
        finish(() => onForceSuccess?.());
      } else {
        setLoginError(true);
        setPasscode('');
        if (result === 'incorrect') {
          attempts.current += 1;
          if (attempts.current >= 3) {
            attempts.current = 1;
            dispatch(increasePinFailAttempts());
          }
        }
      }
    } finally {
      requested.current = false;
      if (isCurrent() && !complete.current)
        retryTimer.current = setTimeout(() => setBtnDisable(false), 2000);
    }
  };

  return (
    <Box testID="modal_passcode_verify" borderRadius={10}>
      <Box style={{ width: '100%' }}>
        {/* pin input view */}
        <PinInputsView
          passCode={passcode}
          passcodeFlag={loginError}
          backgroundColor={colorMode === 'light'}
        />
        {loginError && (
          <Text color={`${colorMode}.indicator`} style={styles.errorText}>
            {login.Incorrect}
          </Text>
        )}
        {/*  */}
        <Buttons
          primaryCallback={() => attemptLogin(passcode)}
          primaryText={primaryText ? primaryText : common.proceed}
          activeOpacity={0.5}
          primaryDisable={btnDisable || passcode.length !== 4}
          fullWidth
        />
      </Box>
      {/* keyboardview start */}
      <Box style={{ width: '100%' }}>
        <KeyPadView
          onDeletePressed={onDeletePressed}
          onPressNumber={onPressNumber}
          keyColor={colorMode === 'light' ? '#041513' : '#FFF'}
          ClearIcon={colorMode === 'dark' ? <DeleteIcon /> : <DeleteDarkIcon />}
        />
      </Box>
    </Box>
  );
}
const styles = StyleSheet.create({
  errorText: {
    textAlign: 'right',
    fontStyle: 'italic',
    marginRight: 10,
  },
});
export default PasscodeVerifyModal;
