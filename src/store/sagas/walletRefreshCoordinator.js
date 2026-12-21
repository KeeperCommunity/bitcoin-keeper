// The wallet watcher forks each request. Keep overlapping refreshes in order so
// an older snapshot cannot persist after a newer one for the same wallet.
// Only the latest dedicated send check can authorize an action. Even a queued
// refresh invalidates the previous check, including when the new refresh fails.
const sendChecks = new Map();
const walletKey = (appId, network, wallet) =>
  JSON.stringify([appId, network, wallet.entityKind, wallet.id]);

export const hasSendCheck = (appId, wallet, attempt, session) => {
  const check = sendChecks.get(walletKey(appId, wallet.networkType, wallet));
  return !!check && check.attempt === attempt && check.session === session && check.completed > 0 &&
    Date.now() >= check.completed && Date.now() - check.completed < 60000;
};

const activeBatches = new Map();
const walletTails = new Map();

export const acquireWalletRefresh = (appId, networkType, wallets, options = {}, accountSession = null) => {
  const walletKeys = [...new Set(wallets.map((wallet) =>
    walletKey(appId, networkType, wallet)
  ))].sort();
  // A -> B -> A starts a new account session. Do not join its refresh to an
  // older A batch, but keep the wallet tail so writes remain in order.
  const batchKey = JSON.stringify([
    walletKeys,
    !!options.hardRefresh,
    !!options.addNotifications,
    !!options.dustScan,
    accountSession,
    options.sendAttempt,
  ]);
  const existing = activeBatches.get(batchKey);
  if (existing) return { owner: false, done: existing.done };

  for (const key of walletKeys) sendChecks.delete(key);
  const check = { attempt: options.sendAttempt, session: accountSession, completed: 0 };
  if (options.sendAttempt && walletKeys.length === 1) sendChecks.set(walletKeys[0], check);

  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  const predecessors = walletKeys.map((key) => walletTails.get(key)).filter(Boolean);
  const ready = Promise.all(predecessors);
  let completed = false;
  const lease = {
    owner: true,
    ready,
    done,
    complete: (succeeded) => {
      if (completed) return;
      completed = true;
      if (activeBatches.get(batchKey) === lease) activeBatches.delete(batchKey);
      for (const key of walletKeys) {
        if (walletTails.get(key) === done) walletTails.delete(key);
      }
      if (succeeded && options.sendAttempt) check.completed = Date.now();
      resolveDone(succeeded);
    },
  };
  activeBatches.set(batchKey, lease);
  for (const key of walletKeys) walletTails.set(key, done);
  return lease;
};
