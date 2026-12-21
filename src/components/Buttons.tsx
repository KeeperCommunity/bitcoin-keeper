import React from 'react';
import { StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { View, Box, useColorMode } from '@gluestack-ui/themed-native-base';
import { hp, wp } from 'src/constants/responsive';
import Text from 'src/components/KeeperText';
import Colors from 'src/theme/Colors';

function Buttons({
  primaryText = '',
  secondaryText = '',
  primaryCallback = () => {},
  secondaryCallback = () => {},
  primaryDisable = false,
  secondaryDisable = false,
  primaryLoading = false,
  paddingHorizontal = wp(40),
  paddingVertical = hp(15),
  activeOpacity = 0.5,
  width = null,
  fullWidth = false,
  primaryBackgroundColor = null,
  primaryTextColor = null,
  secondaryTextColor = null,
  SecondaryIcon = null,
  LeftIcon = null,
  RightIcon = null,
  borderRadius = 10,
  primaryFontWeight = 'bold',
  disableNoOverlay = false,
  primaryBorderColor = null,
  border = 1,
}) {
  const { colorMode } = useColorMode();

  const primaryDisabled = primaryDisable || disableNoOverlay || primaryLoading;
  const secondaryDisabled = secondaryDisable || disableNoOverlay || primaryLoading;
  const primaryWidth = fullWidth && !secondaryText ? '100%' : width;
  const defaultTextColor = `${colorMode}.buttonText`;
  // Native ActivityIndicator needs the palette value behind the Gluestack token.
  const defaultSpinnerColor = colorMode === 'dark' ? Colors.bodyText : Colors.headerWhite;
  const spinnerColor =
    primaryTextColor && primaryTextColor !== defaultTextColor
      ? primaryTextColor
      : defaultSpinnerColor;

  const onPrimaryInteraction = () => {
    if (!primaryDisabled) primaryCallback();
  };

  const onSecondaryInteraction = () => {
    if (!secondaryDisabled) secondaryCallback();
  };

  const getPrimaryButton = () => (
    <TouchableOpacity
      onPress={onPrimaryInteraction}
      disabled={primaryDisabled}
      accessibilityRole="button"
      accessibilityLabel={primaryText}
      accessibilityState={{ disabled: primaryDisabled, busy: primaryLoading }}
      activeOpacity={activeOpacity}
      testID="btn_primaryText"
      style={[{ width: primaryWidth }, !!secondaryText && !width && styles.shrink]}
    >
      <Box
        style={[
          styles.createBtn,
          primaryDisable && styles.disabled,
          {
            paddingHorizontal: width ? 0 : paddingHorizontal,
            paddingVertical,
            width,
            borderRadius,
            borderWidth: border,
            borderColor: primaryBorderColor || 'transparent',
          },
        ]}
        backgroundColor={primaryBackgroundColor || `${colorMode}.pantoneGreen`}
      >
        {/* Keep the label and icons in layout while the spinner is visible. */}
        <View style={[styles.content, primaryLoading && styles.hidden]}>
          {LeftIcon && <LeftIcon />}
          <Text
            numberOfLines={1}
            style={styles.btnText}
            color={primaryTextColor || defaultTextColor}
            fontWeight={primaryFontWeight}
          >
            {primaryText}
          </Text>
          {RightIcon && <RightIcon />}
        </View>
        {primaryLoading && (
          <ActivityIndicator
            testID="activityIndicator"
            style={StyleSheet.absoluteFill}
            size={hp(20)}
            color={spinnerColor}
          />
        )}
      </Box>
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>
      {!!secondaryText && (
        <TouchableOpacity
          style={[
            styles.cancelBtn,
            !!primaryText && styles.paired,
            secondaryDisable && styles.disabled,
            primaryLoading && styles.hidden,
            { borderRadius },
          ]}
          onPress={onSecondaryInteraction}
          disabled={secondaryDisabled}
          accessibilityRole="button"
          accessibilityLabel={secondaryText}
          accessibilityState={{ disabled: secondaryDisabled }}
          accessible={!primaryLoading}
          aria-hidden={primaryLoading}
          activeOpacity={0.5}
          testID={primaryLoading ? undefined : 'btn_secondaryText'}
        >
          {SecondaryIcon && <Box>{SecondaryIcon}</Box>}
          <Text
            numberOfLines={1}
            medium
            style={styles.btnText}
            color={secondaryTextColor || `${colorMode}.greenText`}
          >
            {secondaryText}
          </Text>
        </TouchableOpacity>
      )}
      {primaryText ? getPrimaryButton() : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  createBtn: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  content: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '100%',
  },
  shrink: {
    flexShrink: 1,
  },
  disabled: {
    opacity: 0.5,
  },
  hidden: {
    opacity: 0,
  },
  paired: {
    alignSelf: 'stretch',
    marginRight: wp(20),
  },
  cancelBtn: {
    minWidth: 44,
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  btnText: {
    fontSize: 14,
    flexShrink: 1,
  },
});

export default Buttons;
