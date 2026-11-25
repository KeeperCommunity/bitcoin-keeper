import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { Provider } from 'react-redux';
import { createStore } from 'redux';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import en from 'src/context/Localization/language/en.json';
import AssistedDeviceProvider from 'src/screens/AddWalletScreen/AssistedTestnetSetup';
import { createTrialDeviceAuthority } from 'src/services/assistedMultisig/deviceAuthority';
import { createDeviceSetup } from 'src/services/assistedMultisig/deviceSetup';
import { restoreDeviceWallet } from 'src/services/assistedMultisig/deviceRecovery';
jest.mock('src/services/assistedMultisig/deviceAuthority', () => ({
  createTrialDeviceAuthority: jest.fn(),
}));
jest.mock('src/services/assistedMultisig/deviceSetup', () => ({
  createDeviceSetup: jest.fn(() => ({ reopenLocalPending: () => null })),
}));
jest.mock('src/services/assistedMultisig/deviceRecovery', () => ({
  restoreDeviceWallet: jest.fn(),
}));
jest.mock('src/services/assistedMultisig/deviceDocuments', () => ({
  selectTrialDocument: jest.fn(),
}));
import AddNewWallet from 'src/screens/AddWalletScreen/AddNewWallet';
import {
  AssistedTestnetTrialProvider,
  type AssistedTestnetSetupProps,
  type AssistedTestnetTrialRuntime,
} from 'src/screens/AddWalletScreen/assistedTestnetTrial';
import {
  R6_TESTNET_TRIAL_CAPABILITY,
  TESTNET4_GENESIS_HASH,
  type TrialContext,
} from 'src/services/assistedMultisig/trialEligibility';
import { NetworkType } from 'src/services/wallets/enums';

jest.mock('@gluestack-ui/themed-native-base', () => ({
  Box: require('react-native').View,
  HStack: require('react-native').View,
  useColorMode: () => ({ colorMode: 'light' }),
}));
jest.mock('@react-navigation/native', () => ({ CommonActions: { navigate: jest.fn() } }));
jest.mock(
  'src/components/ScreenWrapper',
  () =>
    ({ children }) =>
      children
);
jest.mock('src/components/KeeperText', () => require('react-native').Text);
jest.mock('src/components/KeeperModal', () => () => null);
jest.mock('src/components/WalletHeader', () => () => null);
jest.mock('src/components/Buttons', () => () => null);
jest.mock('src/components/DashedCta', () => () => null);
jest.mock('src/components/ThemedSvg.tsx/ThemedSvg', () => () => null);
jest.mock('src/components/ThemedColor/ThemedColor', () => () => '#123456');
jest.mock('src/hooks/usePlan', () => () => ({}));
jest.mock('src/hooks/useVault', () => () => ({ activeVault: null }));
jest.mock('src/hooks/useToastMessage', () => () => ({ showToast: jest.fn() }));
jest.mock('src/services/wallets/operations/utils', () => ({
  fetchCurrentBlockHeight: async () => ({ currentBlockHeight: 100 }),
}));
jest.mock('src/screens/InheritanceToolsAndTips/components/UpgradeSubscription', () => () => null);
jest.mock('src/assets/images/vault_icon.svg', () => () => null);
jest.mock('src/assets/images/other_light.svg', () => () => null);
jest.mock('src/assets/images/wallet-white-small.svg', () => () => null);
jest.mock('src/assets/images/planCheckMarkSelected.svg', () => () => null);
jest.mock('src/assets/images/check-dark-icon.svg', () => () => null);
jest.mock('src/assets/images/toast_error.svg', () => () => null);

const option = 'assisted-multisig-testnet';
const fallbackAccountId = 'recovery-fixture';
const network = NetworkType.TESTNET;

