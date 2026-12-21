import { address, Psbt, Transaction, networks } from 'bitcoinjs-lib';
import {
  checkedSignerUpdate,
  matchesConfirmation,
} from 'src/screens/SignTransaction/signerReceipt';
import { EntityKind, NetworkType, SignerType, TxPriority } from 'src/services/wallets/enums';
import WalletOperations from 'src/services/wallets/operations';
import { matchesDraft } from 'src/services/wallets/operations/signerReceipt';
import reducer, {
  sendPhaseTwoExecuted,
  setStateFromSnapshot,
} from 'src/store/reducers/send_and_receive';
import cached, { updateCachedPsbtEnvelope } from 'src/store/reducers/cachedTxn';

let mockState;
jest.mock('src/store/store', () => ({ store: { getState: () => mockState } }));
jest.mock('src/services/electrum/client', () => ({}));
jest.mock('src/services/rest/RestClient', () => ({}));
jest.mock('src/constants/Bitcoin', () => ({}));
jest.mock('src/hardware', () => ({ isSignerAMF: () => false }));
jest.mock('src/utils/utilities', () => ({ getKeyUID: () => 'device' }));
jest.mock('src/utils/service-utilities/config', () => ({}));
jest.mock('src/utils/service-utilities/encryption', () => ({ hash256: () => 'draft' }));
jest.mock('src/services/wallets/operations/utils', () => ({}));
jest.mock('src/services/wallets/operations/miniscript/miniscript', () => ({}));

const xfp = 'device';
const network = NetworkType.TESTNET;
const vault = {
  id: 'vault',
  entityKind: EntityKind.VAULT,
  networkType: network,
  scheme: {},
  signers: [{ xfp }],
} as any;
const prerequisites = { low: { inputs: [] } } as any;
const destination = (value: number) => address.toBech32(Buffer.alloc(20, value), 0, 'tb');
const script = (value: number) => Buffer.concat([Buffer.from([0, 20]), Buffer.alloc(20, value)]);

function payment(amount = 8800, recipient = 1) {
  const psbt = new Psbt({ network: networks.testnet }).setVersion(2).setLocktime(11);
  for (const index of [0, 1]) {
    psbt.addInput({
      hash: Buffer.alloc(32, index + 1),
      index,
      sequence: 0xfffffffd,
      witnessUtxo: { script: script(4), value: 6000 },
    });
  }
  psbt.addOutput({ script: script(recipient), value: amount });
  psbt.addOutput({ script: script(16), value: 3000 });
  return psbt;
}

// Synthetic unlocking bytes only. No keys, signing or network.
function raw(psbt = payment()) {
  const tx = Transaction.fromBuffer(psbt.data.globalMap.unsignedTx.toBuffer());
  tx.setWitness(0, [Buffer.from([1])]);
  tx.setInputScript(1, Buffer.from([81]));
  return tx;
}

const active = () => mockState.sendAndReceive.sendPhaseTwo;
const submit = (hex?: string) =>
  WalletOperations.transferST3(
    vault,
    active().serializedPSBTEnvelops,
    prerequisites,
    TxPriority.LOW,
    undefined,
    hex
  );

