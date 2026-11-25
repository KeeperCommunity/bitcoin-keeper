import {
  buildRecoverablePolicyReview,
  type RecoverablePolicyDraftInput,
} from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';
import {
  captureTrialContext,
  decideTrialEligibility,
  recheckTrialEligibility,
  type TrialContext,
} from './trialEligibility';

export type AssistedTestnetDraftScope = Readonly<{
  namespace: 'assisted-multisig-testnet-public-draft-v1';
  accountId: string;
  nativeAppId: string;
  genesisHash: string;
  serviceOrigin: string;
}>;

export interface AssistedTestnetDraftStore {
  /** Read the exact persisted slot for this scope, returning null if it is empty. */
  read(scope: AssistedTestnetDraftScope): Promise<string | null>;
  /**
   * Atomically create the empty slot, or keep an existing byte-identical draft.
   * Reject a conflicting record. A completed write must be durable across restart.
   */
  write(scope: AssistedTestnetDraftScope, value: string): Promise<void>;
}

export interface AssistedTestnetDraftInput {
  policy: RecoverablePolicyDraftInput;
  reviewedDescriptor: string;
}

function checkedDraft(
  context: TrialContext,
  serviceOrigin: string,
  { policy: requestedPolicy, reviewedDescriptor }: AssistedTestnetDraftInput
) {
  const review = buildRecoverablePolicyReview(requestedPolicy);
  const [mobile, hardware, server] = review.base.signers;
  if (review.inheritance !== null || mobile.origin.kind !== 'device-generated') {
    throw new Error('Assisted testnet drafts require a plain device-generated Mobile Key policy');
  }
  const policy = Object.freeze({
    version: review.version,
    network: review.network,
    mobile: Object.freeze({ ...mobile, origin: Object.freeze({ ...mobile.origin }) }),
    hardware: Object.freeze({ ...hardware, origin: Object.freeze({ ...hardware.origin }) }),
    server: Object.freeze({ ...server, origin: Object.freeze({ ...server.origin }) }),
  });
  const { descriptor } = deriveRecoverableTestnetScriptVector(policy, false, 0);
  if (descriptor !== reviewedDescriptor) throw new Error('Reviewed Assisted testnet draft changed');

  const scope: AssistedTestnetDraftScope = Object.freeze({
    namespace: 'assisted-multisig-testnet-public-draft-v1',
    accountId: context.account.id,
    nativeAppId: context.nativeAppId,
    genesisHash: context.chain.genesisHash,
    serviceOrigin,
  });
  return Object.freeze({ scope, descriptor, policy });
}

/** A checked local public draft. The store is responsible for process durability. */
export function createAssistedTestnetDraftStorage({
  getTrialContext,
  storage,
}: {
  getTrialContext(): TrialContext;
  storage: AssistedTestnetDraftStore;
}) {
  if (typeof storage?.read !== 'function' || typeof storage.write !== 'function') {
    throw new Error('Assisted testnet draft storage is unavailable');
  }
  const read = storage.read.bind(storage);
  const write = storage.write.bind(storage);

  function requireCurrent(context: TrialContext) {
    if (!recheckTrialEligibility(context, captureTrialContext(getTrialContext())).eligible) {
      throw new Error('Assisted testnet draft context changed');
    }
  }

  function prepare(input: AssistedTestnetDraftInput) {
    const context = captureTrialContext(getTrialContext());
    const { serviceOrigin } = context;
    if (
      typeof serviceOrigin !== 'string' ||
      typeof context.account.id !== 'string' ||
      typeof context.nativeAppId !== 'string' ||
      !decideTrialEligibility(context).eligible
    ) {
      throw new Error('Assisted testnet drafts are unavailable');
    }
    const draft = checkedDraft(context, serviceOrigin, input);
    return { context, draft, serialized: JSON.stringify(draft) };
  }

  async function load(input: AssistedTestnetDraftInput) {
    const { context, draft, serialized } = prepare(input);
    requireCurrent(context);
    const existing = await read(draft.scope);
    requireCurrent(context);
    if (existing === null) return null;
    if (existing !== serialized) throw new Error('Stored Assisted testnet draft does not match');
    return draft;
  }

  async function save(input: AssistedTestnetDraftInput) {
    const { context, draft, serialized } = prepare(input);
    requireCurrent(context);
    const existing = await read(draft.scope);
    requireCurrent(context);
    if (existing === serialized) return draft;
    if (existing !== null) throw new Error('Stored Assisted testnet draft does not match');

    await write(draft.scope, serialized);
    requireCurrent(context);
    const readback = await read(draft.scope);
    requireCurrent(context);
    if (readback !== serialized) throw new Error('Assisted testnet draft readback did not match');
    return draft;
  }

  return Object.freeze({ load, save });
}
