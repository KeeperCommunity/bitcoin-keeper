export const actions = [
  'balance',
  'received',
  'security',
  'prepare',
  'hardware',
  'report',
  'bug',
  'feature',
  'refresh',
  'broadcast',
  'rates',
  'missing',
  'vulnerability',
  'sign',
] as const;
export type Action = (typeof actions)[number];

type Card = {
  title: string;
  detail: string;
  outbound: string;
  destination: string;
  connected: boolean;
  confirm: string;
  result: string;
  next?: Action[];
};

// Synthetic snapshot at June 1, 2026 UTC. The sale receipt identifies the entire
// purchased lot and net USD proceeds. Quotes are separate from cost evidence.
type Entry = {
  time: string;
  kind: 'purchase' | 'receipt' | 'transfer' | 'sale' | 'unclassified';
  sats: number;
  fee: number;
  usdPerBTC?: number;
  costCents?: number;
  soldLot?: Entry;
  netCents?: number;
};

const lot: Entry = {
  time: '2026-04-05T09:30Z',
  kind: 'purchase',
  sats: 120000,
  fee: 0,
  usdPerBTC: 50000,
  costCents: 6000,
};

const ledger: Entry[] = [
  lot,
  { time: '2026-05-01T00:00Z', kind: 'receipt', sats: 500000, fee: 0, usdPerBTC: 60000 },
  { time: '2026-05-06T12:00Z', kind: 'transfer', sats: 200000, fee: 1000, usdPerBTC: 62000 },
  {
    time: '2026-05-10T13:15Z',
    kind: 'sale',
    sats: 120000,
    fee: 0,
    usdPerBTC: 70000,
    soldLot: lot,
    netCents: 8400,
  },
  { time: '2026-05-31T23:59Z', kind: 'unclassified', sats: 30000, fee: 500 },
];

const incoming = (e: Entry) => e.kind === 'purchase' || e.kind === 'receipt';
const daily = ledger.reduce((n, e) => n + (incoming(e) ? e.sats : -e.sats) - e.fee, 0);
const vault = ledger.reduce((n, e) => n + (e.kind === 'transfer' ? e.sats : 0), 0);
const received = ledger
  .filter((e) => e.time.startsWith('2026-05-') && incoming(e))
  .reduce((n, e) => n + e.sats, 0);

const amount = (sats: number) => `${sats} sats · ${(sats / 1e8).toFixed(8)} BTC`;
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function row(e: Entry) {
  const label =
    e.kind === 'transfer'
      ? 'own transfer, Daily → Vault'
      : `Daily ${incoming(e) ? 'in' : 'out'} · ${e.kind}`;
  const lines = [
    `${e.time} · ${label}`,
    `${amount(e.sats)} · fee ${e.fee} sats`,
    e.usdPerBTC == null ? 'Missing rate' : `$${e.usdPerBTC} per BTC`,
  ];
  if (incoming(e)) {
    lines.push(e.costCents == null ? 'Missing acquisition cost' : `Cost ${dollars(e.costCents)}`);
  }
  if (e.kind === 'sale') {
    const purchase = e.soldLot;
    if (purchase?.sats === e.sats && purchase.costCents != null && e.netCents != null) {
      lines.push(
        `Net proceeds ${dollars(e.netCents)} · cost ${dollars(purchase.costCents)} (${
          purchase.time
        })`,
        `Realised gain ${dollars(e.netCents - purchase.costCents)}`
      );
    } else {
      lines.push('Incomplete sale evidence. Gain unknown.');
    }
  }
  return lines.join('\n');
}

const report = [
  'Example only · April and May 2026\nSynthetic USD quotes at each transaction timestamp (UTC).',
  ...ledger.map(row),
  'Reconcile missing records and identify the last outflow before calculating any further gains. No tax calculation.',
].join('\n\n');

const local = { connected: false, outbound: 'Nothing', destination: 'This device' };
const drafts = {
  bug: 'Report header clipped\nSteps • Open the report with large text.\nExpected • Full heading.\nActual • Last word cut off.',
  feature: 'Filter reports\nProblem • Long reports are hard to scan.\nProposal • Add a date range.',
  missing: 'Expand Keeper help\nPlease add a guide to reading the example report.',
};

