import {
  digest,
  readProvision,
  trialBundleId,
  verifyTrialGenesis,
} from 'src/services/assistedMultisig/deviceProvision';
import { TESTNET4_GENESIS_HASH } from 'src/services/assistedMultisig/trialEligibility';

const fixture = {
  version: 1,
  reviewApproved: true,
  disposable: true,
  bundleId: trialBundleId,
  genesisHash: TESTNET4_GENESIS_HASH,
  accountId: 'test-fixture-1',
  serviceOrigin: 'http://127.0.0.1:8765',
  expiresAt: 2000,
  serviceIdSha256: digest('test-fixture-only'),
};
const text = JSON.stringify(fixture);
it('pins the exact provisioning bytes independently of the account and service document', () => {
  expect(readProvision(text, digest(text), fixture.accountId, 1000).serviceOrigin).toBe(
    fixture.serviceOrigin
  );
  for (const input of [
    text + ' ',
    JSON.stringify({ ...fixture, reviewApproved: false }),
    JSON.stringify({ ...fixture, accountId: 'elsewhere' }),
  ]) {
    expect(() => readProvision(input, digest(text), fixture.accountId, 1000)).toThrow();
  }
  expect(() => readProvision(text, digest(text), 'other', 1000)).toThrow();
  expect(() => readProvision(text, digest(text), fixture.accountId, 2000)).toThrow();
});
it.each([
  'http://127.0.0.1:8765/redirect',
  'https://prod.example',
  'http://localhost:8765',
  'http://127.0.0.1:90000',
])('rejects unapproved service origins (%s)', (serviceOrigin) => {
  const bad = JSON.stringify({ ...fixture, serviceOrigin });
  expect(() => readProvision(bad, digest(bad), fixture.accountId, 1000)).toThrow();
});
it('hashes the actual 80-byte header defined in BIP94, even if the peer makes a different claim', () => {
  const header =
    '01000000' +
    '00'.repeat(32) +
    '4e7b2b9128fe0291db0693af2ae418b767e657cd407e80cb1434221eaea7a07a046f3566ffff001dbb0c7817';
  expect(verifyTrialGenesis(header)).toBe(TESTNET4_GENESIS_HASH);
  expect(() => verifyTrialGenesis('00'.repeat(80))).toThrow();
  expect(() => verifyTrialGenesis(TESTNET4_GENESIS_HASH)).toThrow();
});
