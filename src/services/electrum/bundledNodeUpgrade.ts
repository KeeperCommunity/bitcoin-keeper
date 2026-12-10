import { NetworkType } from 'src/services/wallets/enums';
import type { NodeDetail } from 'src/services/wallets/interfaces';
import { predefinedMainnetNodes } from './predefinedNodes';

export const legacyBundledMainnetNodes: NodeDetail[] = [
  {
    id: 442,
    host: 'electrum.emzy.de',
    port: '50002',
    isConnected: true,
    useKeeperNode: false,
    useSSL: true,
    networkType: NetworkType.MAINNET,
  },
  {
    id: 448,
    host: 'fulcrum.sethforprivacy.com',
    port: '50002',
    isConnected: false,
    useKeeperNode: false,
    useSSL: true,
    networkType: NetworkType.MAINNET,
  },
];

const isExactOriginal = (saved: NodeDetail, original: NodeDetail) =>
  saved.id === original.id &&
  saved.host === original.host &&
  saved.port === original.port &&
  saved.networkType === original.networkType &&
  saved.useSSL === original.useSSL &&
  saved.useKeeperNode === original.useKeeperNode &&
  !saved.tlsCa;

/** Replace only untouched 2.6.6 bundled rows; absence is a remembered deletion. */
export const bundledNodeReplacements = (nodes: NodeDetail[]) =>
  legacyBundledMainnetNodes.flatMap((original) => {
    const saved = nodes.find((node) => isExactOriginal(node, original));
    const replacement = predefinedMainnetNodes.find((node) => node.id === original.id);
    if (!saved || !replacement) return [];
    return [{ original, replacement: { ...replacement, isConnected: saved.isConnected } }];
  });
