import { CommonActions, useNavigation, useRoute } from '@react-navigation/native';
import { Box, useColorMode } from '@gluestack-ui/themed-native-base';
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Pressable,
  TouchableOpacity,
} from 'react-native';
import { useDispatch } from 'react-redux';
import Buttons from 'src/components/Buttons';
import KeeperTextInput from 'src/components/KeeperTextInput';
import ScreenWrapper from 'src/components/ScreenWrapper';
import WalletHeader from 'src/components/WalletHeader';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import useIsSmallDevices from 'src/hooks/useSmallDevices';
import useToastMessage, { IToastCategory } from 'src/hooks/useToastMessage';
import { MiniscriptTxSelectedSatisfier, Vault } from 'src/services/wallets/interfaces/vault';
import { Wallet } from 'src/services/wallets/interfaces/wallet';
import WalletSmallIcon from 'src/assets/images/daily-wallet-small.svg';
import CollaborativeSmallIcon from 'src/assets/images/collaborative-icon-small.svg';
import VaultSmallIcon from 'src/assets/images/vault-icon-small.svg';
import Text from 'src/components/KeeperText';
import HexagonIcon from 'src/components/HexagonIcon';
import { EntityKind, MiniscriptTypes, VaultType } from 'src/services/wallets/enums';
import { hp, windowWidth, wp } from 'src/constants/responsive';
import ThemedColor from 'src/components/ThemedColor/ThemedColor';
import { sendPhaseOneReset } from 'src/store/reducers/send_and_receive';
import { sendPhaseOne } from 'src/store/sagaActions/send_and_receive';
import { useAppSelector } from 'src/store/hooks';
import KeeperModal from 'src/components/KeeperModal';
import ThemedSvg from 'src/components/ThemedSvg.tsx/ThemedSvg';
import { isVaultUsingBlockHeightTimelock } from 'src/services/wallets/factories/VaultFactory';
import WalletUtilities from 'src/services/wallets/operations/utils';
import ToastErrorIcon from 'src/assets/images/toast_error.svg';
import MiniscriptPathSelector, {
  MiniscriptPathSelectorRef,
} from 'src/components/MiniscriptPathSelector';
import config from 'src/utils/service-utilities/config';
import EquivalentGreen from 'src/assets/images/equivalent-green.svg';
import EquivalentGrey from 'src/assets/images/equivalent-grey.svg';
import useBalance from 'src/hooks/useBalance';
import useWallets from 'src/hooks/useWallets';
import useVault from 'src/hooks/useVault';
import Colors from 'src/theme/Colors';
import { formatSatsCompact } from 'src/utils/utilities';
import { loadConciergeUser } from 'src/store/sagaActions/concierge';
import ActivityIndicatorView from 'src/components/AppActivityIndicator/ActivityIndicatorView';
import Fonts from 'src/constants/Fonts';
import TipIllustration2 from 'src/assets/images/TipIllustration2.svg';
import { useSendRefresh } from './useSendRefresh';

const PRESET = [
  { id: 0, dollars: 10 },
  { id: 1, dollars: 100 },
  { id: 2, dollars: 1000 },
];

