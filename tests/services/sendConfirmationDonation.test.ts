import { TxPriority } from 'src/services/wallets/enums';
import { reviewPriority, showPrioritySelector, validInputs } from 'src/screens/Send/sendReview';

test('only donations hide priority, with LOW as the ordinary default', () => {
  expect(showPrioritySelector(true)).toBe(false);
  expect(showPrioritySelector(false)).toBe(true);
  expect(reviewPriority(false)).toBe(TxPriority.LOW);
  expect(reviewPriority(false, undefined, TxPriority.LOW)).toBe(TxPriority.LOW);
  expect(reviewPriority(false, undefined, TxPriority.HIGH)).toBe(TxPriority.HIGH);
});

test('saved priority wins for cached transactions, with LOW fallback', () => {
  expect(reviewPriority(true, TxPriority.MEDIUM, TxPriority.HIGH)).toBe(TxPriority.MEDIUM);
  expect(reviewPriority(true, TxPriority.CUSTOM)).toBe(TxPriority.CUSTOM);
  expect(reviewPriority(true, undefined, TxPriority.HIGH)).toBe(TxPriority.LOW);
});

test('donation needs a matching restricted selection and original policy', () => {
  const coin = {
    txId: 'fixture',
    vout: 1,
    value: 2000,
    height: 1,
    address: 'a',
    spendability: 'doNotSpend',
  } as const;
  const pool = { confirmedUTXOs: [coin] };
  expect(validInputs(pool, pool, [coin], [coin])).toBe(false);
  expect(validInputs(pool, pool, [coin], [coin], true)).toBe(true);
  const ordinary = { ...coin, spendability: 'spendable' } as const;
  expect(validInputs(pool, pool, [], [coin], true, true)).toBe(false);
  expect(validInputs(pool, pool, [ordinary], [coin], true)).toBe(false);
  expect(validInputs(pool, { confirmedUTXOs: [ordinary] }, [coin], [coin], true)).toBe(false);
  expect(validInputs(pool, pool, [{ ...coin, dustReason: 'initial' }], [coin], true)).toBe(false);
  expect(validInputs(pool, pool, [coin], [coin], true, true)).toBe(true);
  expect(validInputs({}, pool, [coin], [coin], true)).toBe(false);
});
