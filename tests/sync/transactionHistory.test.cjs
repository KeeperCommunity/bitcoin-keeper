'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
let ts;
try {
  ts = require(process.env.KEEPER_TEST_TYPESCRIPT_PACKAGE || 'typescript');
} catch (_) {
  // Cloud images expose TypeScript beside Node even when dependencies have not been materialized.
  ts = require(path.resolve(path.dirname(process.execPath), '../lib/node_modules/typescript'));
}
const root = path.resolve(__dirname, '../..');

function load(file, imports = {}) {
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(code, {
    module, exports: module.exports, Buffer,
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `unexpected import ${name}`);
      return imports[name];
    },
  });
  return module.exports;
}

const history = load('src/services/wallets/operations/transactionHistory.ts', {
  '../enums': { TransactionType: { RECEIVED: 'RECEIVED', SENT: 'SENT' } },
});
const addresses = { mine: 0 };
const output = (value, address) => ({ value, scriptPubKey: address ? { addresses: [address] } : {} });

test('mixed history keeps known, actual-zero and unavailable fees distinct', () => {
  const known = history.calculateHistoryAmounts(
    [{ value: 1, addresses: ['outside'] }],
    [output(0.4, 'mine'), output(0.59999, 'outside')], addresses, {}
  );
  assert.deepEqual(JSON.parse(JSON.stringify(known)), {
    amount: 40000000, transactionType: 'RECEIVED', fee: 1000,
  });

  const zero = history.calculateHistoryAmounts(
    [{ value: 0.5, addresses: ['mine'] }], [output(0.5, 'outside')], addresses, {}
  );
  assert.equal(zero.fee, 0);
  assert.equal(zero.amount, 50000000);

  const missingPrevout = history.calculateHistoryAmounts(
    [{ txid: 'missing', addresses: ['outside'] }], [output(0.25, 'mine')], addresses, {}
  );
  assert.equal(missingPrevout.fee, undefined);
  assert.equal(missingPrevout.amount, 25000000);
  assert.equal(missingPrevout.transactionType, 'RECEIVED');

  const coinbase = history.calculateHistoryAmounts(
    [{ coinbase: '00' }], [output(6.25, 'mine')], addresses, {}
  );
  assert.equal(coinbase.fee, undefined);
  assert.equal(coinbase.amount, 625000000);

  // Address classification must not hide a valid OP_RETURN value from fee arithmetic.
  const withUnaddressedOutput = history.calculateHistoryAmounts(
    [{ value: 1 }], [output(0.9, 'outside'), output(0.00001)], addresses, {}
  );
  assert.equal(withUnaddressedOutput.fee, 9999000);
});

test('optional fee survives a serialized cold reopen and Realm schema accepts it', () => {
  const mixed = [{ txid: 'unknown', amount: 1 }, { txid: 'zero', amount: 2, fee: 0 }];
  const reopened = JSON.parse(JSON.stringify(mixed));
  assert.equal(Object.hasOwn(reopened[0], 'fee'), false);
  assert.equal(reopened[1].fee, 0);
  const schema = fs.readFileSync(path.join(root, 'src/storage/realm/schema/wallet.ts'), 'utf8');
  assert.match(schema, /fee: 'int\?'/);
});

test('unsafe satoshi conversions remain unknown rather than becoming Realm integers', () => {
  const unsafe = history.calculateHistoryAmounts(
    [{ value: Number.MAX_SAFE_INTEGER }], [output(1, 'mine')], addresses, {}
  );
  assert.equal(unsafe.fee, undefined);
  assert.equal(unsafe.amount, 100000000);
});

test('only valid previous transaction hashes and output indices are requested', () => {
  const txid = 'AB'.repeat(32);
  const outpoint = history.readHistoryPrevout({ txid, vout: 2 });
  assert.equal(outpoint.txid, txid.toLowerCase());
  assert.equal(outpoint.vout, 2);
  for (const input of [
    null,
    { coinbase: '00', txid, vout: 1 },
    { txid: 'malformed', vout: 1 },
    { txid, vout: -1 },
    { txid, vout: 1.5 },
    { txid, vout: 0x100000000 },
  ]) assert.equal(history.readHistoryPrevout(input), undefined);
});

