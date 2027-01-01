import CurrencyKind from 'src/models/enums/CurrencyKind';

jest.doMock('src/store/store', () => ({}));
jest.doMock('src/components/KeeperText', () => 'Text');
jest.doMock('@gluestack-ui/themed-native-base', () => ({ Box: 'Box' }));

const { SatsToBtc, getAmount, getAmt } = require('src/constants/Bitcoin');

test.each([
  [1, '0.00000001'],
  [49, '0.00000049'],
  [99, '0.00000099'],
  [100, 0.000001],
  [123456789, 1.23456789],
  [-1, '-0.00000001'],
  [-49, '-0.00000049'],
  [-99, '-0.00000099'],
  [-100, '-0.000001'],
  [-123456789, '-1.23456789'],
  [2100000000000000, 21000000],
  [Number.MAX_SAFE_INTEGER, '90071992.54740991'],
  [0, 0],
])('displays %s sats as exact plain BTC', (sats, expected) => {
  expect(SatsToBtc(sats)).toBe(expected);
  expect(getAmount(sats)).toBe(expected);
  expect(getAmt(sats, null, 'USD', CurrencyKind.BITCOIN)).toBe(expected);
});

test('keeps sat grouping, numeric zero and two-place fiat balances', () => {
  expect(getAmount(0, true)).toBe(0);
  expect(getAmount(-123456789, true)).toBe('-123,456,789');
  expect(getAmt(123456789, null, 'USD', CurrencyKind.BITCOIN, true)).toBe('123,456,789');
  expect(getAmt(100000000, { USD: { last: 50250 } }, 'USD', CurrencyKind.FIAT)).toBe('50,250.00');
});
