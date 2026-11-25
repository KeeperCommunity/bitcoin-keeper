import { NativeModules } from 'react-native';
import { beginTrialAppObservation, currentTrialLocalSession, endTrialLocalSession, observeTrialLocalSession } from './trialLocalSession';
import dbManager from 'src/storage/realm/dbManager';
import { RealmSchema } from 'src/storage/realm/enum';
import { assistedBuildKind } from './trialBuild';
import BlobUtil from 'react-native-blob-util';
import RNFS from 'react-native-fs';
import { Buffer } from 'buffer';
import ElectrumClient from 'src/services/electrum/client';
import { NetworkType } from 'src/services/wallets/enums';
import { store } from 'src/store/store';
import { type AssistedTestnetRequestAuthority } from './testnetService';
import {
  captureTrialContext,
  recheckTrialEligibility,
  R6_TESTNET_TRIAL_CAPABILITY,
  TESTNET4_GENESIS_HASH,
  type TrialContext,
} from './trialEligibility';
import {
  digest,
  readProvision,
  trialBundleId,
  verifyTrialGenesis,
  type Provision,
} from './deviceProvision';
import { randomName } from './deviceDocuments';

export function isIsolatedTrialBuild() {
  return assistedBuildKind() === 'isolated';
}

export function createTrialDeviceAuthority() {
  const observers = new Set<() => void>();
  let current: TrialContext | null = null;
  let provision: Provision | null = null;
  let serviceCredential = '';
  let seen: string | null = null;
  let revision = 0;
  let verifiedGeneration = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active = true;
  function identity() {
    const state = store.getState();
    const session = currentTrialLocalSession();
    if (!session) return '';
    let opened: { id?: string } | null;
    try { opened = dbManager.getObjectByIndex(RealmSchema.KeeperApp) as unknown as { id?: string }; }
    catch { return ''; }
    return isIsolatedTrialBuild() && opened?.id === state.storage.appId &&
      state.settings.bitcoinNetworkType === NetworkType.TESTNET &&
      state.storage.appId
      ? state.storage.appId
      : '';
  }
  function invalidate() {
    current = null;
    provision = null;
    serviceCredential = '';
    for (const notify of observers) notify();
  }
  function refresh() {
    if (!active) return;
    observeTrialLocalSession();
    const accountId = identity();
    const generation = ElectrumClient.getConnectionGeneration();
    let connected = false;
    try {
      ElectrumClient.assertConnectionGeneration(generation, NetworkType.TESTNET);
      connected = true;
    } catch {}
    const key = JSON.stringify([accountId, generation, connected]);
    if (seen === key) return;
    seen = key;
    const attempt = ++revision;
    invalidate();
    clearTimeout(timer);
    if (!accountId || !connected || !NativeModules.KeeperAssistedTestnetMobileKey?.provisionSha256)
      return;
    void (async () => {
      const path = RNFS.DocumentDirectoryPath + '/keeper-assisted-provision.json';
      if (Number((await RNFS.stat(path)).size) > 8192) return;
      const parsed = readProvision(
        await RNFS.readFile(path, 'utf8'),
        NativeModules.KeeperAssistedTestnetMobileKey?.provisionSha256,
        accountId,
        Date.now()
      );
      verifyTrialGenesis(await ElectrumClient.readTestnetGenesisHeader());
      ElectrumClient.assertConnectionGeneration(generation, NetworkType.TESTNET);
      if (
        !active ||
        attempt !== revision ||
        identity() !== accountId ||
        parsed.expiresAt <= Date.now()
      )
        return;
      provision = parsed;
      verifiedGeneration = generation;
      current = captureTrialContext({
        freshWalletCreation: true,
        entry: 'add-new-wallet-chooser',
        capability: R6_TESTNET_TRIAL_CAPABILITY,
        securityReviewApproved: true,
        runtime: 'normal-testnet-trial',
        nativeAppId: trialBundleId,
        approvedTrialAppId: trialBundleId,
        serviceEnvironment: 'test',
        serviceOrigin: parsed.serviceOrigin,
        approvedTestServiceOrigin: parsed.serviceOrigin,
        allowLoopbackService: true,
        activeNetwork: NetworkType.TESTNET,
        chain: { verified: true, genesisHash: TESTNET4_GENESIS_HASH },
        account: { id: accountId, network: NetworkType.TESTNET, disposable: true },
        session: { id: randomName(), accountId, network: NetworkType.TESTNET },
      });
      timer = setTimeout(invalidate, Math.min(parsed.expiresAt - Date.now(), 0x7fffffff));
      for (const notify of observers) notify();
    })().catch(() => {
      if (active && revision === attempt) invalidate();
    });
  }
  function getRecoveryContext() {
    if (
      !current ||
      !provision ||
      !active ||
      identity() !== current.account.id ||
      Date.now() >= provision.expiresAt
    )
      return null;
    try {
      ElectrumClient.assertConnectionGeneration(verifiedGeneration, NetworkType.TESTNET);
    } catch {
      return null;
    }
    return current;
  }
  function getTrialContext() {
    return serviceCredential ? getRecoveryContext() : null;
  }
  const requestAuthority: AssistedTestnetRequestAuthority = {
    getTrialContext() {
      const context = getTrialContext();
      if (!context) throw new Error('Trial unavailable');
      return context;
    },
    async post({ context, url, body }) {
      const fresh = this.getTrialContext();
      if (
        !provision ||
        !recheckTrialEligibility(context, fresh).eligible ||
        ![
          '/v3/setupSigner',
          '/v3/fetchSignerSetup',
          '/v3/validateSingerSetup',
          '/v3/enrollAssistedWallet',
          '/v3/signTransaction',
        ].some((route) => url === provision!.serviceOrigin + route)
      )
        throw new Error('Unapproved trial endpoint');
      const payload = JSON.stringify({ ...body, HEXA_ID: serviceCredential });
      if (Buffer.byteLength(payload, 'utf8') > 100 * 1024) throw new Error('Request too large');
      const response = await BlobUtil.config({ followRedirect: false, timeout: 15000 }).fetch(
        'POST',
        url,
        { 'Content-Type': 'application/json' },
        payload
      );
      const info = response.info();
      if (
        info.status < 200 ||
        info.status >= 300 ||
        info.redirects?.some((location) => location !== url) ||
        !getTrialContext() ||
        !recheckTrialEligibility(context, this.getTrialContext()).eligible
      )
        throw new Error('Trial request did not complete');
      return { url, body: JSON.parse(await response.text()) };
    },
  };
  return {
    getTrialContext,
    requestAuthority,
    getRecoveryContext,
    canProvision: () =>
      !!identity() &&
      /^[0-9a-f]{64}$/.test(NativeModules.KeeperAssistedTestnetMobileKey?.provisionSha256 ?? ''),
    async importApproval(readDocument: () => Promise<string>) {
      const accountId = identity(),
        attempt = revision;
      if (!accountId || !active) throw new Error('Authenticate the disposable account first');
      const text = await readDocument();
      if (!active || identity() !== accountId || revision !== attempt)
        throw new Error('Account changed');
      readProvision(
        text,
        NativeModules.KeeperAssistedTestnetMobileKey?.provisionSha256,
        accountId,
        Date.now()
      );
      await RNFS.writeFile(
        RNFS.DocumentDirectoryPath + '/keeper-assisted-provision.json',
        text,
        'utf8'
      );
      if (!active || identity() !== accountId || revision !== attempt)
        throw new Error('Account changed');
      seen = null;
      refresh();
    },
    authorizeService(credential: string) {
      if (
        !getRecoveryContext() ||
        !provision ||
        !/^[!-~]{8,256}$/.test(credential) ||
        digest(credential) !== provision.serviceIdSha256
      ) {
        throw new Error('Service credential does not match the reviewed trial');
      }
      serviceCredential = credential;
      for (const notify of observers) notify();
    },
    subscribe(callback: () => void) {
      observers.add(callback);
      return () => {
        observers.delete(callback);
      };
    },
    start() {
      active = true;
      seen = null;
      const unsubscribe = store.subscribe(refresh);
      const listener = beginTrialAppObservation(refresh);
      refresh();
      return () => {
        active = false;
        revision++;
        seen = null;
        clearTimeout(timer);
        unsubscribe();
        listener.remove();
        endTrialLocalSession();
        invalidate();
      };
    },
  };
}
