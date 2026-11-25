import { Buffer } from 'buffer';
import * as bitcoin from 'bitcoinjs-lib';
import { TESTNET4_GENESIS_HASH } from './trialEligibility';

export const trialBundleId = 'io.hexawallet.keeper.assistedtestnet';
export type Provision = Readonly<{
  accountId: string;
  serviceOrigin: string;
  expiresAt: number;
  serviceIdSha256: string;
}>;

export function digest(text: string) {
  return Buffer.from(bitcoin.crypto.sha256(Buffer.from(text, 'utf8'))).toString('hex');
}

/** The hash comes from the separately reviewed native fixture build, never the selected file. */
export function readProvision(
  text: string,
  expectedHash: string,
  accountId: string,
  now: number
): Provision {
  if (!/^[0-9a-f]{64}$/.test(expectedHash) || text.length > 8192 || digest(text) !== expectedHash) {
    throw new Error('The reviewed trial provisioning record is unavailable');
  }
  const record = JSON.parse(text);
  if (
    record.version !== 1 ||
    record.reviewApproved !== true ||
    record.disposable !== true ||
    record.bundleId !== trialBundleId ||
    record.genesisHash !== TESTNET4_GENESIS_HASH ||
    !accountId ||
    record.accountId !== accountId ||
    !Number.isSafeInteger(record.expiresAt) ||
    record.expiresAt <= now ||
    typeof record.serviceOrigin !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(record.serviceOrigin) ||
    Number(record.serviceOrigin.split(':')[2]) > 65535 ||
    typeof record.serviceIdSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(record.serviceIdSha256) ||
    Object.keys(record).some(
      (key) =>
        ![
          'version',
          'reviewApproved',
          'disposable',
          'bundleId',
          'genesisHash',
          'accountId',
          'serviceOrigin',
          'expiresAt',
          'serviceIdSha256',
        ].includes(key)
    )
  ) {
    throw new Error('Provisioning must match this disposable account, service and build');
  }
  return Object.freeze({
    accountId,
    serviceOrigin: record.serviceOrigin,
    expiresAt: record.expiresAt,
    serviceIdSha256: record.serviceIdSha256,
  });
}

export function verifyTrialGenesis(header: unknown) {
  if (typeof header !== 'string' || !/^[0-9a-f]{160}$/i.test(header))
    throw new Error('Missing genesis header');
  const hash = Buffer.from(bitcoin.crypto.hash256(Buffer.from(header, 'hex')))
    .reverse()
    .toString('hex');
  if (hash !== TESTNET4_GENESIS_HASH)
    throw new Error('The connected peer is not on Bitcoin Testnet4');
  return hash;
}

export function recoveryCredentialId(
  secretHex: string,
  scope?: { accountId: string; nativeAppId: string; genesisHash: string; serviceOrigin: string }
) {
  if (!scope) return digest('keeper-assisted-test-credential-v1/' + secretHex.toLowerCase());
  return digest(
    JSON.stringify([
      'keeper-assisted-test-credential-v2',
      scope.accountId,
      scope.nativeAppId,
      scope.genesisHash,
      scope.serviceOrigin,
      secretHex.toLowerCase(),
    ])
  );
}
