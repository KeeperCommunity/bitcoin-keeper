import { NetworkType } from 'src/services/wallets/enums';
import { verifyTrialGenesis } from './deviceProvision';
import { type AssistedWalletNode } from './walletChain';

/** The built-in TLS peer reviewed for this disposable R6 trial. */
export const assistedTestnet4Peer = Object.freeze({ host: 'blackie.c3-soft.com', port: '57010' });

export async function openDeviceWalletNode(isCurrent: () => boolean): Promise<AssistedWalletNode> {
  const {
    default: ElectrumClient,
  }: typeof import('src/services/electrum/client') = require('src/services/electrum/client');
  const generation = ElectrumClient.getConnectionGeneration();
  function check() {
    if (!isCurrent()) throw new Error('The Assisted testnet account or network changed');
    ElectrumClient.assertConnectionGeneration(generation, NetworkType.TESTNET);
    const peer = ElectrumClient.getActivePeer();
    if (
      peer?.host !== assistedTestnet4Peer.host ||
      String(peer.port) !== assistedTestnet4Peer.port ||
      peer.useSSL !== true ||
      peer.tlsCa ||
      peer.useKeeperNode
    ) {
      throw new Error('Connect to the approved Testnet4 TLS node for this trial');
    }
  }
  check();
  verifyTrialGenesis(await ElectrumClient.readTestnetGenesisHeader());
  check();

  async function run<T>(call: () => Promise<T>): Promise<T> {
    check();
    const result = await call();
    check();
    return result;
  }

  return Object.freeze({
    readScripts: (hashes: string[]) =>
      run(() => ElectrumClient.readAssistedTestnetScripts(generation, hashes)),
    readTransactions: (txids: string[]) =>
      run(() => ElectrumClient.getTransactionsById(txids, false, 8, true)),
    async readTipHeight() {
      return (await run(() => ElectrumClient.getBlockchainHeaders())).height;
    },
    broadcast: (txHex: string) => run(() => ElectrumClient.broadcast(txHex)),
  });
}