test('unavailable and overflowing wallet-owned amounts do not become partial amounts', () => {
  const unsafeInput = history.calculateHistoryAmounts(
    [{ addresses: ['mine'], value: Number.MAX_VALUE }],
    [output(0.25, 'mine')], addresses, {}
  );
  assert.equal(unsafeInput.amount, undefined);

  const missingOwnedOutput = history.calculateHistoryAmounts(
    [{ value: 0.5, addresses: ['mine'] }],
    [output(undefined, 'mine')], addresses, {}
  );
  assert.equal(missingOwnedOutput.amount, undefined);

  const overflowingOutputs = history.calculateHistoryAmounts(
    [],
    [output(50_000_000, 'mine'), output(50_000_000, 'mine')], addresses, {}
  );
  assert.equal(overflowingOutputs.amount, undefined);
});

const node = {};
const state = { storage: { appId: 'synthetic-A' }, login: { loading: {} } };
let accountSession = 1;
const hash256 = value => require('node:crypto').createHash('sha256').update(value).digest('hex');
const operations = load('src/services/wallets/operations/index.ts', {
  './transactionHistory': history,
  'src/services/electrum/client': { default: node },
  'src/utils/service-utilities/config': { default: { GAP_LIMIT: 20 } },
  '../enums': { EntityKind: { WALLET: 'wallet' } },
  './utils': { default: {
    getNetworkByType() {}, getSingleKeyDerivationPurpose() {},
    getSingleKeyAddressByIndex: (_, change, i) => (change ? 'y' : 'x') + i,
    getAddressAndPubByIndex: (_, change, i) => ({ address: (change ? 'y' : 'x') + i }),
  } },
  idx: { default: (obj, read) => read(obj) },
  'bitcoinjs-lib': { initEccLib() {} },
  bip32: { default() {} },
  './taproot-utils/noble_ecc': {}, './signerReceipt': {}, lodash: {}, 'src/hardware': {},
  'src/services/rest/RestClient': {}, 'src/utils/service-utilities/encryption': { hash256 },
  'src/utils/utilities': {}, 'src/constants/Bitcoin': {}, './miniscript/miniscript': {},
  './miniscript/policy-generator': {}, './coinselectFixed': {}, 'src/store/store': { store: { getState: () => state } },
  'src/services/backup/transport': { currentBackupAccountSession: () => accountSession },
  'bitcoinjs-message': {},
}).default;

const id = 'a'.repeat(64);
const first = 'b'.repeat(64);
const second = 'c'.repeat(64);
function fixture(old = 'x0', destination = 'outside', change = 'y0', nextChange = 0) {
  const chain = prefix => Array.from({ length: 20 }, (_, i) => prefix + i);
  const specs = {
    addresses: { external: chain('x'), internal: chain('y') },
    nextFreeAddressIndex: 20, nextFreeChangeAddressIndex: nextChange, totalExternalAddresses: 21,
    transactions: [],
  };
  const tx = {
    txid: id, confirmations: 9, vin: [first, second].map(txid => ({ txid, vout: 0 })),
    vout: [output(0.00012, destination), output(0.0003786, change)],
  };
  const data = {
    [id]: tx,
    [first]: { txid: first, vout: [output(0.00012, old)] },
    [second]: { txid: second, vout: [output(0.00038, 'x19')] },
  };
  const scans = [];
  const requests = [];
  node.syncUTXOByAddress = async addresses => {
    scans.push(addresses);
    return addresses.includes(change) ? {
      [change]: [{ txId: id, address: change, value: 37860, vout: 1, height: 1 }],
    } : {};
  };
  node.syncHistoryByAddress = async addresses => ({
    historyByAddress: Object.fromEntries(addresses.map(a => [a, a === change ? [{ tx_hash: id }] : []])),
    txids: addresses.includes(change) ? [id, id] : [], txidToAddress: { [id]: change },
  });
  node.getTransactionsById = async ids => {
    requests.push(...ids);
    return Object.fromEntries(ids.filter(key => data[key]).map(key => [key, data[key]]));
  };
  const wallet = { entityKind: 'wallet', id: '01'.repeat(32), networkType: 'TESTNET', specs };
  const sync = hard => operations.syncWalletsViaElectrumClient([{ ...wallet }], {}, hard);
  return { wallet, specs, sync, scans, data, requests };
}

