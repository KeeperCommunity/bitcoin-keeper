import { Box, HStack, useColorMode, VStack } from '@gluestack-ui/themed-native-base';
import { ActivityIndicator, AppState, StyleSheet } from 'react-native';
import {
  Camera,
  type CameraDevice,
  useCameraDevices,
  useCameraPermission,
  useCodeScanner,
} from 'react-native-vision-camera';
import { useFocusEffect } from '@react-navigation/native';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { URRegistryDecoder } from 'src/services/qr/bc-ur-registry';
import { decodeURBytes } from 'src/services/qr';
import { hp, windowWidth, wp } from 'src/constants/responsive';
import UploadImage from './UploadImage';
import { type ImagePickerResponse, launchImageLibrary } from 'react-native-image-picker';
import RNQRGenerator from 'rn-qr-generator';
import useToastMessage from 'src/hooks/useToastMessage';
import Text from './KeeperText';
import ToastErrorIcon from 'src/assets/images/toast_error.svg';
import { joinQRs } from 'src/services/qr/bbqr/join';
import { extractBBQRIndex, isHexadecimal } from 'src/utils/utilities';
import { Psbt } from 'bitcoinjs-lib';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import CameraUnauthorized from './CameraUnauthorized';

type ScanProps = { onScanCompleted: (data: any) => void };

function QRScanner({ onScanCompleted, hideCamera = false }: ScanProps & { hideCamera?: boolean }) {
  const nextSession = useRef(0);
  const [session, setSession] = useState<number | null>(null);
  const { hasPermission, requestPermission } = useCameraPermission();
  const devices = useCameraDevices();
  const device = devices.find((camera) => camera.position === 'back');

  useFocusEffect(
    useCallback(() => {
      nextSession.current += 1;
      setSession(nextSession.current);
      return () => setSession(null);
    }, [])
  );

  useEffect(() => {
    if (!hasPermission) requestPermission().catch(() => false);
  }, []);

  return session !== null && !hideCamera ? (
    <ScannerSession
      key={session}
      onScanCompleted={onScanCompleted}
      device={hasPermission ? device : undefined}
    />
  ) : (
    <Box style={styles.cameraView} />
  );
}

type SessionProps = ScanProps & { device?: CameraDevice };

// A native gallery picker can temporarily background the app. Keep its reply with
// this route, but only decode it in an active scan attempt on return.
function ScannerSession(props: SessionProps) {
  const [foregroundAttempt, setForegroundAttempt] = useState<number | null>(
    AppState.currentState === 'active' ? 0 : null
  );
  const attemptNumber = useRef(0);
  const [reply, setReply] = useState<ImagePickerResponse | null>(null);
  const [picking, setPicking] = useState(false);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    mounted.current = true;
    const update = (state: typeof AppState.currentState) => {
      if (state === 'active') {
        const id = ++attemptNumber.current;
        setForegroundAttempt((previous) => previous ?? id);
      } else {
        setForegroundAttempt(null);
      }
    };
    const subscription = AppState.addEventListener('change', update);
    update(AppState.currentState);
    return () => {
      mounted.current = false;
      subscription.remove();
    };
  }, []);

  async function chooseImage() {
    setPicking(true);
    let result: ImagePickerResponse;
    try {
      result = await launchImageLibrary({
        quality: 1,
        maxWidth: 500,
        maxHeight: 500,
        mediaType: 'photo',
      });
    } catch {
      result = { errorCode: 'others' };
    }
    if (mounted.current) {
      setReply(result);
      setPicking(false);
    }
  }

  const consumeReply = useCallback(() => setReply(null), []);
  return foregroundAttempt !== null ? (
    <ScanAttempt
      key={foregroundAttempt}
      {...props}
      picking={picking}
      reply={reply}
      consumeReply={consumeReply}
      chooseImage={chooseImage}
    />
  ) : (
    <Box style={styles.cameraView} />
  );
}