function authorizedContext(overrides: Partial<TrialContext> = {}): TrialContext {
  return {
    freshWalletCreation: true,
    entry: 'add-new-wallet-chooser',
    capability: R6_TESTNET_TRIAL_CAPABILITY,
    securityReviewApproved: true,
    runtime: 'normal-testnet-trial',
    nativeAppId: 'test.keeper.assisted',
    approvedTrialAppId: 'test.keeper.assisted',
    serviceEnvironment: 'test',
    serviceOrigin: 'https://assisted.example.test',
    approvedTestServiceOrigin: 'https://assisted.example.test',
    activeNetwork: network,
    chain: { genesisHash: TESTNET4_GENESIS_HASH, verified: true },
    account: { id: fallbackAccountId, network, disposable: true },
    session: { id: 'isolated-session', accountId: fallbackAccountId, network },
    ...overrides,
  };
}

function trialRuntime(initialContext: TrialContext | null) {
  let current = initialContext;
  const listeners = new Set<() => void>();
  const setup = jest.fn((_props: AssistedTestnetSetupProps) => (
    <Text testID="reviewed-setup">Reviewed setup</Text>
  ));
  const runtime: AssistedTestnetTrialRuntime = {
    Setup: setup,
    getTrialContext: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  return {
    runtime,
    setup,
    replaceContext: (next: TrialContext | null, notify = true) => {
      current = next;
      if (notify) listeners.forEach((listener) => listener());
    },
  };
}

function renderChooser({
  runtime = null,
  useDeviceProvider = false,
  actualNetwork = network,
  accountId = fallbackAccountId,
  params = undefined,
}: {
  runtime?: AssistedTestnetTrialRuntime | null;
  useDeviceProvider?: boolean;
  actualNetwork?: NetworkType;
  accountId?: string;
  params?: { vaultId?: string; isAddInheritanceKeyFromParams?: boolean };
} = {}) {
  const initialState = {
    settings: { bitcoinNetworkType: actualNetwork },
    storage: { appId: accountId },
  };
  const store = createStore(
    (state = initialState, action: { type: string; payload?: typeof initialState }) =>
      action.type === 'test/session' ? action.payload! : state
  );
  const navigation = { dispatch: jest.fn() };

  const tree = (routeParams = params, providedRuntime = runtime) => {
    const chooser = <AddNewWallet navigation={navigation} route={{ params: routeParams }} />;
    return (
      <Provider store={store}>
        <LocalizationContext.Provider value={{ translations: en } as never}>
          {useDeviceProvider ? (
            <AssistedDeviceProvider>{chooser}</AssistedDeviceProvider>
          ) : providedRuntime ? (
            <AssistedTestnetTrialProvider value={providedRuntime}>
              {chooser}
            </AssistedTestnetTrialProvider>
          ) : (
            chooser
          )}
        </LocalizationContext.Provider>
      </Provider>
    );
  };
  const view = render(tree());

  return {
    ...view,
    setStoreContext: (nextNetwork: NetworkType, nextAccountId = accountId) =>
      store.dispatch({
        type: 'test/session',
        payload: {
          settings: { bitcoinNetworkType: nextNetwork },
          storage: { appId: nextAccountId },
        },
      }),
    setRouteOrRuntime: (
      nextParams: typeof params,
      nextRuntime: AssistedTestnetTrialRuntime | null = runtime
    ) => view.rerender(tree(nextParams, nextRuntime)),
  };
}

describe('normal Add Wallet Assisted Multisig trial', () => {
  test('keeps the normal choices and hides the trial when no runtime is provisioned', () => {
    renderChooser();

    expect(screen.getByText(en.wallet.Singlekey)).toBeTruthy();
    expect(screen.getByText(en.wallet.multikey2of3)).toBeTruthy();
    expect(screen.getByText(en.wallet.multikey3of5)).toBeTruthy();
    expect(screen.queryByTestId(option)).toBeNull();
  });

  test.each([
    [{ actualNetwork: NetworkType.MAINNET }],
    [{ accountId: 'another-account' }],
    [{ params: { vaultId: 'existing-vault' } }],
    [{ params: { isAddInheritanceKeyFromParams: true } }],
  ])('rejects ineligible chooser inputs even with an approved provider: %o', async (input) => {
    const fixture = trialRuntime(authorizedContext());
    renderChooser({ runtime: fixture.runtime, ...input });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByTestId(option)).toBeNull();
    expect(fixture.setup).not.toHaveBeenCalled();
  });

  test('requires a current approved context before the option can appear or launch', () => {
    const fixture = trialRuntime(null);
    renderChooser({ runtime: fixture.runtime });

    act(() => fixture.replaceContext(authorizedContext({ securityReviewApproved: false })));
    expect(screen.queryByTestId(option)).toBeNull();
    act(() => fixture.replaceContext(authorizedContext()));
    expect(screen.getByTestId(option)).toBeTruthy();

    fixture.replaceContext(null, false);
    fireEvent.press(screen.getByTestId(option));
    expect(fixture.setup).not.toHaveBeenCalled();
  });

  test('mounts only the reviewed setup and exits without affecting the normal choices', () => {
    const fixture = trialRuntime(authorizedContext());
    renderChooser({ runtime: fixture.runtime });
    fireEvent.press(screen.getByTestId(option));

    expect(screen.getByTestId('reviewed-setup')).toBeTruthy();
    expect(screen.queryByText(en.wallet.Singlekey)).toBeNull();
    const launch = fixture.setup.mock.calls[0][0];
    expect(launch.isCurrent()).toBe(true);
    expect(launch.signal.aborted).toBe(false);
    expect(launch.context.session.id).toBe('isolated-session');

    act(() => launch.onExit());
    expect(launch.signal.aborted).toBe(true);
    expect(launch.isCurrent()).toBe(false);
    expect(screen.getByText(en.wallet.Singlekey)).toBeTruthy();
  });

  test('revokes an in-flight launch after a runtime session change, even if it changes back', () => {
    const original = authorizedContext();
    const fixture = trialRuntime(original);
    renderChooser({ runtime: fixture.runtime });
    fireEvent.press(screen.getByTestId(option));
    const launch = fixture.setup.mock.calls[0][0];

    act(() => {
      fixture.replaceContext({ ...original, session: { ...original.session, id: 'another' } });
      fixture.replaceContext(original);
    });
    expect(launch.signal.aborted).toBe(true);
    expect(launch.isCurrent()).toBe(false);
    expect(screen.queryByTestId('reviewed-setup')).toBeNull();
    expect(screen.getByTestId(option)).toBeTruthy();
  });

  test('revokes the launch on actual Redux network or account changes', () => {
    const fixture = trialRuntime(authorizedContext());
    const view = renderChooser({ runtime: fixture.runtime });
    fireEvent.press(screen.getByTestId(option));
    const firstLaunch = fixture.setup.mock.calls[0][0];

    act(() => {
      view.setStoreContext(NetworkType.MAINNET);
      view.setStoreContext(NetworkType.TESTNET);
    });
    expect(firstLaunch.signal.aborted).toBe(true);
    expect(firstLaunch.isCurrent()).toBe(false);

    fireEvent.press(screen.getByTestId(option));
    const calls = fixture.setup.mock.calls;
    const secondLaunch = calls[calls.length - 1][0];
    act(() => {
      view.setStoreContext(NetworkType.TESTNET, 'another-account');
    });
    expect(secondLaunch.signal.aborted).toBe(true);
    expect(secondLaunch.isCurrent()).toBe(false);
    expect(screen.queryByTestId(option)).toBeNull();
  });

  test('revokes the launch when the route stops creating a fresh wallet', () => {
    const fixture = trialRuntime(authorizedContext());
    const view = renderChooser({ runtime: fixture.runtime });
    fireEvent.press(screen.getByTestId(option));
    const launch = fixture.setup.mock.calls[0][0];

    view.setRouteOrRuntime({ vaultId: 'existing-vault' });
    expect(launch.signal.aborted).toBe(true);
    expect(launch.isCurrent()).toBe(false);
    expect(screen.queryByTestId(option)).toBeNull();
  });

  test('does not carry consent forward to a replacement runtime', () => {
    const old = trialRuntime(authorizedContext());
    const replacement = trialRuntime(authorizedContext());
    const view = renderChooser({ runtime: old.runtime });
    fireEvent.press(screen.getByTestId(option));
    const launch = old.setup.mock.calls[0][0];

    view.setRouteOrRuntime(undefined, replacement.runtime);
    expect(launch.signal.aborted).toBe(true);
    expect(launch.isCurrent()).toBe(false);
    expect(replacement.setup).not.toHaveBeenCalled();
    expect(screen.getByTestId(option)).toBeTruthy();
  });
});

