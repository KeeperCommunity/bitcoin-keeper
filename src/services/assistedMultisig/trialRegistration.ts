import { Platform } from 'react-native';
import BlobUtil from 'react-native-blob-util';
import DeviceInfo from 'react-native-device-info';
import { NetworkType } from 'src/services/wallets/enums';
import { assistedBuildKind } from './trialBuild';

type Register = (
  publicId: string,
  appID: string,
  fcmToken: string
) => Promise<{ created: boolean }>;
const fixtureUrl = 'http://127.0.0.1:8765/createNewApp';

export function selectKeeperRegistration(network: NetworkType, ordinary: Register): Register {
  const kind = assistedBuildKind();
  if (kind === 'ordinary') return ordinary;
  if (kind !== 'isolated' || network !== NetworkType.TESTNET) {
    throw new Error('Disposable account registration requires the isolated Testnet build');
  }
  return async (publicId, appID, fcmToken) => {
    if (assistedBuildKind() !== 'isolated') throw new Error('Disposable account scope changed');
    try {
      const response = await BlobUtil.config({ followRedirect: false, timeout: 15000 }).fetch(
        'POST',
        fixtureUrl,
        {
          'Content-Type': 'application/json',
          appVersion: DeviceInfo.getVersion(),
          os: Platform.OS,
        },
        JSON.stringify({ publicId, appID, fcmToken })
      );
      const info = response.info();
      if (
        info.status < 200 ||
        info.status >= 300 ||
        info.redirects?.some((location) => location !== fixtureUrl)
      ) {
        throw new Error();
      }
      const raw = await response.text();
      if (typeof raw !== 'string' || raw.length > 4096 || assistedBuildKind() !== 'isolated')
        throw new Error();
      const result = JSON.parse(raw);
      if (typeof result?.created !== 'boolean') throw new Error();
      return { created: result.created };
    } catch {
      // The account creation worker logs errors. Keep native response data and device tokens out.
      throw new Error('Disposable account registration did not complete');
    }
  };
}
