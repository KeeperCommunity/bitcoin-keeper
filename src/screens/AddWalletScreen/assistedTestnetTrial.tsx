import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react';
import { useStore } from 'react-redux';
import {
  captureTrialContext,
  decideTrialEligibility,
  recheckTrialEligibility,
  type TrialContext,
} from 'src/services/assistedMultisig/trialEligibility';
import { NetworkType } from 'src/services/wallets/enums';
import { useAppSelector } from 'src/store/hooks';
import type { RootState } from 'src/store/store';

export type AssistedTestnetSetupProps = {
  context: TrialContext;
  signal: AbortSignal;
  isCurrent(): boolean;
  onExit(): void;
};

export type AssistedTestnetTrialRuntime = {
  /** Return a stable immutable snapshot until the next notification, or null when unprovisioned. */
  getTrialContext(): TrialContext | null;
  /** Notify synchronously whenever the authorization snapshot changes. */
  subscribe(onChange: () => void): () => void;
  /** This reviewed component owns setup and checks isCurrent before applying async results. */
  Setup: ComponentType<AssistedTestnetSetupProps>;
  Tools?: ComponentType;
};

const TrialRuntime = createContext<AssistedTestnetTrialRuntime | null>(null);
export const AssistedTestnetTrialProvider = TrialRuntime.Provider;

type Launch = {
  runtime: AssistedTestnetTrialRuntime;
  context: TrialContext;
  controller: AbortController;
};

function eligibleContext(
  supplied: TrialContext | null,
  freshWalletCreation: boolean,
  network: NetworkType,
  accountId: string
): TrialContext | null {
  if (
    !supplied ||
    !freshWalletCreation ||
    network !== NetworkType.TESTNET ||
    !accountId ||
    supplied.account?.id !== accountId
  ) {
    return null;
  }
  const snapshot = captureTrialContext(supplied);
  return decideTrialEligibility(snapshot).eligible ? snapshot : null;
}

export function useAssistedTestnetTrial(freshWalletCreation: boolean) {
  const runtime = useContext(TrialRuntime);
  const store = useStore<RootState>();
  const network = useAppSelector((state) => state.settings.bitcoinNetworkType);
  const accountId = useAppSelector((state) => state.storage.appId);
  const [launch, setLaunch] = useState<Launch | null>(null);

  const read = useCallback(() => {
    try {
      return runtime?.getTrialContext() ?? null;
    } catch {
      return null;
    }
  }, [runtime]);
  const subscribe = useCallback(
    (onChange: () => void) => runtime?.subscribe(onChange) ?? (() => undefined),
    [runtime]
  );
  const snapshot = useSyncExternalStore(subscribe, read);
  const candidate = eligibleContext(snapshot, freshWalletCreation, network, accountId);

  const readFresh = useCallback(() => {
    const state = store.getState();
    return eligibleContext(
      read(),
      freshWalletCreation,
      state.settings.bitcoinNetworkType,
      state.storage.appId
    );
  }, [freshWalletCreation, read, store]);

  const isCurrent = useCallback(() => {
    if (!launch || launch.runtime !== runtime || launch.controller.signal.aborted) return false;
    const current = readFresh();
    return current !== null && recheckTrialEligibility(launch.context, current).eligible;
  }, [launch, readFresh, runtime]);

  const close = useCallback(() => {
    if (!launch) return;
    launch.controller.abort();
    setLaunch((active) => (active === launch ? null : active));
  }, [launch]);

  useLayoutEffect(() => {
    if (!launch) return undefined;
    const invalidate = () => {
      if (!isCurrent()) close();
    };
    const unsubscribeStore = store.subscribe(invalidate);
    const unsubscribeRuntime = subscribe(invalidate);
    invalidate();
    return () => {
      unsubscribeRuntime();
      unsubscribeStore();
      launch.controller.abort();
    };
  }, [close, isCurrent, launch, store, subscribe]);

  const open = () => {
    if (!runtime || !candidate) return;
    const current = readFresh();
    if (!current || !recheckTrialEligibility(candidate, current).eligible) return;
    setLaunch({ runtime, context: current, controller: new AbortController() });
  };

  const setup =
    runtime && launch && isCurrent() ? (
      <runtime.Setup
        context={launch.context}
        signal={launch.controller.signal}
        isCurrent={isCurrent}
        onExit={close}
      />
    ) : null;

  const tools =
    runtime?.Tools && freshWalletCreation && accountId && network === NetworkType.TESTNET ? (
      <runtime.Tools key={accountId} />
    ) : null;
  return { canOpen: candidate !== null, open, setup, tools };
}
