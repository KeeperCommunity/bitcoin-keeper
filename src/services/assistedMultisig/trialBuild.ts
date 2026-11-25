import { NativeModules } from 'react-native';
import Config from 'react-native-config';
import DeviceInfo from 'react-native-device-info';
import { NetworkType } from 'src/services/wallets/enums';
import { trialBundleId } from './trialEligibility';

export function assistedBuildKind(): 'ordinary' | 'isolated' | 'invalid' {
  const matchesPackage = DeviceInfo.getBundleId() === trialBundleId;
  const hasBridge = !!NativeModules.KeeperAssistedTestnetMobileKey;
  const hasEnvironment = Config.ENVIRONMENT === 'ASSISTED_TESTNET';
  const hasFlag = Config.KEEPER_ASSISTED_TESTNET === 'true';
  if (!matchesPackage && !hasBridge && !hasEnvironment && !hasFlag) return 'ordinary';
  if (
    matchesPackage &&
    hasBridge &&
    hasEnvironment &&
    hasFlag &&
    Config.RELAY === 'http://127.0.0.1:1/'
  ) {
    return 'isolated';
  }
  return 'invalid';
}

export function initialOnboardingNetwork(
  current: NetworkType | undefined,
  ordinaryDevMode: boolean
) {
  switch (assistedBuildKind()) {
    case 'isolated':
      return !current || current === NetworkType.TESTNET ? NetworkType.TESTNET : null;
    case 'ordinary':
      return current || (ordinaryDevMode ? NetworkType.TESTNET : NetworkType.MAINNET);
    default:
      return null;
  }
}
