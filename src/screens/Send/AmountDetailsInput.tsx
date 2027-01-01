import React, { useContext } from 'react';
import { Box, Pressable, useColorMode } from '@gluestack-ui/themed-native-base';
import { StyleSheet } from 'react-native';
import Text from 'src/components/KeeperText';
import { hp, wp } from 'src/constants/responsive';
import { numberWithCommas } from 'src/utils/utilities';
import CurrencyKind from 'src/models/enums/CurrencyKind';
import EquivalentGreen from 'src/assets/images/equivalent-green.svg';
import EquivalentGrey from 'src/assets/images/equivalent-grey.svg';
import SwitchArrowsWhite from 'src/assets/images/switch-arrows-white.svg';
import SwitchArrowGreen from 'src/assets/images/switch-arrows-green.svg';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import { setCurrencyKind } from 'src/store/reducers/settings';
import { useDispatch } from 'react-redux';

const AmountDetailsInput = ({
  amount,
  equivalentAmount,
  satsEnabled,
  handleSendMax = null,
  currencyCode,
  localCurrencyKind,
  setLocalCurrencyKind,
}) => {
  const { colorMode } = useColorMode();
  const isDarkMode = colorMode === 'dark';
  const { translations } = useContext(LocalizationContext);
  const { common } = translations;
  const dispatch = useDispatch();

  const fiat = localCurrencyKind === CurrencyKind.FIAT;
  const bitcoinUnit = satsEnabled ? 'SATS' : 'BTC';
  const format = (text: string, isFiat: boolean) => {
    if (text == null) return '—';
    return isFiat || satsEnabled ? numberWithCommas(text) : text;
  };

  const handleSwitch = () => {
    const next = fiat ? CurrencyKind.BITCOIN : CurrencyKind.FIAT;
    setLocalCurrencyKind(next);
    dispatch(setCurrencyKind(next));
  };

  return (
    <Box style={styles.bottomContainer}>
      <Box style={styles.amountDetailsContainer}>
        <Box style={styles.amountDetailsWrapper}>
          <Box style={styles.amtDetailsTitleWrapper}>
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              style={[styles.amountText, styles.value]}
              color={`${colorMode}.black`}
            >
              {format(amount, fiat)}
            </Text>
            <Text style={styles.amountText} color={`${colorMode}.greenText`}>
              {fiat ? currencyCode : bitcoinUnit}
            </Text>
          </Box>

          <Box style={styles.equivalentAmtDetailsTitleWrapper}>
            {isDarkMode ? <EquivalentGrey /> : <EquivalentGreen />}
            <Text style={styles.equivalentAmountText} color={`${colorMode}.greenishGreyText`}>
              {fiat ? bitcoinUnit : currencyCode}
            </Text>
            <Text style={styles.equivalentAmountText} color={`${colorMode}.greenishGreyText`}>
              {format(equivalentAmount, !fiat)}
            </Text>
          </Box>
          {handleSendMax && (
            <Pressable
              onPress={handleSendMax}
              backgroundColor={`${colorMode}.brownBackground`}
              style={styles.sendMaxWrapper}
              testID="btn_sendMax"
            >
              <Text
                testID="text_sendmax"
                color={`${colorMode}.buttonText`}
                style={styles.sendMaxText}
              >
                {common.sendMax}
              </Text>
            </Pressable>
          )}
        </Box>
      </Box>
      <Pressable
        testID="switch_amount_unit"
        style={styles.switchButtonWrapper}
        onPress={handleSwitch}
      >
        <Box
          style={styles.switchButton}
          backgroundColor={`${colorMode}.textInputBackground`}
          borderColor={`${colorMode}.dullGreyBorder`}
        >
          {isDarkMode ? <SwitchArrowsWhite /> : <SwitchArrowGreen />}
        </Box>
      </Pressable>
    </Box>
  );
};

const styles = StyleSheet.create({
  bottomContainer: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  amountDetailsContainer: {
    marginTop: hp(30),
    width: '100%',
    height: hp(120),
  },
  amountDetailsWrapper: {
    alignSelf: 'center',
    height: hp(120),
    width: '100%',
  },
  amtDetailsTitleWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 11,
  },
  equivalentAmtDetailsTitleWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    marginTop: hp(10),
    gap: 5,
  },
  value: {
    flexShrink: 1,
    maxWidth: '62%',
  },
  amountText: {
    textAlign: 'center',
    fontSize: 32,
    lineHeight: 38,
  },
  equivalentAmountText: {
    textAlign: 'center',
    fontSize: 14,
    lineHeight: 20,
  },
  sendMaxWrapper: {
    width: wp(85),
    alignSelf: 'center',
    marginTop: hp(20),
    paddingHorizontal: hp(12),
    paddingVertical: hp(3),
    borderRadius: 5,
  },
  sendMaxText: {
    textAlign: 'center',
    fontSize: 11,
  },
  switchButtonWrapper: {
    position: 'absolute',
    left: '90%',
    top: '17%',
  },
  switchButton: {
    alignItems: 'center',
    justifyContent: 'center',
    width: wp(34),
    height: hp(39),
    borderRadius: 7,
    borderWidth: 1,
  },
});

export default AmountDetailsInput;
