import {
  btcToSatsExact,
  fiatToSatsExact,
  satsToBtcText,
  satsToFiatText,
} from 'src/utils/bitcoinAmount';

test.each([
  ['0', 0],
  ['0.00000001', 1],
  ['0.00000099', 99],
  ['0.00007', 7000],
  ['0.00007001', 7001],
  ['1.00000001', 100000001],
  ['20999999.99999999', 2099999999999999],
  ['21000000', 2100000000000000],
] as const)('plain BTC %s round trips in integer sats', (text, sats) => {
  expect(btcToSatsExact(text)).toBe(sats);
  expect(btcToSatsExact(Number(text))).toBe(sats);
  expect(satsToBtcText(sats)).toBe(text);
});

test('signed formatting, significant digits and safe integer bounds', () => {
  expect(btcToSatsExact('0.00007000')).toBe(7000);
  expect(satsToBtcText(-1)).toBe('-0.00000001');
  expect(satsToBtcText(-Number.MAX_SAFE_INTEGER)).toBe('-90071992.54740991');
  for (const sats of [0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => satsToBtcText(sats)).toThrow();
  }
});

test.each([
  '',
  ' ',
  '1 ',
  '1,000',
  '+1',
  '-1',
  '1e-8',
  '0x10',
  '1.',
  '.1',
  '1.2.3',
  NaN,
  Infinity,
  -1,
])('rejects invalid decimal %p', (value) => {
  expect(btcToSatsExact(value)).toBeNull();
  expect(fiatToSatsExact(value, 1)).toBeNull();
  expect(fiatToSatsExact(1, value)).toBeNull();
});

test('rejects overprecision even if Number would round to a valid amount', () => {
  for (const value of ['0.000070000', '1.00000000000000001', 1e-9, '21000000.00000001']) {
    expect(btcToSatsExact(value)).toBeNull();
  }
});

test('fiat conversion rounds only once at the half-sat boundary', () => {
  expect(fiatToSatsExact('0', 61700)).toBe(0);
  expect(fiatToSatsExact('4.32', 61700)).toBe(7002);
  expect(satsToFiatText(7000, 61700)).toBe('4.32');
  expect(satsToFiatText(1, 61700)).toBe('0.00');
  expect(fiatToSatsExact('0.00999999999999999999', '2000000')).toBe(0);
  expect(fiatToSatsExact('0.01', '2000000')).toBe(1);
  expect(fiatToSatsExact('0.03', '2000000')).toBe(2);
  expect(fiatToSatsExact('0.0000000125', '2.5')).toBe(1);
  expect(fiatToSatsExact(1, 0)).toBeNull();
  expect(fiatToSatsExact('2100000', '0.1')).toBe(2100000000000000);
  expect(fiatToSatsExact('2100000.000000001', '0.1')).toBeNull();
});
