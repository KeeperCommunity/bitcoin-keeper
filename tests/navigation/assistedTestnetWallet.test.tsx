import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import AssistedTestnetWallet from 'src/screens/AddWalletScreen/AssistedTestnetWallet';
import { openDeviceWalletNode } from 'src/services/assistedMultisig/deviceWalletNode';
import { exportTrialDocument } from 'src/services/assistedMultisig/deviceDocuments';
import { AssistedWalletSpendSizeError } from 'src/services/assistedMultisig/walletTransaction';
import {
  createAssistedWalletOperations,
  type AssistedWalletAccess,
} from 'src/services/assistedMultisig/walletOperations';

jest.mock('src/services/assistedMultisig/deviceWalletNode', () => ({
  openDeviceWalletNode: jest.fn(),
}));
jest.mock('src/services/assistedMultisig/walletOperations', () => ({
  createAssistedWalletOperations: jest.fn(),
}));
jest.mock('src/services/assistedMultisig/deviceDocuments', () => ({
  exportTrialDocument: jest.fn(),
  selectTrialDocument: jest.fn(),
}));

const coin = { id: 'fixture:0', satoshis: 25_000, height: 112 };
const reviewed = Object.freeze({
  recipient: 'reviewed-recipient',
  amountSats: 20_000,
  feeSats: 500,
  inputSats: coin.satoshis,
  coinIds: [coin.id],
  change: { address: 'reviewed-change', satoshis: 4500, index: 0 },
});

function show(
  mode: 'enrolled' | 'recovery' = 'enrolled',
  inventory: { coins: (typeof coin)[]; oversizedCoins: (typeof coin)[] } = {
    coins: [coin],
    oversizedCoins: [],
  }
) {
  const key = {
    masterFingerprint: 'AABBCCDD',
    derivationPath: "m/48'/1'/0'/2'",
    xpub: 'public-fixture',
  };
  const access = {
    mode,
    isCurrent: () => true,
    policy: { mobile: key, hardware: key, server: key },
  } as AssistedWalletAccess;
  const signed = { txid: 'fixture-transaction-id', secondSigner: 'server' };
  const operations = {
    sync: jest.fn(async () => ({
      receiveAddress: mode === 'enrolled' ? 'reviewed-receive' : null,
      ...inventory,
    })),
    review: jest.fn(async () => reviewed),
    signWithServer: jest.fn(async () => signed),
    broadcast: jest.fn(async () => signed.txid),
    close: jest.fn(),
    discard: jest.fn(),
  };
  (createAssistedWalletOperations as jest.Mock).mockReturnValue(operations);
  (openDeviceWalletNode as jest.Mock).mockResolvedValue({});
  const onExit = jest.fn();
  return {
    ...render(<AssistedTestnetWallet access={access} onExit={onExit} />),
    operations,
    signed,
    onExit,
  };
}

it('shows the sync result and requires separate review, signing and broadcast actions', async () => {
  const screen = show();
  expect(screen.queryByLabelText('Testnet4 receive address')).toBeNull();
  await act(async () => {
    fireEvent.press(screen.getByText('Sync Testnet4 wallet'));
  });
  expect(screen.getByLabelText('Testnet4 receive address')).toBeTruthy();
  fireEvent.press(screen.getByRole('checkbox'));
  fireEvent.changeText(screen.getByLabelText('Testnet4 recipient address'), reviewed.recipient);
  fireEvent.changeText(screen.getByLabelText('Recipient amount in satoshis'), '20000');
  fireEvent.changeText(screen.getByLabelText('Transaction fee in satoshis'), '500');
  await act(async () => {
    fireEvent.press(screen.getByText('Review payment'));
  });
  expect(screen.getByText('Fee 500 sats')).toBeTruthy();
  expect(screen.operations.review).toHaveBeenCalledWith({
    recipient: reviewed.recipient,
    amountSats: 20_000,
    feeSats: 500,
    coinIds: [coin.id],
  });
  expect(screen.operations.signWithServer).not.toHaveBeenCalled();
  fireEvent.changeText(screen.getByLabelText('Current authenticator code'), '012345');
  await act(async () => {
    fireEvent.press(screen.getByText('Approve and sign with Server Key'));
  });
  expect(screen.getByText('Broadcast to Testnet4')).toBeTruthy();
  expect(screen.operations.signWithServer).toHaveBeenCalledWith(reviewed, '012345');
  expect(screen.operations.broadcast).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.press(screen.getByText('Broadcast to Testnet4'));
  });
  expect(screen.operations.broadcast).toHaveBeenCalledWith(reviewed, screen.signed);
  expect(screen.getByText('Testnet4 transaction fixture-transaction-id')).toBeTruthy();
});

