import test from 'node:test';
import assert from 'node:assert/strict';
import { actions, card } from './cards';

test('wallet snapshot accounts for transfers, UTC boundaries and fees once', () => {
  assert.match(
    card('balance').result,
    /Daily · 268500 sats\nVault · 200000 sats\nTotal · 468500 sats/
  );
  assert.equal(card('received').result, '500000 sats · 0.00500000 BTC');
});

test('report only recognises a sale with matched proceeds and cost', () => {
  const result = card('report').result;
  assert.equal(result.match(/Realised gain/g)?.length, 1);
  assert.match(result, /Realised gain \$24.00/);
  assert.match(result, /Missing acquisition cost/);
  assert.match(result, /own transfer/);
  assert.match(result, /unclassified[\s\S]+Missing rate/);
  assert.match(card('rates').result, /unavailable/);
  assert.equal(card('report').result, result);
});

test('only simulated network actions disclose outbound data', () => {
  for (const action of actions) {
    const c = card(action);
    assert.equal(
      c.connected,
      ['refresh', 'rates', 'broadcast', 'bug', 'feature', 'missing'].includes(action)
    );
    assert.equal(c.outbound !== 'Nothing', c.connected);
    assert.ok(c.confirm && c.destination);
  }
  assert.deepEqual(card('prepare').next, ['sign']);
  assert.deepEqual(card('sign').next, ['broadcast']);
  assert.match(card('vulnerability').result, /security\/advisories\/new/);
  for (const action of ['bug', 'feature', 'missing'] as const) {
    assert.match(card(action).destination, /Public GitHub/);
  }
});
