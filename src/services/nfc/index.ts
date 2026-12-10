import { HCESession, NFCTagType4NDEFContentType, NFCTagType4 } from 'react-native-hce';
import NfcManager, { Ndef, NfcTech } from 'react-native-nfc-manager';
import { Platform } from 'react-native';
import { captureError } from '../sentry';

const TNF_MAP = {
  EMPTY: 0x0,
  WELL_KNOWN: 0x01,
  MIME_MEDIA: 0x02,
  ABSOLUTE_URI: 0x03,
  EXTERNAL_TYPE: 0x04,
  UNKNOWN: 0x05,
  UNCHANGED: 0x06,
  RESERVED: 0x07,
};

const RTD_MAP = {
  TEXT: 'T', // [0x54]
  URI: 'U', // [0x55]
  SMART_POSTER: 'Sp', // [0x53, 0x70]
  ALTERNATIVE_CARRIER: 'ac', // [0x61, 0x63]
  HANDOVER_CARRIER: 'Hc', // [0x48, 0x63]
  HANDOVER_REQUEST: 'Hr', // [0x48, 0x72]
  HANDOVER_SELECT: 'Hs', // [0x48, 0x73]
};
function tnfValueToName(value) {
  for (const name in TNF_MAP) {
    if (value === TNF_MAP[name]) {
      return name;
    }
  }
  return null;
}

function rtdValueToName(value) {
  value = value.reduce((acc, byte) => acc + String.fromCharCode(byte), '');
  for (const name in RTD_MAP) {
    if (value === RTD_MAP[name]) {
      return name;
    }
  }
  return value;
}

export default class NFC {
  private static operationId = 0;
  private static nativeCleanup: Promise<void> = Promise.resolve();
  private static pendingNativeCleanup: Promise<void> | null = null;
  private static activeOperation: {
    id: number;
    cancelled: boolean;
    ready: Promise<void>;
    cancelSignal: Promise<void>;
    cancel: () => void;
  } | null = null;

  private static cancellationError = () => {
    const error = new Error('NFC operation cancelled');
    error.name = 'NfcOperationCancelled';
    return error;
  };

  private static queueNativeCleanup = () => {
    if (NFC.pendingNativeCleanup) return NFC.pendingNativeCleanup;
    const cleanup = NFC.nativeCleanup.catch(() => {}).then(() => NfcManager.cancelTechnologyRequest());
    NFC.nativeCleanup = cleanup.catch(() => {});
    NFC.pendingNativeCleanup = cleanup.finally(() => {
      if (NFC.pendingNativeCleanup === cleanupPromise) NFC.pendingNativeCleanup = null;
    });
    const cleanupPromise = NFC.pendingNativeCleanup;
    return cleanupPromise;
  };

  private static cancelOperation = (operation: NonNullable<typeof NFC.activeOperation>) => {
    if (!operation.cancelled) {
      operation.cancelled = true;
      operation.cancel();
    }
    return NFC.queueNativeCleanup();
  };

  private static beginOperation = () => {
    const previous = NFC.activeOperation;
    let cancel!: () => void;
    const cancelSignal = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    const operation = {
      id: ++NFC.operationId,
      cancelled: false,
      ready: previous ? NFC.cancelOperation(previous) : NFC.nativeCleanup,
      cancelSignal,
      cancel,
    };
    // Ownership is claimed synchronously, before either starter can cross an
    // await and overwrite the other operation.
    NFC.activeOperation = operation;
    return operation;
  };

  private static owns = (operation: NonNullable<typeof NFC.activeOperation>) =>
    NFC.activeOperation === operation;

  private static assertOwner = (operation: NonNullable<typeof NFC.activeOperation>) => {
    if (operation.cancelled || !NFC.owns(operation)) throw NFC.cancellationError();
  };

  private static observe = async <T>(
    operation: NonNullable<typeof NFC.activeOperation>,
    work: () => Promise<T>,
  ) => {
    NFC.assertOwner(operation);
    const cancelled = Symbol('cancelled');
    const result = await Promise.race([work(), operation.cancelSignal.then(() => cancelled)]);
    if (result === cancelled) throw NFC.cancellationError();
    NFC.assertOwner(operation);
    return result as T;
  };

  private static prepare = async (operation: NonNullable<typeof NFC.activeOperation>) => {
    await operation.ready;
    NFC.assertOwner(operation);
  };

  private static finish = (operation: NonNullable<typeof NFC.activeOperation>) => {
    if (NFC.owns(operation)) NFC.activeOperation = null;
  };

  private static cleanupOwned = async (
    operation: NonNullable<typeof NFC.activeOperation>,
    message?: string,
  ) => {
    if (!NFC.owns(operation)) return;
    if (message && Platform.OS === 'ios') {
      await NfcManager.invalidateSessionWithErrorIOS(message);
      if (!NFC.owns(operation)) return;
    }
    await NFC.queueNativeCleanup();
  };

