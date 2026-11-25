import { Buffer } from 'buffer';
import { createMMKV } from 'react-native-mmkv';
import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { extractColdCardExport } from 'src/hardware/coldcard/genericExport';
import {
  ColdcardOwnershipProofSession,
  createColdcardOwnershipChallenge,
  parseColdcardOwnershipSignature,
  validateColdcardOwnershipExport,
} from 'src/hardware/coldcard/ownershipProof';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';
import {
  validateRecoverableHardwareSigner,
  type RecoverablePolicyDraftInput,
  type RecoverableMobileSigner,
} from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';
import { createAssistedTestnetMobileKey } from 'src/services/wallets/recoverable/assistedTestnetMobileKey';
import {
  createAssistedTestnetDraftStorage,
  type AssistedTestnetDraftStore,
} from './testnetDraftStorage';
import { createAssistedTestnetEnrollment } from './testnetEnrollment';
import {
  type AssistedTestnetServerKeyScope,
  type AssistedTestnetRequestAuthority,
} from './testnetService';
import { exportTrialDocument, selectTrialDocument } from './deviceDocuments';
import { digest, recoveryCredentialId } from './deviceProvision';
import { recheckTrialEligibility, type TrialContext } from './trialEligibility';
import { type AssistedWalletAccess } from './walletOperations';

