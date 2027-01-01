import WalletOperations from 'src/services/wallets/operations';
import Text from 'src/components/KeeperText';
import { Box, useColorMode } from '@gluestack-ui/themed-native-base';
import { StyleSheet, TouchableOpacity } from 'react-native';
import React, { useContext, useEffect, useState } from 'react';
import {
  calculateCustomFee,
  sendPhaseOne,
} from 'src/store/sagaActions/send_and_receive';
import { hp, wp } from 'src/constants/responsive';
import Buttons from 'src/components/Buttons';
import ScreenWrapper from 'src/components/ScreenWrapper';
import { Wallet } from 'src/services/wallets/interfaces/wallet';
import {
  customPrioritySendPhaseOneStatusReset,
  sendPhaseOneReset,
} from 'src/store/reducers/send_and_receive';
import { useAppSelector } from 'src/store/hooks';
import { useDispatch } from 'react-redux';
import { CommonActions, useNavigation, StackActions } from '@react-navigation/native';
import useToastMessage from 'src/hooks/useToastMessage';
import { MiniscriptTxSelectedSatisfier, Vault } from 'src/services/wallets/interfaces/vault';
import DeleteDarkIcon from 'src/assets/images/delete.svg';
import DeleteIcon from 'src/assets/images/deleteLight.svg';
import CollaborativeIcon from 'src/assets/images/collaborative_vault_white.svg';
import AssistedIcon from 'src/assets/images/assisted-vault-white-icon.svg';
import WalletIcon from 'src/assets/images/daily_wallet.svg';
import VaultIcon from 'src/assets/images/vault_icon.svg';
import ToastErrorIcon from 'src/assets/images/toast_error.svg';
import { UTXO } from 'src/services/wallets/interfaces';
import { EntityKind, TxPriority, VaultType } from 'src/services/wallets/enums';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import HexagonIcon from 'src/components/HexagonIcon';
import { MANAGEWALLETS, VAULTSETTINGS, WALLETSETTINGS } from 'src/navigation/contants';
import KeyPadView from 'src/components/AppNumPad/KeyPadView';
import KeeperModal from 'src/components/KeeperModal';
import ArrowIcon from 'src/assets/images/icon_arrow.svg';
import ArrowIconWhite from 'src/assets/images/icon_arrow_white.svg';
import ReceiptIcon from 'src/assets/images/receipt.svg';
import ReceiptIconDark from 'src/assets/images/receipt-white.svg';
import AmountDetailsInput from './AmountDetailsInput';
import CurrencyInfo from '../Home/components/CurrencyInfo';
import CustomPriorityModal from './CustomPriorityModal';
import PriorityModal from './PriorityModal';
import WalletHeader from 'src/components/WalletHeader';

import { useAmountInput } from './useAmountInput';
import { useSendRefresh } from './useSendRefresh';

const capitalizeFirstLetter = (string) => {
  if (!string) return '';
  return string.charAt(0).toUpperCase() + string.slice(1).toLowerCase();
};

type AmountRoute = { params: AmountParams };
type AmountParams = {
  sender: Wallet | Vault;
  internalRecipients: (Wallet | Vault)[];
  address: string;
  amountSats?: number;
  note?: string;
  selectedUTXOs: UTXO[];
  totalUtxosAmount: number;
  parentScreen?: string;
  isSendMax?: boolean;
  recipients?: Array<{
    address: string;
    amount: number;
    name?: string;
  }>;
  totalRecipients: number;
  currentRecipientIdx: number;
  miniscriptSelectedSatisfier?: MiniscriptTxSelectedSatisfier;
};

function AddSendAmount({ route }: { route: AmountRoute }) {
  const { sender, address, amountSats, currentRecipientIdx, isSendMax } = route.params;
  // A replacement destination or request must not inherit keypad or MAX state.
  const key = JSON.stringify([sender.id, address, amountSats, currentRecipientIdx, isSendMax]);
  return <AmountEntry key={key} route={route} />;
}

