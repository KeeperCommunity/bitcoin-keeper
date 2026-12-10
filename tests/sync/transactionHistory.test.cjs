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
    module, exports: module.exports,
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
