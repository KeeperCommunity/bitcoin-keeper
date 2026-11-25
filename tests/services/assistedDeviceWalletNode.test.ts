import ElectrumClient from 'src/services/electrum/client';
import {
  assistedTestnet4Peer,
  openDeviceWalletNode,
} from 'src/services/assistedMultisig/deviceWalletNode';
import { NetworkType } from 'src/services/wallets/enums';

jest.mock('src/services/electrum/client', () => ({
  __esModule: true,
  default: {
    getConnectionGeneration: jest.fn(),
    assertConnectionGeneration: jest.fn(),
    getActivePeer: jest.fn(),
    readTestnetGenesisHeader: jest.fn(),
    readAssistedTestnetScripts: jest.fn(),
    getBlockchainHeaders: jest.fn(),
    getTransactionsById: jest.fn(),
    broadcast: jest.fn(),
  },
}));

const header =
  '01000000' +
  '00'.repeat(32) +
  '4e7b2b9128fe0291db0693af2ae418b767e657cd407e80cb1434221eaea7a07a046f3566ffff001dbb0c7817';
const peer = {
  ...assistedTestnet4Peer,
  useSSL: true,
  useKeeperNode: false,
  networkType: NetworkType.TESTNET,
};

beforeEach(() => {
  jest.resetAllMocks();
  (ElectrumClient.getConnectionGeneration as jest.Mock).mockReturnValue(4);
  (ElectrumClient.getActivePeer as jest.Mock).mockReturnValue(peer);
  (ElectrumClient.readTestnetGenesisHeader as jest.Mock).mockResolvedValue(header);
});

it('pins the reviewed TLS peer and generation for scripts, raw prevouts and broadcast', async () => {
  const node = await openDeviceWalletNode(() => true);
  expect(ElectrumClient.readTestnetGenesisHeader).toHaveBeenCalledTimes(1);
  const hash = '00'.repeat(32);
  await node.readScripts([hash]);
  await node.readTransactions([hash]);
  await node.broadcast('010203');
  expect(ElectrumClient.readAssistedTestnetScripts).toHaveBeenCalledWith(4, [hash]);
  expect(ElectrumClient.getTransactionsById).toHaveBeenCalledWith([hash], false, 8, true);
  expect(ElectrumClient.assertConnectionGeneration).toHaveBeenCalledWith(4, NetworkType.TESTNET);
  expect(ElectrumClient.broadcast).toHaveBeenCalledWith('010203');
});

it.each([
  { host: 'other.testnet.example' },
  { port: '50002' },
  { useSSL: false },
  { tlsCa: 'unapproved-CA' },
])('rejects an unreviewed peer before a wallet script can leave the app %#', async (override) => {
  (ElectrumClient.getActivePeer as jest.Mock).mockReturnValue({ ...peer, ...override });
  await expect(openDeviceWalletNode(() => true)).rejects.toThrow('approved Testnet4 TLS node');
  expect(ElectrumClient.readTestnetGenesisHeader).not.toHaveBeenCalled();
});

it('rejects a false genesis and a session invalidated during a request', async () => {
  (ElectrumClient.readTestnetGenesisHeader as jest.Mock).mockResolvedValueOnce('00'.repeat(80));
  await expect(openDeviceWalletNode(() => true)).rejects.toThrow('not on Bitcoin Testnet4');
  let current = true;
  const node = await openDeviceWalletNode(() => current);
  (ElectrumClient.getBlockchainHeaders as jest.Mock).mockImplementationOnce(async () => {
    current = false;
    return { height: 123 };
  });
  await expect(node.readTipHeight()).rejects.toThrow('account or network changed');
  await expect(node.broadcast('deadbeef')).rejects.toThrow('account or network changed');
  expect(ElectrumClient.broadcast).not.toHaveBeenCalled();
});