  public static read = async (techRequest: NfcTech | NfcTech[]) => {
    const operation = NFC.beginOperation();
    await NFC.prepare(operation);
    try {
      const supported = await NFC.observe(operation, () => NfcManager.isSupported());
      if (!supported) return;
      await NFC.observe(operation, () => NfcManager.start());
      await NFC.observe(operation, () => NfcManager.requestTechnology(techRequest));
      let tag = await NFC.observe(operation, () => NfcManager.getTag());
      while (!tag.ndefMessage) {
        if (Platform.OS === 'ios') {
          await NFC.observe(
            operation,
            () => NfcManager.setAlertMessageIOS('Reading... Keep your device NFC chip aligned'),
          );
          await NFC.observe(operation, () => NfcManager.restartTechnologyRequestIOS());
        }
        tag = await NFC.observe(operation, () => NfcManager.getTag());
      }

      if (Platform.OS === 'ios') {
        await NFC.observe(operation, () => NfcManager.setAlertMessageIOS('Success'));
      }
      await NFC.observe(operation, () => NFC.queueNativeCleanup());

      return tag.ndefMessage.map((record) => {
        const tnfName = tnfValueToName(record.tnf);
        const rtdName = rtdValueToName(record.type);
        let data;
        if (rtdName === 'URI') {
          data = Ndef.uri.decodePayload(record.payload as any);
        } else if (rtdName === 'TEXT') {
          data = Ndef.text.decodePayload(record.payload as any);
        } else if (tnfName === 'EXTERNAL_TYPE') {
          data = Buffer.from(record.payload).toString('base64');
        } else {
          data = JSON.parse(Buffer.from(record.payload).toString());
        }
        return { data, rtdName, tnfName };
      });
    } catch (error) {
      if (error instanceof Error && error.name === 'NfcOperationCancelled') throw error;
      if (error.toString() !== 'Error') {
        captureError(error);
        if (NFC.owns(operation)) {
          await NFC.cleanupOwned(operation, 'Something went wrong!');
        }
      }
      throw error;
    } finally {
      NFC.finish(operation);
    }
  };

  public static send = async (techRequest: NfcTech | NfcTech[], bytes: number[]) => {
    const operation = NFC.beginOperation();
    await NFC.prepare(operation);
    try {
      const supported = await NFC.observe(operation, () => NfcManager.isSupported());
      if (!supported) return;
      await NFC.observe(operation, () => NfcManager.start());
      await NFC.observe(operation, () => NfcManager.requestTechnology(techRequest));

      if (Platform.OS === 'ios') {
        await NFC.observe(operation, () => NfcManager.setAlertMessageIOS('Hold your device steady...'));
      }

      while (true) {
        try {
          const data = await NFC.observe(operation, () => NfcManager.ndefHandler.writeNdefMessage(bytes));
          if (Platform.OS === 'ios') {
            await NFC.observe(operation, () => NfcManager.setAlertMessageIOS('Success'));
          }
          await NFC.observe(operation, () => NFC.queueNativeCleanup());
          return { data };
        } catch (writeError) {
          if (writeError instanceof Error && writeError.name === 'NfcOperationCancelled') throw writeError;
          if (writeError.toString() === 'Error') {
            if (Platform.OS === 'ios') {
              await NFC.observe(
                operation,
                () => NfcManager.setAlertMessageIOS('Please align the NFC reader...'),
              );
            }
            await NFC.observe(operation, () => new Promise((resolve) => setTimeout(resolve, 500)));
            continue;
          }
          throw writeError;
        }
      }
    } catch (error) {
      if (!(error instanceof Error && error.name === 'NfcOperationCancelled')) {
        console.log('NFC write error:', error);
        if (NFC.owns(operation)) {
          await NFC.cleanupOwned(operation, 'Something went wrong!');
        }
      }
      throw error;
    } finally {
      NFC.finish(operation);
    }
  };

  public static encodeTextRecord = (message) => Ndef.encodeMessage([Ndef.textRecord(message)]);

  public static isNFCSupported = async () => NfcManager.isSupported();

  public static showiOSMessage = async (message: string) => NfcManager.setAlertMessageIOS(message);

  public static showiOSErrorMessage = async (message: string) =>
    NfcManager.invalidateSessionWithErrorIOS(message);

  public static cancelRequest = async () => {
    const operation = NFC.activeOperation;
    if (operation) {
      // Release logical ownership immediately; native closure remains held by
      // the shared barrier and every later starter awaits it.
      NFC.activeOperation = null;
      await NFC.cancelOperation(operation);
      return;
    }
    await NFC.queueNativeCleanup();
  };

  public static startTagSession = async ({
    session,
    content,
    writable = false,
  }: {
    session: HCESession;
    content: string;
    writable?: boolean;
  }) => {
    const tag = new NFCTagType4({
      type: NFCTagType4NDEFContentType.Text,
      content,
      writable,
    });
    await session.setApplication(tag);
    await session.setEnabled(true);
  };

  public static stopTagSession = async (session) => {
    try {
      await session.setEnabled(false);
    } catch (e) {}
  };
}
