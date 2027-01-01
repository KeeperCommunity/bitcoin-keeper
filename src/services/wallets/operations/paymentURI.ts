import bip21 from 'bip21';
import { btcToSatsExact, satsToBtcText } from 'src/utils/bitcoinAmount';

type Options<T> = { amount?: T; label?: string; message?: string };

export function generatePaymentURI(address: string, options?: Options<string | number>) {
  if (options?.amount === undefined) return { paymentURI: bip21.encode(address, options) };
  const sats = btcToSatsExact(options.amount);
  if (!sats) throw new Error('Invalid payment amount');
  return { paymentURI: bip21.encode(address, { ...options, amount: satsToBtcText(sats) }) };
}

// bip21 uses qs (including bracket notation) and then coerces amount with Number.
// Check every raw field first, even those past the query parser's parameter limit.
export function decodePaymentURI(uri: string) {
  let amountSats: number | undefined;
  const start = uri.indexOf('?');
  const query = start < 0 ? '' : uri.slice(start + 1);
  if (query.includes('#') || /[?;]amount=/i.test(query)) {
    throw new Error('Ambiguous payment amount');
  }
  for (const field of query.split('&')) {
    const [rawKey, ...value] = field.split('=');
    const key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    if (key === 'amount') {
      if (amountSats !== undefined || value.length !== 1)
        throw new Error('Ambiguous payment amount');
      amountSats = btcToSatsExact(decodeURIComponent(value[0]));
      if (!amountSats) throw new Error('Invalid payment amount');
    } else if (/^(?:req-)?\[?amount\b/i.test(key.trim())) {
      throw new Error('Ambiguous payment amount');
    }
  }

  const { address, options }: { address: string; options: Options<number> } = bip21.decode(uri);
  if ((options.amount === undefined) !== (amountSats === undefined)) {
    throw new Error('Ambiguous payment amount');
  }
  return { address, options, amountSats };
}
