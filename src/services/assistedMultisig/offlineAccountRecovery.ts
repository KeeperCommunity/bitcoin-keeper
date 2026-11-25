import { NativeModules } from 'react-native';
import { Buffer } from 'buffer';
import * as bip39 from 'bip39';
import { createHash } from 'crypto';
import ElectrumClient from 'src/services/electrum/client';
import { NetworkType } from 'src/services/wallets/enums';
import { createAssistedTestnetMobileKey } from 'src/services/wallets/recoverable/assistedTestnetMobileKey';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';
import dbManager from 'src/storage/realm/dbManager';
import { RealmSchema } from 'src/storage/realm/enum';
import { store } from 'src/store/store';
import { currentBackupAccountSession } from 'src/services/backup/transport';
import { currentTrialLocalSession } from './trialLocalSession';
import { assistedBuildKind } from './trialBuild';
import { readProvision, recoveryCredentialId, verifyTrialGenesis } from './deviceProvision';
import { trialBundleId, TESTNET4_GENESIS_HASH } from './trialEligibility';
import { randomName } from './deviceDocuments';

type Claim = Readonly<{ accountId: string; mnemonic: string; check(): void }>;
export type OfflineTrialAccountProof = Readonly<{ token: object }>;
const claims = new WeakMap<OfflineTrialAccountProof, Claim>();

export function originalKeeperAccountId(mnemonic: string) {
  if (mnemonic.split(' ').length !== 12 || !bip39.validateMnemonic(mnemonic))
    throw new Error('Invalid Keeper recovery phrase');
  const seed = bip39.mnemonicToSeedSync(mnemonic);
  try {
    return createHash('sha256').update(seed).digest('hex');
  } finally {
    seed.fill(0);
  }
}

export function canStartOfflineTrialRecovery() {
  if (assistedBuildKind() !== 'isolated' || !currentTrialLocalSession()) return false;
  const state = store.getState();
  return (
    state.settings.bitcoinNetworkType === NetworkType.TESTNET &&
    !state.storage.appCreated &&
    (state.account.allAccounts.length === 0 ||
      (state.account.allAccounts.length === 1 &&
        state.account.allAccounts[0].appId === state.storage.appId)) &&
    /^[0-9a-f]{64}$/.test(NativeModules.KeeperAssistedTestnetMobileKey?.provisionSha256 ?? '')
  );
}

export function openOfflineTrialAccountProof(proof: OfflineTrialAccountProof): Claim {
  const claim = claims.get(proof);
  if (!claim) throw new Error('Authenticated Assisted account proof unavailable');
  claims.delete(proof);
  claim.check();
  return claim;
}

/** The original Keeper recovery phrase identifies the account. The separately pinned approval,
 * descriptor and encrypted Mobile Key file authorize recovering only its Assisted trial wallet. */
export async function withOfflineTrialAccountProof(
  input: {
    mnemonic: string;
    descriptor: string;
    credential: string;
    approval: string;
    backup: string;
  },
  isVisible: () => boolean,
  recover: (proof: OfflineTrialAccountProof, accountId: string) => Promise<void>
) {
  if (!isVisible() || !canStartOfflineTrialRecovery())
    throw new Error('Isolated recovery unavailable');
  const mnemonic = input.mnemonic.trim().normalize('NFKD').split(/\s+/).join(' ');
  const accountId = originalKeeperAccountId(mnemonic);
  const localSession = currentTrialLocalSession();
  const generation = ElectrumClient.getConnectionGeneration();
  const initialSession = currentBackupAccountSession();
  const selected = store.getState().storage.appId || '';
  const pin = NativeModules.KeeperAssistedTestnetMobileKey.provisionSha256;
  const provision = readProvision(input.approval, pin, accountId, Date.now());
  const sessionId = randomName();

  let active = true;
  function check() {
    if (!active) throw new Error('Expired Assisted account proof');
    const state = store.getState();
    const id = state.storage.appId || '';
    const persisted = dbManager.getObjectByIndex(RealmSchema.KeeperApp) as unknown as
      | { id: string }
      | undefined;
    if (
      !isVisible() ||
      !localSession ||
      currentTrialLocalSession() !== localSession ||
      state.settings.bitcoinNetworkType !== NetworkType.TESTNET ||
      (selected && selected !== accountId) ||
      (id && id !== accountId) ||
      (persisted && persisted.id !== accountId) ||
      state.account.allAccounts.some((owner) => owner.appId !== accountId) ||
      currentBackupAccountSession() !== initialSession + (!selected && id === accountId ? 1 : 0) ||
      Date.now() >= provision.expiresAt ||
      NativeModules.KeeperAssistedTestnetMobileKey?.provisionSha256 !== pin
    ) {
      throw new Error('The isolated recovery account or approval changed');
    }
    ElectrumClient.assertConnectionGeneration(generation, NetworkType.TESTNET);
  }
  check();
  verifyTrialGenesis(await ElectrumClient.readTestnetGenesisHeader());
  check();
  if (
    !/^[0-9a-f]{64}$/i.test(input.credential) ||
    !input.descriptor ||
    input.backup.length > 256 * 1024
  )
    throw new Error('Recovery materials are incomplete');
  const doc = JSON.parse(input.backup);
  const scope = doc?.issuanceScope;
  if (
    !scope ||
    scope.accountId !== accountId ||
    scope.nativeAppId !== trialBundleId ||
    scope.genesisHash !== TESTNET4_GENESIS_HASH ||
    scope.serviceOrigin !== provision.serviceOrigin ||
    doc.accountId !== accountId ||
    doc.format !== 'keeper-assisted-testnet-recovery-v1' ||
    doc.descriptor !== input.descriptor ||
    doc.policy?.network !== NetworkType.TESTNET ||
    deriveRecoverableTestnetScriptVector(doc.policy, false, 0).descriptor !== input.descriptor ||
    doc.credentialId !== recoveryCredentialId(input.credential, scope) ||
    !/^[0-9a-f]{64}$/.test(doc.backupId) ||
    typeof doc.encrypted !== 'string' ||
    !doc.encrypted
  )
    throw new Error('The owner file does not belong to the approved account and policy');
  const mobile = createAssistedTestnetMobileKey({
    getSession(operation) {
      check();
      return operation === 'restore'
        ? {
            nativeAppId: trialBundleId,
            network: NetworkType.TESTNET,
            genesisHash: TESTNET4_GENESIS_HASH,
            accountId,
            sessionId,
            reviewedDescriptor: input.descriptor,
          }
        : null;
    },
    async approveSignature() {
      return false;
    },
  });
  const secret = Buffer.from(input.credential, 'hex');
  try {
    const fingerprint = await mobile.verifyRecovery(
      {
        policy: doc.policy,
        descriptor: input.descriptor,
        credentialId: doc.credentialId,
        recoverySecret: secret,
      },
      {
        async read(id) {
          check();
          if (id !== doc.backupId) throw new Error('Recovery file binding changed');
          return doc.encrypted;
        },
        async writeIfAbsent() {
          throw new Error('The recovery file is read only');
        },
      }
    );
    check();
    if (fingerprint !== doc.policy.mobile.masterFingerprint)
      throw new Error('Mobile identity changed');
    const proof = Object.freeze({ token: Object.freeze({}) });
    claims.set(proof, Object.freeze({ accountId, mnemonic, check }));
    try {
      await recover(proof, accountId);
    } finally {
      active = false;
      claims.delete(proof);
    }
  } finally {
    secret.fill(0);
  }
}
