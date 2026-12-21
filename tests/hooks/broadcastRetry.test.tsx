import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import { END, runSaga, stdChannel } from 'redux-saga';
import { unsignedHex } from 'src/services/wallets/operations/signerReceipt';
import { networks, Psbt, Transaction } from 'bitcoinjs-lib';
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
jest.mock('src/store/sagas/utxos', () => ({}));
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
    revision: {},
    selection: '',
    prepare: jest.fn(),
    submitting: () => false,
    ready: true,
    pending: false,
    attempt: 'attempt',
    retry: jest.fn(),
    bindSigningDraft: () => true,
    sameOwner: () => true,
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

async function attempt() {
  await act(async () => {
    const claim = screen.claim();
    if (!claim) throw new Error('Expected a fresh claim');
    const channel = stdChannel();
    const task = runSaga({ getState: () => mockState, dispatch, channel }, sendPhaseThreeWatcher);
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
      payload: { wallet, txnPriority: TxPriority.LOW },
    });
    channel.put(END);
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
