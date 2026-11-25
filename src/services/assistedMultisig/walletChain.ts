import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import {
  lastAssistedAddressIndex,
  type AssistedWalletAddress,
  type AssistedWalletPolicy,
} from './walletPolicy';

const gapLimit = 20;
const coinbaseMaturity = 100;
const maxPreviousHexLength = 8_000_000;
/** Native and service PSBT size bounds also apply to complete previous transactions. */
const maxEligiblePrevoutBytes = 72 * 1024;
export const maxBitcoinSats = 21_000_000 * 100_000_000;

export interface AssistedWalletNode {
  readScripts(hashes: string[]): Promise<readonly { history: unknown[]; unspent: unknown[] }[]>;
  readTransactions(txids: string[]): Promise<Record<string, unknown>>;
  readTipHeight(): Promise<number>;
  broadcast(txHex: string): Promise<unknown>;
}

type ListedCoin = Readonly<{
  transactionId: string;
  outputIndex: number;
  satoshis: number;
  height: number;
}>;

export type AssistedWalletCoin = ListedCoin &
  Readonly<{
    id: string;
    address: AssistedWalletAddress;
    previousTransactionHex: string;
    coinbase: boolean;
  }>;

export function assistedScriptHash(address: AssistedWalletAddress) {
  return Buffer.from(bitcoin.crypto.sha256(address.scriptPubKey)).reverse().toString('hex');
}

function outpointKey(item: Pick<ListedCoin, 'transactionId' | 'outputIndex'>) {
  return `${item.transactionId}:${item.outputIndex}`;
}

function isTxid(txid: unknown): txid is string {
  return typeof txid === 'string' && /^[a-f0-9]{64}$/.test(txid);
}

function isHeight(height: unknown): height is number {
  return Number.isSafeInteger(height) && Number(height) >= -1;
}

function confirmedAt(height: number, tip: number, coinbase: boolean) {
  return height > 0 && height <= tip && (!coinbase || tip - height + 1 >= coinbaseMaturity);
}

function readScriptActivity(history: unknown[], unspent: unknown[]) {
  if (!Array.isArray(history) || !Array.isArray(unspent)) {
    throw new Error('Missing Assisted testnet script activity');
  }
  const seen = new Map<string, number>();
  for (const row of history) {
    const { tx_hash: txid, height } = (row ?? {}) as Record<string, unknown>;
    if (!isTxid(txid) || !isHeight(height) || seen.has(txid))
      throw new Error('Invalid Testnet4 history');
    seen.set(txid, height);
  }
  const outputs = new Set<string>();
  const listed = unspent.map((row): ListedCoin => {
    const {
      tx_hash: transactionId,
      tx_pos: outputIndex,
      value: satoshis,
      height,
    } = (row ?? {}) as Record<string, unknown>;
    if (
      !isTxid(transactionId) ||
      !isHeight(height) ||
      !seen.has(transactionId) ||
      (height > 0 && seen.get(transactionId) !== height) ||
      typeof outputIndex !== 'number' ||
      !Number.isSafeInteger(outputIndex) ||
      outputIndex < 0 ||
      outputIndex > 0xffffffff ||
      typeof satoshis !== 'number' ||
      !Number.isSafeInteger(satoshis) ||
      satoshis < 0 ||
      satoshis > maxBitcoinSats
    ) {
      throw new Error('Invalid or changed Testnet4 unspent output');
    }
    const result = { transactionId, outputIndex, satoshis, height };
    const id = outpointKey(result);
    if (outputs.has(id)) throw new Error('Duplicate Testnet4 unspent output');
    outputs.add(id);
    return result;
  });
  return { used: seen.size !== 0, listed };
}

