import React, { useEffect, useRef, useState } from 'react';
import { Button, ScrollView, Text, TextInput, View } from 'react-native';
import { runSaga } from 'redux-saga';
import { selectTrialDocument } from 'src/services/assistedMultisig/deviceDocuments';
import {
  canStartOfflineTrialRecovery,
  withOfflineTrialAccountProof,
} from 'src/services/assistedMultisig/offlineAccountRecovery';
import { setupKeeperAppWorker } from 'src/store/sagas/storage';
import { store } from 'src/store/store';
import { setAppCreationError } from 'src/store/reducers/login';

export default function OfflineAssistedRecovery({
  isFocused,
  onClose,
  onReady,
}: {
  isFocused(): boolean;
  onClose(): void;
  onReady(): void;
}) {
  const live = useRef(true);
  const running = useRef(false);
  const [phrase, setPhrase] = useState('');
  const [descriptor, setDescriptor] = useState('');
  const [credential, setCredential] = useState('');
  const [approval, setApproval] = useState('');
  const [backup, setBackup] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const visible = () => live.current && isFocused();
  async function perform(action: () => Promise<void>) {
    if (!visible() || running.current) return;
    running.current = true;
    setBusy(true);
    setMessage('');
    try {
      await action();
    } catch {
      if (visible())
        setMessage(
          'Recovery did not complete. Check the original account, approval, file, credential and Testnet4 connection.'
        );
    } finally {
      running.current = false;
      if (visible()) setBusy(false);
    }
  }
  async function choose(set: (value: string) => void, max: number) {
    const selected = await selectTrialDocument(max);
    if (visible()) set(selected);
  }
  async function restore() {
    if (!canStartOfflineTrialRecovery()) throw new Error('This installation is unavailable');
    await withOfflineTrialAccountProof(
      {
        mnemonic: phrase,
        descriptor: descriptor.trim(),
        credential: credential.trim(),
        approval,
        backup,
      },
      visible,
      async (proof, accountId) => {
        store.dispatch(setAppCreationError(false));
        await runSaga(
          { dispatch: store.dispatch, getState: store.getState },
          setupKeeperAppWorker,
          { payload: { appName: 'Recovered Assisted trial', fcmToken: '' } },
          proof
        ).toPromise();
        const state = store.getState();
        if (!visible() || !state.storage.appCreated || state.storage.appId !== accountId)
          throw new Error('Recovered trial account is unavailable');
      }
    );
    if (visible()) {
      setPhrase('');
      setCredential('');
      setBackup('');
      setApproval('');
      onReady();
    }
  }
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 24, gap: 10 }}
    >
      <Text accessibilityRole="header">Recover Assisted trial on Testnet4</Text>
      <Text>
        Use the original Keeper app’s 12-word Recovery Key, the independently saved descriptor, and
        the credential for its encrypted Mobile Key file. This recovers access to this Assisted
        wallet. Other Keeper wallet records have their own backups.
      </Text>
      <TextInput
        accessibilityLabel="Original Keeper recovery phrase"
        maxLength={180}
        placeholder="12-word Keeper Recovery Key"
        value={phrase}
        onChangeText={setPhrase}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
      />
      <TextInput
        accessibilityLabel="Independent Assisted wallet descriptor"
        maxLength={2048}
        placeholder="Independently saved descriptor"
        value={descriptor}
        onChangeText={setDescriptor}
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
      />
      <TextInput
        accessibilityLabel="Mobile backup recovery credential"
        maxLength={64}
        placeholder="Recovery credential"
        value={credential}
        onChangeText={setCredential}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
      />
      <Button
        title={approval ? 'Replace reviewed account approval' : 'Choose reviewed account approval'}
        disabled={busy}
        onPress={() => perform(() => choose(setApproval, 8192))}
      />
      <Button
        title={backup ? 'Replace encrypted Mobile Key file' : 'Choose encrypted Mobile Key file'}
        disabled={busy}
        onPress={() => perform(() => choose(setBackup, 256 * 1024))}
      />
      <Text>
        After the account opens, go to Add Wallet, import the reviewed approval, and select Restore
        an Assisted Mobile Key to restore the verified key and open recovery.
      </Text>
      {!!message && <Text accessibilityRole="alert">{message}</Text>}
      <Button
        title="Verify files and recover original account"
        disabled={busy || !phrase || !credential || !descriptor || !approval || !backup}
        onPress={() => perform(restore)}
      />
      <View>
        <Button
          title="Cancel"
          onPress={() => {
            live.current = false;
            onClose();
          }}
        />
      </View>
    </ScrollView>
  );
}