beforeEach(async () => {
  mockState = { settings: { bitcoinNetwork: networks.testnet, bitcoinNetworkType: network } };
  jest.spyOn(WalletOperations, 'broadcastTransaction').mockResolvedValue('mock-id');
  jest.spyOn(WalletOperations, 'createTransaction').mockResolvedValue({
    PSBT: payment(),
    inputs: [],
    outputs: [],
    change: { address: destination(16), index: 1 },
  });
  const draft = await WalletOperations.transferST2(
    vault,
    0,
    prerequisites,
    TxPriority.LOW,
    undefined,
    {
      device: { type: SignerType.COLDCARD } as any,
    }
  );
  mockState.sendAndReceive = reducer(
    undefined,
    sendPhaseTwoExecuted({ successful: true, cachedTxPriority: TxPriority.LOW, ...draft })
  );
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('offline draft round trip accepts matching raw script and witness data with change', async () => {
  const snapshot = JSON.parse(JSON.stringify(mockState.sendAndReceive));
  const restored = reducer(undefined, setStateFromSnapshot(snapshot));
  mockState.sendAndReceive = restored;
  const txHex = raw().toHex().toUpperCase();
  mockState.sendAndReceive = reducer(restored, checkedSignerUpdate({ xfp, txHex }));
  expect(active().serializedPSBTEnvelops[0].isSigned).toBe(true);
  await expect(submit(txHex)).resolves.toMatchObject({ txid: 'mock-id' });
  expect(WalletOperations.broadcastTransaction).toHaveBeenCalledWith(vault, txHex, [], undefined);
});

const changes: [string, (tx: Transaction) => void][] = [
  [
    '8300 to B instead of 8800 to A',
    (tx) => {
      tx.outs = raw(payment(8300, 2)).outs;
    },
  ],
  [
    'version',
    (tx) => {
      tx.version++;
    },
  ],
  [
    'locktime',
    (tx) => {
      tx.locktime++;
    },
  ],
  [
    'sequence',
    (tx) => {
      tx.ins[1].sequence--;
    },
  ],
  [
    'outpoint hash',
    (tx) => {
      tx.ins[1].hash[0]++;
    },
  ],
  [
    'outpoint index',
    (tx) => {
      tx.ins[0].index++;
    },
  ],
  ['input order', (tx) => tx.ins.reverse()],
  ['extra input', (tx) => tx.ins.push(tx.ins[0])],
  ['missing input', (tx) => tx.ins.pop()],
  [
    'recipient script',
    (tx) => {
      tx.outs[0].script = script(2);
    },
  ],
  [
    'amount',
    (tx) => {
      tx.outs[0].value--;
    },
  ],
  [
    'change script',
    (tx) => {
      tx.outs[1].script = script(2);
    },
  ],
  [
    'change amount',
    (tx) => {
      tx.outs[1].value--;
    },
  ],
  ['output order', (tx) => tx.outs.reverse()],
  ['extra output', (tx) => tx.outs.push(tx.outs[0])],
  ['missing change', (tx) => tx.outs.pop()],
  ['missing unlocking data', (tx) => tx.setWitness(0, [])],
];

test.each(changes)(
  'rejects %s at receipt and independently before transport',
  async (_, change) => {
    const tx = raw();
    change(tx);
    const txHex = tx.toHex();
    expect(() => checkedSignerUpdate({ xfp, txHex })).toThrow(/reviewed draft/);
    expect(active().serializedPSBTEnvelops[0].isSigned).toBe(false);
    await expect(submit(txHex)).rejects.toThrow(/reviewed draft/);
    expect(WalletOperations.broadcastTransaction).not.toHaveBeenCalled();
  }
);

test('matching finalized PSBT keeps the binding through extraction', async () => {
  const psbt = payment();
  for (const index of [0, 1])
    psbt.updateInput(index, { finalScriptWitness: Buffer.from([1, 1, 1]) });
  const signedSerializedPSBT = psbt.toBase64();
  mockState.sendAndReceive = reducer(
    mockState.sendAndReceive,
    checkedSignerUpdate({ xfp, signedSerializedPSBT })
  );
  // Supply finalized fixture inputs without keys or signatures. Exercise the
  // real extractor on the successful path and substitute only its first result.
  jest.spyOn(Psbt.prototype, 'finalizeAllInputs').mockReturnThis();
  const extract = jest
    .spyOn(Psbt.prototype, 'extractTransaction')
    .mockReturnValueOnce(raw(payment(8300, 2)));
  await expect(submit()).rejects.toThrow(/reviewed draft/);
  expect(WalletOperations.broadcastTransaction).not.toHaveBeenCalled();
  extract.mockRestore();
  await expect(submit()).resolves.toMatchObject({ txid: 'mock-id' });
});

test('a replacement PSBT cannot supply its own reference, including in a cached draft', async () => {
  const signedSerializedPSBT = payment(8300, 2).toBase64();
  expect(() => checkedSignerUpdate({ xfp, signedSerializedPSBT })).toThrow(/reviewed draft/);
  const snapshot = { state: mockState.sendAndReceive, routeParams: { sender: vault } };
  expect(() =>
    cached(
      { snapshots: { draft: snapshot } } as any,
      updateCachedPsbtEnvelope({ cachedTxid: 'draft', xfp, signedSerializedPSBT })
    )
  ).toThrow(/reviewed draft/);
  const [item] = active().serializedPSBTEnvelops;
  mockState.sendAndReceive = {
    sendPhaseTwo: {
      ...active(),
      serializedPSBTEnvelops: [
        { ...item, serializedPSBT: signedSerializedPSBT, txHex: raw(payment(8300, 2)).toHex() },
      ],
    },
  };
  await expect(submit(raw(payment(8300, 2)).toHex())).rejects.toThrow(/reviewed draft/);
  expect(WalletOperations.broadcastTransaction).not.toHaveBeenCalled();
});

test('malformed, unbound, stale and wrong-network receipts fail closed', async () => {
  const txHex = raw().toHex();
  const items = active().serializedPSBTEnvelops;
  for (const invalid of ['', 'broken', `${txHex}a`, `${txHex}00`]) {
    expect(() => checkedSignerUpdate({ xfp, txHex: invalid })).toThrow(/reviewed draft/);
  }
  expect(matchesDraft(items, 'other', vault.id, network)).toBe(false);
  expect(matchesDraft(items, 'draft', 'other', network)).toBe(false);
  mockState.settings.bitcoinNetworkType = NetworkType.MAINNET;
  expect(() => checkedSignerUpdate({ xfp, txHex })).toThrow(/reviewed draft/);
  await expect(submit(txHex)).rejects.toThrow(/reviewed draft/);
  mockState.settings.bitcoinNetworkType = network;
  mockState.sendAndReceive = {
    sendPhaseTwo: { ...active(), serializedPSBTEnvelops: [{ ...items[0], review: undefined }] },
  };
  expect(() => checkedSignerUpdate({ xfp, txHex })).toThrow(/reviewed draft/);
  await expect(submit(txHex)).rejects.toThrow(/reviewed draft/);
  expect(WalletOperations.broadcastTransaction).not.toHaveBeenCalled();
});

test('digest-only responses retain the draft, and replacement revokes the old submission', async () => {
  const prior = active().serializedPSBTEnvelops;
  const signingPayload = [{ inputsToSign: [{ signature: 'synthetic' }] }] as any;
  const action = checkedSignerUpdate({ xfp, signedSerializedPSBT: null, signingPayload });
  mockState.sendAndReceive = reducer(mockState.sendAndReceive, action);
  expect(active().serializedPSBTEnvelops[0].serializedPSBT).toBe(prior[0].serializedPSBT);
  expect(matchesDraft(active().serializedPSBTEnvelops, 'draft', vault.id, network)).toBe(true);
  await expect(
    WalletOperations.transferST3(
      vault,
      prior,
      prerequisites,
      TxPriority.LOW,
      undefined,
      raw().toHex()
    )
  ).rejects.toThrow(/reviewed draft/);
  expect(WalletOperations.broadcastTransaction).not.toHaveBeenCalled();
});

test('confirmation binds the displayed payment and locally resolved change offline', () => {
  const draft = JSON.parse(JSON.stringify(mockState.sendAndReceive));
  const visible = { addresses: [destination(1)], amounts: [8800] };
  const inputs = [0, 1].map((vout) => ({ txId: Buffer.alloc(32, vout + 1).toString('hex'), vout }));
  const outputs = [{ value: 3000 }, { address: destination(1), value: 8800 }];
  draft.sendPhaseOne.outputs = { txPrerequisites: { low: { inputs, outputs } } };
  const matches = () => matchesConfirmation(draft, TxPriority.LOW, visible, vault.id, network);
  expect(matches()).toBe(true);
  visible.amounts[0] = 8300;
  expect(matches()).toBe(false);
  outputs[1].value = 8300;
  outputs[1].address = destination(2);
  visible.addresses[0] = destination(2);
  expect(matches()).toBe(false);
  outputs[1].value = 8800;
  visible.amounts[0] = 8800;
  outputs[1].address = destination(1);
  visible.addresses[0] = destination(1);
  expect(matches()).toBe(true);
  inputs[0].vout = 3;
  expect(matches()).toBe(false);
  inputs[0].vout = 0;
  outputs[0].value--;
  expect(matches()).toBe(false);
  outputs[0].value++;
  draft.sendPhaseTwo.serializedPSBTEnvelops[0].review.changeAddress = destination(2);
  expect(matches()).toBe(false);
});