it('keeps recovery limited to existing coins and Coldcard signing', async () => {
  const screen = show('recovery');
  await act(async () => {
    fireEvent.press(screen.getByText('Sync Testnet4 wallet'));
  });
  expect(screen.getByRole('checkbox')).toBeTruthy();
  expect(screen.queryByLabelText('Testnet4 receive address')).toBeNull();
  expect(screen.queryByLabelText('Recipient amount in satoshis')).toBeNull();
  fireEvent.press(screen.getByRole('checkbox'));
  fireEvent.changeText(screen.getByLabelText('Testnet4 recipient address'), 'recover-here');
  fireEvent.changeText(screen.getByLabelText('Transaction fee in satoshis'), '500');
  await act(async () => {
    fireEvent.press(screen.getByText('Review payment'));
  });
  expect(screen.getByText('Approve and export PSBT to Coldcard')).toBeTruthy();
  expect(screen.queryByText('Approve and sign with Server Key')).toBeNull();
  expect(screen.operations.review).toHaveBeenCalledWith({
    recipient: 'recover-here',
    amountSats: 24_500,
    feeSats: 500,
    coinIds: [coin.id],
  });
});

it('explains unavailable coins in recovery without treating them as an empty wallet', async () => {
  const screen = show('recovery', { coins: [], oversizedCoins: [{ ...coin, id: 'large:0' }] });
  await act(async () => {
    fireEvent.press(screen.getByText('Sync Testnet4 wallet'));
  });
  expect(screen.getByText('Confirmed coins above the trial PSBT size limit')).toBeTruthy();
  expect(screen.getByText('25000 sats · large:0 · unavailable to select')).toBeTruthy();
  expect(screen.queryByText('No confirmed coins available.')).toBeNull();
  expect(screen.queryByRole('checkbox')).toBeNull();
});

it('explains when selected coins will not fit together in one PSBT', async () => {
  const screen = show();
  await act(async () => {
    fireEvent.press(screen.getByText('Sync Testnet4 wallet'));
  });
  fireEvent.press(screen.getByRole('checkbox'));
  fireEvent.changeText(screen.getByLabelText('Testnet4 recipient address'), 'test recipient');
  fireEvent.changeText(screen.getByLabelText('Recipient amount in satoshis'), '20000');
  fireEvent.changeText(screen.getByLabelText('Transaction fee in satoshis'), '500');
  screen.operations.review.mockRejectedValueOnce(new AssistedWalletSpendSizeError());
  await act(async () => {
    fireEvent.press(screen.getByText('Review payment'));
  });
  expect(
    screen.getByText('The payment PSBT is too large for this trial. Select fewer eligible coins.')
  ).toBeTruthy();
  expect(screen.queryByText('Review Testnet4 payment')).toBeNull();
});

it('revokes the active export lease immediately when the wallet closes', async () => {
  const screen = show();
  await act(async () => {
    fireEvent.press(screen.getByText('Sync Testnet4 wallet'));
  });
  let complete!: () => void;
  (exportTrialDocument as jest.Mock).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        complete = resolve;
      })
  );
  fireEvent.press(screen.getByText('Export Coldcard wallet configuration'));
  const calls = (exportTrialDocument as jest.Mock).mock.calls;
  const [, , options] = calls[calls.length - 1];
  expect(options.isCurrent()).toBe(true);
  fireEvent.press(screen.getByText('Close wallet'));
  expect(options.isCurrent()).toBe(false);
  await act(async () => {
    complete();
  });
  expect(screen.onExit).toHaveBeenCalledTimes(1);
});
