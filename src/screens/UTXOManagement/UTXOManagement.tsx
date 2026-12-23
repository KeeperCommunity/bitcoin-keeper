import React, { useLayoutEffect, useEffect, useMemo, useRef, useState, useContext } from 'react';
import ScreenWrapper from 'src/components/ScreenWrapper';
import UTXOList from 'src/components/UTXOsComponents/UTXOList';
import NoTransactionIcon from 'src/assets/images/no_transaction_icon.svg';
import UTXOFooter from 'src/components/UTXOsComponents/UTXOFooter';
import FinalizeFooter from 'src/components/UTXOsComponents/FinalizeFooter';
import { hp, wp } from 'src/constants/responsive';
import { useAppDispatch, useAppSelector } from 'src/store/hooks';
import { StyleSheet } from 'react-native';
import UTXOSelectionTotal from 'src/components/UTXOsComponents/UTXOSelectionTotal';
import { Wallet } from 'src/services/wallets/interfaces/wallet';
import { Vault } from 'src/services/wallets/interfaces/vault';
import { UTXO } from 'src/services/wallets/interfaces';
import { EntityKind, NetworkType, TxPriority, VaultType } from 'src/services/wallets/enums';
import { CommonActions, useNavigation } from '@react-navigation/native';
import useWallets from 'src/hooks/useWallets';
import { Box, useColorMode } from '@gluestack-ui/themed-native-base';
import { refreshWallets } from 'src/store/sagaActions/wallets';
import ActivityIndicatorView from 'src/components/AppActivityIndicator/ActivityIndicatorView';
import { resetSyncing } from 'src/store/reducers/wallets';
import useVault from 'src/hooks/useVault';
import { AppStackParams } from 'src/navigation/types';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import MiniscriptPathSelector, {
  MiniscriptPathSelectorRef,
} from 'src/components/MiniscriptPathSelector';
import useToastMessage from 'src/hooks/useToastMessage';
import WalletHeader from 'src/components/WalletHeader';
import CurrencyTypeSwitch from 'src/components/Switch/CurrencyTypeSwitch';
import ThemedSvg from 'src/components/ThemedSvg.tsx/ThemedSvg';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import KeeperModal from 'src/components/KeeperModal';
import Text from 'src/components/KeeperText';
import {
  calculateSendMaxFee,
  sendPhaseOne,
} from 'src/store/sagaActions/send_and_receive';
import {
  sendPhaseOneReset,
  setSendMaxFee,
} from 'src/store/reducers/send_and_receive';
import {
  formatDonateDustSummary,
  getDonateDustSummaryMeta,
} from 'src/screens/UTXOManagement/donationDisclosure';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import useCoinSelection, { coinOwner, selectionKey, SelectionContext } from './useCoinSelection';

const KEEPER_DONATION_ADDRESS_MAINNET = 'bc1qyqequr0824nwf7snzvq5gqsr6xscn62e3ttm06';
const KEEPER_DONATION_ADDRESS_TESTNET = '2N1TSArdd2pt9RoqE3LXY55ixpRE9e5aot8';

const vaultEmptyIcon = <ThemedSvg name="NoTransactionIcon" />;

