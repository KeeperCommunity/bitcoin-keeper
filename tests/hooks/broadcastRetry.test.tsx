import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { END, runSaga, stdChannel } from 'redux-saga';
import { unsignedHex } from 'src/services/wallets/operations/signerReceipt';
import { networks, Psbt, Transaction } from 'bitcoinjs-lib';
import { checkedSignerUpdate } from 'src/screens/SignTransaction/signerReceipt';
import reducer from 'src/store/reducers/send_and_receive';
import { useBroadcast } from 'src/screens/SignTransaction/useBroadcast';
import { ELECTRUM_CLIENT } from 'src/services/electrum/client';
import { EntityKind, TxPriority } from 'src/services/wallets/enums';
import { SEND_PHASE_THREE } from 'src/store/sagaActions/send_and_receive';
import { sendPhaseThreeWatcher } from 'src/store/sagas/send_and_receive';

let mockState;
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('src/store/store', () => ({ store: { getState: () => mockState } }));
jest.mock('src/storage/realm/dbManager', () => ({ getObjectByIndex: () => ({ id: 'app' }) }));
jest.mock('electrum-client', () => jest.fn());
jest.mock('src/services/electrum/torrific', () => ({}));
jest.mock('src/services/electrum/tls', () => ({}));
jest.mock('src/services/rest/RestClient', () => ({}));
jest.mock('src/hardware', () => ({}));
jest.mock('src/utils/service-utilities/config', () => ({}));
jest.mock('src/utils/service-utilities/encryption', () => ({}));
jest.mock('src/utils/utilities', () => ({}));
jest.mock('src/constants/Bitcoin', () => ({ isTestnet: () => true }));
jest.mock('src/services/wallets/operations/utils', () => ({}));
jest.mock('src/services/wallets/operations/miniscript/miniscript', () => ({}));
jest.mock('src/store/sagas/network', () => ({}));
const mockLabels = jest.fn();
jest.mock('src/store/sagas/utxos', () => ({
  transactionLabelsWorker: (action) => mockLabels(action),
}));
jest.mock('src/store/reducers/network', () => ({}));
jest.mock('src/store/reducers/login', () => ({
  setElectrumNotConnectedErr: () => ({ type: 'offline' }),
}));
jest.mock('src/store/reducers/bhr', () => ({}));
jest.mock('axios', () => ({}));

const script = Buffer.concat([Buffer.from([0, 20]), Buffer.alloc(20, 1)]);
const psbt = new Psbt({ network: networks.testnet })
  .addInput({ hash: Buffer.alloc(32, 2), index: 0, witnessUtxo: { script, value: 5000 } })
  .addOutput({ script, value: 4000 });
const tx = Transaction.fromHex(unsignedHex(psbt));
tx.setWitness(0, [Buffer.from([1])]);
const rpc = jest.fn();
const abort = jest.fn();
const dispatch = jest.fn();
const check = jest.fn();
let tree: ReactTestRenderer;
let screen: ReturnType<typeof useBroadcast>;
let sequence = 0;

function Probe() {
  const refresh: Parameters<typeof useBroadcast>[0] = {
    revision: React.useRef({}).current,
    selection: '',
    prepare: jest.fn(),
    submitting: () => false,
    ready: true,
    pending: false,
    attempt: 'attempt',
    retry: jest.fn(),
    bindSigningDraft: () => true,
    sameOwner: () => mockState.storage.appId === 'app',
    ownsAttempt: () => true,
    claimBroadcast: () => true,
    check,
  };
  screen = useBroadcast(refresh, 'vault', mockState.sendAndReceive.sendPhaseTwo.cachedTxid, abort);
  return null;
}

function mount() {
  act(() => {
    tree = create(<Probe />);
  });
}

function start(note?: string) {
  let task: ReturnType<typeof runSaga>;
  act(() => {
    const claim = screen.claim();
    if (!claim) throw new Error('Expected a fresh claim');
    const channel = stdChannel();
    task = runSaga({ getState: () => mockState, dispatch, channel }, sendPhaseThreeWatcher);
    const wallet = {
      id: 'vault',
      networkType: 'TESTNET',
      entityKind: EntityKind.VAULT,
      scheme: {},
      specs: { addresses: { internal: {} }, confirmedUTXOs: [], unconfirmedUTXOs: [] },
    };
    channel.put({
      type: SEND_PHASE_THREE,
      ...claim,
      payload: { wallet, txnPriority: TxPriority.LOW, note },
    });
    channel.put(END);
  });
  return task;
}

