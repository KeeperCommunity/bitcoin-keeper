import React from 'react';
import { ActivityIndicator, StyleSheet, TouchableOpacity, View } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import Colors from 'src/theme/Colors';
import Buttons from 'src/components/Buttons';
import KeeperFooter from 'src/components/KeeperFooter';

jest.mock('@gluestack-ui/themed-native-base', () => {
  const { View, Text } = require('react-native');
  return { Box: View, View, Text, useColorMode: () => ({ colorMode: 'light' }) };
});

function Icon() {
  return <View testID="icon" />;
}

describe('Transaction controls', () => {
  it('keeps the review row sized and blocks both actions until loading ends', () => {
    const primaryCallback = jest.fn();
    const secondaryCallback = jest.fn();
    const review = (loading: boolean) => (
      <Buttons
        primaryText="Broadcast"
        secondaryText="Export"
        primaryCallback={primaryCallback}
        secondaryCallback={secondaryCallback}
        fullWidth
        primaryLoading={loading}
      />
    );
    const screen = render(review(false));
    const primary = () => screen.getByTestId('btn_primaryText');
    const secondary = () => screen.getByTestId('btn_secondaryText');
    const idleWidth = StyleSheet.flatten(primary().props.style).width;
    const idleSecondary = StyleSheet.flatten(secondary().props.style);

    screen.rerender(review(true));
    expect(StyleSheet.flatten(primary().props.style).width).toBe(idleWidth);
    expect(primary().props.accessibilityLabel).toBe('Broadcast');
    expect(primary().props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    expect(screen.getByText('Broadcast')).not.toBeVisible();
    const spinner = screen.UNSAFE_getByType(ActivityIndicator);
    expect(spinner.props.color).toBe(Colors.headerWhite);
    expect(StyleSheet.flatten(spinner.props.style).position).toBe('absolute');
    const hidden = screen.getByText('Export');
    expect(hidden).not.toBeVisible();
    fireEvent.press(hidden);
    expect(screen.queryByTestId('btn_secondaryText')).toBeNull();
    fireEvent.press(primary());
    for (const button of screen.UNSAFE_getAllByType(TouchableOpacity)) {
      expect(button.props.disabled).toBe(true);
      button.props.onPress();
    }
    expect(primaryCallback).not.toHaveBeenCalled();
    expect(secondaryCallback).not.toHaveBeenCalled();

    screen.rerender(review(false));
    expect(screen.queryByTestId('activityIndicator')).toBeNull();
    expect(idleSecondary.alignSelf).toBe('stretch');
    fireEvent.press(secondary());
    fireEvent.press(primary());
    expect(secondaryCallback).toHaveBeenCalledTimes(1);
    expect(primaryCallback).toHaveBeenCalledTimes(1);
  });

  it('keeps a lone full-width action and omits a null secondary target', () => {
    const screen = render(<Buttons fullWidth primaryText="Scan" secondaryText={null} />);
    expect(screen.queryByTestId('btn_secondaryText')).toBeNull();
    expect(StyleSheet.flatten(screen.getByTestId('btn_primaryText').props.style).width).toBe(
      '100%'
    );
  });

  it('preserves explicit width, icons and a custom spinner color', () => {
    const screen = render(
      <Buttons
        primaryText="Send"
        width={120}
        LeftIcon={Icon}
        primaryTextColor="#abc"
        primaryLoading
      />
    );
    expect(StyleSheet.flatten(screen.getByTestId('btn_primaryText').props.style).width).toBe(120);
    expect(screen.getByTestId('icon')).not.toBeVisible();
    expect(screen.UNSAFE_getByType(ActivityIndicator).props.color).toBe('#abc');
  });

  it('blocks both actions without dimming when disableNoOverlay is set', () => {
    const onPress = jest.fn();
    const screen = render(
      <Buttons
        primaryText="Send"
        secondaryText="Cancel"
        primaryCallback={onPress}
        secondaryCallback={onPress}
        disableNoOverlay
      />
    );
    for (const button of screen.UNSAFE_getAllByType(TouchableOpacity)) {
      expect(button.props.disabled).toBe(true);
      button.props.onPress();
      expect(StyleSheet.flatten(button.props.style).opacity).not.toBe(0.5);
      fireEvent.press(button);
    }
    expect(onPress).not.toHaveBeenCalled();
  });

  it('keeps each visible footer label and icon in one independently enabled target', () => {
    const select = jest.fn();
    const donate = jest.fn();
    const screen = render(
      <KeeperFooter
        items={[
          { text: 'Select to Send', Icon: View, onPress: select, disabled: true },
          { text: 'Hidden', Icon: View, onPress: select, hideItem: true },
          { text: 'Donate Dust', Icon: View, onPress: donate },
        ]}
      />
    );
    expect(screen.queryByTestId('btn_Hidden')).toBeNull();
    const disabled = screen.getByTestId('btn_Select to Send');
    expect(disabled.props.accessibilityRole).toBe('button');
    expect(disabled.props.accessibilityState.disabled).toBe(true);
    expect(screen.UNSAFE_getAllByType(TouchableOpacity)[0].props.onPress).toBeUndefined();
    fireEvent.press(disabled);
    const label = screen.getByText('Donate Dust');
    expect(StyleSheet.flatten(label.props.style).maxWidth).toBe('100%');
    fireEvent.press(label);
    expect(select).not.toHaveBeenCalled();
    expect(donate).toHaveBeenCalledTimes(1);
  });
});
