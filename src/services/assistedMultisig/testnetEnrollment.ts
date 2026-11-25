import {
  buildRecoverablePolicyReview,
  type RecoverablePolicyDraftInput,
} from 'src/services/wallets/recoverable/policyDraft';
import {
  createAssistedTestnetDraftStorage,
  type AssistedTestnetDraftInput,
  type AssistedTestnetDraftStore,
} from './testnetDraftStorage';
import {
  createAssistedTestnetService,
  type AssistedTestnetRequestAuthority,
  type AssistedTestnetReopenInput,
} from './testnetService';
import { captureTrialContext, recheckTrialEligibility } from './trialEligibility';

/**
 * Completes the reviewed public enrollment checkpoint for the approved trial.
 * The caller still needs native backup, restore, hardware and wallet activation.
 */
export function createAssistedTestnetEnrollment({
  authority,
  storage,
}: {
  authority: AssistedTestnetRequestAuthority;
  storage: AssistedTestnetDraftStore;
}) {
  const service = createAssistedTestnetService(authority);
  const getTrialContext = authority.getTrialContext.bind(authority);
  const drafts = createAssistedTestnetDraftStorage({ getTrialContext, storage });

  async function issue(restrictions: Parameters<typeof service.issueServerKey>[0]) {
    const captured = captureTrialContext(getTrialContext());
    function requireCurrent() {
      if (!recheckTrialEligibility(captured, captureTrialContext(getTrialContext())).eligible) {
        throw new Error('Assisted testnet enrollment context changed');
      }
    }
    requireCurrent();
    const issued = await service.issueServerKey(restrictions);
    requireCurrent();

    async function verifyAndSave({
      policy,
      reviewedDescriptor,
      verificationToken,
    }: AssistedTestnetDraftInput & { verificationToken: string }) {
      requireCurrent();
      const review = buildRecoverablePolicyReview(policy);
      const [mobile, hardware, server] = review.base.signers;
      if (
        review.inheritance !== null ||
        server.origin.sourceId !== issued.signer.origin.sourceId ||
        server.xpub !== issued.signer.xpub ||
        server.masterFingerprint !== issued.signer.masterFingerprint ||
        server.derivationPath !== issued.signer.derivationPath
      ) {
        throw new Error('Assisted testnet draft does not contain the issued Server Key');
      }
      const reviewedPolicy: RecoverablePolicyDraftInput = {
        version: review.version,
        network: review.network,
        mobile,
        hardware,
        server,
      };
      const draftInput = { policy: reviewedPolicy, reviewedDescriptor };
      // Reject a conflicting local draft before confirming any remote policy.
      await drafts.load(draftInput);
      requireCurrent();
      const confirmed = await issued.confirm(verificationToken);
      requireCurrent();
      await confirmed.enroll({ ...draftInput, verificationToken });
      requireCurrent();
      const publicDraft = await drafts.save(draftInput);
      requireCurrent();
      return Object.freeze({ publicDraft, enrollmentVerified: true as const });
    }

    return Object.freeze({
      scope: issued.scope,
      signer: issued.signer,
      authenticator: issued.authenticator,
      async confirmAuthenticator(code: string) {
        requireCurrent();
        await issued.confirm(code);
        requireCurrent();
      },
      verifyAndSave,
    });
  }

  async function resume(input: AssistedTestnetReopenInput) {
    const captured = captureTrialContext(getTrialContext());
    const check = () => {
      if (!recheckTrialEligibility(captured, captureTrialContext(getTrialContext())).eligible)
        throw new Error('Assisted testnet resume context changed');
    };
    check();
    await drafts.load(input);
    check();
    const reopened = await service.reopenServerKey(input);
    check();
    await reopened.enroll(input.verificationToken);
    check();
    const publicDraft = await drafts.save(input);
    check();
    return Object.freeze({ publicDraft, enrollmentVerified: true as const });
  }
  return Object.freeze({ issue, resume });
}
