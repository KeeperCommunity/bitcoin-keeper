import { useState } from 'react';
import useExchangeRates from 'src/hooks/useExchangeRates';
import CurrencyKind from 'src/models/enums/CurrencyKind';
import { useAppSelector } from 'src/store/hooks';
import useCurrencyCode from 'src/store/hooks/state-selectors/useCurrencyCode';
import {
  MAX_SATS,
  btcToSatsExact,
  fiatToSatsExact,
  satsToBtcText,
  satsToFiatText,
} from 'src/utils/bitcoinAmount';

type Entry = { text: string; unit: string; sats: number | null };

function keypadText(current: string, key: string, places: number) {
  if (key === 'x') return current.slice(0, -1) || '0';
  if (key === '.') return places && !current.includes('.') ? `${current}.` : null;
  if (!/^\d$/.test(key)) return null;
  const fraction = current.split('.')[1];
  if (fraction !== undefined && fraction.length >= places) return null;
  return current === '0' ? key : current + key;
}

// Keep the keypad text (including a trailing decimal point) only for its original
// unit. A switch, price update or rerender must never reparse a rounded display.
export function useAmountInput() {
  const { currencyKind, satsEnabled } = useAppSelector((state) => state.settings);
  const [localCurrencyKind, setLocalCurrencyKind] = useState(currencyKind);
  const [entry, setEntry] = useState<Entry>(null);
  const currencyCode = useCurrencyCode();
  const rate = useExchangeRates()?.[currencyCode]?.last;
  const fiat = localCurrencyKind === CurrencyKind.FIAT;
  const unit = fiat ? `fiat:${currencyCode}` : satsEnabled ? 'sats' : 'BTC';

  function getInput(overrideSats?: number) {
    const value = overrideSats ?? (entry ? entry.sats : 0);
    const sats = Number.isSafeInteger(value) && value >= 0 && value <= MAX_SATS ? value : null;
    const bitcoinText = sats == null ? null : satsEnabled ? String(sats) : satsToBtcText(sats);
    const fiatText = sats === 0 ? '0' : satsToFiatText(sats, rate);
    const editing = overrideSats == null && entry?.unit === unit;
    const amount = editing ? entry.text : fiat ? fiatText : bitcoinText;
    const equivalentAmount = fiat ? bitcoinText : fiatText;

    function onPressNumber(key: string) {
      const text = keypadText(amount ?? '0', key, fiat ? 2 : satsEnabled ? 0 : 8);
      if (text === null) return false;
      const digits = text.replace(/\.$/, '');
      let next: number | null = 0;
      if (/[1-9]/.test(digits)) {
        if (fiat) next = fiatToSatsExact(digits, rate) || null;
        else next = satsEnabled ? Number(digits) : btcToSatsExact(digits);
      }
      setEntry({ unit, text, sats: next });
      return true;
    }

    return {
      sats,
      onPressNumber,
      details: {
        amount,
        equivalentAmount,
        satsEnabled,
        currencyCode,
        localCurrencyKind,
        setLocalCurrencyKind,
      },
    };
  }

  return { getInput, entry, setEntry, satsEnabled, localCurrencyKind };
}