const bip32 = BIP32Factory(ecc);
export function createDeviceSetup(
  context: TrialContext,
  isCurrent: () => boolean,
  requests: AssistedTestnetRequestAuthority
) {
  function check() {
    if (!isCurrent()) throw new Error('This setup session has closed');
  }
  const local = createMMKV({ id: 'assisted-testnet-setup-v1' });
  const namespace = digest(
    JSON.stringify([
      context.nativeAppId,
      context.account.id,
      context.chain.genesisHash,
      context.serviceOrigin,
    ])
  );
  const slot = (name: string) => namespace + '-' + name;
  // A different service approval must not cause an already-bound account to issue a new signer.
  const serviceSlot =
    'keeper-assisted-account-origin-' +
    digest(JSON.stringify([context.nativeAppId, context.account.id, context.chain.genesisHash]));
  function requireOriginalService() {
    const original = local.getString(serviceSlot);
    if (original !== undefined && original !== context.serviceOrigin)
      throw new Error('Existing trial account belongs to another service');
  }
  function putIfAbsent(key: string, value: string) {
    check();
    // Dedicated app has one JS runtime. Check/create is synchronous with no suspension.
    const previous = local.getString(key);
    if (previous !== undefined && previous !== value)
      throw new Error('A different record already exists for this disposable account');
    if (previous === undefined) local.set(key, value);
    if (local.getString(key) !== value) throw new Error('Local readback did not match');
  }
  let descriptor: string | undefined;
  const mobileKey = createAssistedTestnetMobileKey({
    getSession(operation) {
      if (!isCurrent() || (operation !== 'prepare' && operation !== 'backup')) return null;
      return {
        accountId: context.account.id,
        sessionId: context.session.id,
        network: NetworkType.TESTNET,
        genesisHash: context.chain.genesisHash,
        nativeAppId: context.nativeAppId,
        reviewedDescriptor: descriptor,
      };
    },
    async approveSignature() {
      return false;
    }, // Setup has no spend action.
  });
  const storage: AssistedTestnetDraftStore = {
    async read() {
      check();
      return local.getString(slot('policy')) ?? null;
    },
    async write(_scope, value) {
      putIfAbsent(slot('policy'), value);
    },
  };
  const enrollment = createAssistedTestnetEnrollment({ authority: requests, storage });
  let mobile: RecoverableMobileSigner | undefined;
  let issued: Awaited<ReturnType<typeof enrollment.issue>> | undefined;
  let confirmed = false;
  let issuanceScope: AssistedTestnetServerKeyScope | undefined;
  let proof: ColdcardOwnershipProofSession | undefined;
  let imported: ReturnType<typeof validateRecoverableHardwareSigner> | undefined;
  let policy: RecoverablePolicyDraftInput | undefined;
  let backupVerified = false;
  function currentPolicy() {
    if (!policy) throw new Error('Wallet policy is unavailable');
    return {
      policy,
      reviewedDescriptor: deriveRecoverableTestnetScriptVector(policy, false, 0).descriptor,
    };
  }
  function reopenLocalPending() {
    check();
    requireOriginalService();
    const bytes = local.getString(slot('pending-policy'));
    if (!bytes) return null;
    const record = JSON.parse(bytes);
    const scope = record.issuanceScope;
    if (
      !scope ||
      scope.accountId !== context.account.id ||
      scope.nativeAppId !== context.nativeAppId ||
      scope.genesisHash !== context.chain.genesisHash ||
      scope.serviceOrigin !== context.serviceOrigin ||
      !record.policy ||
      deriveRecoverableTestnetScriptVector(record.policy, false, 0).descriptor !== record.descriptor
    ) {
      throw new Error('Saved policy belongs to a different account, service, or key');
    }
    issuanceScope = Object.freeze({ ...scope });
    policy = record.policy;
    return {
      descriptor: record.descriptor as string,
      enrolled: local.getString(slot('enrolled')) === record.descriptor,
    };
  }
  return {
    reopenLocalPending,
    async openEnrolledWallet(): Promise<AssistedWalletAccess> {
      const pending = reopenLocalPending();
      const scope = issuanceScope;
      if (!pending?.enrolled || !scope) throw new Error('Verify enrollment and backup first');
      const pendingBytes = local.getString(slot('pending-policy'));
      const enrolledBytes = local.getString(slot('policy'));
      const draft = await createAssistedTestnetDraftStorage({
        getTrialContext: () => requests.getTrialContext(),
        storage,
      }).load(currentPolicy());
      function walletIsCurrent() {
        try {
          return (
            isCurrent() &&
            recheckTrialEligibility(context, requests.getTrialContext()).eligible &&
            local.getString(serviceSlot) === scope.serviceOrigin &&
            local.getString(slot('pending-policy')) === pendingBytes &&
            local.getString(slot('policy')) === enrolledBytes &&
            local.getString(slot('enrolled')) === pending.descriptor
          );
        } catch {
          return false;
        }
      }
      if (!draft || draft.descriptor !== pending.descriptor || !walletIsCurrent()) {
        throw new Error('The enrolled Assisted wallet changed');
      }
      return Object.freeze({
        mode: 'enrolled',
        scope,
        policy: draft.policy,
        descriptor: draft.descriptor,
        context,
        isCurrent: walletIsCurrent,
        requests,
      });
    },
    async prepareMobile() {
      check();
      requireOriginalService();
      if (local.contains(slot('policy')) || local.contains(slot('pending-policy')))
        throw new Error(
          'This account already has a saved Assisted policy. Use its recovery document.'
        );
      mobile = await mobileKey.prepare();
      check();
      return mobile.masterFingerprint;
    },
    async requestServer(maxTransactionAmount: number) {
      check();
      if (
        !mobile ||
        issued ||
        !Number.isSafeInteger(maxTransactionAmount) ||
        maxTransactionAmount <= 0
      )
        throw new Error('Invalid Server Key setup');
      issued = await enrollment.issue({
        none: false,
        maxTransactionAmount,
        timeWindow: 60000,
      });
      check();
      putIfAbsent(serviceSlot, context.serviceOrigin!);
      issuanceScope = issued.scope;
      return {
        verifier: issued.authenticator.verifier,
        fingerprint: issued.signer.masterFingerprint,
      };
    },
    async confirmServer(code: string) {
      check();
      if (!issued) throw new Error('Missing Server Key');
      await issued.confirmAuthenticator(code);
      confirmed = true;
      check();
    },
    async importHardware(displayFingerprint: string) {
      check();
      if (!confirmed) throw new Error('Confirm the Server Key first');
      const data = JSON.parse(await selectTrialDocument(128 * 1024));
      check();
      const validated = validateColdcardOwnershipExport(data);
      const root = bip32.fromBase58(data.xpub, bitcoin.networks.testnet);
      if (
        validated.account !== 0 ||
        !root.isNeutered() ||
        root.depth !== 0 ||
        root.index !== 0 ||
        Buffer.from(root.fingerprint).toString('hex').toUpperCase() !==
          validated.xfp.toUpperCase() ||
        displayFingerprint.toUpperCase() !== validated.xfp.toUpperCase()
      )
        throw new Error(
          'Testnet account zero and the fingerprint shown on the Coldcard must match'
        );
      const info = extractColdCardExport(data, true);
      imported = validateRecoverableHardwareSigner({
        role: 'hardware',
        signerType: SignerType.COLDCARD,
        masterFingerprint: info.masterFingerprint,
        xpub: info.xpub,
        derivationPath: validated.bip48_2.deriv,
        origin: {
          kind: 'hardware-device',
          device: SignerType.COLDCARD,
          transport: 'file',
          sourceId: digest(info.xpub),
        },
      });
      proof = new ColdcardOwnershipProofSession(
        createColdcardOwnershipChallenge(data, {
          accountId: context.account.id,
          sessionId: context.session.id,
        })
      );
      const challenge = proof.challenge;
      await exportTrialDocument(
        [challenge.message, challenge.derivationPath.replace(/'/g, 'h'), 'P2PKH'].join('\n') + '\n',
        'keeper-ownership.txt'
      );
      check();
      return challenge.address;
    },
    async verifyHardware() {
      check();
      if (!proof || !imported || !mobile || !issued || !confirmed)
        throw new Error('No pending ownership challenge');
      const signed = await selectTrialDocument(2048);
      check();
      proof.verify(parseColdcardOwnershipSignature(proof.challenge, signed));
      policy = {
        version: 1,
        network: NetworkType.TESTNET,
        mobile,
        hardware: imported,
        server: issued.signer,
      };
      return currentPolicy().reviewedDescriptor;
    },
    async backup(credentialHex: string, displayedDescriptor: string) {
      check();
      const reviewed = currentPolicy();
      if (reviewed.reviewedDescriptor !== displayedDescriptor)
        throw new Error('The displayed policy changed');
      if (!/^[0-9a-fA-F]{64}$/.test(credentialHex) || /^([0-9a-f]{2})\1{31}$/i.test(credentialHex))
        throw new Error('Enter the separately generated 32-byte test recovery credential');
      descriptor = reviewed.reviewedDescriptor;
      if (!issuanceScope) throw new Error('Original Server Key setup scope is missing');
      const secret = Buffer.from(credentialHex, 'hex');
      const credentialId = recoveryCredentialId(credentialHex, issuanceScope);
      let backupId = '';
      try {
        putIfAbsent(
          slot('pending-policy'),
          JSON.stringify({ issuanceScope, descriptor, policy: reviewed.policy })
        );
        const expected = {
          policy: reviewed.policy,
          descriptor,
          credentialId,
          recoverySecret: secret,
        };
        await mobileKey.backup(expected, {
          async read(id) {
            check();
            backupId = id;
            return local.getString(slot('backup-' + id)) ?? null;
          },
          async writeIfAbsent(id, value) {
            putIfAbsent(slot('backup-' + id), value);
          },
        });
        check();
        const encrypted = local.getString(slot('backup-' + backupId));
        if (!encrypted) throw new Error('Missing encrypted backup');
        const doc = {
          format: 'keeper-assisted-testnet-recovery-v1',
          issuanceScope,
          accountId: context.account.id,
          descriptor,
          policy: reviewed.policy,
          backupId,
          credentialId,
          encrypted,
        };
        await exportTrialDocument(descriptor + '\n', 'keeper-testnet-policy.txt');
        check();
        await exportTrialDocument(JSON.stringify(doc), 'keeper-testnet-recovery.json');
        check();
        const selected = JSON.parse(await selectTrialDocument(256 * 1024));
        check();
        if (
          selected.format !== doc.format ||
          JSON.stringify(selected.issuanceScope) !== JSON.stringify(issuanceScope) ||
          selected.accountId !== doc.accountId ||
          selected.descriptor !== descriptor ||
          selected.backupId !== backupId ||
          selected.credentialId !== credentialId ||
          JSON.stringify(selected.policy) !== JSON.stringify(reviewed.policy) ||
          selected.encrypted !== encrypted
        )
          throw new Error('The selected recovery document differs');
        await mobileKey.backup(expected, {
          async read(id) {
            check();
            if (id !== selected.backupId) throw new Error('Backup identity changed');
            return selected.encrypted;
          },
          async writeIfAbsent() {
            throw new Error('Recovery document is read-only');
          },
        });
        check();
        backupVerified = true;
      } finally {
        secret.fill(0);
      }
    },
    async enroll(code: string) {
      check();
      const reviewed = currentPolicy();
      if (
        (!confirmed && issued) ||
        !issuanceScope ||
        !backupVerified ||
        reviewed.reviewedDescriptor !== descriptor
      )
        throw new Error('Review and verify the owner-held backup first');
      const input = { ...reviewed, verificationToken: code };
      const result = issued
        ? await issued.verifyAndSave(input)
        : await enrollment.resume({ ...input, scope: issuanceScope });
      check();
      if (!result.enrollmentVerified || result.publicDraft.descriptor !== descriptor)
        throw new Error('Enrolled policy changed');
      putIfAbsent(slot('enrolled'), descriptor);
      return descriptor;
    },
  };
}