for (const old of ['x0', 'x9', 'x10', 'y0']) {
  test('soft refresh counts input ' + old + ' without widening the scan', async () => {
    const { specs, sync, scans } = old === 'y0' ? fixture(old, 'outside', 'y19', 20) : fixture(old);
    await sync(false);
    assert.equal(scans[0].includes('x9'), false);
    assert.ok(scans[0].includes('x10'));
    const [row] = specs.transactions;
    assert.equal(row.amount, 12140);
    assert.equal(row.transactionType, 'SENT');
    assert.equal(row.fee, 140);
  });
}

test('old change and receive outputs count in a self transfer', async () => {
  const { specs, sync } = fixture('x0', 'y0', 'y19', 20);
  await sync(false);
  const [row] = specs.transactions;
  assert.equal(row.amount, 140);
  assert.equal(row.walletOutputs.length, 2);
});

test('full refresh repairs a deep row after filtering and converges', async () => {
  const { specs, sync, requests } = fixture();
  await sync(false);
  const row = specs.transactions[0];
  Object.assign(row, { amount: 140, tags: ['keep'], date: 'original' });
  specs.transactions.unshift({ txid: second, senderAddresses: ['x1'] });
  requests.length = 0;
  await sync(true);
  assert.equal(specs.transactions.length, 1);
  const [fixed] = specs.transactions;
  assert.equal(fixed.amount, 12140);
  assert.equal(fixed.tags[0], 'keep');
  assert.equal(fixed.date, 'original');
  assert.equal(requests.length, 3);
  assert.ok(specs.hasNewUpdates);
  await sync(true);
  assert.equal(specs.hasNewUpdates, false);
  assert.equal(specs.transactions.length, 1);
});

test('incomplete evidence cannot create or corrupt history', async () => {
  const { specs, sync, data } = fixture();
  const parent = data[first];
  delete data[first];
  data[id].vin[0].value = 1;
  data[id].vin[0].addresses = ['x0'];
  await sync(false);
  assert.equal(specs.transactions.length, 0);
  data[first] = parent;
  await sync(true);
  specs.transactions[0].confirmations = 3;
  const good = JSON.stringify(specs.transactions);
  assert.equal(specs.transactions[0].amount, 12140);
  const original = data[id];
  for (const bad of [
    { txid: second }, { vin: [] }, { vin: [original.vin[0], original.vin[0]] },
    { vout: [output(0.00012, 'outside'), output(0.000378601, 'y0')] },
    { vout: [output(0.00012, 'outside'), output(0.1, 'y0')] },
  ]) {
    data[id] = { ...original, ...bad };
    await sync(true);
    assert.equal(JSON.stringify(specs.transactions), good);
  }
  data[id] = original;
  for (const bad of [undefined, { ...parent, txid: second }, { ...parent, vout: [output(1)] }]) {
    data[first] = bad;
    await sync(true);
    assert.equal(JSON.stringify(specs.transactions), good);
  }
});

