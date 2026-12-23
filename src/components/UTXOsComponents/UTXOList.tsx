import { FlatList, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Box, useColorMode } from '@gluestack-ui/themed-native-base';
import React, { useContext, useMemo, useState } from 'react';
import { CommonActions, useNavigation } from '@react-navigation/native';
import { hp, wp, windowHeight } from 'src/constants/responsive';
import Text from 'src/components/KeeperText';
import EmptyStateView from 'src/components/EmptyView/EmptyStateView';
import { UTXO } from 'src/services/wallets/interfaces';
import Selected from 'src/assets/images/selected.svg';
import { useDispatch } from 'react-redux';
import { refreshWallets } from 'src/store/sagaActions/wallets';
import UnconfirmedIcon from 'src/assets/images/pending.svg';
import { useAppSelector } from 'src/store/hooks';
import useLabelsNew from 'src/hooks/useLabelsNew';
import CurrencyInfo from 'src/screens/Home/components/CurrencyInfo';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import LabelItem from 'src/screens/UTXOManagement/components/LabelItem';
import { Wallet } from 'src/services/wallets/interfaces/wallet';
import { Vault } from 'src/services/wallets/interfaces/vault';
import { SelectionContext, outpoint } from 'src/screens/UTXOManagement/useCoinSelection';
import Colors from 'src/theme/Colors';
import KeeperModal from 'src/components/KeeperModal';

const labelDefaults = { center: false, addMoreBtn: false, isSelecting: false };

type LabelProps = Partial<typeof labelDefaults> & {
  labels: Array<{ name: string; isSystem: boolean }>;
};

export function UTXOLabel({ labels, ...options }: LabelProps) {
  const { colorMode } = useColorMode();
  const { center, addMoreBtn, isSelecting } = { ...labelDefaults, ...options };
  const [hidden, setHidden] = useState(new Set<number>());
  const setHiddenLabel = (index: number, hide: boolean) => {
    setHidden((prev) => {
      if (prev.has(index) === hide) return prev;
      const next = new Set(prev);
      if (hide) next.add(index);
      else next.delete(index);
      return next;
    });
  };

  return (
    <Box
      style={{
        flexDirection: 'row',
        alignSelf: center ? 'center' : 'flex-start',
      }}
    >
      <Box style={[styles.labelList, isSelecting ? {} : { overflow: 'hidden', maxHeight: 28 }]}>
        {[...labels]
          .sort((a, b) => (a.isSystem < b.isSystem ? 1 : a.isSystem > b.isSystem ? -1 : 0))
          .map((item, index) => (
            <LabelItem
              key={`${item.name + index}`}
              item={item}
              onLayout={(event) => setHiddenLabel(index, event.nativeEvent.layout.y > wp(9))}
              onUnmount={() => setHiddenLabel(index, false)}
              index={index}
              editable={false}
            />
          ))}
      </Box>
      {hidden.size > 0 && !isSelecting && (
        <Box
          style={[styles.utxoExtraLabel]}
          color={`${colorMode}.headerWhite`}
          backgroundColor={`${colorMode}.BrownNeedHelp`}
        >
          <Text
            style={styles.labelText}
            color={`${colorMode}.headerWhite`}
            testID="text_extraLabelCount"
          >
            +{hidden.size}
          </Text>
        </Box>
      )}
      {addMoreBtn && (
        <Box
          style={[styles.addBtnLabel]}
          color={`${colorMode}.headerWhite`}
          backgroundColor={`${colorMode}.pantoneGreen`}
        >
          <Text
            style={[styles.labelText, { fontSize: 16 }]}
            color={`${colorMode}.headerWhite`}
            testID="text_extraLabelCount"
            bold
          >
            +
          </Text>
        </Box>
      )}
    </Box>
  );
}

