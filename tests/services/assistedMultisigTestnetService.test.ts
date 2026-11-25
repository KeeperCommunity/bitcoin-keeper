import BIP32Factory from 'bip32';
import * as bitcoin from 'bitcoinjs-lib';
import { Buffer } from 'buffer';
import { createAssistedTestnetEnrollment } from 'src/services/assistedMultisig/testnetEnrollment';
import {
  createAssistedTestnetService,
  type AssistedTestnetRequestAuthority,
} from 'src/services/assistedMultisig/testnetService';
import {
  R6_TESTNET_TRIAL_CAPABILITY,
  TESTNET4_GENESIS_HASH,
  type TrialContext,
} from 'src/services/assistedMultisig/trialEligibility';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import ecc from 'src/services/wallets/operations/taproot-utils/noble_ecc';
import { type RecoverablePolicyDraftInput } from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';

const network = bitcoin.networks.testnet;
const bip32 = BIP32Factory(ecc);
const origin = 'https://assisted-testnet.example';
const path = "m/48'/1'/0'/2'";
const toFingerprint = (fingerprint: Uint8Array) =>
  Buffer.from(fingerprint).toString('hex').toUpperCase();
const keys = [1, 2, 3].map((byte) => {
  const root = bip32.fromSeed(Buffer.alloc(32, byte), network);
  const account = root.derivePath(path);
  return {
    account,
    id: toFingerprint(account.fingerprint),
    origin: {
      xpub: account.neutered().toBase58(),
      masterFingerprint: toFingerprint(root.fingerprint),
      derivationPath: path,
    },
  };
});

function testPolicy(): RecoverablePolicyDraftInput {
  return {
    version: 1,
    network: NetworkType.TESTNET,
    mobile: {
      ...keys[0].origin,
      role: 'mobile',
      signerType: SignerType.MOBILE_KEY,
      origin: { kind: 'device-generated', version: 1, sourceId: 'fixture-mobile' },
    },
    hardware: {
      ...keys[1].origin,
      role: 'hardware',
      signerType: SignerType.COLDCARD,
      origin: {
        kind: 'hardware-device',
        device: SignerType.COLDCARD,
        transport: 'file',
        sourceId: 'fixture-device',
      },
    },
    server: {
      ...keys[2].origin,
      role: 'server',
      signerType: SignerType.POLICY_SERVER,
      origin: { kind: 'keeper-server-key', sourceId: keys[2].id },
    },
  };
}

// These keys and prevouts are generated in the fixture and never sent to Bitcoin testnet.
function spendFixture(policy: RecoverablePolicyDraftInput) {
  const { witnessScript, scriptPubKey } = deriveRecoverableTestnetScriptVector(policy, false, 0);
  const change = {
    address: deriveRecoverableTestnetScriptVector(policy, true, 1).referenceAddress,
    index: 1,
  };
  const children = keys.map(({ account }) => account.derive(0).derive(0));
  const previous = new bitcoin.Transaction();
  previous.addInput(Buffer.alloc(32, 0x55), 0);
  previous.addOutput(scriptPubKey, 100_000);
  const approved = new bitcoin.Psbt({ network });
  approved.addInput({
    hash: previous.getId(),
    index: 0,
    nonWitnessUtxo: previous.toBuffer(),
    witnessUtxo: { script: scriptPubKey, value: 100_000 },
    witnessScript,
    bip32Derivation: children.map(({ publicKey }, index) => ({
      pubkey: Buffer.from(publicKey),
      masterFingerprint: Buffer.from(keys[index].origin.masterFingerprint, 'hex'),
      path: `${path}/0/0`,
    })),
  });
  const destination = bitcoin.payments.p2wpkh({
    pubkey: Buffer.from(children[1].publicKey),
    network,
  }).address;
  approved.addOutput({ address: destination, value: 70_000 });
  approved.addOutput({ address: change.address, value: 29_000 });
  const unsigned = approved.clone();
  approved.signInput(0, children[0]);
  const changed = unsigned
    .clone()
    .setLocktime(1)
    .signInput(0, children[0])
    .signInput(0, children[2]);
  return {
    approvedPsbt: approved.toBase64(),
    signedPSBT: approved.clone().signInput(0, children[2]).toBase64(),
    wrongSignerPSBT: approved.clone().signInput(0, children[1]).toBase64(),
    hardwareApprovedPsbt: unsigned.clone().signInput(0, children[1]).toBase64(),
    changedPSBT: changed.toBase64(),
    prevouts: [
      {
        transactionId: previous.getId(),
        outputIndex: 0,
        satoshis: 100_000,
        scriptPubKey,
        isChange: false,
        addressIndex: 0,
      },
    ],
    change,
    verificationToken: '034567',
  };
}

