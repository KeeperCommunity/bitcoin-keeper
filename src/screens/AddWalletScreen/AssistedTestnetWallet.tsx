import React, { useLayoutEffect, useRef, useState } from 'react';
import { Button, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Buffer } from 'buffer';
import {
  assistedPsbtFileToCanonicalBase64,
  canonicalPsbtBase64ToBytes,
} from 'src/hardware/coldcard/assistedPsbtFile';
import { getWalletConfig } from 'src/hardware/walletConfig';
import {
  exportTrialDocument,
  selectTrialDocument,
} from 'src/services/assistedMultisig/deviceDocuments';
import { openDeviceWalletNode } from 'src/services/assistedMultisig/deviceWalletNode';
import {
  createAssistedWalletOperations,
  type AssistedWalletAccess,
} from 'src/services/assistedMultisig/walletOperations';
import {
  AssistedWalletSpendSizeError,
  type AssistedWalletFinalSpend,
  type AssistedWalletSpendReview,
} from 'src/services/assistedMultisig/walletTransaction';

type Operations = ReturnType<typeof createAssistedWalletOperations>;
type Inventory = Awaited<ReturnType<Operations['sync']>>;
const psbtMagic = Buffer.from('70736274ff', 'hex');

export default function AssistedTestnetWallet({
  access,
  onExit,
}: {
  access: AssistedWalletAccess;
  onExit: () => void;
}) {
  const operations = useRef<Operations | undefined>(undefined);
  const alive = useRef(true);
  const currentAccess = useRef(access);
  currentAccess.current = access;
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [inventory, setInventory] = useState<Inventory>();
  const [selected, setSelected] = useState<string[]>([]);
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState('');
  const [code, setCode] = useState('');
  const [review, setReview] = useState<AssistedWalletSpendReview>();
  const [pendingHardware, setPendingHardware] = useState(false);
  const [signed, setSigned] = useState<AssistedWalletFinalSpend>();
  const [broadcastId, setBroadcastId] = useState('');
  const [error, setError] = useState('');
  const active = () => alive.current && currentAccess.current === access && access.isCurrent();

  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      operations.current?.close();
      operations.current = undefined;
    };
  }, [access]);

  async function perform(action: () => Promise<void>, message: string) {
    if (inFlight.current || !active()) return;
    inFlight.current = true;
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      if (active())
        setError(failure instanceof AssistedWalletSpendSizeError ? failure.message : message);
    } finally {
      inFlight.current = false;
      if (active()) setBusy(false);
    }
  }

  function resetReview() {
    setReview(undefined);
    setCode('');
    setPendingHardware(false);
    setSigned(undefined);
  }

  async function refresh() {
    resetReview();
    setInventory(undefined);
    setSelected([]);
    if (!operations.current) {
      const node = await openDeviceWalletNode(active);
      if (!active()) return;
      operations.current = createAssistedWalletOperations({ ...access, isCurrent: active }, node);
    }
    const discovered = await operations.current.sync();
    if (active()) setInventory(discovered);
  }

  async function reviewPayment() {
    if (!/^[1-9][0-9]*$/.test(fee) || (!recovery && !/^[1-9][0-9]*$/.test(amount))) {
      throw new Error('Invalid amount');
    }
    const feeSats = Number(fee);
    const prepared = await operations.current!.review({
      coinIds: selected,
      recipient: recipient.trim(),
      amountSats: recovery ? selectedSats - feeSats : Number(amount),
      feeSats,
    });
    if (active()) setReview(prepared);
  }

  async function saveColdcardPolicy() {
    const { mobile, hardware, server } = access.policy;
    const registration = getWalletConfig({
      vault: {
        presentationData: { name: 'Assisted Testnet4' },
        scheme: { m: 2, n: 3 },
        signers: [mobile, hardware, server],
      },
    });
    await exportTrialDocument(registration, 'keeper-testnet-coldcard.txt', { isCurrent: active });
  }

  async function saveHardwarePsbt() {
    const psbt = await operations.current!.signForHardware(review!);
    if (!active()) return;
    const file = Buffer.from(canonicalPsbtBase64ToBytes(psbt)).toString('base64');
    await exportTrialDocument(file, 'keeper-testnet-to-sign.psbt', {
      encoding: 'base64',
      isCurrent: active,
    });
    if (active()) setPendingHardware(true);
  }

  async function importHardwarePsbt() {
    const file = Buffer.from(await selectTrialDocument(100 * 1024, 'base64'), 'base64');
    if (!active()) return;
    const psbt = assistedPsbtFileToCanonicalBase64(
      file.subarray(0, 5).equals(psbtMagic) ? file : file.toString('utf8').trim()
    );
    const result = await operations.current!.acceptHardware(review!, psbt);
    if (active()) setSigned(result);
  }

  async function signWithServer() {
    setCode('');
    setPendingHardware(false);
    const result = await operations.current!.signWithServer(review!, code);
    if (active()) setSigned(result);
  }

  async function broadcast() {
    const txid = await operations.current!.broadcast(review!, signed!);
    if (!active()) return;
    setBroadcastId(txid);
    setSelected([]);
    setInventory(undefined);
    resetReview();
  }

  const recovery = access.mode === 'recovery';
  const selectedSats =
    inventory?.coins.reduce(
      (sum, coin) => (selected.includes(coin.id) ? sum + coin.satoshis : sum),
      0
    ) ?? 0;
  if (!active()) return <Button title="Close" onPress={onExit} />;
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 24, gap: 12 }}
    >
      <Text accessibilityRole="header">
        {recovery ? 'Recover Assisted funds on Testnet4' : 'Assisted Multisig on Testnet4'}
      </Text>
      {!!broadcastId && <Text selectable>Testnet4 transaction {broadcastId}</Text>}
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
      {!review && (
        <>
          <Button
            title="Sync Testnet4 wallet"
            disabled={busy}
            onPress={() =>
              perform(
                refresh,
                'Sync did not complete. Check the bound Mobile Key and the approved Testnet4 node.'
              )
            }
          />
          {!!inventory?.receiveAddress && (
            <View>
              <Text accessibilityRole="header">Receive on Testnet4</Text>
              <Text selectable accessibilityLabel="Testnet4 receive address">
                {inventory.receiveAddress}
              </Text>
            </View>
          )}
          {inventory && (inventory.receiveAddress || inventory.coins.length > 0) && (
            <Button
              title="Export Coldcard wallet configuration"
              disabled={busy}
              onPress={() =>
                perform(saveColdcardPolicy, 'The wallet configuration could not be saved.')
              }
            />
          )}
          {inventory && (
            <View style={{ gap: 8 }}>
              <Text accessibilityRole="header">Confirmed coins eligible to spend</Text>
              {inventory.coins.length === 0 && inventory.oversizedCoins.length === 0 && (
                <Text>No confirmed coins available.</Text>
              )}
              {inventory.oversizedCoins.length > 0 && (
                <View>
                  <Text accessibilityRole="header">
                    Confirmed coins above the trial PSBT size limit
                  </Text>
                  {inventory.oversizedCoins.map((coin) => (
                    <Text key={coin.id} selectable>
                      {coin.satoshis} sats · {coin.id} · unavailable to select
                    </Text>
                  ))}
                </View>
              )}
              {inventory.coins.map((coin) => {
                const checked = selected.includes(coin.id);
                return (
                  <Pressable
                    key={coin.id}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked, disabled: busy }}
                    disabled={busy}
                    onPress={() =>
                      setSelected((previous) =>
                        checked ? previous.filter((id) => id !== coin.id) : [...previous, coin.id]
                      )
                    }
                  >
                    <Text>
                      {checked ? 'Selected · ' : ''}
                      {coin.satoshis} sats · block {coin.height}
                    </Text>
                    <Text>{coin.id}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          {inventory && inventory.coins.length > 0 && (
            <View style={{ gap: 8 }}>
              <TextInput
                accessibilityLabel="Testnet4 recipient address"
                placeholder="Testnet4 recipient address"
                value={recipient}
                editable={!busy}
                onChangeText={setRecipient}
                autoCorrect={false}
                autoCapitalize="none"
              />
              {recovery ? (
                <Text>Recover the selected {selectedSats} sats less the fee.</Text>
              ) : (
                <TextInput
                  accessibilityLabel="Recipient amount in satoshis"
                  placeholder="Recipient amount in sats"
                  value={amount}
                  editable={!busy}
                  onChangeText={setAmount}
                  keyboardType="number-pad"
                />
              )}
              <TextInput
                accessibilityLabel="Transaction fee in satoshis"
                placeholder="Transaction fee in sats"
                value={fee}
                editable={!busy}
                onChangeText={setFee}
                keyboardType="number-pad"
              />
              <Button
                title="Review payment"
                disabled={busy || selected.length === 0}
                onPress={() =>
                  perform(
                    reviewPayment,
                    'Check the recipient, selected coins, amount, fee and change.'
                  )
                }
              />
            </View>
          )}
        </>
      )}
      {review && (
        <View style={{ gap: 8 }}>
          <Text accessibilityRole="header">Review Testnet4 payment</Text>
          <Text selectable>{review.recipient}</Text>
          <Text>Recipient {review.amountSats} sats</Text>
          <Text>Inputs {review.inputSats} sats</Text>
          {review.coinIds.map((id) => (
            <Text key={id}>{id}</Text>
          ))}
          <Text>Fee {review.feeSats} sats</Text>
          {review.change && (
            <Text selectable>
              Change {review.change.satoshis} sats · {review.change.address}
            </Text>
          )}
          {!signed && (
            <>
              {!recovery && (
                <>
                  <TextInput
                    accessibilityLabel="Current authenticator code"
                    placeholder="Current authenticator code"
                    value={code}
                    editable={!busy}
                    onChangeText={setCode}
                    keyboardType="number-pad"
                    maxLength={6}
                    secureTextEntry
                  />
                  <Button
                    title="Approve and sign with Server Key"
                    disabled={busy || !/^[0-9]{6}$/.test(code)}
                    onPress={() =>
                      perform(
                        signWithServer,
                        'Signing did not complete. Check the current code, test service and selected coins.'
                      )
                    }
                  />
                </>
              )}
              <Button
                title={
                  pendingHardware
                    ? 'Save the same PSBT again'
                    : 'Approve and export PSBT to Coldcard'
                }
                disabled={busy}
                onPress={() => perform(saveHardwarePsbt, 'The approved PSBT could not be saved.')}
              />
              {pendingHardware && (
                <>
                  <Text>
                    Check the payment on your registered Coldcard and select its signed PSBT.
                  </Text>
                  <Button
                    title="Verify signed Coldcard PSBT"
                    disabled={busy}
                    onPress={() =>
                      perform(
                        importHardwarePsbt,
                        'Select the signed PSBT for this exact payment and Coldcard.'
                      )
                    }
                  />
                </>
              )}
            </>
          )}
          {signed && (
            <>
              <Text>
                Mobile Key and {signed.secondSigner === 'server' ? 'Server Key' : 'Coldcard'}{' '}
                signatures verified.
              </Text>
              <Text selectable>{signed.txid}</Text>
              <Button
                title="Broadcast to Testnet4"
                disabled={busy}
                onPress={() =>
                  perform(
                    broadcast,
                    'Broadcast could not be confirmed. Check the transaction ID on Testnet4 before retrying.'
                  )
                }
              />
            </>
          )}
          <Button
            title="Discard review"
            disabled={busy}
            onPress={() =>
              perform(async () => {
                operations.current?.discard();
                resetReview();
              }, 'The review could not be discarded. Close the wallet if the session changed.')
            }
          />
        </View>
      )}
      <Button
        title="Close wallet"
        onPress={() => {
          alive.current = false;
          operations.current?.close();
          onExit();
        }}
      />
    </ScrollView>
  );
}
