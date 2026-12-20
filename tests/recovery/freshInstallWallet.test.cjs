const { test } = require('node:test');
const assert = require('node:assert/strict');
const { enums } = require('./sagaHarness.cjs');
const { freshInstallFixture } = require('./freshInstallHarness.cjs');

for (const network of [enums.NetworkType.MAINNET, enums.NetworkType.TESTNET]) {
  test(`fresh ${network} setup persists one default wallet and Recovery Key before readiness`, async () => {
    const f = freshInstallFixture({ network });
    await f.setup();
    assert.equal(f.collections.Wallet.length, 1);
    assert.equal(f.collections.Signer.length, 1);
    assert.equal(f.collections.Signer[0].networkType, network);
    assert.equal(f.state.storage.appCreated, true);
    assert.equal(f.state.account.defaultWalletCreatedByAppId[f.state.storage.appId][network], true);
    assert.equal(f.actions.some((action) => action.type === 'setAppCreationError'), false);
    assert.equal(f.calls.length, 0, 'fresh setup must keep automatic backup off');
  });
}

test('isolated signup persists its normal account, default wallet and key only on confirmation', async () => {
  for (const created of [true, false]) {
    let requests = 0;
    const f = freshInstallFixture({
      trialKind: 'isolated', fixtureCreated: created, onRegistration: () => { requests++; },
      onRelay: () => assert.fail('ordinary Relay must stay disabled'),
    });
    await f.setup();
    assert.equal(requests, 1);
    assert.equal(f.writes.some(({ schema }) => schema === 'KeeperApp'), created);
    assert.equal(Boolean(f.state.storage.appCreated), created);
    assert.equal(f.collections.Wallet.length, Number(created));
    assert.equal(f.collections.Signer.length, Number(created));
    assert.equal(f.actions.some(({ type }) => type === 'setAppCreationError'), !created);
  }
});

test('validated original-account claim reuses local setup persistence without calling either registration transport', async () => {
  let calls = 0;
  const f = freshInstallFixture({
    trialKind: 'isolated',
    onRelay: () => {
      calls++;
    },
    onRegistration: () => {
      calls++;
    },
  });
  const proof = {};
  const mnemonic = 'owner material from the validated disposable claim';
  const prior = f.scope.bip39.mnemonicToSeedSync;
  f.scope.bip39.mnemonicToSeedSync = (provided) => {
    assert.equal(provided, mnemonic);
    return prior(provided);
  };
  f.scope.bip39.generateMnemonic = () =>
    assert.fail('must not generate a replacement Keeper account');
  f.scope.require = (path) => {
    assert.equal(path, 'src/services/assistedMultisig/offlineAccountRecovery');
    return {
      openOfflineTrialAccountProof(token) {
        assert.equal(token, proof);
        return { accountId: f.app.id, mnemonic, check() {} };
      },
    };
  };
  await f.setup(proof);
  assert.equal(calls, 0);
  assert.equal(f.state.storage.appId, f.app.id);
  assert.equal(f.state.storage.appCreated, true);
  assert.equal(f.collections.Wallet.length, 1);
  assert.equal(f.collections.Signer.length, 1);
  assert.equal(
    f.actions.some((action) => JSON.stringify(action).includes(mnemonic)),
    false
  );
  assert.equal(f.calls.length, 0, 'did not attempt automatic backup');
});

test('an invalid or revoked local recovery capability makes no account write or Relay request', async () => {
  for (const bad of ['forged', 'revoked', 'other-account']) {
    let requests = 0;
    const f = freshInstallFixture({
      trialKind: 'isolated',
      onRelay: () => {
        requests++;
      },
      onRegistration: () => {
        requests++;
      },
    });
    f.scope.require = () => ({
      openOfflineTrialAccountProof() {
        if (bad === 'forged') throw Error('Invalid claim');
        return {
          accountId: bad === 'other-account' ? 'unrelated-id' : f.app.id,
          mnemonic: 'test-owner-material',
          check() {
            if (bad === 'revoked') throw Error('Expired claim');
          },
        };
      },
    });
    await f.setup({});
    assert.equal(requests, 0);
    assert.deepEqual(f.writes, []);
    assert.equal(Boolean(f.state.storage.appCreated), false);
  }
});

test('a scope change during isolated signup cannot persist the previous account', async () => {
  const f = freshInstallFixture({ trialKind: 'isolated', onRegistration: (current) => current.switchToB() });
  await f.setup();
  assert.deepEqual(f.writes.slice(f.switchWriteIndex), []);
  assert.deepEqual(f.actions.slice(f.switchActionIndex), []);
});

test('an invalid trial or a mainnet trial cannot send registration or create an account', async () => {
  for (const options of [{ trialKind: 'invalid' }, { trialKind: 'isolated', network: enums.NetworkType.MAINNET }]) {
    let requests = 0;
    const increment = () => { requests++; };
    const f = freshInstallFixture({ ...options, onRelay: increment, onRegistration: increment });
    await f.setup();
    assert.equal(requests, 0);
    assert.deepEqual(f.writes, []);
    assert.equal(f.actions.some(({ type }) => type === 'setAppCreationError'), true);
  }
});