async function attempt() {
  const task = start();
  await act(async () => {
    await task.toPromise();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  check.mockReset().mockReturnValue(true);
  sequence += 1;
  mockState = {
    storage: { appId: 'app' },
    settings: { bitcoinNetworkType: 'TESTNET', bitcoinNetwork: networks.testnet },
    sendAndReceive: {
      sendPhaseOne: { outputs: { txPrerequisites: { low: { inputs: [] } } } },
      customPrioritySendPhaseOne: { outputs: {} },
      sendPhaseTwo: {
        cachedTxid: `retry-${sequence}`,
        serializedPSBTEnvelops: [
          {
            xfp: 'first',
            serializedPSBT: psbt.toBase64(),
            txHex: tx.toHex(),
            review: {
              unsignedHex: unsignedHex(psbt),
              cachedTxid: `retry-${sequence}`,
              vaultId: 'vault',
              network: 'TESTNET',
            },
          },
        ],
      },
    },
  };
  ELECTRUM_CLIENT.appId = 'app';
  ELECTRUM_CLIENT.isClientConnected = true;
  ELECTRUM_CLIENT.electrumClient = { blockchainTransaction_broadcast: rpc };
  mount();
});

afterEach(() => act(() => tree.unmount()));

test('an incomplete PSBT fails locally and remains retryable across remount', async () => {
  delete mockState.sendAndReceive.sendPhaseTwo.serializedPSBTEnvelops[0].txHex;
  await attempt();
  expect(dispatch.mock.calls[0][0].payload).toEqual({
    successful: false,
    err: 'Can not finalize input #0',
  });
  expect(screen.unknown).toBe(false);
  expect(screen.locked()).toBe(false);
  expect(abort).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
  mount();
  await attempt();
  expect(abort).toHaveBeenCalledTimes(2);
  expect(screen.unknown).toBe(false);
  expect(screen.locked()).toBe(false);
  expect(rpc).not.toHaveBeenCalled();
});

test('a failed connection selection check never reaches submission', async () => {
  ELECTRUM_CLIENT.appId = 'other';
  await attempt();
  expect(screen.locked()).toBe(false);
  expect(abort).toHaveBeenCalledTimes(1);
  expect(rpc).not.toHaveBeenCalled();
});

test('expired approval at the RPC boundary releases the claim without submitting', async () => {
  check.mockReturnValueOnce(true).mockReturnValueOnce(false);
  await attempt();
  expect(check).toHaveBeenCalledTimes(2);
  expect(abort).toHaveBeenCalledTimes(1);
  expect(screen.locked()).toBe(false);
  expect(rpc).not.toHaveBeenCalled();

  rpc.mockResolvedValueOnce(tx.getId());
  await attempt();
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(screen.txid).toBe(tx.getId());
  expect(screen.claim()).toBeNull();
});

test('a lost RPC response keeps the draft locked across remount', async () => {
  rpc.mockRejectedValueOnce(new Error('response lost'));
  await attempt();
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(abort).not.toHaveBeenCalled();
  act(() => tree.unmount());
  mount();
  expect(screen.unknown).toBe(true);
  expect(screen.claim()).toBeNull();
});

test('a substituted payment fails before submission and a matching retry reaches RPC once', async () => {
  const [envelope] = mockState.sendAndReceive.sendPhaseTwo.serializedPSBTEnvelops;
  const wrong = Transaction.fromHex(tx.toHex());
  wrong.outs[0].value -= 500;
  wrong.outs[0].script = Buffer.concat([Buffer.from([0, 20]), Buffer.alloc(20, 3)]);
  envelope.txHex = wrong.toHex();
  await attempt();
  expect(rpc).not.toHaveBeenCalled();
  expect(check).toHaveBeenCalledTimes(1);
  expect(screen.unknown).toBe(false);
  expect(screen.locked()).toBe(false);
  expect(abort).toHaveBeenCalledTimes(1);
  envelope.txHex = tx.toHex();
  rpc.mockResolvedValueOnce(tx.getId());
  await attempt();
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith(tx.toHex());
  expect(screen.txid).toBe(tx.getId());
});

// The first device already supplied final bytes. An extra device can still return
// a valid PSBT for the same reviewed payment through a remote link.
function addSigner() {
  const items = mockState.sendAndReceive.sendPhaseTwo.serializedPSBTEnvelops;
  items.push({ ...items[0], xfp: 'extra', txHex: undefined });
}

function receive() {
  const signedSerializedPSBT = psbt
    .clone()
    .updateInput(0, { finalScriptWitness: Buffer.from([1, 1, 1]) })
    .toBase64();
  const prior = mockState.sendAndReceive;
  mockState.sendAndReceive = reducer(
    prior,
    checkedSignerUpdate({ xfp: 'extra', signedSerializedPSBT })
  );
  expect(mockState.sendAndReceive.sendPhaseTwo).not.toBe(prior.sendPhaseTwo);
  expect(mockState.sendAndReceive.sendPhaseTwo.serializedPSBTEnvelops[1].isSigned).toBe(true);
  act(() => tree.update(<Probe />));
}

function delayedBroadcast() {
  let finish: (id: string) => void;
  rpc.mockReturnValueOnce(
    new Promise<string>((resolve) => {
      finish = resolve;
    })
  );
  const task = start('fixture note');
  expect(rpc).toHaveBeenCalledWith(tx.toHex());
  expect(screen.busy).toBe(true);
  return async () => {
    await act(async () => {
      finish(tx.getId());
      await task.toPromise();
    });
  };
}

test.each([false, true])(
  'RPC success survives a late signer update (receipt=%s)',
  async (receipt) => {
    addSigner();
    const finish = delayedBroadcast();
    if (receipt) receive();
    expect(screen.claim()).toBeNull();
    await finish();
    expect(screen.unknown).toBe(false);
    expect(screen.txid).toBe(tx.getId());
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].payload).toEqual({ successful: true, txid: tx.getId() });
    expect(mockLabels).toHaveBeenCalledTimes(1);
    expect(mockLabels.mock.calls[0][0].payload).toMatchObject({
      txId: tx.getId(),
      note: 'fixture note',
    });
    act(() => tree.unmount());
    mount();
    expect(screen.txid).toBe(tx.getId());
    expect(screen.claim()).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(1);
  }
);

