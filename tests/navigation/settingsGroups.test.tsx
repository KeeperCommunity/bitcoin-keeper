import React from 'react';
import { Alert, Pressable as MockPressable, ScrollView, Text as MockText } from 'react-native';
import { act, fireEvent, render, within } from '@testing-library/react-native';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import en from 'src/context/Localization/language/en.json';
import es from 'src/context/Localization/language/es.json';
import More from 'src/screens/Home/components/Settings/keeperSettings';
import NetworkSettings from 'src/screens/Home/components/Settings/AppSettings';

const mockNavigate = jest.fn();
const mockDispatch = jest.fn();
const mockToggleColorMode = jest.fn();
const mockBackupHistory: { id: string }[] = [];
let mockAutomaticBackup = true;
const mockOpenLink = jest.fn();

jest.mock('@react-navigation/native', () => ({
  CommonActions: { navigate: (name) => ({ name }) },
  useIsFocused: () => true,
  useNavigation: () => ({
    navigate: mockNavigate,
    dispatch: ({ name }) => mockNavigate(name),
    setParams: jest.fn(),
  }),
}));
jest.mock('@gluestack-ui/themed-native-base', () => {
  const { View, ScrollView: NativeScrollView } = require('react-native');
  return {
    Box: View,
    View,
    ScrollView: NativeScrollView,
    useColorMode: () => ({ colorMode: 'light', toggleColorMode: mockToggleColorMode }),
  };
});
jest.mock('@realm/react', () => ({
  useQuery: (schema) => (schema === 'BackupHistory' ? mockBackupHistory : [{ id: 'fixture' }]),
}));
jest.mock('src/storage/realm/utils', () => ({ getJSONFromRealmObject: (value) => value }));
jest.mock('src/hooks/useIndicatorHook', () => ({ useIndicatorHook: () => ({}) }));
jest.mock('src/hooks/usePlan', () => () => ({ isOnL2Above: true, isOnL3Above: true }));
jest.mock('src/services/backup/transport', () => ({ currentBackupAccountSession: () => 1 }));
jest.mock('src/components/Backup/ProtectedBackupActions', () => ({
  ProtectedBackupAction: ({ label, onPress }) => (
    <MockPressable onPress={onPress}>
      <MockText>{label}</MockText>
    </MockPressable>
  ),
}));
jest.mock('src/store/hooks', () => ({
  useAppDispatch: () => mockDispatch,
  useAppSelector: (select) =>
    select({
      bhr: { automaticCloudBackupByAppId: { fixture: mockAutomaticBackup } },
      storage: { appId: 'fixture' },
      settings: { bitcoinNetworkType: 'MAINNET' },
    }),
}));
jest.mock('react-redux', () => ({ useDispatch: () => mockDispatch }));
jest.mock('src/store/reducers/bhr', () => ({
  isAutomaticCloudBackupEnabled: (state, appId) => state.automaticCloudBackupByAppId[appId],
}));
jest.mock('src/store/reducers/login', () => ({
  credsAuthenticated: (authenticated) => ({ type: 'auth', authenticated }),
}));
jest.mock('src/store/reducers/settings', () => ({
  setThemeMode: (mode) => ({ type: 'theme', mode }),
  setShowTipModal: (payload) => ({ type: 'tip', payload }),
}));
jest.mock('src/store/sagaActions/bhr', () => ({
  backupAllSignersAndVaults: (appId) => ({ type: 'backup', appId }),
  deleteBackup: (appId) => ({ type: 'deleteBackup', appId }),
}));
jest.mock('src/store/sagaActions/settings', () => ({
  changeBitcoinNetwork: (network) => ({ type: 'changeNetwork', network }),
}));
jest.mock('src/utils/service-utilities/config', () => ({
  __esModule: true,
  default: { ADDRESS: { settings: 'fixture-address' } },
  KEEPER_WEBSITE_BASE_URL: 'https://test.invalid',
}));
jest.mock(
  'src/utils/OpenLink',
  () =>
    (...args) =>
      mockOpenLink(...args)
);
jest.mock('src/hooks/useToastMessage', () => () => ({ showToast: jest.fn() }));
jest.mock('src/components/AppActivityIndicator/ActivityIndicatorView', () => () => null);
jest.mock('src/components/CircleIconWrapper', () => () => null);
jest.mock('src/components/ThemedSvg.tsx/ThemedSvg', () => () => null);
jest.mock('src/assets/images/supportDeveloper.svg', () => () => null);
jest.mock('src/assets/images/icon_arrow.svg', () => () => null);
jest.mock('src/assets/images/checkbox_active.svg', () => () => null);
jest.mock('src/assets/images/checkbox_inactive.svg', () => () => null);
jest.mock('src/components/KeeperText', () => require('react-native').Text);
jest.mock(
  'src/components/ScreenWrapper',
  () =>
    ({ children }) =>
      children
);
jest.mock('src/components/WalletHeader', () => ({ title }) => <MockText>{title}</MockText>);
jest.mock('src/components/NavButton', () => ({ heading, link }) => (
  <MockPressable onPress={() => mockOpenLink(link)}>
    <MockText>{heading}</MockText>
  </MockPressable>
));
jest.mock('src/components/Switch/Switch', () => ({ testID, onValueChange, value }) => (
  <MockPressable
    accessibilityRole="switch"
    accessibilityState={{ checked: value }}
    testID={testID}
    onPress={onValueChange}
  />
));
jest.mock('src/components/Buttons', () => ({ primaryText, primaryDisable, primaryCallback }) => (
  <MockPressable
    accessibilityRole="button"
    accessibilityState={{ disabled: primaryDisable }}
    disabled={primaryDisable}
    onPress={primaryCallback}
  >
    <MockText>{primaryText}</MockText>
  </MockPressable>
));
jest.mock(
  'src/components/KeeperModal',
  () =>
    ({ title, visible, Content }) =>
      visible ? (
        <>
          <MockText>{title}</MockText>
          <Content />
        </>
      ) : null
);
jest.mock('src/screens/Home/components/Settings/Component/SettingModal', () => ({
  __esModule: true,
  default: ({ confirmPass, isUaiFlow }) =>
    confirmPass || isUaiFlow ? <MockText>Recovery confirmation</MockText> : null,
}));