test('a later page recognizes ownership from the preceding page and reuses fetched data', async () => {
  const { specs, sync, scans, data, requests } = fixture('x0', 'x40', 'x39');
  node.syncHistoryByAddress = async addresses => {
    const match = addresses.find(a => a === 'x39' || a === 'x40');
    return { txids: match ? [id] : [], txidToAddress: { [id]: match } };
  };
  data[second].vout = [output(0.00038, 'x30')];
  await sync(true);
  assert.ok(scans[1].includes('x40'));
  assert.equal(specs.transactions.length, 1);
  assert.equal(specs.transactions[0].amount, 140);
  assert.equal(specs.transactions[0].walletOutputs.length, 2);
  assert.equal(requests.length, 3);
});

test('batch full repairs and share parent lookups', async () => {
  const { specs, data, sync, requests } = fixture();
  const ids = Array.from({ length: 41 }, (_, i) => i.toString(16).padStart(64, '0'));
  for (const txid of ids) {
    data[txid] = { ...data[id], txid };
    specs.transactions.push({ txid, confirmations: 12, amount: 140 });
  }
  node.syncHistoryByAddress = async addresses => ({
    txids: addresses.includes('y0') ? ids : [],
    txidToAddress: Object.fromEntries(ids.map(key => [key, 'y0'])),
  });
  const get = node.getTransactionsById;
  node.getTransactionsById = ids => {
    assert.ok(ids.length <= 40);
    return get(ids);
  };
  await sync(true);
  assert.equal(requests.length, 43);
  assert.equal(specs.transactions.length, 41);
  assert.ok(specs.transactions.every(row => row.amount === 12140));
  requests.length = 0;
  specs.transactions = JSON.parse(JSON.stringify(specs.transactions));
  await sync(true);
  assert.equal(requests.length, 0);
});

for (const reverse of [true, false]) {
  test('consume sibling outpoints, reversed=' + reverse, () => {
    const [a, b, c] = [10, 20, 30].map((value, vout) => ({ txId: id, value, vout }));
    const specs = { confirmedUTXOs: [a, c], unconfirmedUTXOs: [b], balances: { confirmed: 40, unconfirmed: 20 } };
    operations.removeConsumedUTXOs({ specs }, reverse ? [b, a] : [a, b], null);
    assert.deepEqual(specs.balances, { confirmed: 30, unconfirmed: 0 });
    assert.equal(specs.confirmedUTXOs[0], c);
    assert.equal(specs.unconfirmedUTXOs.length, 0);
  });
}

test('missing parent cannot hide the last receive or change address', async () => {
  const { specs, sync, scans, data, requests } = fixture('x0', 'y19', 'x39');
  delete data[first];
  node.syncHistoryByAddress = async addresses => {
    const hits = addresses.filter(a => ['x39', 'y19'].includes(a));
    return {
      historyByAddress: Object.fromEntries(hits.map(a => [a, [{ tx_hash: id }]])),
      txids: hits.map(() => id), txidToAddress: { [id]: hits.at(-1) },
    };
  };
  await sync(true);
  assert.equal(scans.length, 2);
  assert.ok(scans[1].includes('x40') && scans[1].includes('y20'));
  assert.equal(specs.receivingAddress, 'x40');
  assert.equal(specs.totalExternalAddresses, 41);
  assert.equal(specs.nextFreeAddressIndex, 40);
  assert.equal(specs.nextFreeChangeAddressIndex, 20);
  assert.equal(specs.transactions.length, 0);
  assert.equal(requests.length, 3);
});

test('history advances both chains even without UTXOs or a second detail request', async () => {
  const { sync, specs, requests } = fixture('x0', 'y19', 'x39');
  node.syncUTXOByAddress = async () => ({});
  node.syncHistoryByAddress = async addresses => ({
    historyByAddress: Object.fromEntries(['x39', 'y19'].filter(a => addresses.includes(a)).map(a => [a, [{ tx_hash: id }]])),
    txids: addresses.includes('y19') ? [id] : [], txidToAddress: { [id]: 'y19' },
  });
  await sync(true);
  assert.equal(specs.nextFreeAddressIndex, 40);
  assert.equal(specs.nextFreeChangeAddressIndex, 20);
  assert.equal(requests.length, 3);
  assert.equal(specs.transactions[0].amount, 140);
});

