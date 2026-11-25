import { NetworkType } from 'src/services/wallets/enums';

export const trialBundleId = 'io.hexawallet.keeper.assistedtestnet';
export const R6_TESTNET_TRIAL_CAPABILITY = 'r6-assisted-multisig-testnet-trial-v1' as const;
export const TESTNET4_GENESIS_HASH =
  '00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043';

export type TrialContext = Readonly<{
  freshWalletCreation: boolean;
  entry: 'add-new-wallet-chooser' | 'direct-navigation';
  capability?: string;
  securityReviewApproved: boolean;
  runtime: 'normal-testnet-trial' | 'normal' | 'engineering-preview';
  nativeAppId: string;
  approvedTrialAppId?: string;
  serviceEnvironment?: 'test' | 'production';
  serviceOrigin?: string;
  approvedTestServiceOrigin?: string;
  allowLoopbackService?: boolean;
  activeNetwork: NetworkType;
  chain: Readonly<{ genesisHash: string; verified: boolean }>;
  account: Readonly<{ id: string; network: NetworkType; disposable: boolean }>;
  session: Readonly<{ id: string; accountId: string; network: NetworkType }>;
}>;

export type TrialIneligibilityReason =
  | 'not-fresh-wallet-creation'
  | 'invalid-entry'
  | 'capability-disabled'
  | 'security-review-required'
  | 'invalid-trial-runtime'
  | 'invalid-test-service-origin'
  | 'wrong-network'
  | 'unverified-testnet4-chain'
  | 'account-mismatch'
  | 'session-mismatch'
  | 'stale-context';

export type TrialEligibility = Readonly<{
  eligible: boolean;
  reasons: readonly TrialIneligibilityReason[];
}>;

const isApprovedOrigin = ({
  serviceOrigin: origin,
  approvedTestServiceOrigin: approvedOrigin,
  allowLoopbackService,
}: TrialContext): boolean => {
  if (!origin || !approvedOrigin || origin !== approvedOrigin) return false;
  // React Native and Node do not normalize every authority in the same way.
  const canonical = /^https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::([1-9][0-9]{0,4}))?$/.exec(
    origin
  );
  if (!canonical || (canonical[2] && Number(canonical[2]) > 65535)) return false;

  try {
    const parsed = new URL(origin);
    const approvedLoopback =
      allowLoopbackService === true &&
      parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1' &&
      parsed.port !== '';
    return (
      (parsed.protocol === 'https:' || approvedLoopback) &&
      parsed.origin === origin &&
      parsed.username === '' &&
      parsed.password === ''
    );
  } catch {
    return false;
  }
};

/**
 * Captures the complete authorization context before an async trial request starts.
 * Callers must retain this value and pass it with a newly captured context to
 * recheckTrialEligibility immediately before persisting or applying the result.
 */
export const captureTrialContext = (context: TrialContext): TrialContext =>
  Object.freeze({
    ...context,
    chain: Object.freeze({ ...context.chain }),
    account: Object.freeze({ ...context.account }),
    session: Object.freeze({ ...context.session }),
  });

export const decideTrialEligibility = (context: TrialContext): TrialEligibility => {
  const reasons: TrialIneligibilityReason[] = [];

  if (context.freshWalletCreation !== true) reasons.push('not-fresh-wallet-creation');
  if (context.entry !== 'add-new-wallet-chooser') reasons.push('invalid-entry');
  if (context.capability !== R6_TESTNET_TRIAL_CAPABILITY) reasons.push('capability-disabled');
  if (context.securityReviewApproved !== true) reasons.push('security-review-required');
  if (
    context.runtime !== 'normal-testnet-trial' ||
    !context.approvedTrialAppId ||
    context.nativeAppId !== context.approvedTrialAppId
  ) {
    reasons.push('invalid-trial-runtime');
  }
  if (context.serviceEnvironment !== 'test' || !isApprovedOrigin(context)) {
    reasons.push('invalid-test-service-origin');
  }
  if (context.activeNetwork !== NetworkType.TESTNET) reasons.push('wrong-network');
  if (context.chain.verified !== true || context.chain.genesisHash !== TESTNET4_GENESIS_HASH) {
    reasons.push('unverified-testnet4-chain');
  }
  if (
    !context.account.id ||
    context.account.disposable !== true ||
    context.account.network !== NetworkType.TESTNET
  ) {
    reasons.push('account-mismatch');
  }
  if (
    !context.session.id ||
    context.session.accountId !== context.account.id ||
    context.session.network !== NetworkType.TESTNET
  ) {
    reasons.push('session-mismatch');
  }

  return Object.freeze({ eligible: reasons.length === 0, reasons: Object.freeze(reasons) });
};

export const recheckTrialEligibility = (
  captured: TrialContext,
  current: TrialContext
): TrialEligibility => {
  const currentDecision = decideTrialEligibility(current);
  const fingerprint = (context: TrialContext) =>
    JSON.stringify([
      context.freshWalletCreation,
      context.entry,
      context.capability,
      context.securityReviewApproved,
      context.runtime,
      context.nativeAppId,
      context.approvedTrialAppId,
      context.serviceEnvironment,
      context.serviceOrigin,
      context.approvedTestServiceOrigin,
      context.allowLoopbackService,
      context.activeNetwork,
      context.chain.genesisHash,
      context.chain.verified,
      context.account.id,
      context.account.network,
      context.account.disposable,
      context.session.id,
      context.session.accountId,
      context.session.network,
    ]);

  if (fingerprint(captured) === fingerprint(current)) return currentDecision;

  return Object.freeze({
    eligible: false,
    reasons: Object.freeze([...currentDecision.reasons, 'stale-context']),
  });
};
