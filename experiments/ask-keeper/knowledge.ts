// Public source summaries reviewed for this experiment. No remote index or runtime updates.
export const knowledgeVersion = '2026-12-30.1';

export type Article = {
  id: string;
  title: string;
  terms: string[];
  body: string;
  source: string;
  version: number;
  reviewed: string;
  release?: string;
  hardware?: {
    model: string;
    firmware: string;
    manufacturerAnnouncement: string;
    keeperTestEvidence: string | null;
  };
};

const relay =
  'https://github.com/KeeperCommunity/Relay/blob/1a6b9ff19c82633a15939ff4e74ccd47d535e534/all_articles.json';

export const articles: Article[] = [
  {
    id: 'keeper',
    title: 'About Bitcoin Keeper',
    terms: ['what is keeper', 'what is bitcoin keeper', 'self custody', 'keeper free'],
    body: 'Bitcoin Keeper is a free, open-source self-custody wallet for iOS and Android. You manage your signing keys, wallets, backups and long-term access plans.',
    source: relay + '#L3-L14',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'start',
    title: 'Create a wallet',
    terms: [
      'add wallet',
      'create wallet',
      'get started',
      'new wallet',
      'add a wallet',
      'create a wallet',
    ],
    body: 'From Home, choose Add Wallet and select the wallet type. For a Multi-Key Wallet, add the signing keys and review how many must approve each payment.',
    source: relay + '#L99-L110',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'multisig',
    title: 'Wallet types and multisig',
    terms: [
      'multisig',
      'multi sig',
      'multi key',
      'single key',
      'threshold',
      '2 of 3',
      'wallet types',
    ],
    body: 'One key can spend from a Single-Key Wallet. A 2-of-3 multisig wallet requires signatures from two of its three keys. Separate devices and backup locations help avoid losing several keys together. Extra keys also add recovery work.',
    source: relay + '#L75-L98',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'watch',
    title: 'Watch-only wallets',
    terms: ['watch only', 'xpub', 'extended public key'],
    body: 'Watch-only wallets use public data to track addresses and transactions. An extended public key cannot sign payments. Keep it private because it can reveal financial activity.',
    source: relay + '#L195-L206',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'recovery',
    title: 'Backups and recovery',
    terms: ['recovery', 'backup', 'backups', 'restore', 'recover', 'back up', 'lost phone'],
    body: 'Keep the Recovery Key offline. Never share it here. Restoring full app state also needs a matching encrypted backup. Preserve a Wallet Configuration File for independent recovery and back up external signing keys separately. Restoring Keeper cannot recreate hardware keys or bypass the signing threshold.',
    source: relay + '#L111-L146',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'inheritance',
    title: 'Inheritance and emergency access',
    terms: ['inheritance', 'heir', 'heirs', 'emergency'],
    body: 'An Inheritance Key gives an heir or trusted person a delayed access path. An Emergency Key supports delayed recovery if normal access fails. Check the wallet rules for timing and required keys. Plan who will hold each key and the recovery instructions.',
    source: relay + '#L279-L314',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'hardware',
    title: 'Connect a hardware wallet',
    terms: [
      'hardware',
      'connect signer',
      'pair signer',
      'signing device',
      'nfc',
      'coldcard',
      'firmware',
    ],
    body: 'Find your model in the supported-device picker. Check the phone, firmware and transfer method against the device instructions. QR, NFC, SD card and bridge support vary. If pairing fails, confirm both devices support the same method. I cannot confirm compatibility for a particular setup from this guide.',
    source: relay + '#L219-L242',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'mk4',
    title: 'COLDCARD Mk4 and iOS NFC',
    terms: ['coldcard mk4', 'coldcard mk 4', 'mk4 nfc'],
    body: 'Coinkite lists an iOS NFC reliability fix in COLDCARD Mk4 firmware 5.5.1. I have no evidence here of Keeper testing this combination. Check current vendor advisories and preserve backups before any update.',
    hardware: {
      model: 'COLDCARD Mk4',
      firmware: '5.5.1',
      manufacturerAnnouncement: 'iOS NFC tap reliability fix',
      keeperTestEvidence: null,
    },
    source:
      'https://github.com/Coldcard/firmware/blob/8ba875bd8c253572133be3b560c5309b1b1dcafc/releases/History-Mk4.md',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'payment',
    title: 'Signing a bitcoin transaction',
    terms: ['psbt', 'signatures', 'broadcast', 'signing', 'send bitcoin'],
    body: 'A PSBT (partially signed bitcoin transaction) carries a payment between signers. Review the source wallet, recipient, amount and fee. Collect the required signatures before broadcasting to the network.',
    source: relay + '#L423-L434',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'pending',
    title: 'Pending payments',
    terms: ['pending', 'unconfirmed', 'confirmations', 'confirmation time'],
    body: 'A bitcoin payment can appear in the balance before its first confirmation. Network demand and fees affect the wait. Check transaction history before taking further action to avoid sending a duplicate.',
    source: relay + '#L435-L446',
    version: 1,
    reviewed: '2026-12-30',
  },
  {
    id: 'release',
    title: 'Keeper 2.6.8 release notes',
    release: '2.6.8',
    terms: ['2.6.8', 'v2.6.8'],
    body: 'In 2.6.8, Keeper refreshes the selected wallet before payment preparation or Send Max. You can retry a failed refresh. Changes to coin restrictions invalidate prior approval. This describes that release only.',
    source: 'https://github.com/KeeperCommunity/bitcoin-keeper/releases/tag/v2.6.8',
    version: 1,
    reviewed: '2026-12-30',
  },
];

// Match whole words or phrases. Longer phrases outrank generic words such as “hardware”.
export function search(question: string): Article[] {
  const tokens: string[] = question.toLowerCase().match(/v?\d+(?:\.\d+)+|[a-z0-9]+/g) ?? [];
  const query = ' ' + tokens.join(' ') + ' ';
  const versions = tokens.filter((token) => token.includes('.'));
  return articles
    .map((article) => {
      let score = 0;
      for (const term of article.terms) {
        if (query.includes(' ' + term + ' ')) score += term.split(' ').length ** 2;
      }
      const supported = article.hardware?.firmware ?? article.release;
      if (article.release && /\b(firmware|coldcard|hardware)\b/.test(query)) score = 0;
      if (versions.some((v) => v.replace(/^v/, '') !== supported)) score = 0;
      return { article, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ article }) => article);
}