test('UTXO alone protects discovery when history is unavailable', async () => {
  const { sync, specs, scans } = fixture('x0', 'outside', 'x39');
  node.syncHistoryByAddress = async () => ({ txids: [], txidToAddress: {} });
  await sync(true);
  assert.ok(scans[1]?.includes('x40'));
  assert.equal(specs.receivingAddress, 'x40');
  assert.equal(specs.transactions.length, 0);
});

test('repair ordered legacy sender subset but reject conflicting evidence', async () => {
  const { specs, sync } = fixture();
  const legacy = {
    txid: id, amount: 140, senderAddresses: ['x19'], recipientAddresses: ['outside', 'y0'],
    walletOutputs: [{ address: 'y0', valueSats: 37860 }], tags: ['keep'], date: 'old', confirmations: 12,
  };
  for (const senderAddresses of [['x19', 'x0'], ['other'], ['x19', 'x19']]) {
    const conflict = { ...legacy, senderAddresses };
    specs.transactions = [conflict];
    await sync(true);
    assert.equal(specs.transactions[0], conflict);
  }
  specs.transactions = [legacy];
  await sync(true);
  const [fixed] = specs.transactions;
  assert.equal(fixed.amount, 12140);
  assert.equal(fixed.fee, 140);
  assert.equal(fixed.senderAddresses.join(), 'x0,x19');
  assert.equal(fixed.date, 'old');
  assert.equal(fixed.tags[0], 'keep');
  assert.equal(fixed.walletOutputs[0].valueSats, 37860);
});

test('soft confirmation updates require consistent complete evidence', async () => {
  const { specs, sync, data } = fixture();
  data[id].confirmations = 2;
  await sync(false);
  const row = specs.transactions[0];
  const original = { ...data[id], time: 1700000000, confirmations: 7 };
  for (const bad of [
    { txid: id, confirmations: 7, time: original.time },
    { ...original, vin: [{ txid: 'd'.repeat(64), vout: 0 }] },
    { ...original, vout: [output(0.00012, 'wrong'), original.vout[1]] },
    { ...original, time: -1 }, { ...original, confirmations: 7.5 },
  ]) {
    data[id] = bad;
    await sync(false);
    assert.equal(specs.transactions[0].confirmations, 2);
    assert.equal(specs.transactions[0], row);
  }
  data[id] = original;
  await sync(false);
  assert.equal(specs.transactions[0].confirmations, 7);
});

test('only explicit empty histories for all participants allow pruning', async () => {
  const { sync, specs } = fixture('x0', 'x1');
  await sync(true);
  const row = specs.transactions[0];
  node.syncUTXOByAddress = async () => ({});
  for (const historyByAddress of [undefined, {}, { x0: [], x1: [], x19: [] }]) {
    node.syncHistoryByAddress = async () => ({ txids: [], txidToAddress: {}, historyByAddress });
    await sync(true);
    assert.equal(specs.transactions[0], row);
  }
  node.syncHistoryByAddress = async addresses => ({
    historyByAddress: Object.fromEntries(addresses.map(a => [a, []])), txids: [], txidToAddress: {},
  });
  await sync(true);
  assert.equal(specs.transactions.length, 0);
});

test('unchanged deep sends skip detail, ownership and accounting changes invalidate', async () => {
  const { specs, sync, requests } = fixture('late');
  await sync(true);
  assert.equal(specs.transactions[0].amount, 140);
  requests.length = 0;
  await sync(true);
  assert.equal(requests.length, 0);
  specs.addresses.external[55] = 'late';
  await sync(true);
  assert.equal(requests.length, 3);
  assert.equal(specs.transactions[0].amount, 12140);
  requests.length = 0;
  specs.transactions[0].amount = 140;
  await sync(true);
  assert.equal(requests.length, 3);
  assert.equal(specs.transactions[0].amount, 12140);
});

