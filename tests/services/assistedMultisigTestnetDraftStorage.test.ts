import {
  createAssistedTestnetDraftStorage,
  type AssistedTestnetDraftScope,
} from 'src/services/assistedMultisig/testnetDraftStorage';
import {
  R6_TESTNET_TRIAL_CAPABILITY,
  TESTNET4_GENESIS_HASH,
  type TrialContext,
} from 'src/services/assistedMultisig/trialEligibility';
import { NetworkType, SignerType } from 'src/services/wallets/enums';
import { type RecoverablePolicyDraftInput } from 'src/services/wallets/recoverable/policyDraft';
import { deriveRecoverableTestnetScriptVector } from 'src/services/wallets/recoverable/testnetScriptVector';

const origin = 'https://assisted-testnet.example';
const derivationPath = "m/48'/1'/0'/2'";
// The public-only descriptor oracle in recoverable/testnetScriptVector.test.ts.
const publicKeys = [
  {
    masterFingerprint: '4192760B',
    derivationPath,
    xpub: 'tpubDFCfoi7h1QdAuVVCCBQ8hMdeqcxztV53EB9Qd6cRZ5Tdh94jCPknyhU1mcpCWPzLz2mAVHFdnK1uLKserS1h2sVSJrZvQyghGugQrUpnSrW',
  },
  {
    masterFingerprint: 'AE6E3031',
    derivationPath,
    xpub: 'tpubDEbEY1b4Rkaieyi2xUstuVy9ur1be16edv8DrpXqGke2ABqjxoUvxJDLqcdUQmEHyBvgutLwBJ9ciiUijg7cC1A1jKEcxN43xk2W9pMGaCJ',
  },
  {
    masterFingerprint: 'C7D9EAF5',
    derivationPath,
    xpub: 'tpubDEFf521xjx9TGwajRXBca5bBRNmr9iqa4xLAAytgZ6weCNKKgErF8qgXFGifgYJGF9zLHvPHK6hZHWxeJd4kMkmqcbBMQmCSfnJmUgeNqJ8',
  },
];

function testDraft() {
  const policy: RecoverablePolicyDraftInput = {
    version: 1,
    network: NetworkType.TESTNET,
    mobile: {
      ...publicKeys[0],
      role: 'mobile',
      signerType: SignerType.MOBILE_KEY,
      origin: { kind: 'device-generated', version: 1, sourceId: 'fixture-mobile' },
    },
    hardware: {
      ...publicKeys[1],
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
      ...publicKeys[2],
      role: 'server',
      signerType: SignerType.POLICY_SERVER,
      origin: { kind: 'keeper-server-key', sourceId: 'fixture-server' },
    },
  };
  return {
    policy,
    reviewedDescriptor: deriveRecoverableTestnetScriptVector(policy, false, 0).descriptor,
  };
}

function createFixture() {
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
    session: {
      id: 'initial-fixture-session',
      accountId: 'fixture-account',
      network: NetworkType.TESTNET,
    },
  };
  const slots = new Map<string, string>();
  const storage = {
    read: jest.fn(
      async (scope: AssistedTestnetDraftScope) => slots.get(JSON.stringify(scope)) ?? null
    ),
    write: jest.fn(async (scope: AssistedTestnetDraftScope, value: string) => {
      const key = JSON.stringify(scope);
      const existing = slots.get(key);
      if (existing !== undefined && existing !== value)
        throw new Error('Atomic fixture write conflict');
      slots.set(key, value);
    }),
  };
  return {
    storage,
    slots,
    getContext: () => context,
    setContext: (next: TrialContext) => {
      context = next;
    },
    client: () => createAssistedTestnetDraftStorage({ getTrialContext: () => context, storage }),
  };
}

