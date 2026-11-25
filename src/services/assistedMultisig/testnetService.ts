import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import { VerificationType } from 'src/models/interfaces/AssistedKeys';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';
import {
  buildRecoverablePolicyReview,
  type RecoverablePolicyDraftInput,
  type RecoverableServerSigner,
} from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';
import {
  verifyAssistedTestnetPsbt,
  type AssistedTestnetPrevout,
} from 'src/services/wallets/recoverable/verifyAssistedTestnetPsbt';
import {
  captureTrialContext,
  decideTrialEligibility,
  recheckTrialEligibility,
  type TrialContext,
} from './trialEligibility';

const network = bitcoin.networks.testnet;
const bip32 = BIP32Factory(ecc);
const maxBodyBytes = 100 * 1024;

type AssistedRoute =
  | '/v3/setupSigner'
  | '/v3/validateSingerSetup'
  | '/v3/fetchSignerSetup'
  | '/v3/enrollAssistedWallet'
  | '/v3/signTransaction';

export interface AssistedTestnetRequestAuthority {
  getTrialContext(): TrialContext;
  /**
   * Send only for this still-authorized disposable account/session. Inject the
   * isolated service's HEXA_ID, refuse redirects, and return the actual URL and
   * parsed body of a successful response. Reject missing authority and non-2xx.
   */
  post(
    request: Readonly<{
      context: TrialContext;
      url: string;
      redirect: 'error';
      body: Readonly<Record<string, unknown>>;
    }>
  ): Promise<Readonly<{ url: string; body: unknown }>>;
}

interface SpendingRestrictions {
  none: boolean;
  maxTransactionAmount: number | null;
  timeWindow: number | null;
}

interface ReviewedWalletInput {
  policy: RecoverablePolicyDraftInput;
  reviewedDescriptor: string;
}

interface EnrollmentInput extends ReviewedWalletInput {
  verificationToken: string;
}

export type AssistedTestnetServerKeyScope = Readonly<{
  accountId: string;
  nativeAppId: string;
  genesisHash: string;
  serviceOrigin: string;
}>;

export interface AssistedTestnetReopenInput extends EnrollmentInput {
  /** The issuance scope from the authenticated original setup, across app sessions. */
  scope: AssistedTestnetServerKeyScope;
}

interface CoSignInput {
  /** Mobile-signed PSBT already approved for these recipients, fees and change. */
  approvedPsbt: string;
  prevouts: readonly AssistedTestnetPrevout[];
  change: Readonly<{ address: string; index: number }> | null;
  verificationToken: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid Assisted testnet service response');
  }
  return value as Record<string, unknown>;
}

function requireTotp(value: string): void {
  if (typeof value !== 'string' || value.length !== 6 || !/^[0-9]{6}$/.test(value)) {
    throw new Error('Assisted testnet authorization requires a six-digit code');
  }
}

function readPublicServerKey({
  id,
  isBIP85,
  xpub,
  masterFingerprint,
  derivationPath,
}: Record<string, unknown>): RecoverableServerSigner {
  if (
    isBIP85 !== true ||
    typeof id !== 'string' ||
    typeof xpub !== 'string' ||
    !/^tpub[1-9A-HJ-NP-Za-km-z]{107}$/.test(xpub) ||
    typeof masterFingerprint !== 'string' ||
    !/^[0-9a-f]{8}$/i.test(masterFingerprint) ||
    derivationPath !== "m/48'/1'/0'/2'"
  ) {
    throw new Error('Invalid Assisted testnet Server Key metadata');
  }
  try {
    const key = bip32.fromBase58(xpub, network);
    if (
      key.depth !== 4 ||
      key.index !== 0x80000002 ||
      id !== Buffer.from(key.fingerprint).toString('hex').toUpperCase()
    ) {
      throw new Error('Invalid public key origin');
    }
  } catch {
    throw new Error('Invalid Assisted testnet Server Key metadata');
  }
  return Object.freeze({
    role: 'server',
    signerType: SignerType.POLICY_SERVER,
    xpub,
    masterFingerprint: masterFingerprint.toUpperCase(),
    derivationPath,
    origin: Object.freeze({ kind: 'keeper-server-key', sourceId: id }),
  });
}