test.each(['account', 'preparation', 'review'])(
  'late receipt cannot authorize a replaced %s',
  async (field) => {
    addSigner();
    const finish = delayedBroadcast();
    receive();
    const draft = mockState.sendAndReceive;
    if (field === 'account') mockState.storage.appId = 'other';
    if (field === 'preparation')
      mockState.sendAndReceive = { ...draft, sendPhaseOne: { ...draft.sendPhaseOne } };
    if (field === 'review')
      mockState.sendAndReceive = {
        ...draft,
        sendPhaseTwo: JSON.parse(JSON.stringify(draft.sendPhaseTwo)),
      };
    act(() => tree.update(<Probe />));
    await finish();
    expect(screen.txid).toBeUndefined();
    expect(dispatch).not.toHaveBeenCalled();
    expect(mockLabels).not.toHaveBeenCalled();
  }
);

test('a receipt before handoff still invalidates the old claim', () => {
  addSigner();
  let claim: ReturnType<typeof screen.claim>;
  act(() => {
    claim = screen.claim();
  });
  receive();
  expect(claim.isCurrent()).toBe(false);
  expect(() => claim.onSubmitting()).toThrow('SEND_REFRESH_REQUIRED');
  expect(rpc).not.toHaveBeenCalled();
});

test('a late receipt does not turn a lost reply into a retry or a success', async () => {
  addSigner();
  let loseReply: () => void;
  rpc.mockReturnValueOnce(
    new Promise<string>((_, reject) => {
      loseReply = () => reject(new Error('response lost'));
    })
  );
  const task = start('fixture note');
  receive();
  await act(async () => {
    loseReply();
    await task.toPromise();
  });
  expect(dispatch.mock.calls[0][0].payload).toEqual({ successful: false, err: 'response lost' });
  expect(screen.unknown).toBe(true);
  expect(abort).not.toHaveBeenCalled();
  expect(screen.claim()).toBeNull();
  expect(mockLabels).not.toHaveBeenCalled();
  expect(rpc).toHaveBeenCalledTimes(1);
});

test.each([
  ['malformed', 'invalid-reply'],
  ['mismatched', '0'.repeat(64)],
])('a %s broadcast receipt leaves the vault submission unknown', async (_, reply) => {
  rpc.mockResolvedValueOnce(reply);
  await attempt();
  expect(dispatch.mock.calls[0][0].payload).toEqual({
    successful: false,
    err: 'Invalid broadcast receipt',
  });
  expect(screen.txid).toBeUndefined();
  expect(screen.unknown).toBe(true);
  act(() => tree.unmount());
  mount();
  expect(screen.claim()).toBeNull();
  expect(rpc).toHaveBeenCalledTimes(1);
});

test('an uppercase matching receipt returns the canonical vault txid', async () => {
  rpc.mockResolvedValueOnce(tx.getId().toUpperCase());
  await attempt();
  expect(screen.txid).toBe(tx.getId());
  expect(dispatch.mock.calls[0][0].payload).toEqual({ successful: true, txid: tx.getId() });
  expect(rpc).toHaveBeenCalledTimes(1);
});