function AmountEntry({ route }: { route: AmountRoute }) {
  const { colorMode } = useColorMode();
  const { showToast } = useToastMessage();
  const navigation = useNavigation();
  const dispatch = useDispatch();
  const { translations } = useContext(LocalizationContext);
  const {
    wallet: walletTranslations,
    common,
    vault,
    error: errorText,
    seed,
    notification,
  } = translations;
  const {
    sender,
    internalRecipients = [],
    address,
    amountSats: prefillSats,
    note,
    selectedUTXOs = [],
    parentScreen,
    isSendMax = false,
    recipients: finalRecipients = [],
    totalRecipients = 1,
    currentRecipientIdx = 1,
    miniscriptSelectedSatisfier = null,
  } = route.params;
  const { getInput, entry, satsEnabled, localCurrencyKind } = useAmountInput();
  const [lastToastTime, setLastToastTime] = useState(0);
  const { averageTxFees } = useAppSelector((state) => state.network);
  const { bitcoinNetworkType } = useAppSelector((state) => state.settings);
  const isMoveAllFunds =
    parentScreen === MANAGEWALLETS ||
    parentScreen === VAULTSETTINGS ||
    parentScreen === WALLETSETTINGS;
  const spendableCoins = [
    ...(sender.specs.confirmedUTXOs ?? []),
    ...(sender.specs.unconfirmedUTXOs ?? []),
  ]
    .filter((u) => u.spendability !== 'doNotSpend');
  const spendableBalance = spendableCoins.reduce((sum, u) => sum + u.value, 0);

  const isDarkMode = colorMode === 'dark';
  const [maximum, setMaximum] = useState<{ key: string; sats: number }>(null);
  const fixedAmount = prefillSats != null;
  const [isSendingMax, setIsSendingMax] = useState(isSendMax && !fixedAmount);
  const [transPriorityModalVisible, setTransPriorityModalVisible] = useState(false);
  const [visibleCustomPriorityModal, setVisibleCustomPriorityModal] = useState(false);
  const [transactionPriority, setTransactionPriority] = useState(TxPriority.LOW);
  const [customFeePerByte, setCustomFeePerByte] = useState(0);
  const [customEstBlocks, setCustomEstBlocks] = useState(0);
  const [estimationSign, setEstimationSign] = useState('≈');
  let availableToSpend = spendableBalance;

  const haveSelectedUTXOs = selectedUTXOs && selectedUTXOs.length;
  if (haveSelectedUTXOs) availableToSpend = selectedUTXOs.reduce((a, c) => a + c.value, 0);
  const selectedBalance = availableToSpend;

  if (finalRecipients.length) {
    const totalSpent = finalRecipients.reduce((sum, recipient) => sum + recipient.amount, 0);
    availableToSpend -= totalSpent;
  }

  const fees = averageTxFees?.[bitcoinNetworkType];
  const feePerByte = transactionPriority === TxPriority.CUSTOM
    ? customFeePerByte
    : fees?.[transactionPriority]?.feePerByte;
  const validRate = Number.isSafeInteger(feePerByte) && feePerByte > 0;
  const refresh = useSendRefresh(sender, selectedUTXOs, undefined, false, 'new', {
    addresses: [...finalRecipients.map((recipient) => recipient.address), address],
    edit: [entry, prefillSats, maximum?.sats, finalRecipients, transactionPriority, feePerByte,
      satsEnabled, localCurrencyKind, isSendingMax],
  });
  const maxKey = JSON.stringify([
    refresh.attempt, refresh.selection, transactionPriority, feePerByte, finalRecipients,
    availableToSpend, satsEnabled, address, miniscriptSelectedSatisfier?.selectedScriptWitness?.asm,
    isSendingMax && !haveSelectedUTXOs && spendableCoins.map((coin) => coin.value),
  ]);
  const maxSats = maximum?.key === maxKey && refresh.ready ? maximum.sats : 0;
  const { sats, details, onPressNumber } = getInput(isSendingMax ? maxSats : prefillSats);
  const validAmount = Number.isSafeInteger(sats) && sats > 0;
  const errorMessage = sats > availableToSpend
    ? haveSelectedUTXOs ? errorText.selectEnoughUTXOstoSend : errorText.amountEnteredMoreThanAvailable
    : '';

  useEffect(() => {
    if (!isSendingMax || !refresh.ready) return;
    if (!refresh.check(true)) {
      setMaximum(null);
      return;
    }
    const fee = validRate ? WalletOperations.calculateSendMaxFee(
      sender, [...finalRecipients, { address, amount: 0 }],
      feePerByte, selectedUTXOs, miniscriptSelectedSatisfier
    )?.fee : 0;
    const availableAfterFee = availableToSpend - fee;
    if (!Number.isSafeInteger(fee) || fee <= 0 || !Number.isSafeInteger(availableAfterFee) || availableAfterFee <= 0) {
      setMaximum(null);
      if (!validRate) showToast(errorText.averageFeeError);
      else showToast(haveSelectedUTXOs ? errorText.selectEnoughUTXOstoAccommodateFee : errorText.insufficientBalance);
      return;
    }
    setMaximum({ key: maxKey, sats: availableAfterFee });
  }, [refresh.ready, maxKey, isSendingMax]);

  const recipients = [
    ...finalRecipients,
    {
      address,
      amount: sats,
      name: internalRecipients[currentRecipientIdx - 1]?.presentationData.name ?? '',
    },
  ];

  const navigateToNext = () => {
    if (transactionPriority === TxPriority.CUSTOM) {
      dispatch(
        calculateCustomFee({
          wallet: sender,
          recipients,
          feePerByte: customFeePerByte.toString(),
          customEstimatedBlocks: customEstBlocks.toString(),
          selectedUTXOs,
          miniscriptSelectedSatisfier,
        })
      );
    }
    navigation.dispatch(
      CommonActions.navigate('SendConfirmation', {
        sender,
        internalRecipients,
        addresses: recipients.map((recipient) => recipient.address),
        amounts: recipients.map((recipient) => recipient.amount),
        note,
        selectedUTXOs,
        parentScreen,
        date: new Date(),
        transactionPriority,
        customFeePerByte,
        miniscriptSelectedSatisfier,
      })
    );
  };

  const executeSendPhaseOne = () => {
    if (!refresh.check(isSendingMax) || refresh.submitting() || (isSendingMax && !maxSats)) return;
    if (!validAmount || !Number.isSafeInteger(availableToSpend) || sats > availableToSpend) {
      showToast(errorText.enterValidAmount);
      return;
    }
    if (currentRecipientIdx === totalRecipients && !validRate) {
      showToast(errorText.averageFeeError);
      return;
    }
    dispatch(sendPhaseOneReset());

    if (currentRecipientIdx === totalRecipients) {
      refresh.prepare(
        sendPhaseOne({
          wallet: sender,
          recipients,
          selectedUTXOs,
          miniscriptSelectedSatisfier,
        }),
        navigateToNext
      );
    } else {
      navigation.dispatch(
        StackActions.push('Send', {
          sender,
          recipients,
          totalRecipients,
          selectedUTXOs,
          parentScreen,
          isSendMax,
          internalRecipientWallet: null,
          internalRecipients,
          currentRecipientIdx: currentRecipientIdx + 1,
          note,
          miniscriptSelectedSatisfier,
        })
      );
    }
  };

  const editAmount = (key: string) => {
    if (fixedAmount || isMoveAllFunds) return;
    if (key !== 'x' && errorMessage) {
      showDebouncedToast(errorMessage);
      return;
    }
    if (onPressNumber(key)) {
      setMaximum(null);
      setIsSendingMax(false);
    }
  };

  const getWalletIcon = (wallet) => {
    if (wallet?.entityKind === EntityKind.VAULT) {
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

  const showDebouncedToast = (message) => {
    const currentTime = Date.now();
    const debounceTime = 3000;

    if (currentTime - lastToastTime > debounceTime) {
      showToast(message, <ToastErrorIcon />);
      setLastToastTime(currentTime);
    }
  };

  const openCustomPriorityModal = () => {
    dispatch(customPrioritySendPhaseOneStatusReset());
    setTransPriorityModalVisible(false);
    setVisibleCustomPriorityModal(true);
  };

  const closeCustomPriorityModal = (reopenTransactionPriority = true) => {
    setVisibleCustomPriorityModal(false);
    setTransPriorityModalVisible(reopenTransactionPriority);
  };

  return (
    <ScreenWrapper backgroundcolor={`${colorMode}.primaryBackground`}>
      <WalletHeader
        title={seed.enterAmountToSend}
        // icon={
        //   <HexagonIcon
        //     width={44}
        //     height={38}
        //     backgroundColor={isDarkMode ? Colors.DullGreenDark : Colors.primaryGreen}
        //     icon={getWalletIcon(sender)}
        //   />
        // }
      />

      <Box flexDirection={'row'} marginTop={hp(6)} marginBottom={hp(3)}>
        <Text fontSize={14} style={{ alignSelf: 'center', marginBottom: hp(1) }}>
          {selectedUTXOs && selectedUTXOs.length
            ? common.Available
            : sender.presentationData.name + ' '}
          {notification.Balance}:{' '}
        </Text>
        <CurrencyInfo
          hideAmounts={false}
          amount={selectedBalance}
          fontSize={14}
          satsFontSize={12}
          color={`${colorMode}.black`}
          variation={!isDarkMode ? 'dark' : 'light'}
        />
      </Box>
      {!refresh.ready && (
        <TouchableOpacity onPress={refresh.retry}>
          <Text>{refresh.pending ? (isSendingMax ? errorText.sendMaxSyncPending : errorText.sendSyncPending) : errorText.sendSyncRetry}</Text>
        </TouchableOpacity>
      )}
      <AmountDetailsInput
        {...details}
        handleSendMax={!fixedAmount && currentRecipientIdx === totalRecipients ? () => {
          if (!refresh.check(true)) return;
          if (isSendingMax && !maxSats) refresh.retry();
          else setIsSendingMax(true);
        } : null}
      />

      {currentRecipientIdx === totalRecipients ? (
        <TouchableOpacity
          onPress={() => { if (refresh.check()) setTransPriorityModalVisible(true); }}
          testID="transaction_priority"
        >
          <Box
            style={[styles.dashedButton]}
            backgroundColor={`${colorMode}.newDashedButtonBackground`}
            borderColor={`${colorMode}.dashedButtonBorder`}
            borderWidth={1}
            borderStyle="dashed"
          >
            <Box style={styles.priorityItemLeft}>
              <Box flexDirection="row">
                {colorMode === 'light' ? <ReceiptIcon /> : <ReceiptIconDark />}
                <Text medium fontSize={13} style={{ marginLeft: wp(10) }}>
                  {seed.feePriority}: {capitalizeFirstLetter(transactionPriority)}
                </Text>
              </Box>
              <Box flexDirection="row">
                <Text fontSize={15}>{estimationSign}</Text>
                <Text fontSize={12} style={{ marginLeft: wp(2), marginTop: wp(3.5) }}>{` ${
                  (transactionPriority === TxPriority.CUSTOM
                    ? customEstBlocks
                    : fees?.[transactionPriority]?.estimatedBlocks ?? 0) *
                  10
                } mins`}</Text>
                <Text fontSize={12} style={{ marginLeft: wp(20), marginTop: wp(3.5) }}>
                  {transactionPriority === TxPriority.CUSTOM
                    ? customFeePerByte
                    : fees?.[transactionPriority]?.feePerByte ?? 0}{' '}
                  sats/vbyte
                </Text>
              </Box>
            </Box>
            {colorMode === 'light' ? <ArrowIcon height="100%" /> : <ArrowIconWhite height="100%" />}
          </Box>
        </TouchableOpacity>
      ) : (
        <Box margin={hp(50)}>
          <Text style={{ textAlign: 'center', alignSelf: 'center' }}>
            Recipient {currentRecipientIdx} of {totalRecipients}
          </Text>
        </Box>
      )}
      <KeyPadView
        onPressNumber={editAmount}
        onDeletePressed={() => editAmount('x')}
        disabled={fixedAmount || isMoveAllFunds}
        enableDecimal
        keyColor={`${colorMode}.keyPadText`}
        ClearIcon={colorMode === 'dark' ? <DeleteIcon /> : <DeleteDarkIcon />}
      />
      <Box style={styles.ctaBtnWrapper}>
        <Buttons
          primaryText={currentRecipientIdx === totalRecipients ? common.send : common.next}
          primaryDisable={Boolean(
            !refresh.ready || !validAmount || errorMessage ||
            (currentRecipientIdx === totalRecipients && !validRate)
          )}
          primaryCallback={executeSendPhaseOne}
          fullWidth
        />
      </Box>
      <KeeperModal
        visible={transPriorityModalVisible}
        close={() => setTransPriorityModalVisible(false)}
        title={walletTranslations.transactionPriority}
        subTitle={walletTranslations.transactionPrioritySubTitle}
        buttonText={common.confirm}
        buttonCallback={() => {
          setTransPriorityModalVisible(false), setTransactionPriority;
        }}
        secondaryButtonText={common.cancel}
        secondaryCallback={() => setTransPriorityModalVisible(false)}
        Content={() => fees?.low && fees.medium && fees.high ? (
          <PriorityModal
            selectedPriority={transactionPriority}
            setSelectedPriority={setTransactionPriority}
            averageTxFees={fees}
            customFeePerByte={customFeePerByte}
            onOpenCustomPriorityModal={openCustomPriorityModal}
            customEstBlocks={customEstBlocks}
            setCustomEstBlocks={setCustomEstBlocks}
            estimationSign={estimationSign}
            setEstimationSign={setEstimationSign}
          />
        ) : <Text>{errorText.averageFeeError}</Text>}
      />
      {visibleCustomPriorityModal && (
        <CustomPriorityModal
          visible={visibleCustomPriorityModal}
          close={() => closeCustomPriorityModal()}
          title={vault.CustomPriority}
          secondaryButtonText={common.Goback}
          secondaryCallback={() => closeCustomPriorityModal()}
          subTitle="Enter amount in sats/vbyte"
          network={sender?.networkType}
          recipients={validAmount ? recipients : [...finalRecipients, { address, amount: 0 }]}
          sender={sender}
          selectedUTXOs={selectedUTXOs}
          buttonCallback={(setCustomTxPriority, customFeePerByte) => {
            if (setCustomTxPriority) {
              closeCustomPriorityModal();
              setTransactionPriority(TxPriority.CUSTOM);
              setCustomFeePerByte(Number(customFeePerByte));
            } else {
              if (customFeePerByte === '0') {
                closeCustomPriorityModal(false);
                showToast(errorText.feeRateLessThanOne, <ToastErrorIcon />);
              } else {
                closeCustomPriorityModal();
              }
            }
          }}
          existingCustomPriorityFee={customFeePerByte}
          miniscriptSelectedSatisfier={miniscriptSelectedSatisfier}
        />
      )}
    </ScreenWrapper>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  ctaBtnWrapper: {
    marginTop: hp(30),
  },
  RecipientInfo: {
    flexDirection: 'row',
    gap: 10,
    paddingVertical: hp(15),
    paddingHorizontal: wp(15),
    alignItems: 'center',
  },
  receipientText: {
    width: '45%',
  },
  dashedButton: {
    height: hp(61),
    width: '95%',
    alignSelf: 'center',
    borderRadius: 10,
    paddingHorizontal: wp(18),
    marginBottom: hp(10),
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  priorityItemLeft: {
    gap: 3,
    flex: 1,
  },
});

export default AddSendAmount;