describe('Assisted testnet checked public draft storage', () => {
  it('returns null for an empty scoped slot without writing', async () => {
    const test = createFixture();
    await expect(test.client().load(testDraft())).resolves.toBeNull();
    expect(test.storage.read).toHaveBeenCalledWith({
      namespace: 'assisted-multisig-testnet-public-draft-v1',
      accountId: 'fixture-account',
      nativeAppId: 'io.example.keeper.test',
      genesisHash: TESTNET4_GENESIS_HASH,
      serviceOrigin: origin,
    });
    expect(test.storage.write).not.toHaveBeenCalled();
  });

  it('stores exactly the public scope and policy and reads them back after a fresh session', async () => {
    const test = createFixture();
    const input = { ...testDraft(), temporary: 'unapproved-field-fixture' };
    const saved = await test.client().save(input);
    expect(saved.descriptor).toBe(input.reviewedDescriptor);
    expect(saved.policy).toEqual(input.policy);
    expect(Object.isFrozen(saved.policy.mobile.origin)).toBe(true);
    expect(test.storage.write).toHaveBeenCalledTimes(1);
    expect(test.storage.read).toHaveBeenCalledTimes(2);
    const encoded = [...test.slots.values()][0];
    expect(JSON.parse(encoded)).toEqual(saved);
    expect(encoded).not.toContain('initial-fixture-session');
    expect(encoded).not.toContain('unapproved-field-fixture');

    const initial = test.getContext();
    test.setContext({ ...initial, session: { ...initial.session, id: 'fresh-approved-session' } });
    await expect(test.client().load(testDraft())).resolves.toEqual(saved);
    await expect(test.client().save(testDraft())).resolves.toEqual(saved);
    expect(test.storage.write).toHaveBeenCalledTimes(1);
  });

  it('uses the captured full policy even when a caller mutates it during a write', async () => {
    const test = createFixture();
    const input = testDraft();
    test.storage.write.mockImplementationOnce(async (scope, value) => {
      input.policy.mobile.xpub = 'changed-mobile';
      input.policy.hardware.origin.sourceId = 'changed-hardware';
      input.reviewedDescriptor = 'changed-descriptor';
      test.slots.set(JSON.stringify(scope), value);
    });
    const saved = await test.client().save(input);
    const expected = testDraft();
    expect(saved.policy).toEqual(expected.policy);
    expect(saved.descriptor).toBe(expected.reviewedDescriptor);
  });

  it('refuses an existing different descriptor or changes only to metadata in the same slot', async () => {
    const test = createFixture();
    const original = await test.client().save(testDraft());
    const different = testDraft();
    different.policy.hardware.masterFingerprint = 'AB21EF23';
    different.reviewedDescriptor = deriveRecoverableTestnetScriptVector(
      different.policy,
      false,
      0
    ).descriptor;
    await expect(test.client().save(different)).rejects.toThrow('draft does not match');
    const sameDescriptor = testDraft();
    sameDescriptor.policy.hardware.origin.sourceId = 'different-public-device';
    await expect(test.client().load(sameDescriptor)).rejects.toThrow('draft does not match');
    await expect(test.client().save(sameDescriptor)).rejects.toThrow('draft does not match');
    expect(test.storage.write).toHaveBeenCalledTimes(1);
    expect([...test.slots.values()][0]).toBe(JSON.stringify(original));
  });

  it.each([
    (current: TrialContext) => ({
      ...current,
      account: { ...current.account, id: 'other-fixture-account' },
      session: { ...current.session, accountId: 'other-fixture-account' },
    }),
    (current: TrialContext) => ({
      ...current,
      nativeAppId: 'io.example.keeper.other',
      approvedTrialAppId: 'io.example.keeper.other',
    }),
    (current: TrialContext) => ({
      ...current,
      serviceOrigin: 'https://other-testnet.example',
      approvedTestServiceOrigin: 'https://other-testnet.example',
    }),
  ])(
    'isolates the account, native identity and origin even if storage returns a foreign slot %#',
    async (otherScope) => {
      const test = createFixture();
      await test.client().save(testDraft());
      const encoded = [...test.slots.values()][0];
      test.setContext(otherScope(test.getContext()));
      await expect(test.client().load(testDraft())).resolves.toBeNull();
      test.storage.read.mockResolvedValueOnce(encoded);
      await expect(test.client().load(testDraft())).rejects.toThrow('draft does not match');
      test.storage.read.mockResolvedValueOnce(encoded);
      await expect(test.client().save(testDraft())).rejects.toThrow('draft does not match');
      expect(test.storage.write).toHaveBeenCalledTimes(1);
    }
  );

  it('rejects changed policy or an ineligible chain before accessing the store', async () => {
    const test = createFixture();
    await expect(
      test.client().save({ ...testDraft(), reviewedDescriptor: 'unreviewed' })
    ).rejects.toThrow('draft changed');
    const initial = test.getContext();
    test.setContext({ ...initial, chain: { ...initial.chain, genesisHash: '0'.repeat(64) } });
    await expect(test.client().load(testDraft())).rejects.toThrow('drafts are unavailable');
    expect(test.storage.read).not.toHaveBeenCalled();
    expect(test.storage.write).not.toHaveBeenCalled();
  });

  it('drops a load result if the trial session changes during the asynchronous read', async () => {
    const test = createFixture();
    await test.client().save(testDraft());
    const old = test.getContext();
    test.storage.read.mockImplementationOnce(async (scope) => {
      await Promise.resolve();
      test.setContext({ ...old, session: { ...old.session, id: 'different-session' } });
      return test.slots.get(JSON.stringify(scope));
    });
    await expect(test.client().load(testDraft())).rejects.toThrow('draft context changed');
  });

  it('does not return a write receipt or read another scope after a session changes during the write', async () => {
    const test = createFixture();
    const old = test.getContext();
    test.storage.write.mockImplementationOnce(async (scope, value) => {
      await Promise.resolve();
      test.setContext({ ...old, session: { ...old.session, id: 'different-session' } });
      test.slots.set(JSON.stringify(scope), value);
    });
    await expect(test.client().save(testDraft())).rejects.toThrow('draft context changed');
    expect(test.storage.read).toHaveBeenCalledTimes(1);
  });

  it.each(['missing', 'modified'])(
    'rejects an acknowledged write followed by %s readback',
    async (scenario) => {
      const test = createFixture();
      test.storage.write.mockImplementationOnce(async (scope, value) => {
        if (scenario === 'modified') test.slots.set(JSON.stringify(scope), `${value} `);
      });
      await expect(test.client().save(testDraft())).rejects.toThrow('draft readback did not match');
      expect(test.storage.read).toHaveBeenCalledTimes(2);
    }
  );

  it('keeps one immutable draft when competing writes race for the empty slot', async () => {
    const test = createFixture();
    const client = test.client();
    const first = testDraft();
    const second = testDraft();
    second.policy.server.origin.sourceId = 'different-public-server';
    const results = await Promise.allSettled([client.save(first), client.save(second)]);
    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    await expect(client.load(first)).resolves.toMatchObject({ policy: first.policy });
    await expect(client.load(second)).rejects.toThrow('draft does not match');
  });
});
