import { renderHook } from '@testing-library/react-native';
import useUTXOSpendability from 'src/hooks/useUTXOSpendability';
import type { UTXO } from 'src/services/wallets/interfaces';
import type { Wallet } from 'src/services/wallets/interfaces/wallet';

const unclassified: UTXO = {
  txId: 'tx1',
  vout: 0,
  value: 10000,
  address: 'a1',
  height: 100,
};
const spendable: UTXO = { ...unclassified, spendability: 'spendable' };
const blocked: UTXO = { ...spendable, vout: 1, spendability: 'doNotSpend' };

function wallet(specs: Partial<Pick<Wallet['specs'], 'confirmedUTXOs' | 'unconfirmedUTXOs'>>) {
  return { specs } as Wallet;
}

function renderSpendability(initialProps: Wallet | null) {
  return renderHook(useUTXOSpendability, { initialProps });
}

describe('useUTXOSpendability', () => {
  it('distinguishes confirmed outputs by index and returns null for unknown outpoints', () => {
    const { result } = renderSpendability(wallet({ confirmedUTXOs: [spendable, blocked] }));
    expect(result.current.hasDoNotSpendUTXOs).toBe(true);
    expect(result.current.getSpendability('tx1', 0)).toBe('spendable');
    expect(result.current.getSpendability('tx1', 1)).toBe('doNotSpend');
    expect(result.current.getSpendability('tx1', 2)).toBeNull();
    expect(result.current.getSpendability('other', 0)).toBeNull();
  });

  it('refreshes flags and lookups after an immutable wallet update', () => {
    const pending = { ...blocked, txId: 'tx2', height: 0 };
    const { result, rerender } = renderSpendability(
      wallet({ confirmedUTXOs: [spendable], unconfirmedUTXOs: [pending] })
    );
    expect(result.current.getSpendability('tx1', 0)).toBe('spendable');
    expect(result.current.hasDoNotSpendUTXOs).toBe(true);
    expect(result.current.getSpendability('tx2', 1)).toBe('doNotSpend');

    rerender(wallet({ confirmedUTXOs: [{ ...blocked, txId: 'tx2', spendability: 'spendable' }] }));
    expect(result.current.hasDoNotSpendUTXOs).toBe(false);
    expect(result.current.getSpendability('tx2', 1)).toBe('spendable');
    expect(result.current.getSpendability('tx1', 0)).toBeNull();
  });

  it.each<[string, Wallet | null]>([
    ['null wallet', null],
    ['missing specs', {} as Wallet],
    ['missing lists', wallet({})],
    ['missing spendability', wallet({ confirmedUTXOs: [unclassified] })],
  ])('returns false and null for %s', (_, data) => {
    const { result } = renderSpendability(data);
    expect(result.current.hasDoNotSpendUTXOs).toBe(false);
    expect(result.current.getSpendability('tx1', 0)).toBeNull();
  });
});
