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
import { BtcToSats, SATOSHIS_IN_BTC, SatsToBtc } from 'src/constants/Bitcoin';
import useBalance from 'src/hooks/useBalance';
import useExchangeRates from 'src/hooks/useExchangeRates';
import useCurrencyCode from 'src/store/hooks/state-selectors/useCurrencyCode';
import CurrencyKind from 'src/models/enums/CurrencyKind';
import { Satoshis } from 'src/models/types/UnitAliases';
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

import { useSendRefresh } from './useSendRefresh';

const capitalizeFirstLetter = (string) => {
  if (!string) return '';
  return string.charAt(0).toUpperCase() + string.slice(1).toLowerCase();
};

function AddSendAmount({ route }) {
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
    internalRecipients,
    address,
    amount: prefillAmount,
    note,
    selectedUTXOs = [],
    parentScreen,
    isSendMax = false,
    recipients: finalRecipients = [],
    totalRecipients = 1,
    currentRecipientIdx = 1,
    miniscriptSelectedSatisfier = null,
  }: {
    sender: Wallet | Vault;
    internalRecipients: (Wallet | Vault)[];
    address: string;
    amount: string;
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
  } = route.params;
  const [amount, setAmount] = useState(prefillAmount || '0');
  const [amountToSend, setAmountToSend] = useState('0');
  const [currentAmount, setCurrentAmount] = useState(amount);
  const [equivalentAmount, setEquivalentAmount] = useState<string | number>('0');
  const [lastToastTime, setLastToastTime] = useState(0);
  const [errorMessage, setErrorMessage] = useState(''); // this state will handle error
  const { averageTxFees } = useAppSelector((state) => state.network);

  const exchangeRates = useExchangeRates();
  const currencyCode = useCurrencyCode();
  const currentCurrency = useAppSelector((state) => state.settings.currencyKind);
  const { satsEnabled, bitcoinNetworkType } = useAppSelector((state) => state.settings);
  const { getConvertedBalance } = useBalance();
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
  const [localCurrencyKind, setLocalCurrencyKind] = useState(currentCurrency);
  const [maximum, setMaximum] = useState<{ key: string; sats: number }>(null);
  const [isSendingMax, setIsSendingMax] = useState(isSendMax);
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
    edit: [amount, currentAmount, finalRecipients, transactionPriority, feePerByte,
      satsEnabled, localCurrencyKind, isSendingMax],
  });
  const maxKey = JSON.stringify([
    refresh.attempt, refresh.selection, transactionPriority, feePerByte, finalRecipients,
    availableToSpend, satsEnabled, address, miniscriptSelectedSatisfier?.selectedScriptWitness?.asm,
    isSendingMax && !haveSelectedUTXOs && spendableCoins.map((coin) => coin.value),
  ]);
  const maxSats = maximum?.key === maxKey && refresh.ready ? maximum.sats : 0;
  const maxAmountToSend = maxSats ? maxSats / (satsEnabled ? 1 : SATOSHIS_IN_BTC) : null;

  function convertFiatToSats(fiatAmount: number) {
    return exchangeRates && exchangeRates[currencyCode]
      ? (fiatAmount / exchangeRates[currencyCode].last) * SATOSHIS_IN_BTC
      : 0;
  }

  function convertSatsToFiat(amount: Satoshis) {
    return exchangeRates && exchangeRates[currencyCode]
      ? (amount / SATOSHIS_IN_BTC) * exchangeRates[currencyCode].last
      : 0;
  }

  const convertToSats = (value, fromKind) => {
    if (!value) return '0';

    try {
      if (fromKind === CurrencyKind.BITCOIN) {
        return satsEnabled ? value.toString() : BtcToSats(parseFloat(value)).toString(); // convert BTC to sats
      } else {
        return convertFiatToSats(parseFloat(value)).toFixed(0);
      }
    } catch (error) {
      console.log('Error converting to sats:', error);
      return '0';
    }
  };

  useEffect(() => {
    if (!amount) {
      setAmountToSend('');
      return;
    }

    try {
      if (localCurrencyKind === CurrencyKind.BITCOIN) {
        if (satsEnabled) {
          setAmountToSend(amount);
        } else {
          const btcAmount = (parseFloat(amount) * SATOSHIS_IN_BTC).toFixed(0);
          setAmountToSend(btcAmount);
        }
      } else {
        const satsAmount = isSendingMax
          ? maxSats
          : convertFiatToSats(parseFloat(amount)).toFixed(0)?.toString();

        setAmountToSend(String(satsAmount));
      }
    } catch (error) {
      console.log('Error converting amount:', error);
      setAmountToSend('');
    }
  }, [currentCurrency, satsEnabled, amount]);

  useEffect(() => {
    if (!route.params?.amount) return;
    if (currentCurrency === CurrencyKind.BITCOIN) {
      setAmount(route.params.amount);
    } else {
      const numAmount = parseFloat(route.params.amount);
      if (!isNaN(numAmount)) {
        const fiatAmount = getConvertedBalance(numAmount);
        setAmount(fiatAmount?.toString() || '');
      }
    }
  }, [currentCurrency, route.params?.amount]);

  useEffect(() => {
    if (haveSelectedUTXOs) {
      if (availableToSpend < Number(amountToSend)) {
        setErrorMessage(errorText.selectEnoughUTXOstoSend);
      } else if (availableToSpend < Number(amountToSend)) {
        setErrorMessage(errorText.selectEnoughUTXOstoAccommodateFee);
      } else setErrorMessage('');
    } else if (availableToSpend < Number(amountToSend)) {
      setErrorMessage(errorText.amountEnteredMoreThanAvailable);
    } else setErrorMessage('');
  }, [amountToSend, haveSelectedUTXOs, availableToSpend]);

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
    const sats = availableToSpend - fee;
    if (!Number.isSafeInteger(fee) || fee <= 0 || !Number.isSafeInteger(sats) || sats <= 0) {
      setMaximum(null);
      setAmount('0');
      setCurrentAmount('0');
      if (!validRate) showToast(errorText.averageFeeError);
      else showToast(haveSelectedUTXOs ? errorText.selectEnoughUTXOstoAccommodateFee : errorText.insufficientBalance);
      return;
    }
    setMaximum({ key: maxKey, sats });
    setAmount(localCurrencyKind === CurrencyKind.BITCOIN
      ? (satsEnabled ? String(sats) : Number(SatsToBtc(sats)).toFixed(8))
      : convertSatsToFiat(sats).toFixed(2));
  }, [refresh.ready, maxKey, isSendingMax]);

  useEffect(() => {
    if (!currentAmount) {
      setAmountToSend('');
      return;
    }

    const satsAmount = isSendingMax
      ? maxSats
      : convertToSats(currentAmount, localCurrencyKind);
    setAmountToSend(String(satsAmount));
  }, [currentAmount, localCurrencyKind, isSendingMax, maxSats]);

  const navigateToNext = async () => {
    const amountInSats = isSendingMax
      ? maxSats
      : convertToSats(currentAmount, localCurrencyKind);
    const recipients = [...finalRecipients];
    recipients.push({
      address,
      amount: parseInt(amountInSats, 10),
      name: internalRecipients[internalRecipients.length - 1]
        ? internalRecipients[internalRecipients.length - 1].presentationData.name
        : '',
    });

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
        internalRecipients: internalRecipients,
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

  const validAmount = Number.isFinite(Number(amount)) && Number(amount) > 0;
  const executeSendPhaseOne = () => {
    if (!refresh.check(isSendingMax) || refresh.submitting() || (isSendingMax && !maxAmountToSend))
      return;
    const amountInSats = isSendingMax ? maxSats : Number(convertToSats(currentAmount, localCurrencyKind));
    if (!validAmount || !Number.isSafeInteger(amountInSats) || amountInSats <= 0 ||
        !Number.isSafeInteger(availableToSpend) || amountInSats > availableToSpend) {
      showToast(errorText.enterValidAmount);
      return;
    }
    if (currentRecipientIdx === totalRecipients && !validRate) {
      showToast(errorText.averageFeeError);
      return;
    }
    dispatch(sendPhaseOneReset());

    const recipients = [...finalRecipients];
    recipients.push({
      address,
      amount: amountInSats,
      name: internalRecipients[internalRecipients.length - 1]
        ? internalRecipients[internalRecipients.length - 1].presentationData.name
        : '',
    });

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

  const onPressNumber = (text) => {
    if (errorMessage) {
      showDebouncedToast(errorMessage);
      return;
    }

    setMaximum(null);
    setIsSendingMax(false);

    if (text === 'x') {
      onDeletePressed();
      return;
    }
    if (text === '.') {
      if (
        (localCurrencyKind === CurrencyKind.BITCOIN && satsEnabled) ||
        currentAmount.includes('.')
      ) {
        return;
      }
      if (!currentAmount || currentAmount === '0') {
        setAmount('0.');
        return;
      }
      setAmount(`${currentAmount}.`);
      return;
    }
    const maxDecimalPlaces = localCurrencyKind === CurrencyKind.BITCOIN && !satsEnabled ? 8 : 2;
    if (currentAmount === '0' && text !== '.') {
      setAmount(text);
      return;
    }
    const newAmount = currentAmount + text;
    const parts = newAmount.split('.');
    if (parts[1] && parts[1].length > maxDecimalPlaces) {
      return;
    }
    setAmount(newAmount);
  };

  const onDeletePressed = () => {
    setMaximum(null);
    setIsSendingMax(false);

    if (currentAmount.length <= 1) {
      setAmount('0');
      return;
    }
    setAmount(currentAmount.slice(0, currentAmount.length - 1));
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
        amount={isSendingMax && !maxSats ? '0' : amount}
        currentAmount={isSendingMax && !maxSats ? '0' : currentAmount}
        setCurrentAmount={setCurrentAmount}
        equivalentAmount={equivalentAmount}
        setEquivalentAmount={setEquivalentAmount}
        satsEnabled={satsEnabled}
        handleSendMax={currentRecipientIdx === totalRecipients ? () => {
          if (!refresh.check(true)) return;
          if (isSendingMax && !maxSats) refresh.retry();
          else setIsSendingMax(true);
        } : null}
        localCurrencyKind={localCurrencyKind}
        setLocalCurrencyKind={setLocalCurrencyKind}
        currencyCode={currencyCode}
        specificBitcoinAmount={maxAmountToSend}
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
        onPressNumber={onPressNumber}
        onDeletePressed={onDeletePressed}
        disabled={prefillAmount || isMoveAllFunds}
        enableDecimal
        keyColor={`${colorMode}.keyPadText`}
        ClearIcon={colorMode === 'dark' ? <DeleteIcon /> : <DeleteDarkIcon />}
      />
      <Box style={styles.ctaBtnWrapper}>
        <Buttons
          primaryText={currentRecipientIdx === totalRecipients ? common.send : common.next}
          primaryDisable={Boolean(
            !refresh.ready || !validAmount || errorMessage ||
            (currentRecipientIdx === totalRecipients && !validRate) || (isSendingMax && !maxAmountToSend)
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
          recipients={[...finalRecipients, { address, amount: 0 }]}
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