test('coinbase, OP_RETURN and explicit addressless scripts retain valid amounts', async () => {
  const { specs, sync, data } = fixture();
  data[id].vin = [{ coinbase: 'abcd' }];
  data[id].vout[0] = { value: 0, scriptPubKey: { type: 'nulldata', hex: '6a' } };
  await sync(true);
  assert.equal(specs.transactions[0].amount, 37860);
  assert.equal(specs.transactions[0].fee, undefined);
  const other = fixture();
  other.data[first].vout[0].scriptPubKey = { type: 'nonstandard', hex: '51' };
  other.data[id].vout[0].scriptPubKey = { type: 'nonstandard', hex: '51' };
  await other.sync(true);
  assert.equal(other.specs.transactions[0]?.fee, 140);
  assert.equal(other.specs.transactions[0].amount, 140);
});

test('client distinguishes RPC failure from successful empty history', async () => {
  const client = load('src/services/electrum/client.ts', {
    'electrum-client': {}, 'buffer-reverse': { default: b => b },
    'bitcoinjs-lib': { initEccLib() {}, networks: { bitcoin: { bech32: 'bc' } },
      address: { toOutputScript: a => a }, crypto: { sha256: a => a } },
    'src/services/wallets/enums': { NetworkType: { MAINNET: 'main' } },
    'src/storage/realm/dbManager': {}, 'src/storage/realm/enum': {}, 'src/store/reducers/login': {},
    './torrific': {}, './tls': {}, '../rest/RestClient': {}, '../wallets/operations/taproot-utils/noble_ecc': {},
    'src/store/store': {}, './peerSelection': {}, './errorClassification': {},
  });
  client.default.checkConnection = client.default.assertConnectionGeneration = () => {};
  client.ELECTRUM_CLIENT.electrumClient = {
    blockchainScripthash_getHistoryBatch: async ([a, b, c]) => [
      { param: a, error: { code: 1 }, result: [] }, { param: b, result: [] }, { param: c, result: [{}] },
    ],
  };
  const result = await client.default.syncHistoryByAddress(['a', 'b', 'c'], { bech32: 'bc' });
  assert.equal(Object.keys(result.historyByAddress).join(), 'b');
  assert.equal(result.txids.length, 0);
  client.ELECTRUM_CLIENT.electrumClient.blockchainScripthash_getHistoryBatch = async ([param]) => [
    { param, result: [{ tx_hash: id.toUpperCase(), height: 5 }] },
  ];
  const upper = await client.default.syncHistoryByAddress(['a'], { bech32: 'bc' });
  assert.equal(upper.txids[0], id);
  assert.equal(upper.txidToAddress[id], 'a');
  assert.equal(upper.historyByAddress.a[0].tx_hash, id);
});

for (const hard of [true, false]) {
  test('final ownership includes a later output without a second history hit, hard=' + hard, async () => {
    const dest = hard ? 'x40' : 'x30';
    const change = hard ? 'x39' : 'x29';
    const { specs, sync, requests } = fixture('x0', dest, change);
    const pages = [];
    node.syncUTXOByAddress = async addresses => {
      pages.push(addresses);
      assert.equal(specs.transactions.length, 0);
      if (addresses.includes(change)) return {
        [change]: [{ txId: id, address: change, vout: 1, height: 1, value: 37860 }],
      };
      return hard && addresses.includes(dest) ? {
        [dest]: [{ txId: id, address: dest, vout: 0, height: 1, value: 12000 }],
      } : {};
    };
    await sync(hard);
    assert.ok(pages[1].includes(dest));
    assert.equal(specs.transactions.length, 1);
    assert.equal(specs.transactions[0].amount, 140);
    assert.equal(specs.transactions[0].walletOutputs.length, 2);
    assert.equal(specs.balances.confirmed, hard ? 49860 : 37860);
    assert.equal(requests.length, 3);
  });
}

