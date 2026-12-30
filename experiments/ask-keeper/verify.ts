const base = '6ca92373fbc8f8354c5550551ade224ce3ff9498';
const lab = '7c7b0b90842c6d6d113fdc5740f7b22615721733'; // Public lab snapshot immediately before this pin.
const repo = 'https://github.com/KeeperCommunity/bitcoin-keeper/tree/';

export const checks = [
  'Can Keeper access my private keys?',
  'What information leaves my phone?',
  'Can Keeper move funds without my approval?',
  'Does Ask Keeper actually run locally?',
].map((question, index) => {
  const url = repo + (index === 3 ? lab : base);
  const focus =
    index === 3
      ? 'Compare experiments/ask-keeper (including generated host and native dependencies) with src/screens/HelpAi in the existing app source.'
      : 'Trace wallet storage, signing, approvals, networking, telemetry and dependencies.';
  return {
    question,
    url,
    prompt: [
      question,
      'Inspect only the public source at ' + url + '.',
      focus,
      'Cite exact files and line links. Flag missing evidence. If you cannot read this revision, say so.',
      'Separate source observations from claims about the installed binary, runtime traffic or deployed backend.',
    ].join(' '),
  };
});
