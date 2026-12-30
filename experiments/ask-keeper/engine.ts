import { grammar, type Generation } from './dialogue';

export const models = [
  {
    name: '0.8B',
    bytes: 532517120,
    sha256: 'bd258782e35f7f458f8aced1adc053e6e92e89bc735ba3be89d38a06121dc517',
    revision: '6ab461498e2023f6e3c1baea90a8f0fe38ab64d0',
  },
  {
    name: '2B',
    bytes: 1280835840,
    sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
    revision: 'f6d5376be1edb4d416d56da11e5397a961aca8ae',
  },
] as const;

type Model = (typeof models)[number];
type Context = {
  gpu: boolean;
  release(): Promise<void>;
  clearCache(clearData: boolean): Promise<void>;
  stopCompletion(): void | Promise<void>;
  completion(
    params: {
      prompt: string;
      grammar: string;
      stop: string[];
      temperature: number;
      n_predict: number;
    },
    callback: (event: { token: string }) => void
  ): Promise<{
    text: string;
    tokens_predicted: number;
    timings: { predicted_per_second: number };
    interrupted: boolean;
    truncated: boolean;
    context_full: boolean;
  }>;
};
type Device = {
  size(file: string): Promise<number>;
  digest(file: string): Promise<string>;
  open(file: string): Promise<Context>;
};

export class Engine {
  private context?: Context;
  private pending?: Promise<unknown>;
  private epoch = 0;
  constructor(private device: Device) {}

  private async exclusive<T>(run: (epoch: number) => Promise<T>): Promise<T> {
    if (this.pending) throw Error('Busy');
    try {
      this.pending = run(this.epoch);
      return (await this.pending) as T;
    } finally {
      this.pending = undefined;
    }
  }

  private async release() {
    const old = this.context;
    this.context = undefined;
    await old?.release();
  }

  async unload() {
    this.epoch += 1;
    const running = this.pending;
    if (running) {
      try {
        // llama.rn 0.13.1's JSI function returns undefined despite its Promise signature.
        await this.context?.stopCompletion();
      } catch {
        // The completion may have already ended. Still drain before releasing.
      }
      await running.catch(() => {});
    }
    await this.release();
  }

  load(model: Model) {
    return this.exclusive(async (epoch) => {
      await this.release();
      const file = 'Qwen3.5-' + model.name + '-Q4_K_M.gguf';
      const start = performance.now();
      const size = await this.device.size(file);
      if (size !== model.bytes || (await this.device.digest(file)) !== model.sha256) {
        throw Error('Invalid model');
      }
      if (epoch !== this.epoch) throw Error('Cancelled');
      const verified = performance.now();
      this.context = await this.device.open(file);
      if (epoch !== this.epoch) throw Error('Cancelled');
      return [
        model.name,
        size + ' bytes',
        this.context.gpu ? 'GPU' : 'CPU',
        'verify ' + Math.round(verified - start) + ' ms',
        'init ' + Math.round(performance.now() - verified) + ' ms',
      ].join(' · ');
    });
  }

  generate(prompt: string) {
    return this.exclusive<Generation>(async (epoch) => {
      const ctx = this.context;
      if (!ctx) throw Error('No model');
      await ctx.clearCache(true);
      if (epoch !== this.epoch) throw Error('Cancelled');
      const start = performance.now();
      let first: number | undefined;
      const reply = await ctx.completion(
        {
          prompt,
          grammar,
          temperature: 0,
          n_predict: 128,
          stop: ['<|im_end|>', '<|endoftext|>'],
        },
        ({ token }) => {
          if (token && first == null) first = Math.round(performance.now() - start);
        }
      );
      if (epoch !== this.epoch || reply.interrupted || reply.truncated || reply.context_full) {
        throw Error('Incomplete generation');
      }
      return {
        text: reply.text,
        stats: [
          first == null ? 'TTFT unavailable' : 'First token ' + first + ' ms',
          reply.tokens_predicted + ' tokens',
          reply.timings.predicted_per_second.toFixed(1) + ' tok/s',
        ].join(' · '),
      };
    });
  }
}
