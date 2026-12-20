import type { NodeDetail } from 'src/services/wallets/interfaces';
import { NetworkType } from 'src/services/wallets/enums';
import { predefinedMainnetNodes, predefinedTestnetNodes } from './predefinedNodes';

const isPublicDefault = (saved: NodeDetail, candidate: NodeDetail): boolean =>
  saved.id === candidate.id &&
  saved.host === candidate.host &&
  saved.port === candidate.port &&
  saved.networkType === candidate.networkType &&
  saved.useSSL === candidate.useSSL &&
  saved.useKeeperNode === candidate.useKeeperNode &&
  !saved.tlsCa;

/** A private selection stays isolated. Public failover follows bundled order. */
export const getFailoverPeers = (nodes: NodeDetail[], selectedPeer: NodeDetail): NodeDetail[] => {
  if (!selectedPeer) return [];
  const predefinedNodes =
    selectedPeer.networkType === NetworkType.TESTNET ? predefinedTestnetNodes : predefinedMainnetNodes;
  if (!predefinedNodes.some((node) => isPublicDefault(selectedPeer, node))) return [selectedPeer];

  const peers = [selectedPeer];
  for (const candidate of predefinedNodes) {
    if (candidate.id === selectedPeer.id) continue;
    const saved = nodes.find((node) => isPublicDefault(node, candidate));
    if (saved) peers.push(saved);
  }
  return peers;
};
