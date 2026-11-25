import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import OfflineAssistedRecovery from 'src/screens/NewKeeperAppScreen/OfflineAssistedRecovery';
import { selectTrialDocument } from 'src/services/assistedMultisig/deviceDocuments';
import {
  canStartOfflineTrialRecovery,
  withOfflineTrialAccountProof,
} from 'src/services/assistedMultisig/offlineAccountRecovery';

jest.mock('src/services/assistedMultisig/deviceDocuments', () => ({
  selectTrialDocument: jest.fn(),
}));
jest.mock('src/services/assistedMultisig/offlineAccountRecovery', () => ({
  canStartOfflineTrialRecovery: jest.fn(),
  withOfflineTrialAccountProof: jest.fn(),
}));
jest.mock('src/store/sagas/storage', () => ({ setupKeeperAppWorker: jest.fn() }));
jest.mock('src/store/store', () => ({ store: { dispatch: jest.fn(), getState: jest.fn() } }));

test('owner selects both documents before confirming and wrong material stays on the recovery form', async () => {
  (canStartOfflineTrialRecovery as jest.Mock).mockReturnValue(true);
  (withOfflineTrialAccountProof as jest.Mock).mockRejectedValue(
    new Error('wrong disposable input')
  );
  (selectTrialDocument as jest.Mock)
    .mockResolvedValueOnce('public-approval')
    .mockResolvedValueOnce('encrypted-file');
  const ready = jest.fn();
  const screen = render(
    <OfflineAssistedRecovery isFocused={() => true} onClose={() => {}} onReady={ready} />
  );
  fireEvent.changeText(
    screen.getByLabelText('Original Keeper recovery phrase'),
    'disposable fixture'
  );
  fireEvent.changeText(
    screen.getByLabelText('Independent Assisted wallet descriptor'),
    'public descriptor'
  );
  fireEvent.changeText(
    screen.getByLabelText('Mobile backup recovery credential'),
    'test credential'
  );
  await act(async () => {
    await fireEvent.press(screen.getByText('Choose reviewed account approval'));
  });
  expect(selectTrialDocument).toHaveBeenCalledWith(8192);
  await waitFor(() => expect(screen.getByText('Replace reviewed account approval')).toBeTruthy());
  await act(async () => {
    await fireEvent.press(screen.getByText('Choose encrypted Mobile Key file'));
  });
  await waitFor(() => expect(screen.getByText('Replace encrypted Mobile Key file')).toBeTruthy());
  expect(withOfflineTrialAccountProof).not.toHaveBeenCalled();
  await act(async () => {
    await fireEvent.press(screen.getByText('Verify files and recover original account'));
  });
  await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
  expect(withOfflineTrialAccountProof).toHaveBeenCalledWith(
    {
      mnemonic: 'disposable fixture',
      descriptor: 'public descriptor',
      credential: 'test credential',
      approval: 'public-approval',
      backup: 'encrypted-file',
    },
    expect.any(Function),
    expect.any(Function)
  );
  expect(ready).not.toHaveBeenCalled();
  expect(screen.queryByText('wrong disposable input')).toBeNull();
  const lease = (withOfflineTrialAccountProof as jest.Mock).mock.calls[0][1];
  screen.unmount();
  expect(lease()).toBe(false);
});