export const SendTip = () => {
  const route = useRoute<any>();
  const { tipAddress = config.ADDRESS.settings, selectedWalletIdFromSelection = null }: any =
    route.params || {};
  const { colorMode } = useColorMode();
  const navigation = useNavigation();
  const { showToast } = useToastMessage();
  const dispatch = useDispatch();
  const isSmallDevice = useIsSmallDevices();
  const {
    common,
    error: errorText,
    vault: vaultTranslation,
    settings,
  } = useContext(LocalizationContext).translations;
  const [selectedWallet, setSelectedWallet] = useState<Wallet | Vault>(null);
  const isDarkMode = colorMode === 'dark';
  const HexagonIconColor = ThemedColor({ name: 'HexagonIcon' });
  const [amountToSend, setAmountToSend] = useState<number | string>('');
  const refresh = useSendRefresh(selectedWallet, undefined, undefined, false, 'new', {
    addresses: [tipAddress],
    edit: amountToSend,
  });
  const [showTimeLockModal, setShowTimeLockModal] = useState(false);
  const [timeUntilTimeLockExpires, setTimeUntilTimeLockExpires] = useState<string | null>(null);
  const [currentBlockHeight, setCurrentBlockHeight] = useState<number | null>(null);
  const [currentMedianTimePast, setCurrentMedianTimePast] = useState<number | null>(null);
  const miniscriptPathSelectorRef = useRef<MiniscriptPathSelectorRef>(null);
  const [selector, setSelector] = useState<{ id: number; prepare?: typeof executeSendPhaseOne }>({
    id: 0,
  });
  const activeSelector = useRef(selector);
  const { wallets } = useWallets({});
  const { allVaults } = useVault({ includeArchived: false, getHiddenWallets: false });
  const { getUsdInSats } = useBalance();
  const [msg, setMsg] = useState(settings.tipDefaultMessage);
  const { conciergeUser, conciergeLoading } = useAppSelector((store) => store.concierge);

  const walletBalance = useMemo(() => {
    return (
      selectedWallet?.specs?.balances?.confirmed + selectedWallet?.specs?.balances?.unconfirmed || 0
    );
  }, [selectedWallet]);

  const tipSats = getUsdInSats(amountToSend);

  const allWallets = useMemo(() => [...wallets, ...allVaults], [wallets, allVaults]);

  useEffect(() => {
    if (conciergeUser == null) dispatch(loadConciergeUser());
  }, []);

  useEffect(() => {
    if (selectedWallet?.type === VaultType.MINISCRIPT) {
      if (isVaultUsingBlockHeightTimelock(selectedWallet)) {
        WalletUtilities.fetchCurrentBlockHeight()
          .then(({ currentBlockHeight }) => {
            setCurrentBlockHeight(currentBlockHeight);
          })
          .catch((err) => showToast(err));
      } else {
        WalletUtilities.fetchCurrentMedianTime()
          .then(({ currentMedianTime }) => {
            setCurrentMedianTimePast(currentMedianTime);
          })
          .catch((err) => showToast(err));
      }
    }
  }, [setCurrentBlockHeight, setCurrentMedianTimePast, showToast]);

  useEffect(() => {
    if (selectedWallet?.type !== VaultType.MINISCRIPT) return setTimeUntilTimeLockExpires(null);
    if (
      !selectedWallet.scheme?.miniscriptScheme?.usedMiniscriptTypes?.includes(
        MiniscriptTypes.TIMELOCKED
      ) ||
      (isVaultUsingBlockHeightTimelock(selectedWallet) && currentBlockHeight === null) ||
      (!isVaultUsingBlockHeightTimelock(selectedWallet) && currentMedianTimePast === null)
    )
      return;

    try {
      let secondsUntilActivation = 0;
      if (isVaultUsingBlockHeightTimelock(selectedWallet)) {
        const blocksUntilActivation =
          selectedWallet.scheme?.miniscriptScheme?.miniscriptElements.timelocks[0] -
          currentBlockHeight;
        secondsUntilActivation = blocksUntilActivation * 10 * 60;
      } else {
        secondsUntilActivation =
          selectedWallet.scheme?.miniscriptScheme?.miniscriptElements.timelocks[0] -
          currentMedianTimePast;
      }

      if (secondsUntilActivation > 0) {
        const days = Math.floor(secondsUntilActivation / (24 * 60 * 60));
        const months = Math.floor(days / 30);

        let timeString = '';
        if (months > 0) {
          timeString = `${months} month${months > 1 ? 's' : ''}`;
        } else if (days > 0) {
          timeString = `${days} day${days > 1 ? 's' : ''}`;
        } else {
          const hours = Math.floor(secondsUntilActivation / 3600);
          const minutes = Math.floor((secondsUntilActivation % 3600) / 60);
          timeString = `${hours} hour${hours > 1 ? 's' : ''} ${minutes} minute${
            minutes > 1 ? 's' : ''
          }`;
        }

        setTimeUntilTimeLockExpires(`${timeString}`);
      } else {
        setTimeUntilTimeLockExpires(null);
      }
    } catch {
      showToast(
        vaultTranslation.failedToCheckTimelockEndTime,
        null,
        IToastCategory.DEFAULT,
        3000,
        true
      );
    }
  }, [currentBlockHeight, selectedWallet, showToast]);

  useEffect(() => {
    if (allVaults.length) setSelectedWallet(allVaults[0]);
    else if (wallets.length) setSelectedWallet(wallets[0]);
  }, []);

  useEffect(() => {
    if (selectedWalletIdFromSelection === undefined || selectedWalletIdFromSelection === null) {
      return;
    }

    const selected = allWallets.find((wallet) => wallet.id === selectedWalletIdFromSelection);
    if (selected) {
      handleSelectWallet(selected);
    }

    navigation.setParams({
      ...route.params,
      selectedWalletIdFromSelection: null,
    });
  }, [selectedWalletIdFromSelection, allWallets]);

  const getSmallWalletIcon = (wallet) => {
    if (wallet.entityKind === EntityKind.VAULT) {
      return wallet.type === VaultType.COLLABORATIVE ? (
        <CollaborativeSmallIcon />
      ) : (
        <VaultSmallIcon />
      );
    } else {
      return <WalletSmallIcon />;
    }
  };

  // A selector may open a modal and resolve before it delivers a path. Retire its
  // callbacks and modal state together, even if React hasn't rendered the retry yet.
  const finishSelection = () => {
    const { id, prepare } = activeSelector.current;
    if (id !== selector.id) return undefined;
    activeSelector.current = { id: id + 1 };
    setSelector(activeSelector.current);
    return prepare;
  };

  const cancelSelection = () => {
    if (activeSelector.current.prepare) finishSelection();
  };

  const selectionError = (error: string) => {
    if (activeSelector.current.id !== selector.id) return;
    cancelSelection();
    showToast(error, <ToastErrorIcon />);
  };

  const changeAmount = (value: string | number) => {
    cancelSelection();
    setAmountToSend(value);
  };

  const navigateToSelectWallet = () => {
    cancelSelection();
    navigation.dispatch(
      CommonActions.navigate('SelectWallet', {
        sender: selectedWallet || {},
        sourceRouteKey: route.key,
        selectedWalletIdFromParams: selectedWallet?.id,
        subTitle: settings.selectTipWalletSubtitle,
      })
    );
  };

  const handleSelectWallet = (wallet) => {
    if (wallet) {
      setSelectedWallet(wallet);
      finishSelection();
    }
  };

  const navigateToNext = (miniscriptSelectedSatisfier: MiniscriptTxSelectedSatisfier) => {
    if (selectedWallet) {
      navigation.dispatch(
        CommonActions.navigate('SendConfirmation', {
          sender: selectedWallet,
          internalRecipients: [null],
          addresses: [tipAddress],
          amounts: [tipSats],
          note: settings.tipToDeveloper,
          selectedUTXOs: [],
          parentScreen: undefined,
          date: new Date(),
          transactionPriority: 'low',
          customFeePerByte: 0,
          miniscriptSelectedSatisfier,
          tipMessage: `${msg} \nAmount tipped: ${tipSats} sats`,
        })
      );
    }
  };

  const executeSendPhaseOne = (
    miniscriptSelectedSatisfier: MiniscriptTxSelectedSatisfier = null
  ) => {
    if (!refresh.check() || refresh.submitting()) return;
    dispatch(sendPhaseOneReset());
    const recipients = [{ address: tipAddress, amount: tipSats, name: '' }];

    refresh.prepare(
      sendPhaseOne({
        wallet: selectedWallet,
        recipients,
        selectedUTXOs: [],
        miniscriptSelectedSatisfier,
      }),
      () => navigateToNext(miniscriptSelectedSatisfier)
    );
  };

  const continueToSend = async () => {
    if (activeSelector.current.id !== selector.id || activeSelector.current.prepare) return;
    if (!selectedWallet || !tipSats) {
      showToast(errorText.enterValidAmount);
      return;
    }
    if (walletBalance < tipSats) {
      showToast(errorText.insufficientBalance);
      return;
    }
    if (selectedWallet.type !== VaultType.MINISCRIPT) {
      executeSendPhaseOne();
      return;
    }
    if (timeUntilTimeLockExpires) {
      setShowTimeLockModal(true);
      return;
    }
    if (!miniscriptPathSelectorRef.current) return;
    activeSelector.current = { id: selector.id, prepare: executeSendPhaseOne };
    setSelector(activeSelector.current);
    try {
      await miniscriptPathSelectorRef.current.selectVaultSpendingPaths();
    } catch (err) {
      selectionError(typeof err === 'string' ? err : err?.message);
    }
  };

  const showTimeLockModalContent = useCallback(() => {
    return (
      <Box style={styles.delayModalContainer}>
        <ThemedSvg name={'DelayModalIcon'} />
        <Box
          style={styles.timeContainer}
          backgroundColor={
            isDarkMode ? `${colorMode}.primaryBackground` : `${colorMode}.secondaryCreamWhite`
          }
        >
          <Text fontSize={13}>{common.RemainingTime}:</Text>
          <Text fontSize={13}>{timeUntilTimeLockExpires}</Text>
        </Box>
        <Box style={styles.buttonContainer}>
          <Buttons
            primaryCallback={() => {
              setShowTimeLockModal(false);
            }}
            fullWidth
            primaryText={common.continue}
          />
        </Box>
      </Box>
    );
  }, [timeUntilTimeLockExpires]);

  const cardBgColor = ThemedColor({ name: 'sendTipCardBg' });

  return (
    <ScreenWrapper backgroundcolor={`${colorMode}.primaryBackground`}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : null}
        enabled
        keyboardVerticalOffset={Platform.select({ ios: 8, android: 500 })}
        style={styles.scrollViewWrapper}
      >
        <WalletHeader title={settings.sendTipTitle} />

        <ScrollView
          style={styles.scrollViewWrapper}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={isSmallDevice && { paddingBottom: hp(100) }}
        >
          <Box style={styles.container}>
            <Box
              style={styles.subTitle}
              backgroundColor={cardBgColor}
              borderColor={`${colorMode}.solidGreyBorder`}
            >
              <TipIllustration2 />

              <Text
                color={`${colorMode}.secondaryText`}
                fontSize={14}
                semiBold
                style={{
                  marginTop: hp(16),
                  marginBottom: hp(6),
                  fontFamily: Fonts.InterBold,
                }}
              >
                {settings.keeperCommunityLedTitle}
              </Text>
              <Text
                fontSize={12}
                style={{
                  textAlign: 'center',
                  fontFamily: Fonts.InterRegular,
                }}
              >
                {settings.tipSupportDescription}
              </Text>
            </Box>
            <Box style={styles.sendToWalletContainer}>
              {selectedWallet && (
                <>
                  <Pressable style={styles.sendToWalletWrapper} onPress={navigateToSelectWallet}>
                    <Text fontSize={12} semiBold style={{ fontFamily: Fonts.InterBold }}>
                      {settings.sendingFromWallet}
                    </Text>
                    <Box flexDirection="row" justifyContent="space-between" alignItems="center">
                      <Box style={styles.walletDetails}>
                        <Box>
                          <HexagonIcon
                            width={26}
                            height={26}
                            icon={getSmallWalletIcon(selectedWallet)}
                            backgroundColor={HexagonIconColor}
                          />
                        </Box>
                        <Text color={`${colorMode}.primaryText`} fontSize={12}>
                          {selectedWallet?.presentationData.name}
                        </Text>
                      </Box>
                      <Text color={`${colorMode}.primaryText`} fontSize={12}>
                        {settings.changeWallet}
                      </Text>
                    </Box>
                  </Pressable>
                  <Box
                    backgroundColor={`${colorMode}.boxSecondaryBackground`}
                    borderColor={`${colorMode}.dashedButtonBorderColor`}
                    style={{ marginTop: hp(20) }}
                  >
                    <Box style={styles.optionsCtr}>
                      {PRESET.map((item) => (
                        <OptionItem
                          colorMode={colorMode}
                          onPress={changeAmount}
                          dollars={item.dollars}
                          key={item.id}
                        />
                      ))}
                    </Box>
                    <Box>
                      <Text fontSize={12} medium>
                        {settings.customAmount}
                      </Text>
                      <KeeperTextInput
                        placeholder={'$0.00'}
                        inpuBackgroundColor={`${colorMode}.textInputBackground`}
                        inpuBorderColor={`${colorMode}.dullGreyBorder`}
                        height={hp(50)}
                        value={amountToSend ? amountToSend.toString() : ''}
                        onChangeText={changeAmount}
                        paddingLeft={5}
                        keyboardType="numeric"
                      />
                    </Box>

                    <Text fontSize={12} medium>
                      {settings.sendNoteToDevelopers}
                    </Text>
                    <KeeperTextInput
                      placeholder={settings.messageToDeveloper}
                      inpuBackgroundColor={`${colorMode}.textInputBackground`}
                      inpuBorderColor={`${colorMode}.dullGreyBorder`}
                      height={hp(90)}
                      value={msg}
                      onChangeText={(message) => {
                        cancelSelection();
                        setMsg(message);
                      }}
                      paddingLeft={5}
                      multiline={true}
                      style={{ verticalAlign: 'top' }}
                    />
                  </Box>
                </>
              )}
            </Box>
          </Box>
        </ScrollView>
      </KeyboardAvoidingView>

      <Box backgroundColor={`${colorMode}.primaryBackground`}>
        <Buttons
          primaryCallback={continueToSend}
          primaryText={common.proceed}
          primaryDisable={!selectedWallet || !tipSats || !!selector.prepare}
          fullWidth
        />
      </Box>
      <KeeperModal
        visible={showTimeLockModal}
        close={() => {
          setShowTimeLockModal(false);
          setSelectedWallet(null);
        }}
        title={common.vaultTimelockActive}
        subTitle={common.vaultTimelockActiveDesc}
        modalBackground={`${colorMode}.modalWhiteBackground`}
        textColor={`${colorMode}.textGreen`}
        subTitleColor={`${colorMode}.modalSubtitleBlack`}
        Content={showTimeLockModalContent}
      />
      {selectedWallet?.type == VaultType.MINISCRIPT && (
        <MiniscriptPathSelector
          key={selector.id}
          ref={miniscriptPathSelectorRef}
          vault={selectedWallet}
          onPathSelected={(satisfier) => finishSelection()?.(satisfier)}
          onError={selectionError}
          onCancel={cancelSelection}
        />
      )}
      <ActivityIndicatorView visible={conciergeLoading} />
    </ScreenWrapper>
  );
};

