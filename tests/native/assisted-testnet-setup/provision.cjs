'use strict';

const { createHash } = require('node:crypto');
const { writeFileSync } = require('node:fs');

function provision({ accountId, serviceOrigin, expiresAt, serviceId }, now = Date.now()) {
  if (!accountId || !/^[A-Za-z0-9._:-]{1,128}$/.test(accountId))
    throw new Error('Invalid disposable account ID');
  if (
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(serviceOrigin) ||
    Number(serviceOrigin.split(':')[2]) > 65535
  )
    throw new Error('Expected a numeric loopback origin');
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now)
    throw new Error('Approval must have a future expiry');
  if (typeof serviceId !== 'string' || !/^[!-~]{8,256}$/.test(serviceId))
    throw new Error('Missing disposable service credential');
  const text =
    JSON.stringify({
      version: 1,
      reviewApproved: true,
      disposable: true,
      bundleId: 'io.hexawallet.keeper.assistedtestnet',
      genesisHash: '00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043',
      accountId,
      serviceOrigin,
      expiresAt,
      serviceIdSha256: createHash('sha256').update(serviceId).digest('hex'),
    }) + '\n';
  return { text, sha256: createHash('sha256').update(text).digest('hex') };
}
module.exports = { provision };
if (require.main === module) {
  const [accountId, serviceOrigin, expires, output] = process.argv.slice(2);
  try {
    if (!output) throw new Error('Expected ACCOUNT_ID ORIGIN EXPIRY_UTC NEW_PRIVATE_FILE');
    const { text, sha256 } = provision({
      accountId,
      serviceOrigin,
      expiresAt: Date.parse(expires),
      serviceId: process.env.R6_DISPOSABLE_HEXA_ID,
    });
    writeFileSync(output, text, { flag: 'wx', mode: 0o600 });
    process.stdout.write(sha256 + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
