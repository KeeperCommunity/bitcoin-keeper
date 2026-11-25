import type { XpubDetailsType } from 'src/services/wallets/interfaces/vault';
import { XpubTypes } from 'src/services/wallets/enums';

export const extractColdCardExport = (data, isMultisig) => {
  const xpubDetails: XpubDetailsType = {};
  const { bip84, bip48_2: bip48 } = data;
  const { deriv: singleSigPath } = bip84;
  const { xpub: singleSigXpub } = bip84;
  const { deriv: multiSigPath } = bip48;
  const { xpub: multiSigXpub } = bip48;
  xpubDetails[XpubTypes.P2WPKH] = { xpub: singleSigXpub, derivationPath: singleSigPath };
  xpubDetails[XpubTypes.P2WSH] = { xpub: multiSigXpub, derivationPath: multiSigPath };
  const xpub = isMultisig ? multiSigXpub : singleSigXpub;
  const derivationPath = isMultisig ? multiSigPath : singleSigPath;
  return { xpub, derivationPath, masterFingerprint: data.xfp, xpubDetails };
};
