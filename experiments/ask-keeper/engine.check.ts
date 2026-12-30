import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine, models } from './engine';

function mockDevice() {
  const events: string[] = [];
  const mock = {
    size: async (file: string) => models.find((m) => file.includes(m.name))?.bytes ?? 0,
    digest: async (file: string) => models.find((m) => file.includes(m.name))?.sha256 ?? '',
    open: async (file: string) => {
      events.push(file);
      return {
        gpu: false,
        release: async () => {
          events.push('release');
        },
        clearCache: async (wipe: boolean) => {
          assert.ok(wipe);
          events.push('clear');
        },
        stopCompletion: () => {
          events.push('stop');
        },
        completion: async (
          params: { grammar: string },
          callback: (d: { token: string }) => void
        ) => {
          assert.match(params.grammar, /root ::=/);
          events.push('generate');
          callback({ token: '{' });
          return {
            text: '{}',
            interrupted: false,
            context_full: false,
            truncated: false,
            tokens_predicted: 2,
            timings: { predicted_per_second: 1 },
          };
        },
      };
    },
  };
  return { mock, events };
}

test('integrity and size failures precede any native load', async () => {
  for (const override of [
    { size: async () => 0 },
    { digest: async () => '' },
    {
      size: async () => {
        throw Error('missing');
      },
    },
  ]) {
    const { mock, events } = mockDevice();
    const engine = new Engine({ ...mock, ...override });
    await assert.rejects(engine.load(models[0]));
    await assert.rejects(engine.generate('query'));
    assert.deepEqual(events, []);
  }
});

test('switch releases previous model and completions start with clean cache', async () => {
  const { mock, events } = mockDevice();
  const engine = new Engine(mock);
  await engine.load(models[0]);
  const first = engine.generate('query');
  await assert.rejects(engine.generate('concurrent'), /Busy/);
  assert.match((await first).stats, /First token \d+ ms.*2 tokens.*1.0 tok\/s/);
  await engine.load(models[1]);
  await engine.unload();
  assert.deepEqual(events, [
    'Qwen3.5-0.8B-Q4_K_M.gguf',
    'clear',
    'generate',
    'release',
    'Qwen3.5-2B-Q4_K_M.gguf',
    'release',
  ]);
  await assert.rejects(engine.generate('query'));
});

test('memory pressure while loading discards the late context', async () => {
  const { mock, events } = mockDevice();
  let unblock!: () => void;
  let started!: () => void;
  const loading = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    unblock = resolve;
  });
  const engine = new Engine({
    ...mock,
    open: async (file) => {
      started();
      await hold;
      return mock.open(file);
    },
  });
  const rejected = assert.rejects(engine.load(models[0]), /Cancelled/);
  await loading;
  const done = engine.unload();
  unblock();
  await Promise.all([done, rejected]);
  assert.equal(events.at(-1), 'release');
});

test('synchronous native stop invalidates an in-flight reply before release', async () => {
  const { mock, events } = mockDevice();
  const engine = new Engine(mock);
  await engine.load(models[0]);
  const cancelled = assert.rejects(engine.generate('question'), /Incomplete/);
  await Promise.resolve();
  await engine.unload();
  await cancelled;
  assert.deepEqual(events.slice(-3), ['generate', 'stop', 'release']);
});
