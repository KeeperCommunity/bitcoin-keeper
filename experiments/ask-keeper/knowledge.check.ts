import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { articles, search } from './knowledge';

test('each summary has provenance and review metadata', () => {
  assert.equal(new Set(articles.map((a) => a.id)).size, articles.length);
  for (const a of articles) {
    assert.match(a.source, /^https:\/\/github\.com\//);
    assert.ok(a.version > 0);
    assert.ok(Number.isFinite(Date.parse(a.reviewed)));
  }
});

test('retrieves bounded, relevant local evidence', () => {
  for (const [query, id] of [
    ['How do I add a wallet?', 'start'],
    ['What does 2-of-3 mean?', 'multisig'],
    ['What is a watch-only wallet?', 'watch'],
    ['How can I back up my keys?', 'recovery'],
    ['What is an Emergency Key?', 'inheritance'],
    ['Help me connect my hardware wallet.', 'hardware'],
    ['What is a PSBT?', 'payment'],
    ['My bitcoin is pending', 'pending'],
    ['What changed in v2.6.8?', 'release'],
  ]) {
    assert.equal(search(query)[0]?.id, id, query);
  }
  assert.equal(search('backup multisig inheritance').length, 2);
});

test('separates vendor evidence from testing and declines unsupported versions', () => {
  const [mk4] = search('COLDCARD Mk4 firmware 5.5.1');
  assert.equal(mk4.hardware?.firmware, '5.5.1');
  assert.equal(mk4.hardware?.keeperTestEvidence, null);
  for (const q of [
    'What is the price today?',
    'Keeper 12.6.8?',
    'COLDCARD Mk4 5.5?',
    'Is firmware 2.6.8 supported?',
    'COLDCARD Mk4 firmware 9.0.0',
  ]) {
    assert.deepEqual(search(q), []);
  }
});