function Footer({
  utxos,
  wallet,
  setEnableSelection,
  finishSelection,
  enableSelection,
  selectedUTXOs,
  doNotSpendUTXOs,
  onDonateDust,
}: {
  utxos: UTXO[];
  wallet: Wallet | Vault;
  finishSelection: () => boolean;
  setEnableSelection: (enabled: boolean) => void;
  enableSelection: boolean;
  selectedUTXOs: UTXO[];
  doNotSpendUTXOs: UTXO[];
  onDonateDust: () => void;
}) {
  const navigation = useNavigation();
  const { showToast } = useToastMessage();
  const miniscriptPathSelectorRef = useRef<MiniscriptPathSelectorRef>(null);
  const { translations } = useContext(LocalizationContext);
  const { common } = translations;

  // The selector delays callbacks. Keep the same attempt across height updates,
  // but never let a canceled sheet complete a later selection.
  const scope = JSON.stringify([
    wallet.id,
    wallet.networkType,
    wallet.type,
    // Clearing a restriction can keep the same outpoint selected.
    selectedUTXOs.map((coin) => [
      coin.txId,
      coin.vout,
      coin.value,
      coin.address,
      coin.spendability === 'doNotSpend',
      !!coin.isManualOverride,
      coin.dustReason,
    ]),
  ]);
  const [path, setPath] = useState({ scope: '', key: 0 });
  const activePath = useRef<typeof path>(null);
  if (path.scope && path.scope !== scope) {
    // Discard any child modal state or pending phase transition.
    setPath({ scope: '', key: path.key + 1 });
  }
  const finishPath = () => {
    if (!path.scope || activePath.current !== path) return false;
    activePath.current = null;
    setPath({ scope: '', key: path.key });
    return true;
  };
  const send = useRef<(satisfier?: unknown) => void>(null);
  useLayoutEffect(() => {
    if (selectedUTXOs.length) {
      send.current = (satisfier) => {
        send.current = null;
        if (!finishSelection()) return;
        navigation.dispatch(
          CommonActions.navigate('Send', {
            sender: wallet,
            selectedUTXOs,
            ...(satisfier && { miniscriptSelectedSatisfier: satisfier }),
          })
        );
      };
    }
    return () => {
      send.current = null;
    };
  }, [navigation, wallet, selectedUTXOs, finishSelection]);

  // Open only after the selector has received this attempt's callbacks.
  useLayoutEffect(() => {
    activePath.current = path;
    if (path.scope) {
      miniscriptPathSelectorRef.current?.selectVaultSpendingPaths()?.catch((err) => {
        if (finishPath()) showToast(err?.message || err);
      });
    }
    return () => {
      activePath.current = null;
    };
  }, [path, enableSelection]);

  return enableSelection ? (
    <>
      <FinalizeFooter
        setEnableSelection={setEnableSelection}
        secondaryText={common.cancel}
        footerCallback={() => {
          if (wallet.entityKind === EntityKind.VAULT && wallet.type === VaultType.MINISCRIPT) {
            if (send.current && activePath.current === path && !path.scope) {
              setPath({ scope, key: path.key });
            }
          } else {
            send.current?.();
          }
        }}
        selectedUTXOs={selectedUTXOs}
      />
      <MiniscriptPathSelector
        key={path.key}
        ref={miniscriptPathSelectorRef}
        vault={wallet as Vault}
        onPathSelected={(satisfier) => {
          if (finishPath()) send.current?.(satisfier);
        }}
        onError={(err) => {
          if (activePath.current === path && (!path.scope || finishPath())) showToast(err);
        }}
        onCancel={finishPath}
      />
    </>
  ) : (
    <UTXOFooter
      setEnableSelection={setEnableSelection}
      enableSelection={enableSelection}
      wallet={wallet}
      utxos={utxos}
      doNotSpendUTXOs={doNotSpendUTXOs}
      onDonateDust={onDonateDust}
    />
  );
}
type ScreenProps = NativeStackScreenProps<AppStackParams, 'UTXOManagement'>;
function UTXOManagement({ route }: ScreenProps) {
  const dispatch = useAppDispatch();
  useEffect(
    () => () => {
      dispatch(resetSyncing());
    },
    []
  );

  const { data, vaultId } = route.params;
  return vaultId ? <VaultCoins id={vaultId} /> : <WalletCoins id={data.id} />;
}

function WalletCoins({ id }: { id: string }) {
  const wallet = useWallets({ walletIds: [id] }).wallets[0];
  return wallet ? <ManageCoins key={id} wallet={wallet} /> : null;
}

function VaultCoins({ id }: { id: string }) {
  const { activeVault } = useVault({ vaultId: id });
  return activeVault ? <ManageCoins key={id} wallet={activeVault} /> : null;
}

