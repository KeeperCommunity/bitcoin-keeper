import { decodePaymentURI, generatePaymentURI } from 'src/services/wallets/operations/paymentURI';

test.each([
  ['0.00000001', 1],
  ['0.00000099', 99],
  ['0.00007', 7000],
  ['0.00007001', 7001],
] as const)('encodes %s without exponent notation', (amount, sats) => {
  const { paymentURI } = generatePaymentURI('fixture', { amount: Number(amount) });
  expect(paymentURI).toBe('bitcoin:fixture?amount=' + amount);
  expect(decodePaymentURI(paymentURI).amountSats).toBe(sats);
});

test('keeps the original destination and metadata with and without amount', () => {
  const uri = 'BITCOIN:MiXeD?label=BITCOIN%20shop&message=tea%20%26%20cake';
  const options = { label: 'BITCOIN shop', message: 'tea & cake' };
  expect(decodePaymentURI(uri)).toEqual({ address: 'MiXeD', options, amountSats: undefined });
  expect(decodePaymentURI(uri + '&amount=0.00007000')).toEqual({
    address: 'MiXeD',
    options: { ...options, amount: 0.00007 },
    amountSats: 7000,
  });
  expect(generatePaymentURI('fixture').paymentURI).toBe('bitcoin:fixture');
});

test.each([
  'amount',
  'amount=',
  'amount=0',
  'amount=-1',
  'amount=+1',
  'amount=1%20',
  'amount=0x1',
  'amount=1e-8',
  'amount=1,2',
  'amount=NaN',
  'amount=Infinity',
  'amount=1.00000000000000001',
  'amount=0.000070000',
  'amount=21000000.00000001',
  'amount=1&amount=1',
  'amount=1&%61mount=2',
  'amount=1&Amount=2',
  'amount[]=1',
  'amount%5B0%5D=1',
  'amount[foo]=1',
  'amount=%',
  'amount=1=2',
  'label=x?amount=1',
  'req-amount=1',
  'a=1&'.repeat(1000) + 'amount=1',
])('rejects an ambiguous or invalid payment field %#', (query) => {
  expect(() => decodePaymentURI('bitcoin:fixture?' + query)).toThrow();
});
