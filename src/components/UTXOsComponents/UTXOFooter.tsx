import React, { useContext } from 'react';
import SendGreen from 'src/assets/images/send-green.svg';
import SendWhite from 'src/assets/images/send-white.svg';
import { useColorMode } from '@gluestack-ui/themed-native-base';
import { LocalizationContext } from 'src/context/Localization/LocContext';
import type { UTXO } from 'src/services/wallets/interfaces';
import type { Wallet } from 'src/services/wallets/interfaces/wallet';
import type { Vault } from 'src/services/wallets/interfaces/vault';
import KeeperFooter from '../KeeperFooter';

const donationDefaults = {
  doNotSpendUTXOs: [] as UTXO[],
  onDonateDust: () => {},
};

type UTXOFooterProps = {
  setEnableSelection: (enabled: boolean) => void;
  enableSelection: boolean;
  wallet: Wallet | Vault | null;
  utxos: UTXO[];
} & Partial<typeof donationDefaults>;

function UTXOFooter({
  setEnableSelection,
  enableSelection,
  wallet: _wallet,
  utxos,
  doNotSpendUTXOs = donationDefaults.doNotSpendUTXOs,
  onDonateDust = donationDefaults.onDonateDust,
}: UTXOFooterProps) {
  const { translations } = useContext(LocalizationContext);
  const { wallet: walletTranslation } = translations;
  const { colorMode } = useColorMode();

  const footerItems = [
    {
      text: walletTranslation.selectToSend,
      Icon: colorMode === 'light' ? SendGreen : SendWhite,
      onPress: () => setEnableSelection(!enableSelection),
      disabled: !utxos.length,
    },
    ...(doNotSpendUTXOs.length > 0
      ? [
          {
            text: walletTranslation.donateDust,
            Icon: colorMode === 'light' ? SendGreen : SendWhite,
            onPress: onDonateDust,
            disabled: false,
          },
        ]
      : []),
  ];

  return <KeeperFooter items={footerItems} />;
}

export default UTXOFooter;
