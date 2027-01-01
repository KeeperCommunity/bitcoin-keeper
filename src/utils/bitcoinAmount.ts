const SATS_PER_BTC = 100_000_000n;
export const MAX_SATS = 2_100_000_000_000_000;

// Only JS numbers may have an exponent (e.g. String(0.00000001) is "1e-8").
function decimal(value: string | number, maxPlaces = Infinity) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value));
  if (!match || (match[3] && typeof value !== 'number')) return null;
  const [, whole, fraction = '', exponent = '0'] = match;
  const places = fraction.length - Number(exponent);
  if (places > maxPlaces) return null;
  return {
    units: BigInt(`${whole}${fraction}${'0'.repeat(Math.max(0, -places))}`),
    scale: BigInt(`1${'0'.repeat(Math.max(0, places))}`),
  };
}

export function btcToSatsExact(value: string | number): number | null {
  const btc = decimal(value, 8);
  if (!btc) return null;
  const sats = btc.units * (SATS_PER_BTC / btc.scale);
  return sats <= MAX_SATS ? Number(sats) : null;
}

export function satsToBtcText(sats: number): string {
  if (!Number.isSafeInteger(sats)) throw new RangeError('Expected integer satoshis');
  const digits = String(Math.abs(sats)).padStart(9, '0');
  const fraction = digits.slice(-8).replace(/0+$/, '');
  return `${sats < 0 ? '-' : ''}${digits.slice(0, -8)}${fraction ? `.${fraction}` : ''}`;
}

function roundHalfUp(numerator: bigint, denominator: bigint) {
  return (numerator + denominator / 2n) / denominator;
}

export function fiatToSatsExact(value: string | number, rate: string | number): number | null {
  const fiat = decimal(value);
  const price = decimal(rate);
  if (!fiat || !price?.units) return null;
  const numerator = fiat.units * price.scale * SATS_PER_BTC;
  const denominator = fiat.scale * price.units;
  if (numerator > BigInt(MAX_SATS) * denominator) return null;
  return Number(roundHalfUp(numerator, denominator));
}

export function satsToFiatText(sats: number, rate: string | number): string | null {
  const price = decimal(rate);
  if (!price?.units || !Number.isSafeInteger(sats) || sats < 0) return null;
  const cents = roundHalfUp(BigInt(sats) * price.units * 100n, price.scale * SATS_PER_BTC);
  const digits = String(cents).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
