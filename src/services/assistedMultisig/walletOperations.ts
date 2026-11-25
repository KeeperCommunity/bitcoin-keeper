import { NetworkType } from 'src/services/wallets/enums';
import { createAssistedTestnetMobileKey } from 'src/services/wallets/recoverable/assistedTestnetMobileKey';
import { type RecoverablePolicyDraftInput } from 'src/services/wallets/recoverable/policyDraft';
import {
  createAssistedTestnetService,
  type AssistedTestnetRequestAuthority,
  type AssistedTestnetServerKeyScope,
} from './testnetService';
import { captureTrialContext, decideTrialEligibility, type TrialContext } from './trialEligibility';
import {
  createAssistedWalletChain,
  type AssistedWalletCoin,
  type AssistedWalletNode,
} from './walletChain';
import { readAssistedWalletPolicy } from './walletPolicy';
import {
  buildAssistedWalletSpend,
  finalizeAssistedWalletSpend,
  type AssistedWalletFinalSpend,
  type AssistedWalletSpendRequest,
  type AssistedWalletSpendReview,
} from './walletTransaction';

type WalletEvidence = Readonly<{
  context: TrialContext;
  isCurrent(): boolean;
  policy: RecoverablePolicyDraftInput;
  descriptor: string;
}>;

export type AssistedWalletAccess = WalletEvidence &
  (
    | Readonly<{
        mode: 'enrolled';
        scope: AssistedTestnetServerKeyScope;
        requests: AssistedTestnetRequestAuthority;
      }>
    | Readonly<{ mode: 'recovery' }>
  );

type Spend = ReturnType<typeof buildAssistedWalletSpend>;