test('UTXO contradiction cannot publish or cache a same-fee debit', async () => {
  const { specs, data, requests, sync } = fixture();
  const good = data[id].vout;
  data[id].vout = [output(0.000001, 'outside'), output(0.0004976, 'y0')];
  await sync(true);
  assert.equal(specs.transactions.length, 0);
  data[id].vout = good;
  requests.length = 0;
  await sync(true);
  assert.equal(requests.length, 3);
  const [row] = specs.transactions;
  assert.equal(row.amount, 12140);
  row.tags = ['preserve'];
  const snapshot = JSON.stringify(row);
  node.syncUTXOByAddress = async addresses => addresses.includes('y0') ? {
    y0: [{ txId: id, address: 'y0', vout: 0, value: 37860, height: 1 }],
  } : {};
  requests.length = 0;
  await sync(true);
  assert.equal(requests.length, 3);
  assert.equal(JSON.stringify(specs.transactions[0]), snapshot);
});

test('uppercase history preserves a tagged spent self-transfer and matches lowercase details', async () => {
  const { specs, sync, requests } = fixture('x0', 'x1');
  node.syncUTXOByAddress = async () => ({});
  const upper = id.toUpperCase();
  node.syncHistoryByAddress = async addresses => ({
    txids: addresses.includes('y0') ? [upper] : [], txidToAddress: { [upper]: 'y0' },
    historyByAddress: Object.fromEntries(addresses.map(a => [a, a === 'y0' ? [{ tx_hash: upper }] : []])),
  });
  specs.transactions = [{ txid: id, amount: 12140, tags: ['keep'], confirmations: 12,
    senderAddresses: ['x0', 'x19'], recipientAddresses: ['x1', 'y0'] }];
  await sync(true);
  assert.equal(specs.transactions.length, 1);
  assert.equal(specs.transactions[0].tags[0], 'keep');
  assert.equal(specs.transactions[0].amount, 140);
  assert.deepEqual(requests, [id, first, second]);
});

test('verification follows login, account session, wallet and network across fresh snapshots', async () => {
  const { wallet, specs, sync, requests } = fixture();
  await sync(true);
  const repeat = async expected => {
    requests.length = 0;
    wallet.specs = JSON.parse(JSON.stringify(specs));
    await sync(true);
    assert.equal(requests.length, expected);
  };
  await repeat(0);
  state.storage = { ...state.storage }; // restored state, same profile and wallet
  await repeat(3);
  state.login.loading = {};
  await repeat(3);
  accountSession += 2; // A -> B -> A between refreshes
  await repeat(3);
  state.storage = { appId: 'synthetic-B' };
  accountSession++;
  await repeat(3);
  wallet.networkType = 'MAINNET';
  await repeat(3);
  wallet.id = '02'.repeat(32);
  await repeat(3);
  await repeat(0);
});

test('a later contradictory UTXO preserves the prior row until a consistent retry', async () => {
  const { specs, sync, requests } = fixture('x0', 'x40', 'x39');
  const prior = { txid: id, confirmations: 11, amount: 12140, tags: ['keep'], date: 'old' };
  specs.transactions = [prior];
  let value = 11999;
  node.syncUTXOByAddress = async addresses => Object.fromEntries(
    ['x40', 'x39'].flatMap((address, vout) => addresses.includes(address) ? [
      [address, [{ txId: id.toUpperCase(), address, vout, value: vout ? 37860 : value, height: 1 }]],
    ] : [])
  );
  await sync(true);
  assert.equal(specs.transactions[0], prior);
  assert.equal(requests.length, 3);
  value = 12000;
  requests.length = 0;
  await sync(true);
  assert.equal(requests.length, 3);
  assert.equal(specs.transactions[0].amount, 140);
  assert.equal(specs.transactions[0].tags[0], 'keep');
  assert.equal(specs.transactions[0].date, 'old');
});