test('fresh Testnet setup -> one Receive Test Sats request persists a visible balance in the same session', async () => {
  const f = freshInstallFixture();
  await f.setup();
  const freshWallet = f.collections.Wallet[0];
  assert.ok(freshWallet, 'setup must produce the wallet before opening its settings');
  await f.run('testcoinsWorker', {
    originAppId: f.state.storage.appId, payload: { wallet: freshWallet },
  });
  assert.deepEqual(f.counts(), { generationCount: 1, faucetRequests: 1 });
  assert.equal(f.collections.Wallet.length, 1);
  assert.equal(freshWallet.specs.balances.confirmed + freshWallet.specs.balances.unconfirmed, 1000);
  assert.ok(f.actions.some((action) => action.type === 'setTestCoinsReceived' && action.payload));
});

for (const failure of ['rejectAppWrite', 'rejectWalletWrite', 'rejectKeyWrite']) {
  test(`failed ${failure} never marks fresh setup ready`, async () => {
    const f = freshInstallFixture({ [failure]: true });
    await f.setup();
    assert.notEqual(f.state.storage.appCreated, true);
    assert.equal(f.state.account.allAccounts.length, 0);
    assert.deepEqual(Object.keys(f.state.account.defaultWalletCreatedByAppId), []);
    assert.ok(f.actions.some((action) => action.type === 'setAppCreationError' && action.payload));
  });
}

for (const staged of [true, false]) {
  test(`resuming a ${staged ? 'staged' : 'legacy'} named setup with a durable KeeperApp finishes checkpoints`, async () => {
    let registrationCalls = 0;
    const f = freshInstallFixture({
      rejectWalletWrite: true,
      rejectKeyWrite: true,
      onRelay: () => { registrationCalls++; },
    });
    const firstAccount = { appId: 'existing-A', accountIdentifier: '', realmId: 'keeper.realm' };
    f.state.account = {
      ...f.state.account,
      allAccounts: [firstAccount],
      tempDetails: { accountIdentifier: 'abc123', realmId: 'keeper.realmabc123',
        ...(staged && { setupId: 'a'.repeat(32) }) },
    };
    f.state.storage.appId = firstAccount.appId;
    await f.setup();
    const pendingAppId = f.state.storage.appId;
    assert.notEqual(pendingAppId, firstAccount.appId);
    assert.equal(f.writes.filter(({ schema }) => schema === 'KeeperApp').length, 1);
    assert.deepEqual(f.state.account.allAccounts, [firstAccount]);
    assert.equal(f.collections.Wallet.length, 0);

    // Authenticated restart routes the same Realm to the worker with no selected account.
    if (!staged) f.state.login = { pendingSetupResume: 'new' };
    f.state.storage.appId = '';
    f.allowWalletWrites();
    await f.setup();
    assert.equal(f.state.storage.appId, pendingAppId);
    assert.equal(f.collections.Wallet.length, 1);
    assert.equal(f.collections.Signer.length, 0);
    assert.deepEqual(f.state.account.allAccounts, [firstAccount]);
    assert.notEqual(f.state.storage.appCreated, true);

    f.state.storage.appId = '';
    f.allowKeyWrites();
    await f.setup();
    assert.equal(f.collections.Wallet.length, 1);
    assert.equal(f.collections.Signer.length, 1);
    assert.equal(f.writes.filter(({ schema }) => schema === 'KeeperApp').length, 1);
    assert.equal(registrationCalls, 1);
    assert.equal(f.state.account.allAccounts[0], firstAccount);
    assert.equal(f.state.account.allAccounts[1].appId, pendingAppId);
    assert.equal(f.state.account.allAccounts[1].realmId, 'keeper.realmabc123');
    assert.equal(f.state.storage.appCreated, true);
  });

}

test('retry after key persistence failure preserves the one already-funded default wallet', async () => {
  const f = freshInstallFixture({ rejectKeyWrite: true });
  await f.setup();
  assert.equal(f.collections.Wallet.length, 1);
  const retained = f.collections.Wallet[0];
  retained.specs.balances.unconfirmed = 321;
  f.allowKeyWrites();
  await f.setup();
  assert.equal(f.state.storage.appCreated, true);
  assert.equal(f.collections.Wallet.length, 1);
  assert.equal(f.collections.Wallet[0], retained);
  assert.equal(retained.specs.balances.unconfirmed, 321);
  assert.equal(f.counts().generationCount, 1);
});

for (const boundary of ['onRelay', 'afterAppWrite', 'onWalletGeneration', 'afterRecoveryKeyRead']) {
  test(`account switch at ${boundary} cannot publish A setup or mutate B`, async () => {
    const f = freshInstallFixture({ [boundary]: (current) => current.switchToB() });
    await f.setup();
    assert.equal(f.state.storage.appId, 'B');
    assert.notEqual(f.state.storage.appCreated, true);
    assert.deepEqual(f.state.account.allAccounts, [{ appId: 'B' }]);
    assert.deepEqual(Object.keys(f.state.account.defaultWalletCreatedByAppId), []);
    assert.equal(f.collections.Signer.length, 0);
    assert.equal(f.collections.Wallet[0].specs.balances.confirmed, 10000);
    assert.deepEqual(f.writes.slice(f.switchWriteIndex), []);
    assert.deepEqual(f.actions.slice(f.switchActionIndex), [], 'no stale setup errors or readiness UI on B');
  });
}

test('switch triggered by account registration cannot mark B default wallet or app ready', async () => {
  const f = freshInstallFixture({ onDispatch: (current, action) => {
    if (action.type === 'account/addAccount') current.switchToB();
  } });
  await f.setup();
  assert.equal(f.state.storage.appId, 'B');
  assert.notEqual(f.state.storage.appCreated, true);
  assert.deepEqual(Object.keys(f.state.account.defaultWalletCreatedByAppId), []);
  assert.deepEqual(f.actions.slice(f.switchActionIndex), []);
});