function readSetup(response: Record<string, unknown>) {
  if (response.setupSuccessful !== true)
    throw new Error('Assisted testnet setup was not confirmed');
  const { id, isBIP85, bhXpub, masterFingerprint, derivationPath, verification } = asRecord(
    response.setupData
  );
  const signer = readPublicServerKey({
    id,
    isBIP85,
    xpub: bhXpub,
    masterFingerprint,
    derivationPath,
  });
  const { method, verifier } = asRecord(verification);
  if (
    method !== VerificationType.TWO_FA ||
    typeof verifier !== 'string' ||
    !/^[A-Z2-7]{16,128}$/i.test(verifier)
  ) {
    throw new Error('Invalid Assisted testnet authenticator setup');
  }
  return { signer, authenticator: Object.freeze({ method, verifier }) };
}

function serverKeyScope(context: TrialContext): AssistedTestnetServerKeyScope {
  return Object.freeze({
    accountId: context.account.id,
    nativeAppId: context.nativeAppId,
    genesisHash: context.chain.genesisHash,
    serviceOrigin: context.serviceOrigin,
  });
}

function isSameServerKey(a: RecoverableServerSigner, b: RecoverableServerSigner): boolean {
  return (
    a.origin.sourceId === b.origin.sourceId &&
    a.xpub === b.xpub &&
    a.masterFingerprint === b.masterFingerprint &&
    a.derivationPath === b.derivationPath
  );
}

function reviewWallet({ policy, reviewedDescriptor }: ReviewedWalletInput) {
  const review = buildRecoverablePolicyReview(policy);
  const [mobile, hardware, server] = review.base.signers;
  if (review.inheritance !== null || mobile.origin.kind !== 'device-generated') {
    throw new Error(
      'Assisted testnet enrollment requires a plain device-generated Mobile Key policy'
    );
  }
  const enrolledPolicy: RecoverablePolicyDraftInput = {
    version: review.version,
    network: NetworkType.TESTNET,
    mobile,
    hardware,
    server,
  };
  const { descriptor } = deriveRecoverableTestnetScriptVector(enrolledPolicy, false, 0);
  if (reviewedDescriptor !== descriptor)
    throw new Error('Reviewed Assisted testnet policy changed');
  return { enrolledPolicy, descriptor };
}