function ScanAttempt({
  device,
  onScanCompleted,
  picking,
  reply,
  consumeReply,
  chooseImage,
}: SessionProps & {
  picking: boolean;
  reply: ImagePickerResponse | null;
  consumeReply: () => void;
  chooseImage: () => void;
}) {
  const { colorMode } = useColorMode();
  const {
    translations: { error: errorText },
  } = useContext(LocalizationContext);
  const { showToast } = useToastMessage();
  const [qrPercent, setQrPercent] = useState(0);
  const decoder = useRef<URRegistryDecoder | null>(null);
  const parts = useRef<string[]>([]);
  const completed = useRef(false);
  const busy = useRef(false);
  const [readingImage, setReadingImage] = useState(false);
  const retryAt = useRef(0);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function canScan() {
    return mounted.current && AppState.currentState === 'active' && !completed.current;
  }

  function resetParts() {
    decoder.current = null;
    parts.current = [];
    setQrPercent(0);
  }

  function scan(value: string) {
    if (!canScan() || !value) return;
    let result;
    try {
      if (value.startsWith('B$')) {
        const { total, index } = extractBBQRIndex(value);
        if (!parts.current.length) parts.current = Array(total).fill('');
        parts.current[index] = value;
        const count = parts.current.filter(Boolean).length;
        setQrPercent(Math.round((count / total) * 100));
        if (count !== total) return;
        const { raw } = joinQRs(parts.current);
        try {
          result = JSON.parse(new TextDecoder('utf-8').decode(raw));
        } catch {
          result = Buffer.from(raw).toString('base64');
        }
      } else if (value.startsWith('UR') || value.startsWith('ur')) {
        if (!decoder.current) decoder.current = new URRegistryDecoder();
        const { data, percentage } = decodeURBytes(decoder.current, value);
        setQrPercent(percentage);
        if (!data) return;
        result = data;
      } else {
        result = value;
        if (isHexadecimal(value)) {
          const base64 = Buffer.from(value, 'hex').toString('base64');
          try {
            if (Psbt.fromBase64(base64)) result = base64;
          } catch {
            // A regular hexadecimal QR remains text.
          }
        }
      }
    } catch {
      resetParts();
      retryAt.current = Date.now() + 1000;
      showToast(errorText.invalidQRscanned, <ToastErrorIcon />);
      return;
    }

    completed.current = true;
    setQrPercent(100);
    onScanCompleted(result);
  }

  useEffect(() => {
    if (!reply) return;
    consumeReply();
    const release = () => {
      busy.current = false;
      setReadingImage(false);
    };
    const read = async () => {
      if (!canScan()) return;
      if (reply.didCancel) {
        resetParts();
        return;
      }
      if (reply.errorCode) {
        if (reply.errorCode === 'permission') showToast(errorText.PermissionNotSatisfied);
        else if (reply.errorCode === 'camera_unavailable') showToast(errorText.cameraNotAvailable);
        else showToast(errorText.invalidOrNoRelatedQR);
        resetParts();
        return;
      }
      const uri = reply.assets?.[0]?.uri;
      let value: string | undefined;
      if (uri) {
        try {
          const result = await RNQRGenerator.detect({ uri });
          value = result.values?.[0];
        } catch {
          // Missing and unreadable images use the same localized retry feedback.
        }
      }
      if (!canScan()) return;
      if (value) scan(value);
      else {
        resetParts();
        showToast(errorText.invalidOrNoRelatedQR);
      }
    };
    busy.current = true;
    setReadingImage(true);
    read().finally(() => {
      if (mounted.current) release();
    });
  }, [reply]);

  const codeScanner = useCodeScanner({
    codeTypes: ['qr', 'ean-13'],
    onCodeScanned: (codes) => {
      const value = codes[0]?.value;
      if (value && !busy.current && !picking && !reply && Date.now() >= retryAt.current)
        scan(value);
    },
  });

  function handleChooseImage() {
    if (!busy.current && !picking && !reply && canScan()) {
      busy.current = true;
      chooseImage();
    }
  }

  return (
    <Box>
      <VStack style={styles.centerColumn}>
        <Box style={styles.qrcontainer}>
          {device ? (
            <Camera
              style={styles.cameraView}
              device={device}
              isActive={!completed.current && !picking && !readingImage && !reply}
              audio={false}
              codeScanner={codeScanner}
            />
          ) : (
            <CameraUnauthorized />
          )}
        </Box>
        <Box style={[styles.uploadButton, { top: windowWidth * 0.7 - 25 }]}>
          <UploadImage backgroundColor={`${colorMode}.DarkSlateGray`} onPress={handleChooseImage} />
        </Box>
      </VStack>

      <HStack justifyContent="center" my={2}>
        {qrPercent !== 0 && qrPercent !== 100 && (
          <Box flexDirection={'row'}>
            <ActivityIndicator />
            <Text style={{ marginLeft: wp(7) }}>{`Scanned ${qrPercent}%`}</Text>
          </Box>
        )}
      </HStack>
    </Box>
  );
}

export default QRScanner;

const styles = StyleSheet.create({
  qrcontainer: {
    borderRadius: 10,
    overflow: 'hidden',
    marginVertical: 15,
    alignItems: 'center',
  },
  centerColumn: {
    flexDirection: 'column',
    alignItems: 'center',
  },
  cameraView: {
    height: windowWidth * 0.7,
    width: windowWidth * 0.8,
  },
  uploadButton: {
    position: 'absolute',
    zIndex: 999,
    justifyContent: 'center',
    maxHeight: hp(35),
  },
});
