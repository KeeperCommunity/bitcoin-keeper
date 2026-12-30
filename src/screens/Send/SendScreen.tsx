import {
  InteractionManager,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  ScrollView,
  StyleSheet,
  Pressable,
} from 'react-native';
import { Box, useColorMode } from '@gluestack-ui/themed-native-base';
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { hp, windowHeight, wp } from 'src/constants/responsive';
import Text from 'src/components/KeeperText';
import Colors from 'src/theme/Colors';
import KeeperHeader from 'src/components/KeeperHeader';
import WalletIcon from 'src/assets/images/daily_wallet.svg';
import WalletSmallIcon from 'src/assets/images/daily-wallet-small.svg';
import CollaborativeIcon from 'src/assets/images/collaborative_vault_white.svg';
import AssistedIcon from 'src/assets/images/assisted-vault-white-icon.svg';
import CollaborativeSmallIcon from 'src/assets/images/collaborative-icon-small.svg';
import VaultIcon from 'src/assets/images/vault_icon.svg';
import VaultSmallIcon from 'src/assets/images/vault-icon-small.svg';
import ArrowIcon from 'src/assets/images/icon_arrow.svg';
import RemoveIcon from 'src/assets/images/remove-green-icon.svg';
import RemoveIconDark from 'src/assets/images/remove-white-icon.svg';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import {
  EntityKind,
  PaymentInfoKind,
  VaultType,
  VisibilityType,
  WalletType,
} from 'src/services/wallets/enums';
import { useRealm } from '@realm/react';
import { RealmSchema } from 'src/storage/realm/enum';
import { getJSONFromRealmObject } from 'src/storage/realm/utils';
import ScreenWrapper from 'src/components/ScreenWrapper';
import { Wallet } from 'src/services/wallets/interfaces/wallet';
import WalletUtilities from 'src/services/wallets/operations/utils';
import { sendPhasesReset } from 'src/store/reducers/send_and_receive';
import { useAppSelector } from 'src/store/hooks';
import { useDispatch } from 'react-redux';
import { useNavigation, CommonActions, StackActions } from '@react-navigation/native';
import { MiniscriptTxSelectedSatisfier, Vault } from 'src/services/wallets/interfaces/vault';
import useToastMessage from 'src/hooks/useToastMessage';
import ToastErrorIcon from 'src/assets/images/toast_error.svg';
import { checkedAddress } from 'src/screens/Recieve/checkedAddress';
import { UTXO } from 'src/services/wallets/interfaces';
import Buttons from 'src/components/Buttons';
import LoginMethod from 'src/models/enums/LoginMethod';
import useIsSmallDevices from 'src/hooks/useSmallDevices';
import useSignerMap from 'src/hooks/useSignerMap';
import useSigners from 'src/hooks/useSigners';
import PendingHealthCheckModal from 'src/components/PendingHealthCheckModal';
import KeeperTextInput from 'src/components/KeeperTextInput';
import ScannerIcon from 'src/assets/images/scanner-icon.svg';
import ScannerIconDark from 'src/assets/images/scanner-icon-white.svg';
import useWallets from 'src/hooks/useWallets';
import useVault from 'src/hooks/useVault';
import { SentryErrorBoundary } from 'src/services/sentry';
import IconSettings from 'src/assets/images/settings.svg';
import IconGreySettings from 'src/assets/images/settings_grey.svg';
import { TouchableOpacity } from 'react-native';
import KeeperModal from 'src/components/KeeperModal';
import { NumberInput } from '../AddWalletScreen/AddNewWallet';
import WalletHeader from 'src/components/WalletHeader';
import ThemedColor from 'src/components/ThemedColor/ThemedColor';
import HexagonIcon from 'src/components/HexagonIcon';
import { useSendRefresh } from './useSendRefresh';

type Sender = Wallet | Vault;

// A managed route object can change along with the stored row. Capture just
// the original identity and archive state, never a reference to the live object.
function senderKey(sender: Sender & { isValid?: () => boolean }) {
  try {
    if (!sender || (sender.isValid && !sender.isValid())) return null;
    const { id, entityKind, networkType } = sender;
    if (!id || !networkType) return null;
    if (entityKind !== EntityKind.WALLET && entityKind !== EntityKind.VAULT) return null;
    return JSON.stringify([
      id,
      entityKind,
      networkType,
      entityKind === EntityKind.VAULT && (sender as Vault).archived,
    ]);
  } catch {
    return null;
  }
}

