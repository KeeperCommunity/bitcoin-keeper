import React from 'react';
import { TextInput } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import Clipboard from '@react-native-clipboard/clipboard';
import App from './App';
import { checks } from './verify';

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: 'Provider',
  SafeAreaView: 'SafeArea',
}));
jest.mock('@react-native-clipboard/clipboard', () => ({ setString: jest.fn() }));

jest.setTimeout(60000);
test('separate approval, cancel and public-only copy', async () => {
  let view;
  await act(async () => {
    view = renderer.create(<App />);
  });
  function button(label) {
    return view.root.findAll(
      (node) => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function'
    )[0];
  }
  async function tap(label) {
    await act(async () => button(label).props.onPress());
  }
  async function submit(text) {
    await act(async () => view.root.findByType(TextInput).props.onChangeText(text));
    await tap('Ask');
  }
  await submit('Report a bug.');
  expect(button('Simulate public submission')).toBeUndefined();
  await tap('Review public draft');
  expect(button('Simulate public submission')).toBeDefined();
  await tap('Cancel');
  expect(button('Simulate public submission')).toBeUndefined();
  await submit('Prepare a transaction for 100,000 sats.');
  await tap('Preview draft');
  await tap('Offline signing example');
  expect(button('Simulate broadcast')).toBeUndefined();
  await tap('Simulate signing');
  await tap('Broadcast a signed example');
  await tap('Simulate broadcast');
  await submit('verify privacy');
  expect(Clipboard.setString).not.toHaveBeenCalled();
  await tap(checks[3].question);
  await tap('Copy source link');
  expect(Clipboard.setString).toHaveBeenCalledWith(checks[3].url);
  await tap('Copy public prompt');
  expect(Clipboard.setString).toHaveBeenCalledWith(checks[3].prompt);
  await act(async () => view.unmount());
});