const styles = StyleSheet.create({
  container: {
    marginTop: hp(20),
  },
  scrollViewWrapper: {
    flex: 1,
  },
  subTitle: {
    padding: wp(20),
    borderRadius: 12,
    borderWidth: 1.2,
    alignItems: 'center',
  },
  inputWrapper: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
  },
  walletContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    height: hp(70),
    width: '95%',
    borderRadius: hp(10),
    marginHorizontal: wp(10),
    paddingHorizontal: wp(25),
    marginTop: hp(5),
  },
  sendToWalletWrapper: {
    marginTop: hp(20),
    gap: hp(10),
  },
  walletDetails: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  sendToWalletContainer: {
    gap: 10,
  },

  delayModalContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  timeContainer: {
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'space-between',
    width: '100%',
    paddingHorizontal: wp(15),
    paddingVertical: hp(21),
    borderRadius: 10,
    marginTop: hp(20),
    marginBottom: hp(15),
  },
  buttonContainer: {
    marginTop: hp(15),
  },
  optionCTR: {
    paddingVertical: wp(18),
    paddingHorizontal: wp(15),
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: hp(3),
    borderRadius: 12,
    borderWidth: 1.2,
    marginBottom: hp(10),
    flex: 1,
    borderStyle: 'dashed',
  },
  optionsCtr: {
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    flexWrap: 'wrap',
    marginBottom: hp(10),
  },
});

const OptionItem = ({ onPress, dollars, colorMode }) => {
  const isDarkMode = colorMode === 'dark';
  const { getUsdInSats } = useBalance();
  const sats = getUsdInSats(dollars);
  const minWidth = windowWidth / 4;
  return (
    <TouchableOpacity onPress={() => onPress(dollars)}>
      <Box
        style={[styles.optionCTR, { minWidth }]}
        backgroundColor={Colors.MistSlate}
        borderColor={Colors.primaryGreen}
      >
        <Box>
          <Text fontSize={12}>{'$' + dollars}</Text>
        </Box>
        <Box style={{ flexDirection: 'row', alignItems: 'center', gap: wp(2) }}>
          {isDarkMode ? (
            <EquivalentGrey height={10} width={10} />
          ) : (
            <EquivalentGreen height={10} width={10} />
          )}
          <Text color={Colors.secondaryLightGrey} fontSize={wp(11)} medium>
            {sats ? formatSatsCompact(sats) + ' sats' : '—'}
          </Text>
        </Box>
      </Box>
    </TouchableOpacity>
  );
};
