import React from 'react';
import { fireEvent, render } from 'src/utils/test-utils';
import UTXOFooter from 'src/components/UTXOsComponents/UTXOFooter';
import type { UTXO } from 'src/services/wallets/interfaces';

jest.mock('src/assets/images/send-green.svg', () => 'SendGreen');
jest.mock('src/assets/images/send-white.svg', () => 'SendWhite');

jest.mock('src/context/Localization/LocContext', () => {
  const { createContext } = require('react');
  const translations = { wallet: { selectToSend: 'Select to Send', donateDust: 'Donate Dust' } };
  return { LocalizationContext: createContext({ translations }) };
});

const spendable: UTXO = {
  txId: 'tx1',
  vout: 0,
  value: 10000,
  address: 'a1',
  height: 100,
  spendability: 'spendable',
};
const dust: UTXO = { ...spendable, vout: 1, value: 300, spendability: 'doNotSpend' };

function renderFooter(utxos: UTXO[], doNotSpendUTXOs: UTXO[], enableSelection = false) {
  const setEnableSelection = jest.fn();
  const onDonateDust = jest.fn();
  const view = render(
    <UTXOFooter
      wallet={null}
      setEnableSelection={setEnableSelection}
      enableSelection={enableSelection}
      utxos={utxos}
      doNotSpendUTXOs={doNotSpendUTXOs}
      onDonateDust={onDonateDust}
    />
  );
  return { ...view, setEnableSelection, onDonateDust };
}

describe('UTXOFooter', () => {
  it.each([false, true])('toggles selection from %s without donating', (enabled) => {
    const { getByTestId, setEnableSelection, onDonateDust } = renderFooter(
      [spendable, dust],
      [dust],
      enabled
    );
    const select = getByTestId('btn_Select to Send');
    expect(select).toBeEnabled();
    fireEvent.press(select);
    expect(setEnableSelection).toHaveBeenCalledTimes(1);
    expect(setEnableSelection).toHaveBeenCalledWith(!enabled);
    expect(onDonateDust).not.toHaveBeenCalled();
  });

  it('disables Select to Send when there are no outputs', () => {
    const { getByTestId, setEnableSelection, onDonateDust } = renderFooter([], []);
    const select = getByTestId('btn_Select to Send');
    expect(select).toBeDisabled();
    fireEvent.press(select);
    expect(setEnableSelection).not.toHaveBeenCalled();
    expect(onDonateDust).not.toHaveBeenCalled();
  });

  it('shows Donate Dust for blocked outputs and invokes only the donation callback', () => {
    const { getByTestId, setEnableSelection, onDonateDust } = renderFooter(
      [spendable, dust],
      [dust]
    );
    const donate = getByTestId('btn_Donate Dust');
    expect(donate).toBeEnabled();
    fireEvent.press(donate);
    expect(onDonateDust).toHaveBeenCalledTimes(1);
    expect(setEnableSelection).not.toHaveBeenCalled();
  });

  it('hides Donate Dust for an empty list', () => {
    expect(renderFooter([spendable], []).queryByTestId('btn_Donate Dust')).toBeNull();
  });

  it('hides Donate Dust when the list is omitted', () => {
    const { getByTestId, queryByTestId } = render(
      <UTXOFooter
        wallet={null}
        setEnableSelection={jest.fn()}
        enableSelection={false}
        utxos={[spendable]}
      />
    );
    expect(getByTestId('btn_Select to Send')).toBeEnabled();
    expect(queryByTestId('btn_Donate Dust')).toBeNull();
  });
});