function readSender(
  realm: ReturnType<typeof useRealm>,
  requested: Sender,
  network: Sender['networkType'],
  originalKey: string
): Sender | null {
  try {
    if (!originalKey || senderKey(requested) !== originalKey || realm.isClosed) return null;
    const { id, entityKind, networkType } = requested;
    if (!network || networkType !== network) return null;
    const schema = entityKind === EntityKind.WALLET ? RealmSchema.Wallet : RealmSchema.Vault;
    const row = realm.objectForPrimaryKey(schema, id);
    if (!row?.isValid()) return null;
    const current = getJSONFromRealmObject(row) as unknown as Sender;
    if (
      // Existing archived vaults may withdraw, but changing archive state invalidates Send.
      senderKey(current) !== originalKey ||
      !Number.isFinite(current.specs?.balances?.confirmed) ||
      !Number.isFinite(current.specs?.balances?.unconfirmed)
    ) {
      return null;
    }
    if (entityKind === EntityKind.WALLET) {
      if (current.type !== WalletType.DEFAULT && current.type !== WalletType.IMPORTED) return null;
    } else if (!(current as Vault).scheme?.m) {
      return null;
    }
    return current;
  } catch {
    // A closed Realm or invalidated object cannot supply a sender.
    return null;
  }
}

const watchOnly = (sender: Sender) =>
  sender.entityKind === EntityKind.WALLET && !(sender as Wallet).specs.xpriv;

function SendScreen({ route }: { route: { params?: { sender?: Sender } } }) {
  const { translations } = useContext(LocalizationContext);
  const network = useAppSelector((state) => state.settings.bitcoinNetworkType);
  const { wallets } = useWallets({ getAll: true });
  const { allVaults: vaults } = useVault({});
  const realm = useRealm();
  const requested = route?.params?.sender;
  const originalKey = useRef(senderKey(requested)).current;
  const sender = readSender(realm, requested, network, originalKey);
  if (!sender) {
    return (
      <ScreenWrapper>
        <WalletHeader title={translations.wallet.walletUnavailable} />
      </ScreenWrapper>
    );
  }
  return (
    <SendContent
      key={originalKey}
      route={route}
      sender={sender}
      wallets={wallets}
      vaults={vaults}
    />
  );
}

