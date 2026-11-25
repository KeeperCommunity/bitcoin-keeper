import {
  R6_TESTNET_TRIAL_CAPABILITY,
  TESTNET4_GENESIS_HASH,
  captureTrialContext,
  decideTrialEligibility,
  recheckTrialEligibility,
  type TrialContext,
} from 'src/services/assistedMultisig/trialEligibility';
import { NetworkType } from 'src/services/wallets/enums';

const eligibleContext = (overrides: Partial<TrialContext> = {}): TrialContext => ({
  freshWalletCreation: true,
  entry: 'add-new-wallet-chooser',
  capability: R6_TESTNET_TRIAL_CAPABILITY,
  securityReviewApproved: true,
  runtime: 'normal-testnet-trial',
  nativeAppId: 'test.keeper.assisted',
  approvedTrialAppId: 'test.keeper.assisted',
  serviceEnvironment: 'test',
  serviceOrigin: 'https://assisted-test.example.test',
  approvedTestServiceOrigin: 'https://assisted-test.example.test',
  activeNetwork: NetworkType.TESTNET,
  chain: { genesisHash: TESTNET4_GENESIS_HASH, verified: true },
  account: { id: 'disposable-account', network: NetworkType.TESTNET, disposable: true },
  session: { id: 'trial-session', accountId: 'disposable-account', network: NetworkType.TESTNET },
  ...overrides,
});

describe('R6 Assisted Multisig trial eligibility', () => {
  it.each([
    [{ capability: undefined }, 'capability-disabled'],
    [{ securityReviewApproved: false }, 'security-review-required'],
    [{ runtime: 'normal' }, 'invalid-trial-runtime'],
    [{ runtime: 'engineering-preview' }, 'invalid-trial-runtime'],
    [{ nativeAppId: 'wrong.bundle' }, 'invalid-trial-runtime'],
    [{ serviceEnvironment: 'production' }, 'invalid-test-service-origin'],
    [{ serviceOrigin: undefined }, 'invalid-test-service-origin'],
    [{ approvedTestServiceOrigin: undefined }, 'invalid-test-service-origin'],
    [{ serviceOrigin: 'https://production.example.com' }, 'invalid-test-service-origin'],
  ] as const)('fails closed for disabled or invalid configuration: %o', (override, reason) => {
    expect(decideTrialEligibility(eligibleContext(override))).toEqual(
      expect.objectContaining({ eligible: false, reasons: expect.arrayContaining([reason]) })
    );
  });

  it('is limited to fresh wallet creation', () => {
    expect(
      decideTrialEligibility(eligibleContext({ freshWalletCreation: false })).reasons
    ).toContain('not-fresh-wallet-creation');
  });

  it('rejects a mismatched or unverified chain identity', () => {
    for (const chain of [
      { genesisHash: '00'.repeat(32), verified: true },
      { genesisHash: TESTNET4_GENESIS_HASH, verified: false },
    ]) {
      expect(decideTrialEligibility(eligibleContext({ chain })).reasons).toContain(
        'unverified-testnet4-chain'
      );
    }
  });

  it('accepts cleartext only for an explicitly approved forwarded loopback origin', () => {
    const serviceOrigin = 'http://127.0.0.1:3003';
    const context = eligibleContext({ serviceOrigin, approvedTestServiceOrigin: serviceOrigin });
    expect(decideTrialEligibility(context).eligible).toBe(false);
    expect(decideTrialEligibility({ ...context, allowLoopbackService: true }).eligible).toBe(true);
    for (const origin of ['http://127.0.0.1', 'http://192.0.2.1:3003', serviceOrigin + '/v3']) {
      expect(
        decideTrialEligibility({
          ...context,
          serviceOrigin: origin,
          approvedTestServiceOrigin: origin,
          allowLoopbackService: true,
        }).eligible
      ).toBe(false);
    }
  });

  it('rejects credentials, escapes, and suffixes before relying on URL normalization', () => {
    for (const origin of [
      'https://@assisted-test.example.test',
      'https://assisted-test.example.test?other',
      'https://assisted-test.example.test#other',
      'https://assisted-test.example.test\\other',
      'https://assisted-test.example.test:99999',
    ]) {
      expect(
        decideTrialEligibility(
          eligibleContext({ serviceOrigin: origin, approvedTestServiceOrigin: origin })
        ).reasons
      ).toContain('invalid-test-service-origin');
    }
  });

  it('rejects the wrong active network, account, or session', () => {
    expect(
      decideTrialEligibility(eligibleContext({ activeNetwork: NetworkType.MAINNET })).reasons
    ).toContain('wrong-network');
    expect(
      decideTrialEligibility(
        eligibleContext({
          account: { id: 'account', network: NetworkType.TESTNET, disposable: false },
        })
      ).reasons
    ).toContain('account-mismatch');
    expect(
      decideTrialEligibility(
        eligibleContext({
          session: { id: 'session', accountId: 'other-account', network: NetworkType.TESTNET },
        })
      ).reasons
    ).toContain('session-mismatch');
  });

  it('rejects direct navigation even when every other condition is valid', () => {
    expect(
      decideTrialEligibility(eligibleContext({ entry: 'direct-navigation' })).reasons
    ).toContain('invalid-entry');
  });

  it('rejects stale async results and accepts an unchanged recaptured context', () => {
    const captured = captureTrialContext(eligibleContext());

    expect(recheckTrialEligibility(captured, captureTrialContext(eligibleContext())).eligible).toBe(
      true
    );
    expect(
      recheckTrialEligibility(
        captured,
        captureTrialContext(
          eligibleContext({
            session: {
              id: 'replacement-session',
              accountId: 'disposable-account',
              network: NetworkType.TESTNET,
            },
          })
        )
      )
    ).toEqual(
      expect.objectContaining({
        eligible: false,
        reasons: expect.arrayContaining(['stale-context']),
      })
    );
  });
});