/** Electrum provides confirmation and unspent status. Previous output bytes are checked locally. */
export function createAssistedWalletChain(wallet: AssistedWalletPolicy, node: AssistedWalletNode) {
  async function readActivity(addresses: AssistedWalletAddress[]) {
    const rows = await node.readScripts(addresses.map(assistedScriptHash));
    if (!Array.isArray(rows) || rows.length !== addresses.length) {
      throw new Error('Incomplete Testnet4 script activity');
    }
    return rows.map((row) => readScriptActivity(row.history, row.unspent));
  }

  async function discover(branch: 0 | 1) {
    const listed: { address: AssistedWalletAddress; coin: ListedCoin }[] = [];
    let next = 0;
    for (let start = 0; start <= lastAssistedAddressIndex; start += gapLimit) {
      const count = Math.min(gapLimit, lastAssistedAddressIndex - start + 1);
      const addresses = Array.from({ length: count }, (_, offset) =>
        wallet.derive(branch, start + offset)
      );
      const activity = await readActivity(addresses);
      for (const [offset, { used, listed: found }] of activity.entries()) {
        if (used) next = start + offset + 1;
        for (const coin of found) listed.push({ address: addresses[offset], coin });
      }
      if (start + count - next >= gapLimit) {
        return { next: wallet.verify(wallet.derive(branch, next)), listed };
      }
    }
    throw new Error('Assisted testnet address discovery reached the reviewed index limit');
  }

  async function readTip() {
    const tip = await node.readTipHeight();
    if (!Number.isSafeInteger(tip) || tip <= 0) throw new Error('Invalid Testnet4 tip height');
    return tip;
  }

  async function sync() {
    const [receive, change, tip] = await Promise.all([discover(0), discover(1), readTip()]);
    const listed = [...receive.listed, ...change.listed].filter(
      ({ coin }) => coin.satoshis > 0 && confirmedAt(coin.height, tip, false)
    );
    const byTransaction = new Map<string, typeof listed>();
    const outpoints = new Set<string>();
    for (const entry of listed) {
      const id = outpointKey(entry.coin);
      if (outpoints.has(id))
        throw new Error('Testnet4 output appears under multiple wallet scripts');
      outpoints.add(id);
      const matches = byTransaction.get(entry.coin.transactionId) ?? [];
      matches.push(entry);
      byTransaction.set(entry.coin.transactionId, matches);
    }

    const coins: AssistedWalletCoin[] = [];
    const oversizedCoins: (ListedCoin & { id: string })[] = [];
    const txids = Array.from(byTransaction.keys());
    for (let start = 0; start < txids.length; start += 8) {
      const chunk = txids.slice(start, start + 8);
      const rawTransactions = await node.readTransactions(chunk);
      for (const txid of chunk) {
        const hex = rawTransactions?.[txid];
        if (
          typeof hex !== 'string' ||
          hex.length > maxPreviousHexLength ||
          !/^(?:[0-9a-f]{2})+$/i.test(hex)
        ) {
          throw new Error('Missing or invalid Testnet4 previous transaction');
        }
        const tx = bitcoin.Transaction.fromHex(hex);
        if (tx.getId() !== txid) throw new Error('Testnet4 previous transaction ID changed');
        const coinbase = tx.isCoinbase();
        for (const { address, coin } of byTransaction.get(txid)!) {
          wallet.verify(address);
          const output = tx.outs[coin.outputIndex];
          if (
            !output ||
            output.value !== coin.satoshis ||
            !output.script.equals(address.scriptPubKey)
          ) {
            throw new Error('Testnet4 previous output differs from the enrolled wallet');
          }
          if (!confirmedAt(coin.height, tip, coinbase)) continue;
          const id = outpointKey(coin);
          if (hex.length / 2 > maxEligiblePrevoutBytes) {
            oversizedCoins.push({ ...coin, id });
          } else {
            coins.push({
              ...coin,
              id,
              address,
              previousTransactionHex: hex,
              coinbase,
            });
          }
        }
      }
    }
    return { receive: receive.next, change: change.next, coins, oversizedCoins };
  }

  async function recheck(
    coins: readonly AssistedWalletCoin[],
    change: AssistedWalletAddress | null
  ) {
    const byAddress = new Map<string, AssistedWalletAddress>();
    for (const coin of coins) byAddress.set(coin.address.address, coin.address);
    const addresses = Array.from(byAddress.values());
    if (change) addresses.push(change);
    const [activity, tip] = await Promise.all([readActivity(addresses), readTip()]);
    if (change && activity[activity.length - 1].used) {
      throw new Error('The reviewed change address was used. Refresh and review the spend again.');
    }
    const current = new Map(
      addresses.map((address, index) => [address.address, activity[index].listed])
    );
    for (const coin of coins) {
      const match = current.get(coin.address.address)?.find((row) => outpointKey(row) === coin.id);
      if (
        !match ||
        match.satoshis !== coin.satoshis ||
        !confirmedAt(match.height, tip, coin.coinbase)
      ) {
        throw new Error('A selected Testnet4 coin changed. Refresh and review the spend again.');
      }
    }
  }

  return { sync, recheck };
}