const restrictions = { none: false, maxTransactionAmount: 100_000, timeWindow: 60_000 };

function fixture() {
  let context: TrialContext = {
    freshWalletCreation: true,
    entry: 'add-new-wallet-chooser',
    capability: R6_TESTNET_TRIAL_CAPABILITY,
    securityReviewApproved: true,
    runtime: 'normal-testnet-trial',
    nativeAppId: 'io.example.keeper.test',
    approvedTrialAppId: 'io.example.keeper.test',
    serviceEnvironment: 'test',
    serviceOrigin: origin,
    approvedTestServiceOrigin: origin,
    activeNetwork: NetworkType.TESTNET,
    chain: { genesisHash: TESTNET4_GENESIS_HASH, verified: true },
    account: { id: 'fixture-account', network: NetworkType.TESTNET, disposable: true },
    session: { id: 'fixture-session', accountId: 'fixture-account', network: NetworkType.TESTNET },
  };
  const policy = testPolicy();
  const { descriptor } = deriveRecoverableTestnetScriptVector(policy, false, 0);
  const spend = spendFixture(policy);
  const setupData = {
    id: keys[2].id,
    isBIP85: true,
    bhXpub: keys[2].origin.xpub,
    masterFingerprint: keys[2].origin.masterFingerprint,
    derivationPath: path,
    verification: { method: 'TWO_FA', verifier: 'JBSWY3DPEHPK3PXP' },
  };
  const replies: Record<string, unknown> = {
    '/v3/setupSigner': { setupSuccessful: true, setupData },
    '/v3/validateSingerSetup': { valid: true },
    '/v3/fetchSignerSetup': {
      valid: true,
      id: setupData.id,
      isBIP85: setupData.isBIP85,
      xpub: setupData.bhXpub,
      masterFingerprint: setupData.masterFingerprint,
      derivationPath: setupData.derivationPath,
      linkedViaSecondary: false,
      policy: { verification: { method: 'TWO_FA', verifier: null } },
    },
    '/v3/enrollAssistedWallet': { enrolled: true, descriptor },
    '/v3/signTransaction': { signedPSBT: spend.signedPSBT },
  };
  const post = jest.fn(async ({ url }: Parameters<AssistedTestnetRequestAuthority['post']>[0]) => ({
    url,
    body: replies[new URL(url).pathname],
  }));
  const createClient = () => createAssistedTestnetService({ getTrialContext: () => context, post });
  const client = createClient();
  return {
    client,
    createClient,
    post,
    replies,
    setupData,
    policy,
    descriptor,
    spend,
    getContext: () => context,
    setContext: (next: TrialContext) => {
      context = next;
    },
    enroll: async () => {
      const issued = await client.issueServerKey(restrictions);
      const confirmed = await issued.confirm('012345');
      return confirmed.enroll({
        policy,
        reviewedDescriptor: descriptor,
        verificationToken: '023456',
      });
    },
  };
}

