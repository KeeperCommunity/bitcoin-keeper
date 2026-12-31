import { NetworkType } from 'src/services/wallets/enums';
import type { Vault } from 'src/services/wallets/interfaces/vault';
import type { Wallet } from 'src/services/wallets/interfaces/wallet';
import WalletOperations from 'src/services/wallets/operations';
import WalletUtilities from 'src/services/wallets/operations/utils';

// Receive pages use an explicit index. Internal Send retains getNextFreeAddress's cache policy.
export function checkedAddress(
  wallet: Wallet | Vault,
  network: NetworkType,
  page: number | 'next'
): string | null {
  if (!network || wallet?.networkType !== network || !wallet.specs) return null;
  const index = page === 'next' ? wallet.specs.nextFreeAddressIndex : page;
  if (!Number.isSafeInteger(index) || index < 0) return null;

  let address: string;
  try {
    address =
      page === 'next'
        ? WalletOperations.getNextFreeAddress(wallet)
        : WalletOperations.getExternalInternalAddressAtIdx(wallet, index);
  } catch {
    // Missing derivation data or a rejected path/key must never select a fallback address.
    return null;
  }
  return typeof address === 'string' &&
    address.length > 0 &&
    WalletUtilities.isValidAddress(address, WalletUtilities.getNetworkByType(network))
    ? address
    : null;
}
