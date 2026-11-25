import { Buffer } from 'buffer';
import { NetworkType } from 'src/services/wallets/enums';
import { createAssistedTestnetMobileKey } from 'src/services/wallets/recoverable/assistedTestnetMobileKey';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';
import { selectTrialDocument } from './deviceDocuments';
import { recoveryCredentialId } from './deviceProvision';
import {
  captureTrialContext,
  recheckTrialEligibility,
  type TrialContext,
} from './trialEligibility';
import { type AssistedWalletAccess } from './walletOperations';

/** Restores the independently reviewed Mobile Key from the selected encrypted file.
 * This path never constructs a service client or accepts a new server/hardware signer. */
export async function restoreDeviceWallet(
  getCurrent: () => TrialContext | null,
  expectedDescriptor: string,
  credentialHex: string
): Promise<Readonly<{ fingerprint: string; wallet: AssistedWalletAccess | null }>> {
  const currentContext = getCurrent();
  if (!currentContext) throw new Error('This trial account is unavailable');
  const captured = captureTrialContext(currentContext);
  function current() {
    const fresh = getCurrent();
    return !!captured && !!fresh && recheckTrialEligibility(captured, fresh).eligible;
  }
  if (!expectedDescriptor || !/^[0-9a-f]{64}$/i.test(credentialHex))
    throw new Error('Recovery details are incomplete');
  const text = await selectTrialDocument(256 * 1024);
  if (!current()) throw new Error('Recovery session changed');
  const doc = JSON.parse(text);
  if (
    doc.format !== 'keeper-assisted-testnet-recovery-v1' ||
    doc.accountId !== captured.account.id ||
    doc.descriptor !== expectedDescriptor ||
    doc.policy?.network !== NetworkType.TESTNET ||
    deriveRecoverableTestnetScriptVector(doc.policy, false, 0).descriptor !== expectedDescriptor ||
    doc.credentialId !== recoveryCredentialId(credentialHex, doc.issuanceScope) ||
    typeof doc.backupId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(doc.backupId) ||
    typeof doc.encrypted !== 'string' ||
    !doc.encrypted
  )
    throw new Error('Recovery document is not the independently reviewed wallet');
  const controller = createAssistedTestnetMobileKey({
    getSession(operation) {
      if (!current() || operation !== 'restore') return null;
      return {
        accountId: captured.account.id,
        sessionId: captured.session.id,
        network: NetworkType.TESTNET,
        genesisHash: captured.chain.genesisHash,
        nativeAppId: captured.nativeAppId,
        reviewedDescriptor: expectedDescriptor,
      };
    },
    async approveSignature() {
      return false;
    },
  });
  const secret = Buffer.from(credentialHex, 'hex');
  try {
    const signer = await controller.restore(
      {
        policy: doc.policy,
        descriptor: expectedDescriptor,
        credentialId: doc.credentialId,
        recoverySecret: secret,
      },
      {
        async read(id) {
          if (!current() || id !== doc.backupId) throw new Error('Recovery binding changed');
          return doc.encrypted;
        },
        async writeIfAbsent() {
          throw new Error('Recovery file is read-only');
        },
      }
    );
    if (
      !current() ||
      signer.xpub !== doc.policy.mobile.xpub ||
      signer.masterFingerprint !== doc.policy.mobile.masterFingerprint
    )
      throw new Error('Restored Mobile Key differs');
    const scope = doc.issuanceScope;
    const matchesScope =
      scope &&
      scope.accountId === captured.account.id &&
      scope.nativeAppId === captured.nativeAppId &&
      scope.genesisHash === captured.chain.genesisHash &&
      scope.serviceOrigin === captured.serviceOrigin;
    const wallet: AssistedWalletAccess | null = matchesScope
      ? Object.freeze({
          mode: 'recovery',
          context: captured,
          isCurrent: current,
          policy: doc.policy,
          descriptor: expectedDescriptor,
        })
      : null;
    return Object.freeze({ fingerprint: signer.masterFingerprint, wallet });
  } finally {
    secret.fill(0);
  }
}

export async function restoreDeviceBackup(
  getCurrent: () => TrialContext | null,
  expectedDescriptor: string,
  credentialHex: string
) {
  return (await restoreDeviceWallet(getCurrent, expectedDescriptor, credentialHex)).fingerprint;
}