function UTXOElement({ item, navigation, colorMode, labels, currentWallet }: any) {
  const { selection, toggle } = useContext(SelectionContext);
  const utxoId = outpoint(item);
  const allowSelection = !!selection;
  const isDoNotSpend = item.spendability === 'doNotSpend';
  const { translations } = useContext(LocalizationContext);
  const { wallet: walletTranslation } = translations;
  const { labels: txNoteLabels } = useLabelsNew({ txid: item.txId });
  const hasTransactionNote = txNoteLabels && txNoteLabels[item.txId]?.[0]?.name;

  return (
    <Box style={styles.utxoElementWrapper} borderBottomColor={`${colorMode}.separator`}>
      <TouchableOpacity
        style={styles.utxoCardContainer}
        onPress={() => {
          if (allowSelection) {
            toggle(utxoId);
          } else {
            navigation.dispatch(
              CommonActions.navigate('UTXOLabeling', { utxo: item, wallet: currentWallet })
            );
          }
        }}
        testID="btn_selectUtxos"
      >
        <Box style={styles.utxoInnerView}>
          {allowSelection ? (
            <Box style={{ width: '7%', paddingHorizontal: 15 }}>
              <Box style={styles.selectionViewWrapper}>
                {selection.selected.has(utxoId) ? (
                  <Selected />
                ) : (
                  <Box
                    style={[
                      styles.selectionView,
                      { borderColor: `${colorMode}.DarkSlateGray`, backgroundColor: 'transparent' },
                    ]}
                  />
                )}
              </Box>
            </Box>
          ) : null}
          <Box style={{ width: '55%' }}>
            <Box style={styles.rowCenter}>
              <Box style={{ width: '100%' }}>
                <Text
                  color={`${colorMode}.primaryText`}
                  style={styles.transactionIdText}
                  numberOfLines={1}
                  testID={`text_${item.txId}`}
                  semiBold
                >
                  {item.txId}
                </Text>
              </Box>
            </Box>
            {hasTransactionNote ? (
              <Box style={styles.rowCenter}>
                <Box style={{ width: '100%' }}>
                  <Text
                    color={`${colorMode}.primaryText`}
                    style={styles.transactionNoteText}
                    numberOfLines={1}
                    testID={`text_${item.txId}`}
                  >
                    {txNoteLabels[item.txId]?.[0]?.name}
                  </Text>
                </Box>
              </Box>
            ) : null}
            {labels.length === 0 && !isDoNotSpend ? (
              <Box style={styles.utxoLabelView} backgroundColor={`${colorMode}.gray`}>
                <Text color={`${colorMode}.placeHolderTextColor`} style={styles.addLabelsText}>
                  + {walletTranslation.AddLabels}
                </Text>
              </Box>
            ) : (
              <Box marginTop={hp(8)}>
                {isDoNotSpend && (
                  <View style={[styles.doNotSpendChip]}>
                    <Text style={styles.labelText} color={Colors.headerWhite}>
                      Do Not Spend
                    </Text>
                  </View>
                )}
                {labels.length > 0 && <UTXOLabel labels={labels} isSelecting={allowSelection} />}
              </Box>
            )}
          </Box>
          <Box
            style={[
              styles.amountWrapper,
              {
                width: allowSelection ? '20%' : '30%',
                marginRight: allowSelection ? wp(10) : wp(5),
                marginTop: hasTransactionNote ? wp(5) : wp(30),
              },
            ]}
          >
            {item.height > 0 ? null : (
              <Box paddingX={3} testID="view_unconfirmIcon">
                <UnconfirmedIcon />
              </Box>
            )}
            <CurrencyInfo
              hideAmounts={false}
              amount={item.value}
              fontSize={18}
              color={`${colorMode}.textBlack`}
              variation={colorMode === 'light' ? 'dark' : 'light'}
            />
          </Box>
        </Box>
      </TouchableOpacity>
    </Box>
  );
}

type ListProps = {
  utxoState: UTXO[];
  currentWallet: Wallet | Vault;
  emptyIcon: React.ReactNode;
};

