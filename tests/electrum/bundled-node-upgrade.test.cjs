'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
let ts;
try { ts = require('typescript'); } catch (_) {
  ts = require(path.resolve(path.dirname(process.execPath), '../lib/node_modules/typescript'));
}
const root = path.resolve(__dirname, '../..');
const enums = { NetworkType: { MAINNET: 'MAINNET', TESTNET: 'TESTNET' } };

function loadSource(filename, imports) {
  const source = fs.readFileSync(path.join(root, 'src/services/electrum', filename), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
  } }).outputText;
  const moduleFixture = { exports: {} };
  vm.runInNewContext(code, { module: moduleFixture, exports: moduleFixture.exports, require(name) {
    if (!Object.hasOwn(imports, name)) throw Error(`unexpected import ${name}`);
    return imports[name];
  } });
  return moduleFixture.exports;
}

const defaults = loadSource('predefinedNodes.ts', { '../wallets/enums': enums });
const { predefinedMainnetNodes: current } = defaults;
const imports = { 'src/services/wallets/enums': enums, './predefinedNodes': defaults };
const { legacyBundledMainnetNodes, bundledNodeReplacements } = loadSource('bundledNodeUpgrade.ts', imports);
const { getFailoverPeers } = loadSource('peerSelection.ts', imports);

test('2.6.6 untouched bundled endpoints upgrade once and retain selection', () => {
  const legacy = legacyBundledMainnetNodes.map(node => ({ ...node }));
  legacy[1].isConnected = true;
  const replacements = bundledNodeReplacements(legacy);
  assert.deepEqual(JSON.parse(JSON.stringify(replacements.map(item => [item.original.id, item.replacement.host, item.replacement.isConnected]))), [
    [442, 'electrum.acinq.co', true], [448, 'electrum.jhoenicke.de', true],
  ]);
  assert.equal(bundledNodeReplacements(current).length, 0);
});

test('deleted, colliding and explicitly private records are never replaced or resurrected', () => {
  const original = legacyBundledMainnetNodes[0];
  assert.equal(bundledNodeReplacements([]).length, 0);
  for (const changed of [
    { ...original, id: 900 },
    { ...original, host: 'similar.electrum.emzy.de' },
    { ...original, port: '50001' },
    { ...original, useSSL: false },
    { ...original, useKeeperNode: true },
    { ...original, tlsCa: 'private CA' },
  ]) assert.equal(bundledNodeReplacements([changed]).length, 0);
});

test('public failover keeps the selection first and then uses qualified saved peers in configured order', () => {
  const [primary, fallback, ...other] = current;
  assert.deepEqual([primary.host, primary.port, fallback.host, fallback.port], [
    'electrum.acinq.co', '50002', 'electrum.jhoenicke.de', '50002',
  ]);
  assert.ok(primary.isConnected && !fallback.isConnected && primary.useSSL && fallback.useSSL);
  assert.equal(new Set(current.map(({host, port}) => host + '|' + port)).size, current.length);
  const saved = [primary, ...other, fallback];
  assert.deepEqual(Array.from(getFailoverPeers(saved, primary)), [primary, fallback, ...other]);

  const selected = other[0];
  assert.deepEqual(Array.from(getFailoverPeers(saved, selected)).slice(0, 3), [selected, primary, fallback]);
  assert.deepEqual(Array.from(getFailoverPeers([primary], primary)), [primary]);
});

test('an exact stock endpoint with explicit CA or Keeper mode stays private', () => {
  const [primary, fallback] = current;
  for (const change of [{ tlsCa: 'explicit private CA' }, { useKeeperNode: true }]) {
    const privateNode = { ...fallback, ...change };
    assert.deepEqual(Array.from(getFailoverPeers([primary, privateNode], privateNode)), [privateNode]);
    assert.deepEqual(Array.from(getFailoverPeers([primary, privateNode], primary)), [primary]);
  }
});
