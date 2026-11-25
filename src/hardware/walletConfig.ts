import { SignerType } from 'src/services/wallets/enums';
import { type Vault, type VaultSigner } from 'src/services/wallets/interfaces/vault';

type PublicWalletConfig = {
  presentationData: Pick<Vault['presentationData'], 'name'>;
  scheme: Pick<Vault['scheme'], 'm' | 'n'>;
  signers: readonly Pick<VaultSigner, 'masterFingerprint' | 'derivationPath' | 'xpub'>[];
};

export function getWalletConfig({
  vault,
  signerType,
}: {
  vault: PublicWalletConfig;
  signerType?: string;
}) {
  const isKeystone = signerType === SignerType.KEYSTONE;
  let line = '';
  if (isKeystone) line += 'Y q';
  line += `#${isKeystone ? ' Keystone' : ''} Multisig setup file (exported from Keeper)\n`;
  if (isKeystone) line += '#\n';
  line += `Name: ${vault.presentationData.name}\n`;
  line += `Policy: ${vault.scheme.m} of ${vault.scheme.n}\n`;
  if (isKeystone) line += `Derivation: ${vault.signers[0].derivationPath.replace(/h/g, "'")}\n`;
  line += 'Format: P2WSH\n';
  line += '\n';
  vault.signers.forEach((signer) => {
    if (isKeystone) {
      line += `${signer.masterFingerprint}: `;
      line += `${signer.xpub}\n`;
    } else {
      line += `Derivation:${signer.derivationPath.replace(/h/g, "'")}\n`;
      line += `${signer.masterFingerprint}:`;
      line += `${signer.xpub}\n`;
    }
  });
  return line;
}