function ManageCoins({ wallet }: { wallet: Wallet | Vault }) {
  const { colorMode } = useColorMode();
  const dispatch = useAppDispatch();
  const navigation = useNavigation();
  const syncing = useAppSelector((state) => !!state.wallet.walletSyncing?.[wallet.id]);
  const { translations } = useContext(LocalizationContext);
  const { common, wallet: walletTranslation } = translations;
  const { showToast } = useToastMessage();

  // Donation flow selectors
  const sendMaxFee = useAppSelector((state) => state.sendAndReceive.sendMaxFee);
  const sendPhaseOneState = useAppSelector((state) => state.sendAndReceive.sendPhaseOne);
  const { averageTxFees } = useAppSelector((state) => state.network);
  const { bitcoinNetworkType } = useAppSelector((state) => state.settings);

  // Donation flow state
  const [donationSheetVisible, setDonationSheetVisible] = useState(false);
  const [isCheckingDonation, setIsCheckingDonation] = useState(false);
  const [pendingDonationAmount, setPendingDonationAmount] = useState(0);
  const isExecutingDonation = useRef(false);

  useEffect(() => {
    if (!syncing) {
      dispatch(refreshWallets([wallet], { hardRefresh: true }));
    }
  }, []);

  const utxos = useMemo(
    () => [
      ...(wallet.specs.confirmedUTXOs ?? []).map((coin) => ({ ...coin, confirmed: true })),
      ...(wallet.specs.unconfirmedUTXOs ?? []).map((coin) => ({ ...coin, confirmed: false })),
    ],
    [wallet]
  );
  const appId = useAppSelector((state) => state.storage.appId);
  const owner = coinOwner(wallet, appId, bitcoinNetworkType, currentBackupAccountSession());
  const controls = useCoinSelection(utxos, owner);
  const { selectedUTXOs, selectionTotal, setEnableSelection } = controls;
  const enableSelection = !!controls.selection;
  const doNotSpendUTXOs = useMemo(
    () => utxos.filter((coin) => coin.spendability === 'doNotSpend'),
    [utxos]
  );

  // Never substitute a newly restricted coin while the donation fee or
  // preparation is pending.
  const donationKey = useMemo(() => selectionKey(doNotSpendUTXOs), [doNotSpendUTXOs]);
  useLayoutEffect(() => {
    isExecutingDonation.current = false;
    setIsCheckingDonation(false);
    setDonationSheetVisible(false);
  }, [owner, donationKey]);

  const { coinCount, totalSatsBeforeFees, hasManualDoNotSpendCoins } = useMemo(
    () => getDonateDustSummaryMeta(doNotSpendUTXOs),
    [doNotSpendUTXOs]
  );

  const donateDustSummary = useMemo(
    () =>
      formatDonateDustSummary(
        walletTranslation.donateDustSummary,
        coinCount,
        totalSatsBeforeFees
      ),
    [walletTranslation.donateDustSummary, coinCount, totalSatsBeforeFees]
  );

  const executeDonation = () => {
    if (doNotSpendUTXOs.length === 0) return;
    dispatch(setSendMaxFee(0));
    setIsCheckingDonation(true);
    dispatch(
      calculateSendMaxFee({
        wallet,
        recipients: [{ address: wallet.networkType === NetworkType.MAINNET ? KEEPER_DONATION_ADDRESS_MAINNET : KEEPER_DONATION_ADDRESS_TESTNET, amount: 0 }],
        selectedUTXOs: doNotSpendUTXOs,
        feePerByte: averageTxFees?.[bitcoinNetworkType]?.[TxPriority.LOW]?.feePerByte,
      })
    );
  };

  // Eligibility check result handler
  useEffect(() => {
    if (!isCheckingDonation) return;
    const totalDoNotSpendValue = doNotSpendUTXOs.reduce((s, u) => s + u.value, 0);
    if (sendMaxFee > 0 && sendMaxFee < totalDoNotSpendValue) {
      const donationAmount = totalDoNotSpendValue - sendMaxFee;
      setPendingDonationAmount(donationAmount);
      isExecutingDonation.current = true;
      setIsCheckingDonation(false);
      dispatch(sendPhaseOneReset());
      dispatch(
        sendPhaseOne({
          wallet,
          recipients: [{ address: wallet.networkType === NetworkType.MAINNET ? KEEPER_DONATION_ADDRESS_MAINNET : KEEPER_DONATION_ADDRESS_TESTNET, amount: donationAmount }],
          selectedUTXOs: doNotSpendUTXOs,
        })
      );
    } else if (sendMaxFee >= totalDoNotSpendValue || sendMaxFee === 0) {
      setIsCheckingDonation(false);
      setDonationSheetVisible(false);
      showToast(walletTranslation.tooSmallToDonate);
    }
  }, [sendMaxFee, isCheckingDonation]);

  // sendPhaseOne result handler for donation flow
  useEffect(() => {
    if (!isExecutingDonation.current) return;
    if (sendPhaseOneState.isSuccessful) {
      isExecutingDonation.current = false;
      setDonationSheetVisible(false);
      navigation.dispatch(
        CommonActions.navigate('SendConfirmation', {
          sender: wallet,
          internalRecipients: [],
          addresses: [wallet.networkType === NetworkType.MAINNET ? KEEPER_DONATION_ADDRESS_MAINNET : KEEPER_DONATION_ADDRESS_TESTNET],
          amounts: [pendingDonationAmount],
          selectedUTXOs: doNotSpendUTXOs,
          transactionPriority: TxPriority.LOW,
          isDonation: true,
          note: '',
        })
      );
    } else if (sendPhaseOneState.hasFailed) {
      isExecutingDonation.current = false;
      setDonationSheetVisible(false);
      showToast(sendPhaseOneState.failedErrorMessage || walletTranslation.tooSmallToDonate);
    }
  }, [sendPhaseOneState]);

  return (
    <ScreenWrapper paddingHorizontal={0} backgroundcolor={`${colorMode}.primaryBackground`}>
      <ActivityIndicatorView visible={syncing} showLoader />
      <Box style={{ marginLeft: wp(15), marginRight: wp(22) }}>
        <WalletHeader title={common.manageCoins} rightComponent={<CurrencyTypeSwitch />} />
      </Box>
      <Box style={styles.contentContainer}>
        {enableSelection ? (
          <UTXOSelectionTotal selectionTotal={selectionTotal} selectedUTXOs={selectedUTXOs} />
        ) : null}
        <SelectionContext.Provider value={controls}>
          <UTXOList
            utxoState={utxos}
            currentWallet={wallet}
            emptyIcon={wallet.entityKind === EntityKind.VAULT ? vaultEmptyIcon : NoTransactionIcon}
          />
        </SelectionContext.Provider>
        <Box marginTop={hp(15)}>
          {utxos.length || enableSelection ? (
            <Footer
              utxos={utxos}
              wallet={wallet}
              finishSelection={controls.finishSelection}
              setEnableSelection={setEnableSelection}
              enableSelection={enableSelection}
              selectedUTXOs={selectedUTXOs}
              doNotSpendUTXOs={doNotSpendUTXOs}
              onDonateDust={() => setDonationSheetVisible(true)}
            />
          ) : null}
        </Box>
      </Box>
      <KeeperModal
        visible={donationSheetVisible}
        close={() => setDonationSheetVisible(false)}
        title={walletTranslation.donateDustTitle}
        subTitle={walletTranslation.donateDustBody}
        buttonText={walletTranslation.donateDust}
        buttonCallback={executeDonation}
        secondaryButtonText={common.cancel}
        secondaryCallback={() => setDonationSheetVisible(false)}
        loading={isCheckingDonation || isExecutingDonation.current}
        Content={() => (
          <Box>
            <Text color="orange.500">{walletTranslation.donateDustWarning}</Text>
            <Text>{donateDustSummary}</Text>
            {hasManualDoNotSpendCoins ? (
              <Text color="orange.500">{walletTranslation.donateDustManualNotice}</Text>
            ) : null}
            <Text>{walletTranslation.donateDustDetail}</Text>
          </Box>
        )}
      />
    </ScreenWrapper>
  );
}
const styles = StyleSheet.create({
  contentContainer: {
    flex: 1,
    marginTop: hp(10),
    marginBottom: hp(15),
  },
});

export default UTXOManagement;