function SendContent({
  route,
  sender,
  wallets,
  vaults,
}: {
  route: any;
  sender: Sender;
  wallets: Wallet[];
  vaults: Vault[];
}) {
  const { colorMode } = useColorMode();
  const navigation = useNavigation();
  const { showToast } = useToastMessage();
  const dispatch = useDispatch();
  const allWallets = useMemo(() => [...wallets, ...vaults], [wallets, vaults]);
  const {
    selectedUTXOs = [],
    parentScreen,
    isSendMax,
    internalRecipientWallet,
    internalRecipients = [],
    recipients: finalRecipients = [],
    totalRecipients = 1,
    currentRecipientIdx = 1,
    note: txNote = '',
    miniscriptSelectedSatisfier = null,
    selectedWalletIdFromSelection = null,
  } = route.params as {
    selectedUTXOs?: UTXO[];
    parentScreen?: string;
    isSendMax?: boolean;
    internalRecipientWallet?: Wallet | Vault;
    internalRecipients: (Wallet | Vault)[];
    recipients?: Array<{
      address: string;
      amount: number;
      name?: string;
    }>;
    totalRecipients: number;
    currentRecipientIdx: number;
    note: string;
    miniscriptSelectedSatisfier?: MiniscriptTxSelectedSatisfier;
    selectedWalletIdFromSelection?: string | null;
  };

  // Address entry only captures ownership. Refresh before calculating amounts.
  const entry = useSendRefresh(sender, selectedUTXOs, undefined, false, 'entry');
  const { translations } = useContext(LocalizationContext);
  const { common, error: errorTranslation, wallet: walletTranslation, settings } = translations;
  const [paymentInfo, setPaymentInfo] = useState('');
  const [note, setNote] = useState(txNote);
  const realm = useRealm();
  const activeSelection = useRef<Wallet | Vault>(null);
  const [selectedWallet, setSelectedWallet] = useState<Wallet | Vault>(null);
  const [showHealthCheckModal, setShowHealthCheckModal] = useState(false);
  const network = WalletUtilities.getNetworkByType(sender.networkType);
  const { satsEnabled }: { loginMethod: LoginMethod; satsEnabled: boolean } = useAppSelector(
    (state) => state.settings
  );
  const isSmallDevice = useIsSmallDevices();
  const { signerMap } = useSignerMap();
  const { signers: vaultKeys } = selectedWallet || { signers: [] };
  const { vaultSigners: keys } = useSigners(
    selectedWallet?.entityKind === EntityKind.VAULT ? selectedWallet?.id : ''
  );
  const [pendingHealthCheckCount, setPendingHealthCheckCount] = useState(0);
  const isDarkMode = colorMode === 'dark';
  const availableBalance = sender.specs.balances.confirmed + sender.specs.balances.unconfirmed;
  const avgFees = useAppSelector((state) => state.network.averageTxFees);
  const totalUtxosAmount = selectedUTXOs?.reduce((sum, utxo) => sum + utxo.value, 0);
  const [showAdvancedSettingsModal, setShowAdvancedSettingsModal] = useState(false);
  const [localTotalRecipients, setLocalTotalRecipients] = useState(totalRecipients);
  const HexagonIconColor = ThemedColor({ name: 'HexagonIcon' });

  const eligible = (item: Wallet | Vault) =>
    !!item?.id &&
    item.id !== sender.id &&
    item.networkType === sender.networkType &&
    item.presentationData?.visibility === VisibilityType.DEFAULT &&
    (item.entityKind === EntityKind.WALLET
      ? item.type === WalletType.DEFAULT || item.type === WalletType.IMPORTED
      : item.entityKind === EntityKind.VAULT &&
        item.type !== VaultType.CANARY &&
        !(item as Vault).archived);
  const hasInternalRecipient = allWallets.some(eligible);

  // A write can precede the next hook render, including while the health modal is open.
  const currentRecipient = (selection: Wallet | Vault): Wallet | Vault | null => {
    if (selection !== activeSelection.current || !eligible(selection) || realm.isClosed) return null;
    const schema =
      selection.entityKind === EntityKind.WALLET ? RealmSchema.Wallet : RealmSchema.Vault;
    const row = realm.objectForPrimaryKey(schema, selection.id);
    if (!row?.isValid()) return null;
    const current = getJSONFromRealmObject(row) as unknown as Wallet | Vault;
    if (
      !eligible(current) ||
      current.id !== selection.id ||
      current.entityKind !== selection.entityKind ||
      (current.entityKind === EntityKind.VAULT && !(current as Vault).scheme?.m)
    ) {
      return null;
    }
    return current;
  };

  useEffect(() => {
    const reset = InteractionManager.runAfterInteractions(() => {
      if (entry.ownsAttempt()) dispatch(sendPhasesReset());
    });
    return () => reset.cancel();
  }, []);

  const isWatchOnly = watchOnly(sender);
  const migrationId =
    sender.entityKind === EntityKind.VAULT && (sender as Vault).isMigrating
      ? (sender as Vault).archivedId
      : null;

  // Refreshing the sender snapshot must not reset a selection or dismiss a health check.
  useEffect(() => {
    if (isWatchOnly) {
      showToast(errorTranslation.cannotSendViaWatchOnly, <ToastErrorIcon />);
      navigation.goBack();
    }
    if (migrationId) {
      const newVault = vaults
        .slice()
        .reverse()
        .find((vault) => eligible(vault) && vault.archivedId === migrationId);
      if (newVault) {
        showToast(errorTranslation.automaticallySelected);
        handleSelectWallet(newVault);
      }
    }
  }, [isWatchOnly, migrationId]);

  useEffect(() => {
    if (!internalRecipientWallet) return;
    const item = internalRecipientWallet;
    if ('isValid' in item && typeof item.isValid === 'function') {
      // Never retain a managed route record that can be invalidated on deletion.
      if (!item.isValid()) {
        handleSelectWallet(null);
        showToast(walletTranslation.walletUnavailable, <ToastErrorIcon />);
        return;
      }
      handleSelectWallet(getJSONFromRealmObject(item) as unknown as Wallet | Vault);
    } else {
      handleSelectWallet(item);
    }
  }, [internalRecipientWallet]);

  useEffect(() => {
    if (selectedWalletIdFromSelection === undefined || selectedWalletIdFromSelection === null) {
      return;
    }

    const matches = allWallets.filter((item) => item.id === selectedWalletIdFromSelection);
    const selected = matches.length === 1 && eligible(matches[0]) ? matches[0] : null;
    handleSelectWallet(selected);
    if (!selected) showToast(walletTranslation.walletUnavailable, <ToastErrorIcon />);

    navigation.setParams({
      ...route.params,
      selectedWalletIdFromSelection: null,
    });
  }, [selectedWalletIdFromSelection, allWallets]);

  const handleSelectWallet = (wallet: Wallet | Vault | null) => {
    // Give even a re-selection of the same row a distinct callback lifetime.
    activeSelection.current = wallet ? { ...wallet } : null;
    setShowHealthCheckModal(false);
    setPaymentInfo('');
    setSelectedWallet(activeSelection.current);
  };

  const navigateToNext = (current: Sender, address: string, amount?: string, recipient?: Sender) => {
    if (!entry.ownsAttempt()) {
      showToast(errorTranslation.sendSyncRetry, <ToastErrorIcon />);
      return;
    }
    if (!avgFees) {
      showToast(errorTranslation.averageFeeError);
      return;
    }

    if (finalRecipients.some((recipient) => recipient.address === address)) {
      showToast(errorTranslation.cannotSelectSameAddress);
      return;
    }

    internalRecipients[currentRecipientIdx - 1] = recipient;

    navigation.dispatch(
      StackActions.push('AddSendAmount', {
        sender: current,
        internalRecipients,
        address,
        amount,
        note,
        selectedUTXOs,
        totalUtxosAmount,
        parentScreen,
        isSendMax,
        recipients: finalRecipients,
        totalRecipients: localTotalRecipients,
        currentRecipientIdx,
        miniscriptSelectedSatisfier,
      })
    );
  };

  const handleSelectWalletPress = () => {
    if (!selectedWallet) {
      if (!hasInternalRecipient) return;
      navigation.dispatch(
        CommonActions.navigate({
          name: 'SelectWallet',
          params: {
            sender,
            sourceRouteKey: route.key,
          },
        })
      );
    } else {
      handleSelectWallet(null);
    }
  };

  const navigateToSelectWallet = () => {
    navigation.dispatch(
      CommonActions.navigate('SelectWallet', {
        sender,
        sourceRouteKey: route.key,
        selectedWalletIdFromParams: selectedWallet?.id,
      })
    );
  };
  const getWalletIcon = (wallet) => {
    if (wallet.entityKind === EntityKind.VAULT) {
      if (wallet.type === VaultType.COLLABORATIVE) {
        return <CollaborativeIcon />;
      } else if (wallet.type === VaultType.ASSISTED) {
        return <AssistedIcon />;
      } else {
        return <VaultIcon />;
      }
    } else {
      return <WalletIcon />;
    }
  };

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

  const onQrScan = async (qrData) => {
    try {
      const { address } = WalletUtilities.addressDiff(qrData, network);
      if (address) {
        setPaymentInfo(qrData);
      } else {
        setPaymentInfo('');
        showToast(errorTranslation.invalidBitCoinAddress, <ToastErrorIcon />);
      }
      navigation.goBack();
    } catch (error) {
      showToast(errorTranslation.invalidBitCoinAddress, <ToastErrorIcon />);
      showToast(error.message, <ToastErrorIcon />);
    }
  };

  const validateAddress = (info: string, current: Sender) => {
    info = info.trim();
    let { type: paymentInfoKind, address, amount } = WalletUtilities.addressDiff(info, network);
    amount = satsEnabled ? Math.trunc(amount * 1e8) : amount;

    switch (paymentInfoKind) {
      case PaymentInfoKind.ADDRESS:
        navigateToNext(current, address, amount ? amount.toString() : null, null);
        break;
      case PaymentInfoKind.PAYMENT_URI:
        navigateToNext(current, address, amount ? amount.toString() : null, null);
        break;
      default:
        Keyboard.dismiss();
        showToast(errorTranslation.invalidBitCoinAddress, <ToastErrorIcon />);
    }
  };
  const handleProceed = (skipHealthCheck = false) => {
    if (!entry.ownsAttempt()) {
      showToast(errorTranslation.sendSyncRetry, <ToastErrorIcon />);
      return;
    }
    // A write may precede the next render, including while the health modal is open.
    const current = readSender(realm, route?.params?.sender, sender.networkType, senderKey(sender));
    if (!current) {
      showToast(walletTranslation.walletUnavailable, <ToastErrorIcon />);
      return;
    }
    if (watchOnly(current)) {
      showToast(errorTranslation.cannotSendViaWatchOnly, <ToastErrorIcon />);
      return;
    }
    if (selectedWallet) {
      const recipient = currentRecipient(selectedWallet);
      if (!recipient) {
        showToast(walletTranslation.walletUnavailable, <ToastErrorIcon />);
        return;
      }
      if (
        recipient.entityKind === EntityKind.VAULT &&
        !skipHealthCheck &&
        pendingHealthCheckCount >= (recipient as Vault).scheme.m
      ) {
        setShowHealthCheckModal(true);
      } else {
        const address = checkedAddress(recipient, sender.networkType, 'next');
        if (!address) {
          showToast(walletTranslation.walletUnavailable, <ToastErrorIcon />);
          return;
        }
        navigateToNext(current, address, null, recipient);
      }
    } else if (paymentInfo) {
      try {
        validateAddress(paymentInfo, current);
      } catch (error) {
        showToast(errorTranslation.invalidBitCoinAddress, <ToastErrorIcon />);
      }
    } else {
      showToast(errorTranslation.selectWalletOrVault);
    }
  };

  const updateTotalRecipients = (newValue: number) => {
    setLocalTotalRecipients(newValue);
    navigation.setParams({
      ...route.params,
      totalRecipients: newValue,
    });
  };

  return (
    <ScreenWrapper backgroundcolor={`${colorMode}.primaryBackground`}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : null}
        enabled
        keyboardVerticalOffset={Platform.select({ ios: 8, android: 500 })}
        style={styles.scrollViewWrapper}
      >
        <WalletHeader
          title={walletTranslation.sendingTo}
          subTitle={walletTranslation.enterRecipientAddress}
          rightComponent={
            currentRecipientIdx === 1 && (
              <TouchableOpacity
                onPress={() => setShowAdvancedSettingsModal(true)}
                style={{ marginRight: wp(15) }}
              >
                {colorMode === 'light' ? <IconGreySettings /> : <IconSettings />}
              </TouchableOpacity>
            )
          }
        />

        <ScrollView
          style={styles.scrollViewWrapper}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={isSmallDevice && { paddingBottom: hp(100) }}
        >
          <Box style={styles.container}>
            <Box style={styles.inputWrapper}>
              <KeeperTextInput
                testID="input_receive_address"
                placeholder={walletTranslation.enterAddress}
                inpuBackgroundColor={`${colorMode}.textInputBackground`}
                inpuBorderColor={`${colorMode}.dullGreyBorder`}
                height={50}
                value={paymentInfo}
                onChangeText={(data: string) => {
                  setPaymentInfo(data);
                }}
                paddingLeft={5}
                isDisabled={!!selectedWallet}
                InputRightComponent={
                  <Pressable
                    onPress={() => {
                      if (!selectedWallet) {
                        navigation.dispatch(
                          CommonActions.navigate({
                            name: 'ScanQR',
                            params: {
                              title: walletTranslation.scanAddress,
                              subtitle: walletTranslation.recipientAddress,
                              onQrScan,
                              importOptions: false,
                              isSingning: true,
                            },
                          })
                        );
                      }
                    }}
                  >
                    <Box style={styles.scannerContainer}>
                      {isDarkMode ? <ScannerIconDark /> : <ScannerIcon />}
                    </Box>
                  </Pressable>
                }
              />
              {finalRecipients.length === 0 && (
                <KeeperTextInput
                  testID="input_receive_address"
                  placeholder={`${common.addNote} (${common.optional})`}
                  inpuBackgroundColor={`${colorMode}.textInputBackground`}
                  inpuBorderColor={`${colorMode}.dullGreyBorder`}
                  height={50}
                  value={note}
                  onChangeText={(text: string) => {
                    setNote(text);
                  }}
                  blurOnSubmit={true}
                  paddingLeft={5}
                />
              )}

              <Box style={styles.sendToWalletContainer}>
                {(hasInternalRecipient || selectedWallet) && (
                  <Pressable onPress={handleSelectWalletPress}>
                    <Box
                      flexDirection="row"
                      justifyContent="space-between"
                      alignItems="center"
                      style={styles.sendToWalletWrapper}
                    >
                      <Text color={`${colorMode}.primaryText`}>Send to one of your wallets</Text>
                      {!selectedWallet ? (
                        <ArrowIcon />
                      ) : isDarkMode ? (
                        <RemoveIconDark />
                      ) : (
                        <RemoveIcon />
                      )}
                    </Box>
                  </Pressable>
                )}
                {selectedWallet && (
                  <Pressable onPress={navigateToSelectWallet} disabled={!hasInternalRecipient}>
                    <Box
                      flexDirection="row"
                      justifyContent="space-between"
                      alignItems="center"
                      style={styles.sendToWalletWrapper}
                    >
                      <Box style={styles.walletDetails}>
                        <Box>
                          <HexagonIcon
                            width={29}
                            height={26}
                            icon={getSmallWalletIcon(selectedWallet)}
                            backgroundColor={HexagonIconColor}
                          />
                        </Box>
                        <Text color={`${colorMode}.primaryText`}>
                          {selectedWallet?.presentationData?.name}
                        </Text>
                      </Box>
                      {hasInternalRecipient && (
                        <Text color={`${colorMode}.greenText`}>Change Wallet</Text>
                      )}
                    </Box>
                  </Pressable>
                )}
              </Box>
            </Box>
          </Box>
        </ScrollView>
      </KeyboardAvoidingView>

      <Box backgroundColor={`${colorMode}.primaryBackground`}>
        <Buttons
          primaryCallback={handleProceed}
          primaryText={common.proceed}
          primaryDisable={!paymentInfo.trim() && !selectedWallet}
          fullWidth
        />
      </Box>

      <KeeperModal
        visible={showAdvancedSettingsModal}
        title={settings.SingerSettingsTitle}
        close={() => setShowAdvancedSettingsModal(false)}
        buttonText={common.done}
        buttonCallback={() => {
          setShowAdvancedSettingsModal(false);
        }}
        secondaryButtonText={common.cancel}
        secondaryCallback={() => setShowAdvancedSettingsModal(false)}
        Content={() => (
          <Box>
            <Text>{settings.numberOfRecipients}</Text>
            <NumberInput
              value={localTotalRecipients}
              onDecrease={() => {
                if (localTotalRecipients > 1) {
                  updateTotalRecipients(localTotalRecipients - 1);
                }
              }}
              onIncrease={() => {
                if (localTotalRecipients < 50) {
                  updateTotalRecipients(localTotalRecipients + 1);
                }
              }}
            />
          </Box>
        )}
      />

      <PendingHealthCheckModal
        selectedItem={selectedWallet}
        vaultKeys={vaultKeys}
        signerMap={signerMap}
        keys={keys}
        showHealthCheckModal={showHealthCheckModal}
        setShowHealthCheckModal={setShowHealthCheckModal}
        pendingHealthCheckCount={pendingHealthCheckCount}
        setPendingHealthCheckCount={setPendingHealthCheckCount}
        primaryButtonCallback={() => {
          if (!showHealthCheckModal || selectedWallet !== activeSelection.current) return;
          setShowHealthCheckModal(false);
          handleProceed(true);
        }}
      />
    </ScreenWrapper>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: hp(30),
  },
  scrollViewWrapper: {
    flex: 1,
  },
  inputWrapper: {
    alignSelf: 'center',
    width: '100%',
    paddingLeft: wp(11),
    paddingRight: wp(21),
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
    marginTop: windowHeight > 680 ? hp(10) : hp(10),
  },
  scannerContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: wp(11),
    paddingVertical: hp(14),
  },
  walletDetails: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  sendToWalletContainer: {
    gap: 10,
  },
});
export default SentryErrorBoundary(SendScreen);
