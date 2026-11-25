import { Box, ScrollView, useColorMode } from '@gluestack-ui/themed-native-base';
import React, { useContext, useEffect } from 'react';
import Colors from 'src/theme/Colors';
import PlebContainer from './Component/PlebContainer';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import SettingCard from './Component/SettingCard';
import NavButton from 'src/components/NavButton';
import { Pressable, StyleSheet } from 'react-native';
import openLink from 'src/utils/OpenLink';
import config, { KEEPER_WEBSITE_BASE_URL } from 'src/utils/service-utilities/config';
import Text from 'src/components/KeeperText';
import Twitter from 'src/assets/images/Twitter.svg';
import TwitterDark from 'src/assets/images/Twitter-white.svg';
import NosterIcon from 'src/assets/images/noster.svg';
import NosterDarkIcon from 'src/assets/images/noster-white.svg';
import Telegram from 'src/assets/images/Telegram.svg';
import TelegramDark from 'src/assets/images/Telegram-white.svg';
import { hp, windowWidth, wp } from 'src/constants/responsive';
import { useNavigation } from '@react-navigation/native';
import SettingModal from './Component/SettingModal';
import { useSettingKeeper } from 'src/hooks/useSettingKeeper';
import ActivityIndicatorView from 'src/components/AppActivityIndicator/ActivityIndicatorView';
import { useAppSelector } from 'src/store/hooks';
import { setShowTipModal } from 'src/store/reducers/settings';
import { useDispatch } from 'react-redux';
import SupportDeveloperIcon from 'src/assets/images/supportDeveloper.svg';

const KeeperSettings = ({ route }) => {
  const { colorMode } = useColorMode();
  const navigation = useNavigation();
  const { translations } = useContext(LocalizationContext);
  const { inheritancePlanning, settings, common } = translations;
  const {
    BackAndRecovery,
    BackupFeedback,
    preferences,
    securityAndPrivacy,
    networkEntry,
    walletManagement,
    supportAndDiagnostics,
    Tips,
    confirmPass,
    setConfirmPass,
    DeleteBackupModal,
  } = useSettingKeeper();

  const isUaiFlow: boolean = route.params?.isUaiFlow ?? false;

  useEffect(() => {
    return () => {
      if (isUaiFlow) {
        navigation.setParams({ isUaiFlow: false });
      }
    };
  }, []); // Empty dependency array means this runs once on mount

  const backupAllLoading = useAppSelector(
    (state) => !!state.bhr.backupAllLoadingByAppId?.[state.storage.appId]
  );
  const dispatch = useDispatch();

  const groups = [
    { key: 'backup', header: inheritancePlanning.backupRecovery, items: BackAndRecovery },
    { key: 'preferences', header: settings.appPreferencesGroup, items: preferences },
    { key: 'security', header: settings.securityPrivacyGroup, items: securityAndPrivacy },
    { key: 'network', header: settings.networkNodeGroup, items: networkEntry },
    { key: 'wallets', header: settings.walletManagementGroup, items: walletManagement },
    { key: 'support', header: settings.supportDiagnosticsGroup, items: supportAndDiagnostics },
    { key: 'tips', header: common.tips, items: Tips },
  ];

  return (
    <ScrollView showsVerticalScrollIndicator={false}>
      <PlebContainer
        title={settings.supportDeveloperTitle}
        description={settings.supportDeveloperSubTitle}
        titleColor={`${colorMode}.whiteSecButtonText`}
        subtitleColor={`${colorMode}.whiteSecButtonText`}
        backgroundColor={Colors.GreenishGrey}
        onPress={() =>
          dispatch(setShowTipModal({ status: true, address: config.ADDRESS.settings }))
        }
        icon={<SupportDeveloperIcon width={30} height={30} />}
        showDot={false}
      />
      {BackupFeedback}
      {groups.map(({ key, header, items }) => (
        <SettingCard
          key={key}
          header={header}
          subtitleColor={`${colorMode}.balanceText`}
          backgroundColor={`${colorMode}.textInputBackground`}
          borderColor={`${colorMode}.separator`}
          items={items}
          allowFontScaling
        />
      ))}
      <Box backgroundColor={`${colorMode}.primaryBackground`}>
        <Text
          accessibilityRole="header"
          allowFontScaling
          semiBold
          color={`${colorMode}.balanceText`}
          style={styles.footerHeading}
        >
          {settings.aboutGroup}
        </Text>
        <Box style={styles.bottomNav}>
          <NavButton
            icon={colorMode === 'dark' ? <TelegramDark /> : <Telegram />}
            heading="Telegram"
            link="https://telegram.me/bitcoinkeeper"
          />
          <NavButton
            icon={colorMode === 'dark' ? <TwitterDark /> : <Twitter />}
            heading="Twitter"
            link="https://twitter.com/bitcoinKeeper_"
          />
          <NavButton
            icon={colorMode === 'dark' ? <NosterDarkIcon /> : <NosterIcon />}
            heading="Nostr"
            link="https://primal.net/p/npub1mlzukkwhuhl3y7wd6kw20fz6s99l8d0uqtj4sskhvaaud8rwcuuszt2t6p"
          />
        </Box>

        <Text
          allowFontScaling
          style={styles.disclaimer}
          color={`${colorMode}.termsText`}
          testID="disclaimer"
        >
          {common.disclaimer}
        </Text>

        <Box style={styles.bottomLinkWrapper} backgroundColor={`${colorMode}.primaryBackground`}>
          <Pressable
            onPress={() => openLink(`${KEEPER_WEBSITE_BASE_URL}/terms-of-service/`)}
            testID="btn_termsCondition"
          >
            <Text
              allowFontScaling
              style={styles.bottomLinkText}
              color={`${colorMode}.termsText`}
              testID="text_termsCondition"
            >
              {common.TermsConditions}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => openLink(`${KEEPER_WEBSITE_BASE_URL}/privacy-policy/`)}
            testID="btn_privacyPolicy"
          >
            <Text
              allowFontScaling
              style={styles.bottomLinkText}
              color={`${colorMode}.termsText`}
              testID="text_privacyPolicy"
            >
              {common.PrivacyPolicy}
            </Text>
          </Pressable>
        </Box>
      </Box>
      <SettingModal
        isUaiFlow={isUaiFlow}
        confirmPass={confirmPass}
        setConfirmPass={setConfirmPass}
      />
      {DeleteBackupModal}
      <ActivityIndicatorView visible={backupAllLoading} showLoader />
    </ScrollView>
  );
};

export default KeeperSettings;

const styles = StyleSheet.create({
  footerHeading: {
    marginHorizontal: wp(21),
    marginBottom: hp(18),
    fontSize: 14,
  },
  bottomNav: {
    width: windowWidth * 0.88,
    flexDirection: 'row',
    gap: wp(10),
    justifyContent: 'center',
    alignSelf: 'center',
  },

  bottomLinkWrapper: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    alignItems: 'center',
    gap: 15,
    paddingHorizontal: wp(21),
    marginBottom: hp(20),
  },
  bottomLinkText: {
    fontSize: 13,
    letterSpacing: 0.13,
  },
  disclaimer: {
    maxWidth: '90%',
    fontSize: 11,
    textAlign: 'center',
    marginVertical: hp(10),
    alignSelf: 'center',
  },
});