const renderWithLanguage = (content, translations = en) =>
  render(
    <LocalizationContext.Provider value={{ translations } as never}>
      {content}
    </LocalizationContext.Provider>
  );

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockBackupHistory.length = 0;
  mockAutomaticBackup = true;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('More settings navigation', () => {
  it('renders the localized groups and keeps Manage Wallets directly reachable', () => {
    const { getByText, getByTestId, queryByText } = renderWithLanguage(
      <More route={{ params: {} }} />,
      es
    );
    for (const label of [
      es.inheritancePlanning.backupRecovery,
      es.settings.appPreferencesGroup,
      es.settings.securityPrivacyGroup,
      es.settings.networkNodeGroup,
      es.settings.walletManagementGroup,
      es.settings.supportDiagnosticsGroup,
      es.common.tips,
      es.settings.aboutGroup,
    ]) {
      expect(getByText(label).props.allowFontScaling).toBe(true);
    }
    expect(queryByText(es.common.manageKeys)).toBeNull();
    fireEvent.press(getByTestId(`btn_setting_${es.wallet.ManageWallets}`));
    expect(mockNavigate).toHaveBeenLastCalledWith('ManageWallets');
  });

  it('opens each retained settings destination from its visible entry', () => {
    const { getByTestId } = renderWithLanguage(<More route={{ params: {} }} />);
    for (const [label, destination] of [
      [en.settings.personalCloudBackup, 'CloudBackup'],
      [en.settings.assistedServerBackup, 'AssistedBackupStatus'],
      [en.settings.GeneralPreferences, 'ChangeLanguage'],
      [en.settings.SecurityAndLogin, 'PrivacyAndDisplay'],
      [en.settings.multiUserTitle, 'MultiUserScreen'],
      ['App Settings', 'SettingApp'],
      [en.wallet.ManageWallets, 'ManageWallets'],
      [en.vault.canaryWallet, 'CanaryWallets'],
      [en.settings.VersionHistory, 'AppVersionHistory'],
      ['Advisors', 'Advisors'],
      [en.inheritancePlanning.backupRecoveryTips, 'BackupAndRecoveryTips'],
      [en.inheritancePlanning.secureUsageTips, 'SafeGuardingTips'],
      [en.inheritancePlanning.safeKeepingTips, 'SafeKeepingTips'],
      [en.signer.inheritanceDocuments, 'InheritanceDocumentScreen'],
    ]) {
      fireEvent.press(getByTestId(`btn_setting_${label}`));
      expect(mockNavigate).toHaveBeenLastCalledWith(destination);
    }
  });

  it('preserves the separate Recovery Key and Protected server backup controls', () => {
    const { getByTestId, getByText, queryByText } = renderWithLanguage(
      <More route={{ params: {} }} />
    );
    fireEvent.press(getByTestId(`btn_setting_${en.wallet.RecoveryKeyReset}`));
    expect(getByText('Recovery confirmation')).toBeTruthy();
    expect(mockDispatch).toHaveBeenCalledWith({ type: 'auth', authenticated: false });
    fireEvent.press(getByTestId(`btn_setting_${en.settings.assistedServerBackup}`));
    expect(mockNavigate).toHaveBeenLastCalledWith('AssistedBackupStatus');
    expect(queryByText(en.settings.assistedServerDeleteBackupTitle)).toBeNull();
    fireEvent.press(getByTestId(`btn_right_${en.settings.assistedServerBackup}`));
    act(() => jest.advanceTimersByTime(300));
    expect(getByText(en.settings.assistedServerDeleteBackupTitle)).toBeTruthy();
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'deleteBackup' })
    );
    fireEvent.press(getByText(en.settings.assistedServerDeleteBackupModalCTA));
    expect(mockDispatch).toHaveBeenCalledWith({ type: 'deleteBackup', appId: 'fixture' });
  });

  it('preserves recovery history and the notification confirmation entry', () => {
    mockBackupHistory.push({ id: 'fixture-backup' });
    const { getByTestId, getByText, rerender } = renderWithLanguage(
      <More route={{ params: {} }} />
    );
    fireEvent.press(getByTestId(`btn_setting_${en.wallet.RecoveryKeyReset}`));
    expect(mockNavigate).toHaveBeenLastCalledWith('WalletBackHistory');
    rerender(
      <LocalizationContext.Provider value={{ translations: en } as never}>
        <More route={{ params: { isUaiFlow: true } }} />
      </LocalizationContext.Provider>
    );
    expect(getByText('Recovery confirmation')).toBeTruthy();
  });

  it('retains reachable donation, social and legal links and the Dark Mode switch', () => {
    const { getByText, getByTestId } = renderWithLanguage(<More route={{ params: {} }} />);
    fireEvent.press(getByText(en.settings.supportDeveloperTitle));
    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'tip',
      payload: { status: true, address: 'fixture-address' },
    });
    for (const [label, url] of [
      ['Telegram', 'https://telegram.me/bitcoinkeeper'],
      ['Twitter', 'https://twitter.com/bitcoinKeeper_'],
    ]) {
      fireEvent.press(getByText(label));
      expect(mockOpenLink).toHaveBeenLastCalledWith(url);
    }
    fireEvent.press(getByText('Nostr'));
    expect(mockOpenLink).toHaveBeenLastCalledWith(expect.stringContaining('https://primal.net/'));
    fireEvent.press(getByTestId('btn_termsCondition'));
    expect(mockOpenLink).toHaveBeenLastCalledWith('https://test.invalid/terms-of-service/');
    fireEvent.press(getByTestId('btn_privacyPolicy'));
    expect(mockOpenLink).toHaveBeenLastCalledWith('https://test.invalid/privacy-policy/');
    fireEvent.press(getByTestId('switch_darkmode'));
    act(() => jest.advanceTimersByTime(300));
    expect(mockToggleColorMode).toHaveBeenCalledTimes(1);
  });
});