describe('Assisted testnet service contract candidate', () => {
  it('requires an explicit scoped request authority', () => {
    expect(() => createAssistedTestnetService(undefined as never)).toThrow(
      'request authority is unavailable'
    );
  });

  it('binds issued public metadata, preserves leading zeroes and verifies a real Server Key signature', async () => {
    const test = fixture();
    const issued = await test.client.issueServerKey(restrictions);
    expect(issued.signer).toEqual(test.policy.server);
    expect(issued.authenticator).toEqual(test.setupData.verification);
    const confirmed = await issued.confirm('012345');
    const enrolled = await confirmed.enroll({
      policy: test.policy,
      reviewedDescriptor: test.descriptor,
      verificationToken: '023456',
    });
    await expect(enrolled.coSign(test.spend)).resolves.toBe(test.spend.signedPSBT);

    expect(
      test.post.mock.calls.map(([request]) => [request.url, request.redirect, request.body])
    ).toEqual([
      [
        `${origin}/v3/setupSigner`,
        'error',
        {
          assistedTestnet: true,
          policy: { verification: { method: 'TWO_FA' }, restrictions, signingDelay: null },
        },
      ],
      [
        `${origin}/v3/validateSingerSetup`,
        'error',
        { id: keys[2].id, verificationToken: '012345' },
      ],
      [
        `${origin}/v3/enrollAssistedWallet`,
        'error',
        {
          id: keys[2].id,
          verificationToken: '023456',
          descriptor: test.descriptor,
        },
      ],
      [
        `${origin}/v3/signTransaction`,
        'error',
        {
          id: keys[2].id,
          verificationToken: '034567',
          descriptor: test.descriptor,
          serializedPSBT: test.spend.approvedPsbt,
          change: test.spend.change,
        },
      ],
    ]);
    expect(
      test.post.mock.calls.every(([request]) => request.context.account.id === 'fixture-account')
    ).toBe(true);
  });

  it.each([
    { isBIP85: false },
    { id: 'AAAAAAAA' },
    { derivationPath: "m/48'/0'/0'/2'" },
    { masterFingerprint: 'fake' },
    { bhXpub: keys[2].account.toBase58() },
    { bhXpub: keys[2].account.derive(1).neutered().toBase58() },
  ])('rejects unsupported setup metadata %#', async (override) => {
    const test = fixture();
    test.replies['/v3/setupSigner'] = {
      setupSuccessful: true,
      setupData: { ...test.setupData, ...override },
    };
    await expect(test.client.issueServerKey(restrictions)).rejects.toThrow(
      'Invalid Assisted testnet Server Key metadata'
    );
  });

  it('rejects an unverified setup and non-string or malformed authenticator codes', async () => {
    const test = fixture();
    const issued = await test.client.issueServerKey(restrictions);
    await expect(issued.confirm(123456 as never)).rejects.toThrow('six-digit code');
    await expect(issued.confirm('01234A')).rejects.toThrow('six-digit code');
    expect(test.post).toHaveBeenCalledTimes(1);
    test.replies['/v3/validateSingerSetup'] = { valid: false };
    await expect(issued.confirm('012345')).rejects.toThrow('authenticator was not confirmed');
  });

  it('requires an eligible context and refuses to carry issued setup into another eligible scope', async () => {
    const test = fixture();
    const context = test.getContext();
    test.setContext({ ...context, activeNetwork: NetworkType.MAINNET });
    await expect(test.client.issueServerKey(restrictions)).rejects.toThrow(
      'testnet is unavailable'
    );
    expect(test.post).not.toHaveBeenCalled();
    test.setContext(context);
    const issued = await test.client.issueServerKey(restrictions);
    const replacement = 'https://replacement-testnet.example';
    test.setContext({
      ...context,
      serviceOrigin: replacement,
      approvedTestServiceOrigin: replacement,
    });
    await expect(issued.confirm('012345')).rejects.toThrow('context changed');
    expect(test.post).toHaveBeenCalledTimes(1);
  });

  it('rejects an unexpected response URL even on the same origin', async () => {
    const test = fixture();
    test.post.mockResolvedValueOnce({
      url: `${origin}/v3/other`,
      body: test.replies['/v3/setupSigner'],
    });
    await expect(test.client.issueServerKey(restrictions)).rejects.toThrow(
      'response endpoint changed'
    );
  });

  it('checks the issued key, reviewed members and exact server policy echo', async () => {
    const test = fixture();
    const confirmed = await (await test.client.issueServerKey(restrictions)).confirm('012345');
    const input = {
      policy: test.policy,
      reviewedDescriptor: test.descriptor,
      verificationToken: '023456',
    };
    const otherServer = testPolicy();
    otherServer.server.origin.sourceId = 'another-server';
    await expect(confirmed.enroll({ ...input, policy: otherServer })).rejects.toThrow(
      'issued Server Key'
    );
    const otherHardware = testPolicy();
    otherHardware.hardware.masterFingerprint = 'ABCD1234';
    await expect(confirmed.enroll({ ...input, policy: otherHardware })).rejects.toThrow(
      'Reviewed Assisted testnet policy changed'
    );
    expect(test.post).toHaveBeenCalledTimes(2);
    test.replies['/v3/enrollAssistedWallet'] = { enrolled: true, descriptor: 'different policy' };
    await expect(confirmed.enroll(input)).rejects.toThrow('did not confirm the reviewed policy');
  });

  it('reopens an issued key in a fresh session and retains the exact reviewed policy', async () => {
    const test = fixture();
    const issued = await test.client.issueServerKey(restrictions);
    const context = test.getContext();
    test.setContext({ ...context, session: { ...context.session, id: 'new-session' } });
    const client = test.createClient();
    const input = {
      scope: issued.scope,
      policy: test.policy,
      reviewedDescriptor: test.descriptor,
      verificationToken: '012345',
    };
    const opening = client.reopenServerKey(input);
    test.policy.hardware.masterFingerprint = 'AABBCCDD';
    test.policy.server.origin.sourceId = 'other-server';
    input.reviewedDescriptor = 'different-descriptor';
    const reopened = await opening;

    expect(reopened.scope).toEqual(issued.scope);
    expect(reopened.signer).toEqual(issued.signer);
    expect(reopened.descriptor).toBe(test.descriptor);
    expect(Object.keys(reopened).sort()).toEqual(['descriptor', 'enroll', 'scope', 'signer']);
    expect(Object.isFrozen(reopened.scope)).toBe(true);
    expect(test.post).toHaveBeenCalledTimes(2);
    expect(test.post).toHaveBeenLastCalledWith({
      context: test.getContext(),
      url: `${origin}/v3/fetchSignerSetup`,
      redirect: 'error',
      body: { id: issued.signer.origin.sourceId, verificationToken: '012345' },
    });
    await expect(reopened.enroll('023456')).resolves.toHaveProperty('descriptor', test.descriptor);
    expect(test.post).toHaveBeenCalledTimes(3);
    expect(test.post).toHaveBeenLastCalledWith({
      context: test.getContext(),
      url: `${origin}/v3/enrollAssistedWallet`,
      redirect: 'error',
      body: {
        id: issued.signer.origin.sourceId,
        verificationToken: '023456',
        descriptor: test.descriptor,
      },
    });
  });

  it('rejects a changed issuance scope, review or malformed code before transport', async () => {
    const test = fixture();
    const { scope } = await test.client.issueServerKey(restrictions);
    const input = {
      scope,
      policy: test.policy,
      reviewedDescriptor: test.descriptor,
      verificationToken: '012345',
    };
    const client = test.createClient();
    const changedScopes = [
      { accountId: 'another-account' },
      { nativeAppId: 'io.example.different-app' },
      { genesisHash: '0'.repeat(64) },
      { serviceOrigin: 'https://another-testnet.example' },
    ];
    for (const changed of changedScopes) {
      await expect(
        client.reopenServerKey({ ...input, scope: { ...scope, ...changed } })
      ).rejects.toThrow('different setup scope');
    }
    await expect(client.reopenServerKey({ ...input, verificationToken: '01234A' })).rejects.toThrow(
      'six-digit code'
    );
    await expect(
      client.reopenServerKey({ ...input, reviewedDescriptor: 'changed' })
    ).rejects.toThrow('Reviewed Assisted testnet policy changed');
    test.policy.server.origin.sourceId = 'AABBCCDD';
    await expect(client.reopenServerKey(input)).rejects.toThrow(
      'Invalid Assisted testnet Server Key'
    );
    expect(test.post).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ valid: false }, 'requires the original primary authenticator'],
    [{ linkedViaSecondary: true }, 'requires the original primary authenticator'],
    [{ linkedViaSecondary: undefined }, 'requires the original primary authenticator'],
    [
      { policy: { verification: { method: 'TWO_FA', verifier: 'unredacted' } } },
      'authenticator metadata',
    ],
    [{ masterFingerprint: 'AABBCCDD' }, 'differs from the reviewed key'],
    [{ id: keys[0].id, xpub: keys[0].origin.xpub }, 'differs from the reviewed key'],
  ])('rejects mismatched or unconfirmed public lookup responses %#', async (override, message) => {
    const test = fixture();
    const { scope } = await test.client.issueServerKey(restrictions);
    const route = '/v3/fetchSignerSetup';
    test.replies[route] = { ...(test.replies[route] as object), ...override };
    await expect(
      test.createClient().reopenServerKey({
        scope,
        policy: test.policy,
        reviewedDescriptor: test.descriptor,
        verificationToken: '012345',
      })
    ).rejects.toThrow(message);
    expect(test.post).toHaveBeenCalledTimes(2);
    expect(test.post).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: `${origin}${route}` })
    );
  });

  it('discards a stale lookup and refuses enrollment on a handle from a stale session', async () => {
    const test = fixture();
    const { scope } = await test.client.issueServerKey(restrictions);
    const client = test.createClient();
    const input = {
      scope,
      policy: test.policy,
      reviewedDescriptor: test.descriptor,
      verificationToken: '012345',
    };
    const reopened = await client.reopenServerKey(input);
    const changeSession = (id: string) => {
      const current = test.getContext();
      test.setContext({ ...current, session: { ...current.session, id } });
    };
    changeSession('second-session');
    await expect(reopened.enroll('023456')).rejects.toThrow('context changed');
    expect(test.post).toHaveBeenCalledTimes(2);

    test.post.mockImplementationOnce(async ({ url }) => {
      changeSession('third-session');
      return { url, body: test.replies['/v3/fetchSignerSetup'] };
    });
    await expect(client.reopenServerKey(input)).rejects.toThrow('context changed');
    expect(test.post).toHaveBeenCalledTimes(3);
  });

  it('keeps validated policy and prevout snapshots across transport awaits', async () => {
    const test = fixture();
    const enrolled = await test.enroll();
    test.policy.mobile.xpub = 'changed-after-enrollment';
    test.post.mockImplementationOnce(async ({ url }) => {
      test.spend.prevouts[0].scriptPubKey.fill(0);
      test.spend.prevouts[0].satoshis = 1;
      return { url, body: test.replies['/v3/signTransaction'] };
    });
    await expect(enrolled.coSign(test.spend)).resolves.toBe(test.spend.signedPSBT);
  });

  it('rejects stale co-sign results after an account session changes in flight', async () => {
    const test = fixture();
    const enrolled = await test.enroll();
    test.post.mockImplementationOnce(async ({ url }) => {
      const context = test.getContext();
      test.setContext({ ...context, session: { ...context.session, id: 'different-session' } });
      return { url, body: test.replies['/v3/signTransaction'] };
    });
    await expect(enrolled.coSign(test.spend)).rejects.toThrow('context changed');
  });

  it('rejects a different signer, changed transaction, and a delayed reply', async () => {
    const test = fixture();
    const enrolled = await test.enroll();
    test.replies['/v3/signTransaction'] = { signedPSBT: test.spend.wrongSignerPSBT };
    await expect(enrolled.coSign(test.spend)).rejects.toThrow('used another signer');
    test.replies['/v3/signTransaction'] = { signedPSBT: test.spend.changedPSBT };
    await expect(enrolled.coSign(test.spend)).rejects.toThrow('changed the approved transaction');
    test.replies['/v3/signTransaction'] = { delayed: true, signedPSBT: test.spend.signedPSBT };
    await expect(enrolled.coSign(test.spend)).rejects.toThrow('requires an immediate signed PSBT');
  });

  it('rejects unapproved change and incomplete prevout data before asking the service to sign', async () => {
    const test = fixture();
    const enrolled = await test.enroll();
    const otherChange = deriveRecoverableTestnetScriptVector(test.policy, true, 2).referenceAddress;
    await expect(
      enrolled.coSign({ ...test.spend, change: { address: otherChange, index: 2 } })
    ).rejects.toThrow('change does not match');
    await expect(
      enrolled.coSign({ ...test.spend, change: { ...test.spend.change, index: 2 } })
    ).rejects.toThrow('change does not match');
    const incomplete = bitcoin.Psbt.fromBase64(test.spend.approvedPsbt, { network });
    delete incomplete.data.inputs[0].bip32Derivation;
    await expect(
      enrolled.coSign({ ...test.spend, approvedPsbt: incomplete.toBase64() })
    ).rejects.toThrow('requires complete prevout and signer data');
    expect(test.post).toHaveBeenCalledTimes(3);
  });

  it('rejects a different prevout amount or a Hardware-only approval before transport', async () => {
    const test = fixture();
    const enrolled = await test.enroll();
    const { hardwareApprovedPsbt, prevouts } = test.spend;
    await expect(
      enrolled.coSign({ ...test.spend, approvedPsbt: hardwareApprovedPsbt })
    ).rejects.toThrow('approved Mobile signature');
    await expect(
      enrolled.coSign({ ...test.spend, prevouts: [{ ...prevouts[0], satoshis: 99_000 }] })
    ).rejects.toThrow('does not match the verified prevout');
    expect(test.post).toHaveBeenCalledTimes(3);
  });
});

