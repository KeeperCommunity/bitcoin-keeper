import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Button, ScrollView, Text, TextInput, View } from 'react-native';
import { createTrialDeviceAuthority } from 'src/services/assistedMultisig/deviceAuthority';
import { selectTrialDocument } from 'src/services/assistedMultisig/deviceDocuments';
import { restoreDeviceWallet } from 'src/services/assistedMultisig/deviceRecovery';
import { createDeviceSetup } from 'src/services/assistedMultisig/deviceSetup';
import { type AssistedWalletAccess } from 'src/services/assistedMultisig/walletOperations';
import AssistedTestnetWallet from './AssistedTestnetWallet';
import {
  AssistedTestnetTrialProvider,
  type AssistedTestnetSetupProps,
} from './assistedTestnetTrial';

const Device = createContext<ReturnType<typeof createTrialDeviceAuthority> | null>(null);
type Step = 'mobile' | 'server' | 'confirm' | 'hardware' | 'proof' | 'policy' | 'enroll' | 'done';
const instructions: Record<Step, string> = {
  mobile: 'Create or reopen the Mobile Key for this disposable testnet account.',
  server: 'Set the test Server Key spending limit in satoshis for a one-minute window.',
  confirm: 'Add the test Server Key to your authenticator and enter its six-digit code.',
  hardware:
    'On the disposable Coldcard, show its master fingerprint. Enter it below, select its account-zero Generic JSON export, then save the ownership challenge to the device’s card.',
  proof:
    'On the Coldcard use Sign Text File, compare the address below and approve the ownership message. Select the signed text file it produces.',
  policy:
    'Review the full policy. Enter the separately held 32-byte test recovery credential in hexadecimal. Save the public policy separately from the encrypted recovery document, then reselect the encrypted document when asked.',
  enroll:
    'The recovery document passed authenticated readback. Enter a current authenticator code to enroll the reviewed policy.',
  done: 'The isolated service confirmed this testnet policy. Keep the recovery document and its credential independently.',
};
const labels: Record<Exclude<Step, 'done'>, string> = {
  mobile: 'Prepare Mobile Key',
  server: 'Request Server Key',
  confirm: 'Confirm authenticator',
  hardware: 'Import Coldcard and export challenge',
  proof: 'Verify signed message',
  policy: 'Save and verify recovery document',
  enroll: 'Enroll reviewed policy',
};
function Setup({ context, isCurrent, onExit }: AssistedTestnetSetupProps) {
  const device = useContext(Device)!;
  // The chooser remounts on an authorization change. Keep the controller stable across rendering.
  const current = useRef(isCurrent);
  current.current = isCurrent;
  const [initial] = useState(() => {
    try {
      const setup = createDeviceSetup(context, () => current.current(), device.requestAuthority);
      return { setup, pending: setup.reopenLocalPending() };
    } catch {
      return null;
    }
  });
  const setup = initial?.setup;
  const [step, setStep] = useState<Step>(
    initial?.pending ? (initial.pending.enrolled ? 'done' : 'policy') : 'mobile'
  );
  const [input, setInput] = useState('');
  const [info, setInfo] = useState(initial?.pending?.descriptor ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [wallet, setWallet] = useState<AssistedWalletAccess>();
  const inFlight = useRef(false);
  async function advance() {
    if (!setup || inFlight.current || !current.current()) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    let message = '';
    let next: Step = step;
    try {
      switch (step) {
        case 'mobile':
          message = 'Mobile fingerprint ' + (await setup.prepareMobile());
          next = 'server';
          break;
        case 'server': {
          if (!/^[1-9][0-9]{0,8}$/.test(input))
            throw new Error('Enter a whole-number spending limit.');
          const server = await setup.requestServer(Number(input));
          message = server.verifier;
          next = 'confirm';
          break;
        }
        case 'confirm':
          await setup.confirmServer(input);
          next = 'hardware';
          break;
        case 'hardware':
          message = await setup.importHardware(input);
          next = 'proof';
          break;
        case 'proof':
          message = await setup.verifyHardware();
          next = 'policy';
          break;
        case 'policy':
          await setup.backup(input, info);
          next = 'enroll';
          break;
        case 'enroll':
          message = await setup.enroll(input);
          next = 'done';
          break;
        case 'done': {
          const opened = await setup.openEnrolledWallet();
          if (current.current()) setWallet(opened);
          return;
        }
      }
      if (current.current()) {
        setInfo(message);
        setInput('');
        setStep(next);
      }
    } catch {
      if (current.current())
        setError(
          'This step did not complete. Check the test service, selected document, or displayed details before continuing.'
        );
    } finally {
      inFlight.current = false;
      if (current.current()) setBusy(false);
    }
  }
  if (!setup)
    return (
      <View>
        <Text>
          The existing trial policy could not be reopened for this account. Use the independently
          held recovery document.
        </Text>
        <Button title="Close" onPress={onExit} />
      </View>
    );
  if (wallet && current.current()) {
    return <AssistedTestnetWallet access={wallet} onExit={() => setWallet(undefined)} />;
  }
  const hasInput = ['server', 'confirm', 'hardware', 'policy', 'enroll'].includes(step);
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 24, gap: 16 }}
    >
      <Text accessibilityRole="header">Assisted multisig on Testnet4</Text>
      <Text>{instructions[step]}</Text>
      {!!info && (
        <Text
          selectable={step !== 'confirm'}
          accessibilityLabel={step === 'confirm' ? 'Authenticator setup key' : undefined}
        >
          {info}
        </Text>
      )}
      {hasInput && (
        <TextInput
          accessibilityLabel={
            step === 'hardware'
              ? 'Coldcard master fingerprint'
              : step === 'policy'
              ? 'Recovery credential'
              : step === 'server'
              ? 'Spending limit'
              : 'Authenticator code'
          }
          value={input}
          onChangeText={setInput}
          editable={!busy}
          autoCorrect={false}
          autoCapitalize="none"
          secureTextEntry={step === 'policy' || step === 'confirm' || step === 'enroll'}
          keyboardType={['server', 'confirm', 'enroll'].includes(step) ? 'number-pad' : 'default'}
        />
      )}
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
      <Button
        title={step === 'done' ? 'Open Testnet4 wallet' : labels[step]}
        onPress={advance}
        disabled={busy}
      />
      <View>
        <Button title="Close" onPress={onExit} />
      </View>
    </ScrollView>
  );
}
function TrialTools() {
  const device = useContext(Device)!;
  const approved = useSyncExternalStore(device.subscribe, device.getRecoveryContext);
  const connected = useSyncExternalStore(device.subscribe, device.getTrialContext);
  const [recovering, setRecovering] = useState(false);
  const [descriptor, setDescriptor] = useState('');
  const [secret, setSecret] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [wallet, setWallet] = useState<AssistedWalletAccess>();
  const lock = useRef(false);
  const mounted = useRef(true);
  const recoveryLease = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      recoveryLease.current = null;
    };
  }, []);
  if (!device.canProvision()) return null;
  async function perform(action: () => Promise<string>, authorized = () => true) {
    if (lock.current || !mounted.current || !authorized()) return;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      const result = await action();
      if (mounted.current && authorized()) setMessage(result);
    } catch {
      if (mounted.current && authorized()) {
        setMessage(
          'The trial action did not complete. Check the reviewed account, network and selected information.'
        );
      }
    } finally {
      lock.current = false;
      if (mounted.current) {
        setBusy(false);
        if (authorized()) setSecret('');
      }
    }
  }
  function closeRecovery() {
    recoveryLease.current = null;
    setWallet(undefined);
    setRecovering(false);
    setSecret('');
    setDescriptor('');
    setMessage('');
  }

  function restore() {
    const lease = recoveryLease.current;
    const getCurrent = () =>
      mounted.current && lease && lease === recoveryLease.current
        ? device.getRecoveryContext()
        : null;
    return perform(
      async () => {
        const result = await restoreDeviceWallet(getCurrent, descriptor.trim(), secret);
        if (!getCurrent()) throw new Error('Recovery was closed');
        const message = 'Mobile Key restored and verified: ' + result.fingerprint;
        setRecovering(false);
        setDescriptor('');
        setSecret('');
        if (result.wallet) {
          setWallet(result.wallet);
        } else {
          recoveryLease.current = null;
          setMessage(message);
        }
        return message;
      },
      () => !!getCurrent()
    );
  }
  if (!approved)
    return (
      <View>
        <Button
          title="Import reviewed trial approval"
          disabled={busy}
          onPress={() =>
            perform(async () => {
              await device.importApproval(() => selectTrialDocument(8192));
              return 'Approval imported. Connect this account to its Testnet4 peer.';
            })
          }
        />
        {!!message && <Text>{message}</Text>}
      </View>
    );
  if (wallet?.isCurrent()) {
    return <AssistedTestnetWallet access={wallet} onExit={closeRecovery} />;
  }
  return (
    <View style={{ padding: 12, gap: 8 }}>
      {recovering ? (
        <>
          <Text>
            Enter the complete wallet descriptor from your separately held policy copy and the test
            recovery credential. Then choose the encrypted recovery document.
          </Text>
          <TextInput
            accessibilityLabel="Independently held wallet descriptor"
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            value={descriptor}
            onChangeText={setDescriptor}
          />
          <TextInput
            accessibilityLabel="Recovery credential"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            value={secret}
            onChangeText={setSecret}
          />
          <Button title="Restore Mobile Key from file" disabled={busy} onPress={restore} />
          <Button title="Cancel recovery" onPress={closeRecovery} />
        </>
      ) : (
        <>
          {!connected && (
            <>
              <Text>Enter the access code for the reviewed local test service.</Text>
              <TextInput
                accessibilityLabel="Disposable service access"
                value={secret}
                onChangeText={setSecret}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
              />
              <Button
                title="Enable Assisted setup"
                disabled={busy}
                onPress={() =>
                  perform(async () => {
                    device.authorizeService(secret);
                    return 'Local service access enabled.';
                  })
                }
              />
            </>
          )}
          <Button
            title="Restore an Assisted Mobile Key"
            disabled={busy}
            onPress={() => {
              recoveryLease.current = Symbol('Assisted recovery');
              setSecret('');
              setMessage('');
              setRecovering(true);
            }}
          />
        </>
      )}
      {!!message && <Text accessibilityRole="alert">{message}</Text>}
    </View>
  );
}
export default function AssistedDeviceProvider({ children }: { children: React.ReactNode }) {
  const [device] = useState(createTrialDeviceAuthority);
  useEffect(() => device.start(), [device]);
  const runtime = useMemo(
    () => ({
      getTrialContext: device.getTrialContext,
      subscribe: device.subscribe,
      Setup,
      Tools: TrialTools,
    }),
    [device]
  );
  return (
    <Device.Provider value={device}>
      <AssistedTestnetTrialProvider value={runtime}>{children}</AssistedTestnetTrialProvider>
    </Device.Provider>
  );
}
