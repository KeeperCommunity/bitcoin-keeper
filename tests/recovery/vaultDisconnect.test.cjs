const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const { test } = require('node:test');
const vm = require('node:vm');

const source = readFileSync(__dirname + '/../../src/store/sagas/send_and_receive.ts', 'utf8');
const worker = source.slice(source.indexOf('function* sendPhaseThreeWorker'),
  source.indexOf('export const sendPhaseThreeWatcher'));
const transfer = Symbol('transfer');
const run = vm.runInNewContext(stripTypeScriptTypes(worker) + '\nsendPhaseThreeWorker', {
  ELECTRUM_CLIENT: { isClientConnected: true },
  ELECTRUM_NOT_CONNECTED_ERR: 'offline',
  ELECTRUM_NOT_CONNECTED_ERR_TOR: 'tor-offline',
  WalletOperations: { transferST3: transfer },
  select: () => [], idx: () => ({}), _: { cloneDeep: structuredClone },
  call: (fn, ...args) => ({ fn, beforeSubmit: args.at(-1) }),
  put: action => action,
  setElectrumNotConnectedErr: error => ['toast', error],
  sendPhaseThreeExecuted: ({ successful, err }) => ['result', successful, err],
});

for (const error of ['offline', 'tor-offline']) {
  for (const mode of ['legacy', 'connecting', 'submitting']) {
    test(`vault disconnect: ${mode} / ${error}`, () => {
      const events = [];
      const guard = mode === 'legacy' ? {} : {
        isCurrent: () => true, canSubmit: () => true,
        onSubmitting: () => events.push('submitting'),
        onSettled: txid => events.push(['settled', txid]),
      };
      const saga = run({ payload: {}, ...guard });
      let step = saga.next();
      while (Array.isArray(step.value)) step = saga.next(step.value);
      assert.equal(step.value.fn, transfer);
      if (mode === 'submitting') step.value.beforeSubmit();
      for (step = saga.throw(new Error(error)); !step.done; step = saga.next()) {
        events.push(step.value);
      }
      const failure = ['result', false, error];
      assert.deepEqual(events, mode === 'legacy'
        ? [['toast', error], failure]
        : [...(mode === 'submitting' ? ['submitting'] : []), failure, ['settled', undefined]]);
    });
  }
}