it('mounts the concrete Assisted setup through the normal chooser with release-mode JavaScript', () => {
  const flags = globalThis as typeof globalThis & { __DEV__: boolean };
  const initial = flags.__DEV__;
  flags.__DEV__ = false;
  try {
    const context = authorizedContext({
      nativeAppId: 'io.hexawallet.keeper.assistedtestnet',
      approvedTrialAppId: 'io.hexawallet.keeper.assistedtestnet',
    });
    (createTrialDeviceAuthority as jest.Mock).mockReturnValue({
      getTrialContext: () => context,
      getRecoveryContext: () => context,
      subscribe: () => () => {},
      start: () => () => {},
      canProvision: () => true,
      requestAuthority: {},
    });
    const view = renderChooser({ useDeviceProvider: true });
    fireEvent.press(view.getByTestId(option));
    expect(view.getByText('Prepare Mobile Key', { exact: false })).toBeTruthy();
  } finally {
    flags.__DEV__ = initial;
  }
});

function approvedDevice() {
  const context = authorizedContext({
    nativeAppId: 'io.hexawallet.keeper.assistedtestnet',
    approvedTrialAppId: 'io.hexawallet.keeper.assistedtestnet',
  });
  (createTrialDeviceAuthority as jest.Mock).mockReturnValue({
    getTrialContext: () => context,
    getRecoveryContext: () => context,
    subscribe: () => () => {},
    start: () => () => {},
    canProvision: () => true,
    requestAuthority: {},
  });
  return context;
}