function issue(kind: keyof typeof drafts): Card {
  return {
    title: { bug: 'Bug report', feature: 'Feature request', missing: 'Suggest a help article' }[
      kind
    ],
    detail: `Sample public draft\n\n${drafts[kind]}\n\nFor vulnerabilities use GitHub Private Vulnerability Reporting only.`,
    connected: true,
    outbound: 'Title, body and public account name. GitHub sees your IP. No chat or wallet data.',
    destination: 'Public GitHub · KeeperCommunity/bitcoin-keeper/issues',
    confirm: 'Simulate public submission',
    result: 'Review complete. Nothing was posted.',
    next: ['vulnerability'],
  };
}

const spend = 100000;
const fee = 500;
const payment = `Daily → Demo merchant · ${spend} sats + ${fee} sats fee`;
const cards: Record<Action, Card> = {
  balance: {
    ...local,
    title: 'Check balance',
    detail: 'Read the June 1, 2026 snapshot.',
    confirm: 'Show balance',
    result: `Daily · ${daily} sats\nVault · ${vault} sats\nTotal · ${amount(daily + vault)}`,
    next: ['refresh'],
  },
  received: {
    ...local,
    title: 'Last month’s receipts',
    detail: 'Count external receipts in May 2026 UTC. Exclude own transfers.',
    confirm: 'Show receipts',
    result: amount(received),
  },
  security: {
    ...local,
    title: 'Compare wallet policies',
    detail: 'Check the signing thresholds of two sample wallets.',
    confirm: 'Compare',
    result:
      'Daily needs one signature. Consider a separate signer for larger savings. Vault needs two of three signatures. Check your key backups and wallet configuration.',
  },
  prepare: {
    ...local,
    title: 'Prepare an unsigned payment',
    detail: payment,
    confirm: 'Preview draft',
    result: `Unsigned draft · total debit ${spend + fee} sats. No funds moved.`,
    next: ['sign'],
  },
  sign: {
    ...local,
    title: 'Offline signing example',
    detail: `Check recipient, amount and fee on the signer.\n${payment}`,
    confirm: 'Simulate signing',
    result: 'No keys used. Broadcasting requires separate approval.',
    next: ['broadcast'],
  },
  broadcast: {
    title: 'Broadcast a signed example',
    detail: `Relay a signed sample to peers. A real broadcast can be irreversible.\n${payment}`,
    connected: true,
    outbound: 'Signed transaction including inputs, outputs and amounts. The node can see your IP.',
    destination: 'Example Bitcoin node and public Bitcoin network',
    confirm: 'Simulate broadcast',
    result: 'Broadcast simulated. Nothing relayed.',
  },
  hardware: {
    ...local,
    title: 'Connect a hardware wallet',
    detail: 'Read setup guidance without pairing.',
    confirm: 'Show guidance',
    result:
      'Check the exact model, firmware and supported transport before pairing. Follow the device’s public account export flow. Never enter recovery words in chat.',
  },
  report: {
    ...local,
    title: 'Accountant report',
    detail: 'Read example records and cached quotes. No export.',
    confirm: 'Preview report',
    result: report,
    next: ['rates'],
  },
  rates: {
    title: 'Check historical rates',
    detail: 'Look up the missing BTC/USD quote.',
    connected: true,
    outbound: 'BTC/USD and May 31, 2026 at 23:59 UTC. Provider can see your IP.',
    destination: 'Example historical price provider',
    confirm: 'Simulate lookup',
    result: 'Quote unavailable. The gap remains flagged.',
  },
  refresh: {
    title: 'Refresh wallets',
    detail: 'Query the node for history changes.',
    connected: true,
    outbound: 'Wallet script hashes and IP address. The node may link your addresses.',
    destination: 'Example Electrum server',
    confirm: 'Simulate refresh',
    result: 'Simulation complete. Snapshot unchanged.',
  },
  bug: issue('bug'),
  feature: issue('feature'),
  missing: issue('missing'),
  vulnerability: {
    ...local,
    title: 'Private security reporting',
    detail: 'Do not disclose vulnerabilities in public issues.',
    confirm: 'Show private channel',
    result:
      'Report privately with synthetic evidence only. Never include secrets.\nhttps://github.com/KeeperCommunity/bitcoin-keeper/security/advisories/new',
  },
};

export function card(action: Action): Card {
  return cards[action];
}