// Selection changes reach mounted rows without rebuilding the full wallet label map.
function UTXOList({ utxoState, currentWallet, emptyIcon }: ListProps) {
  const navigation = useNavigation();
  const { colorMode } = useColorMode();
  const { translations } = useContext(LocalizationContext);
  const { wallet: walletTranslation } = translations;
  const { labels } = useLabelsNew({ utxos: utxoState });
  const dispatch = useDispatch();
  const syncing = useAppSelector((state) => state.wallet.walletSyncing?.[currentWallet.id]);
  const pullDownRefresh = () => dispatch(refreshWallets([currentWallet], { hardRefresh: true }));

  const sortedUTXOs = useMemo(
    () =>
      [...utxoState].sort((a, b) => {
        if (!a.height && !b.height) return 0;
        if (!a.height) return -1;
        if (!b.height) return 1;
        return b.height - a.height;
      }),
    [utxoState]
  );

  return (
    <>
      <FlatList
        data={sortedUTXOs}
        refreshing={!!syncing}
        onRefresh={pullDownRefresh}
        renderItem={({ item }) => (
          <UTXOElement
            labels={labels[outpoint(item)] || []}
            item={item}
            navigation={navigation}
            colorMode={colorMode}
            currentWallet={currentWallet}
          />
        )}
        keyExtractor={outpoint}
        showsVerticalScrollIndicator={false}
        ListEmptyComponent={
          <Box style={{ paddingTop: windowHeight > 800 ? hp(80) : hp(100) }}>
            <EmptyStateView
              IllustartionImage={emptyIcon}
              title={walletTranslation.noUTXOYet}
              subTitle={walletTranslation.noUTXOYetSubTitle}
            />
          </Box>
        }
      />
      <UseCoinWarning />
    </>
  );
}

function UseCoinWarning() {
  const { translations } = useContext(LocalizationContext);
  const { wallet: walletTranslation } = translations;
  const { selection, resolveWarning } = useContext(SelectionContext);
  return (
    <KeeperModal
      visible={!!selection?.pending}
      close={() => resolveWarning(false)}
      title={walletTranslation.useDoNotSpendCoin}
      subTitle={walletTranslation.doNotSpendModalBody}
      buttonText={walletTranslation.useCoin}
      buttonCallback={() => resolveWarning(true)}
      secondaryButtonText={translations.common.cancel}
      secondaryCallback={() => resolveWarning(false)}
      Content={() => null}
    />
  );
}

export default React.memo(UTXOList);

const styles = StyleSheet.create({
  utxoCardContainer: {
    marginVertical: 5,
    borderRadius: 10,
    padding: 6,
    paddingVertical: 5,
    width: '100%',
    paddingTop: hp(15),
    paddingBottom: hp(22),
    paddingHorizontal: wp(20),
  },
  utxoElementWrapper: {
    borderBottomWidth: 1,
    width: '100%',
  },
  utxoInnerView: {
    flexDirection: 'row',
    width: '100%',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  selectionViewWrapper: {
    alignItems: 'center',
  },
  selectionView: {
    borderWidth: 1,
    height: 20,
    width: 20,
    borderRadius: 20,
    alignSelf: 'center',
  },
  rowCenter: {
    flexDirection: 'row',
  },
  amountWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  transactionIdText: {
    fontSize: 14,
    letterSpacing: 0.6,
    marginLeft: 7,
  },
  labelList: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginLeft: 3,
    marginTop: hp(5),
  },
  utxoLabelView: {
    paddingHorizontal: wp(10),
    paddingVertical: wp(2),
    borderRadius: 20,
    marginHorizontal: wp(3),
    marginTop: hp(5),
    alignItems: 'center',
    justifyContent: 'center',
  },
  labelText: {
    fontSize: 11,
    lineHeight: 18,
  },
  addLabelsText: {
    fontSize: 13,
    textAlign: 'left',
    width: '100%',
    marginTop: hp(5),
  },
  transactionNoteText: {
    fontSize: 12,
    letterSpacing: 0.6,
    marginLeft: 7,
    marginTop: hp(10),
  },
  utxoExtraLabel: {
    paddingHorizontal: wp(6),
    paddingVertical: wp(2),
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: hp(10),
  },
  addBtnLabel: {
    paddingHorizontal: wp(7),
    paddingVertical: wp(2),
    borderRadius: 50,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: hp(10),
    marginLeft: hp(5),
  },
  doNotSpendChip: {
    paddingHorizontal: wp(10),
    paddingVertical: wp(3),
    borderRadius: 20,
    backgroundColor: Colors.CrimsonRed,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    marginLeft: 3,
    marginTop: hp(5),
  },
});