it('mounts wallet operations from the verified enrollment action in the normal chooser', async () => {
  const context = approvedDevice();
  const openEnrolledWallet = jest.fn(async () => ({
    mode: 'enrolled',
    context,
    isCurrent: () => true,
  }));
  (createDeviceSetup as jest.Mock).mockReturnValueOnce({
    reopenLocalPending: () => ({ descriptor: 'verified fixture descriptor', enrolled: true }),
    openEnrolledWallet,
  });
  const view = renderChooser({ useDeviceProvider: true });
  fireEvent.press(view.getByTestId(option));
  await act(async () => {
    fireEvent.press(view.getByText('Open Testnet4 wallet'));
  });
  expect(openEnrolledWallet).toHaveBeenCalledTimes(1);
  expect(view.getByText('Sync Testnet4 wallet')).toBeTruthy();
  expect(view.queryByLabelText('Testnet4 receive address')).toBeNull();
});

it.each(['dismiss', 'unmount'])(
  'revokes the recovery form lease on %s while a file is pending',
  async (end) => {
    const context = approvedDevice();
    let complete!: (result: { fingerprint: string; wallet: null }) => void;
    const pending = new Promise<{ fingerprint: string; wallet: null }>((resolve) => {
      complete = resolve;
    });
    const restore = restoreDeviceWallet as jest.Mock;
    restore.mockReset();
    restore.mockReturnValueOnce(pending);
    const view = renderChooser({ useDeviceProvider: true });
    fireEvent.press(view.getByText('Restore an Assisted Mobile Key'));
    fireEvent.changeText(
      view.getByLabelText('Independently held wallet descriptor'),
      'fixture descriptor'
    );
    fireEvent.changeText(view.getByLabelText('Recovery credential'), 'fixture credential');
    fireEvent.press(view.getByText('Restore Mobile Key from file'));
    const [getCurrent] = restore.mock.calls[0];
    expect(getCurrent()).toBe(context);
    if (end === 'dismiss') fireEvent.press(view.getByText('Cancel recovery'));
    else view.unmount();
    expect(getCurrent()).toBeNull();
    await act(async () => {
      complete({ fingerprint: 'AABBCCDD', wallet: null });
    });
    if (end === 'dismiss') expect(view.queryByText(/Mobile Key restored and verified/)).toBeNull();
  }
);