/** The isolated candidate has no default transport or runtime registration. */
export function createAssistedTestnetService(authority: AssistedTestnetRequestAuthority) {
  if (typeof authority?.getTrialContext !== 'function' || typeof authority.post !== 'function') {
    throw new Error('Assisted testnet request authority is unavailable');
  }
  const getTrialContext = authority.getTrialContext.bind(authority);
  const send = authority.post.bind(authority);

  async function post(context: TrialContext, route: AssistedRoute, body: Record<string, unknown>) {
    function requireCurrentContext() {
      if (!recheckTrialEligibility(context, captureTrialContext(getTrialContext())).eligible) {
        throw new Error('Assisted testnet context changed');
      }
    }

    requireCurrentContext();
    const url = `${context.serviceOrigin}${route}`;
    // The authority adds its own scoped credential to this request. It must also
    // enforce the server limit on the complete wire body.
    if (Buffer.byteLength(JSON.stringify(body), 'utf8') >= maxBodyBytes) {
      throw new Error('Assisted testnet request exceeds the service body limit');
    }
    let response: Awaited<ReturnType<typeof send>>;
    try {
      response = await send({ context, url, redirect: 'error', body });
    } catch {
      throw new Error('Assisted testnet request failed');
    }
    requireCurrentContext();
    if (response?.url !== url) throw new Error('Assisted testnet response endpoint changed');
    return asRecord(response.body);
  }

  function bindEnrollment(context: TrialContext) {
    return async function enroll(
      { enrolledPolicy, descriptor }: ReturnType<typeof reviewWallet>,
      verificationToken: string
    ) {
      requireTotp(verificationToken);
      const id = enrolledPolicy.server.origin.sourceId;
      const enrollment = await post(context, '/v3/enrollAssistedWallet', {
        id,
        verificationToken,
        descriptor,
      });
      if (enrollment.enrolled !== true || enrollment.descriptor !== descriptor) {
        throw new Error('Assisted testnet enrollment did not confirm the reviewed policy');
      }

      async function coSign(input: CoSignInput): Promise<string> {
        const {
          approvedPsbt,
          verificationToken,
          change: requestedChange,
          prevouts: expectedPrevouts,
        } = input;
        requireTotp(verificationToken);
        const change =
          requestedChange === null
            ? null
            : { address: requestedChange?.address, index: requestedChange?.index };
        if (
          change &&
          (typeof change.address !== 'string' ||
            !change.address ||
            !Number.isSafeInteger(change.index) ||
            change.index < 0 ||
            change.index > 0x7fffffff)
        ) {
          throw new Error('Invalid Assisted testnet change');
        }
        if (
          typeof approvedPsbt !== 'string' ||
          !approvedPsbt ||
          approvedPsbt.length >= maxBodyBytes
        ) {
          throw new Error('Invalid Assisted testnet approved PSBT');
        }
        const approved = bitcoin.Psbt.fromBase64(approvedPsbt, { network });
        if (
          !approved.inputCount ||
          !Array.isArray(expectedPrevouts) ||
          approved.inputCount !== expectedPrevouts.length ||
          approved.data.inputs.some(
            ({ nonWitnessUtxo, witnessUtxo, witnessScript, bip32Derivation }) =>
              !nonWitnessUtxo || !witnessUtxo || !witnessScript || bip32Derivation?.length !== 3
          )
        ) {
          throw new Error('Assisted testnet PSBT requires complete prevout and signer data');
        }
        if (change) {
          const script = bitcoin.address.toOutputScript(change.address, network);
          const expectedChange = deriveRecoverableTestnetScriptVector(
            enrolledPolicy,
            true,
            change.index
          ).scriptPubKey;
          if (
            !script.equals(expectedChange) ||
            approved.txOutputs.filter((output) => output.script.equals(script)).length !== 1
          ) {
            throw new Error(
              'Assisted testnet change does not match the enrolled policy and approved PSBT'
            );
          }
        }
        const mobileAccount = bip32.fromBase58(enrolledPolicy.mobile.xpub, network);
        const transactionInputs = approved.txInputs;
        const prevouts = expectedPrevouts.map((prevout, index) => {
          const { transactionId, outputIndex, satoshis, scriptPubKey, isChange, addressIndex } =
            prevout;
          const txInput = transactionInputs[index];
          const { witnessUtxo, partialSig } = approved.data.inputs[index];
          if (
            !Buffer.isBuffer(scriptPubKey) ||
            transactionId !== Buffer.from(txInput.hash).reverse().toString('hex') ||
            outputIndex !== txInput.index ||
            !Number.isSafeInteger(satoshis) ||
            satoshis <= 0 ||
            witnessUtxo.value !== satoshis ||
            !witnessUtxo.script.equals(scriptPubKey) ||
            typeof isChange !== 'boolean' ||
            !Number.isSafeInteger(addressIndex) ||
            addressIndex < 0 ||
            addressIndex > 0x7fffffff
          ) {
            throw new Error('Assisted testnet PSBT input does not match the verified prevout');
          }
          const mobilePubkey = Buffer.from(
            mobileAccount.derive(isChange ? 1 : 0).derive(addressIndex).publicKey
          );
          if (
            partialSig?.length !== 1 ||
            !partialSig[0].pubkey.equals(mobilePubkey) ||
            bitcoin.script.signature.decode(partialSig[0].signature).hashType !==
              bitcoin.Transaction.SIGHASH_ALL ||
            !approved.validateSignaturesOfInput(index, (pubkey, hash, sig) =>
              ecc.verify(hash, pubkey, sig, true)
            )
          ) {
            throw new Error(
              'Assisted testnet request requires the approved Mobile signature on every input'
            );
          }
          return {
            transactionId,
            outputIndex,
            satoshis,
            scriptPubKey: Buffer.from(scriptPubKey),
            isChange,
            addressIndex,
          };
        });
        const response = await post(context, '/v3/signTransaction', {
          id,
          verificationToken,
          serializedPSBT: approvedPsbt,
          descriptor,
          change,
        });
        const { signedPSBT, delayed, delayedTransaction } = response;
        if (
          typeof signedPSBT !== 'string' ||
          (delayed !== undefined && delayed !== false) ||
          delayedTransaction !== undefined
        ) {
          throw new Error('Assisted testnet co-signing requires an immediate signed PSBT');
        }
        return verifyAssistedTestnetPsbt({
          policy: enrolledPolicy,
          approvedPsbt,
          returnedPsbt: signedPSBT,
          prevouts,
          secondSigner: 'server',
        });
      }

      return Object.freeze({ descriptor, coSign });
    };
  }

  async function issueServerKey(restrictions: SpendingRestrictions) {
    const context = captureTrialContext(getTrialContext());
    if (!decideTrialEligibility(context).eligible)
      throw new Error('Assisted testnet is unavailable');
    const { none, maxTransactionAmount, timeWindow } = restrictions;
    if (
      typeof none !== 'boolean' ||
      [maxTransactionAmount, timeWindow].some(
        (value) => value !== null && (!Number.isSafeInteger(value) || value < 0)
      )
    ) {
      throw new Error('Invalid Assisted testnet spending restrictions');
    }
    const { signer, authenticator } = readSetup(
      await post(context, '/v3/setupSigner', {
        assistedTestnet: true,
        policy: {
          verification: { method: VerificationType.TWO_FA },
          restrictions: { none, maxTransactionAmount, timeWindow },
          signingDelay: null,
        },
      })
    );
    const enroll = bindEnrollment(context);
    async function confirm(verificationToken: string) {
      requireTotp(verificationToken);
      const response = await post(context, '/v3/validateSingerSetup', {
        id: signer.origin.sourceId,
        verificationToken,
      });
      if (response.valid !== true)
        throw new Error('Assisted testnet authenticator was not confirmed');
      return Object.freeze({
        async enroll(input: EnrollmentInput) {
          const { verificationToken: currentCode } = input;
          requireTotp(currentCode);
          const reviewed = reviewWallet(input);
          if (!isSameServerKey(signer, reviewed.enrolledPolicy.server)) {
            throw new Error('Assisted testnet policy must contain this issued Server Key');
          }
          return enroll(reviewed, currentCode);
        },
      });
    }

    return Object.freeze({ scope: serverKeyScope(context), signer, authenticator, confirm });
  }

  async function reopenServerKey(input: AssistedTestnetReopenInput) {
    const context = captureTrialContext(getTrialContext());
    if (!decideTrialEligibility(context).eligible)
      throw new Error('Assisted testnet is unavailable');
    const scope = serverKeyScope(context);
    const { scope: original, verificationToken } = input;
    if (
      !original ||
      original.accountId !== scope.accountId ||
      original.nativeAppId !== scope.nativeAppId ||
      original.genesisHash !== scope.genesisHash ||
      original.serviceOrigin !== scope.serviceOrigin
    ) {
      throw new Error('Assisted testnet Server Key belongs to a different setup scope');
    }
    requireTotp(verificationToken);
    const reviewed = reviewWallet(input);
    const expected = reviewed.enrolledPolicy.server;
    const signer = readPublicServerKey({
      id: expected.origin.sourceId,
      isBIP85: true,
      xpub: expected.xpub,
      masterFingerprint: expected.masterFingerprint,
      derivationPath: expected.derivationPath,
    });
    const response = await post(context, '/v3/fetchSignerSetup', {
      id: signer.origin.sourceId,
      verificationToken,
    });
    if (response.valid !== true || response.linkedViaSecondary !== false) {
      throw new Error('Assisted testnet reopen requires the original primary authenticator');
    }
    const { method, verifier } = asRecord(asRecord(response.policy).verification);
    if (method !== VerificationType.TWO_FA || verifier !== null) {
      throw new Error('Invalid Assisted testnet reopen authenticator metadata');
    }
    if (!isSameServerKey(signer, readPublicServerKey(response))) {
      throw new Error('Assisted testnet reopened Server Key differs from the reviewed key');
    }
    const enroll = bindEnrollment(context);
    return Object.freeze({
      scope,
      signer,
      descriptor: reviewed.descriptor,
      enroll: (currentCode: string) => enroll(reviewed, currentCode),
    });
  }

  return Object.freeze({ issueServerKey, reopenServerKey });
}