describe('network settings', () => {
  it('routes to Tor and server settings and requires confirmation before changing networks', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { getByTestId, getByText, UNSAFE_getByType } = renderWithLanguage(<NetworkSettings />);
    expect(getByText(en.settings.connectivityTitle)).toBeTruthy();
    const list = within(UNSAFE_getByType(ScrollView));
    fireEvent.press(list.getByTestId(`btn_setting_${en.common.serverSettings}`));
    expect(mockNavigate).toHaveBeenLastCalledWith('NodeSettings');
    fireEvent.press(list.getByTestId(`btn_setting_${en.settings.torSettingTitle}`));
    expect(mockNavigate).toHaveBeenLastCalledWith('TorSettings');
    const open = () =>
      fireEvent.press(list.getByTestId(`btn_setting_${en.settings.networkModeTitle}`));
    const save = () => fireEvent.press(getByText(en.settings.networkChangePrimaryCTA));
    open();
    expect(getByTestId('network_option_mainnet').props.accessibilityState.checked).toBe(true);
    save();
    expect(alert).not.toHaveBeenCalled();
    fireEvent.press(getByTestId('network_option_testnet'));
    save();
    expect(mockDispatch).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'changeNetwork' })
    );
    act(() => alert.mock.calls[0][2][0].onPress());
    open();
    expect(getByTestId('network_option_mainnet').props.accessibilityState.checked).toBe(true);
    fireEvent.press(getByTestId('network_option_testnet'));
    save();
    act(() => alert.mock.calls[1][2][1].onPress());
    expect(mockDispatch).toHaveBeenCalledWith({ type: 'changeNetwork', network: 'TESTNET' });
    // Opening after an uncommitted attempt reflects the store's actual network.
    open();
    expect(getByTestId('network_option_mainnet').props.accessibilityState.checked).toBe(true);
  });
});