describe('Assisted testnet public enrollment checkpoint', () => {
  const verificationToken = '012345';

  it('returns a public draft only after exact network enrollment and local readback', async () => {
    const test = fixture();
    let value: string | null = null;
    const storage = {
      read: jest.fn(async () => value),
      write: jest.fn(async (_scope: unknown, draft: string) => {
        expect(test.post.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
          '/v3/setupSigner',
          '/v3/validateSingerSetup',
          '/v3/enrollAssistedWallet',
        ]);
        value = draft;
      }),
    };
    const workflow = createAssistedTestnetEnrollment({
      authority: { getTrialContext: test.getContext, post: test.post },
      storage,
    });
    const issued = await workflow.issue(restrictions);
    const result = await issued.verifyAndSave({
      policy: test.policy,
      reviewedDescriptor: test.descriptor,
      verificationToken,
    });
    expect(result).toEqual({
      enrollmentVerified: true,
      publicDraft: expect.objectContaining({ descriptor: test.descriptor, policy: test.policy }),
    });
    expect(storage.read).toHaveBeenCalledTimes(3);
    expect(storage.write).toHaveBeenCalledTimes(1);
    expect(value).not.toContain(verificationToken);
    expect(value).not.toContain(test.setupData.verification.verifier);
    expect(result).not.toHaveProperty('coSign');
    expect(result).not.toHaveProperty('walletReady');
  });

  it('stops a conflicting local draft before the authenticator and remote enrollment', async () => {
    const test = fixture();
    const storage = {
      read: jest.fn(async () => 'a different local draft'),
      write: jest.fn(),
    };
    const workflow = createAssistedTestnetEnrollment({
      authority: { getTrialContext: test.getContext, post: test.post },
      storage,
    });
    const issued = await workflow.issue(restrictions);
    await expect(
      issued.verifyAndSave({
        policy: test.policy,
        reviewedDescriptor: test.descriptor,
        verificationToken,
      })
    ).rejects.toThrow('Stored Assisted testnet draft does not match');
    expect(test.post).toHaveBeenCalledTimes(1);
    expect(storage.write).not.toHaveBeenCalled();
  });

  it('leaves enrollment unverified if the approved account session changes during local read', async () => {
    const test = fixture();
    const storage = {
      read: jest.fn(async () => {
        const current = test.getContext();
        test.setContext({ ...current, session: { ...current.session, id: 'replacement-session' } });
        return null;
      }),
      write: jest.fn(),
    };
    const workflow = createAssistedTestnetEnrollment({
      authority: { getTrialContext: test.getContext, post: test.post },
      storage,
    });
    const issued = await workflow.issue(restrictions);
    await expect(
      issued.verifyAndSave({
        policy: test.policy,
        reviewedDescriptor: test.descriptor,
        verificationToken,
      })
    ).rejects.toThrow('draft context changed');
    expect(test.post).toHaveBeenCalledTimes(1);
    expect(storage.write).not.toHaveBeenCalled();
  });
});