/** The device bootstrap supplies access only after local enrollment readback or authenticated restore. */
export function createAssistedWalletOperations(
  access: AssistedWalletAccess,
  node: AssistedWalletNode
) {
  const context = captureTrialContext(access.context);
  const wallet = readAssistedWalletPolicy(access.policy, access.descriptor);
  const chain = createAssistedWalletChain(wallet, node);
  let closed = false;
  let busy = false;
  let snapshot: Awaited<ReturnType<typeof chain.sync>> | undefined;
  let prepared: Readonly<{ spend: Spend; coins: AssistedWalletCoin[] }> | undefined;
  let approval: Spend | undefined;
  let pendingHardware: string | undefined;
  let finalized: AssistedWalletFinalSpend | undefined;
  const current = () => !closed && access.isCurrent();

  function check() {
    if (!current()) throw new Error('The approved Assisted testnet wallet or session changed');
  }
  if (!decideTrialEligibility(context).eligible)
    throw new Error('Assisted Testnet4 wallet is unavailable');
  check();

  const mobile = createAssistedTestnetMobileKey({
    getSession(operation) {
      if (!current() || (operation !== 'sign' && operation !== 'inspect')) return null;
      return {
        accountId: context.account.id,
        sessionId: context.session.id,
        network: NetworkType.TESTNET,
        genesisHash: context.chain.genesisHash,
        nativeAppId: context.nativeAppId,
        reviewedDescriptor: wallet.descriptor,
      };
    },
    async approveSignature(intent) {
      const reviewed = approval;
      approval = undefined;
      return (
        !!reviewed &&
        current() &&
        intent.accountId === context.account.id &&
        intent.sessionId === context.session.id &&
        intent.descriptor === wallet.descriptor &&
        intent.psbt === reviewed.unsignedPsbt &&
        intent.psbtSha256 === reviewed.psbtSha256 &&
        intent.feeSats === reviewed.view.feeSats &&
        intent.outputs.length === reviewed.outputs.length &&
        intent.outputs.every(
          (output, index) =>
            output.satoshis === reviewed.outputs[index].satoshis &&
            output.scriptPubKeyHex === reviewed.outputs[index].scriptPubKeyHex
        )
      );
    },
  });

  async function run<T>(operation: () => Promise<T>) {
    check();
    if (busy) throw new Error('An Assisted testnet wallet operation is already running');
    busy = true;
    try {
      const result = await operation();
      check();
      return result;
    } finally {
      busy = false;
    }
  }

  function resetSpend() {
    prepared = undefined;
    approval = undefined;
    pendingHardware = undefined;
    finalized = undefined;
  }

  function reviewedSpend(review: AssistedWalletSpendReview) {
    const selected = prepared;
    if (!selected || selected.spend.view !== review)
      throw new Error('The displayed spend review changed');
    return selected;
  }

  async function signMobile(review: AssistedWalletSpendReview) {
    const { spend, coins } = reviewedSpend(review);
    await recheckSpend(review, coins);
    check();
    approval = spend;
    try {
      const signed = await mobile.sign({
        policy: wallet.policy,
        descriptor: wallet.descriptor,
        unsignedPsbt: spend.unsignedPsbt,
        prevouts: spend.prevouts,
      });
      check();
      return signed;
    } finally {
      approval = undefined;
    }
  }

  async function recheckSpend(review: AssistedWalletSpendReview, coins: AssistedWalletCoin[]) {
    const change = review.change && wallet.derive(1, review.change.index);
    await chain.recheck(coins, change);
  }

  return Object.freeze({
    mode: access.mode,
    sync: () =>
      run(async () => {
        resetSpend();
        snapshot = undefined;
        await mobile.inspect({ policy: wallet.policy, descriptor: wallet.descriptor });
        const discovered = await chain.sync();
        check();
        snapshot = discovered;
        return Object.freeze({
          receiveAddress: access.mode === 'enrolled' ? discovered.receive.address : null,
          coins: Object.freeze(
            discovered.coins.map(({ id, satoshis, height }) =>
              Object.freeze({ id, satoshis, height })
            )
          ),
          oversizedCoins: Object.freeze(
            discovered.oversizedCoins.map(({ id, satoshis, height }) =>
              Object.freeze({ id, satoshis, height })
            )
          ),
        });
      }),
    review: (request: AssistedWalletSpendRequest) =>
      run(async () => {
        resetSpend();
        if (
          !snapshot ||
          !request.coinIds.length ||
          new Set(request.coinIds).size !== request.coinIds.length
        ) {
          throw new Error('Refresh and choose distinct confirmed wallet coins');
        }
        const byId = new Map(snapshot.coins.map((coin) => [coin.id, coin]));
        const oversized = new Set(snapshot.oversizedCoins.map(({ id }) => id));
        const coins = request.coinIds.map((id) => {
          if (oversized.has(id))
            throw new Error('A selected previous transaction exceeds the trial PSBT size limit');
          const coin = byId.get(id);
          if (!coin) throw new Error('A selected coin is out of date');
          return coin;
        });
        const spend = buildAssistedWalletSpend(wallet, coins, snapshot.change, request);
        if (access.mode === 'recovery' && spend.view.change) {
          throw new Error('Recovery sweeps all selected coins to the reviewed recipient');
        }
        prepared = { spend, coins };
        return spend.view;
      }),
    signWithServer: (review: AssistedWalletSpendReview, verificationToken: string) =>
      run(async () => {
        if (access.mode !== 'enrolled')
          throw new Error('Server signing requires the enrolled trial');
        if (!/^[0-9]{6}$/.test(verificationToken))
          throw new Error('Enter a current six-digit authenticator code');
        const { spend } = reviewedSpend(review);
        if (finalized) throw new Error('The reviewed transaction is already signed');
        pendingHardware = undefined;
        const authority = access.requests;
        const service = createAssistedTestnetService({
          getTrialContext() {
            check();
            return authority.getTrialContext();
          },
          async post(request) {
            check();
            const result = await authority.post(request);
            check();
            return result;
          },
        });
        const reopened = await service.reopenServerKey({
          scope: access.scope,
          policy: wallet.policy,
          reviewedDescriptor: wallet.descriptor,
          verificationToken,
        });
        check();
        // Enrollment is exact and idempotent. Its handle provides the existing co-sign validator.
        const enrolled = await reopened.enroll(verificationToken);
        check();
        const approvedPsbt = await signMobile(review);
        check();
        const returnedPsbt = await enrolled.coSign({
          approvedPsbt,
          prevouts: spend.prevouts,
          change: review.change,
          verificationToken,
        });
        check();
        finalized = finalizeAssistedWalletSpend({
          wallet,
          approvedPsbt,
          returnedPsbt,
          spend,
          secondSigner: 'server',
        });
        return finalized;
      }),
    signForHardware: (review: AssistedWalletSpendReview) =>
      run(async () => {
        reviewedSpend(review);
        if (finalized) throw new Error('The reviewed transaction is already signed');
        if (!pendingHardware) pendingHardware = await signMobile(review);
        return pendingHardware;
      }),
    acceptHardware: (review: AssistedWalletSpendReview, returnedPsbt: string) =>
      run(async () => {
        const { spend, coins } = reviewedSpend(review);
        if (!pendingHardware || finalized)
          throw new Error('Export the approved PSBT to the Coldcard first');
        if (typeof returnedPsbt !== 'string' || returnedPsbt.length >= 100 * 1024) {
          throw new Error('Invalid Coldcard PSBT size');
        }
        await recheckSpend(review, coins);
        check();
        finalized = finalizeAssistedWalletSpend({
          wallet,
          approvedPsbt: pendingHardware,
          returnedPsbt,
          spend,
          secondSigner: 'hardware',
        });
        pendingHardware = undefined;
        return finalized;
      }),
    broadcast: (review: AssistedWalletSpendReview, confirmed: AssistedWalletFinalSpend) =>
      run(async () => {
        const { coins } = reviewedSpend(review);
        if (!finalized || finalized !== confirmed)
          throw new Error('Review the verified signed transaction before broadcasting');
        await recheckSpend(review, coins);
        check();
        const txid = await node.broadcast(confirmed.txHex);
        check();
        if (txid !== confirmed.txid)
          throw new Error('The Testnet4 node did not confirm the transaction ID');
        resetSpend();
        snapshot = undefined;
        return confirmed.txid;
      }),
    discard() {
      check();
      if (busy) throw new Error('An Assisted testnet wallet operation is already running');
      resetSpend();
    },
    close() {
      closed = true;
      snapshot = undefined;
      resetSpend();
    },
  });
}
