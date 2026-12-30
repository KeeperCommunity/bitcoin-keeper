import { Platform } from 'react-native';
import { Engine } from './engine';

// Keep native modules lazy. An unavailable binding must not block Search.
/** @returns {typeof import('@dr.pogodin/react-native-fs')} */
function files() {
  return require('@dr.pogodin/react-native-fs');
}
/** @param {string} file */
const path = (file) => files().DocumentDirectoryPath + '/' + file;

export const engine = new Engine({
  size: async (file) => Number((await files().stat(path(file))).size),
  digest: (file) => files().hash(path(file), 'sha256'),
  async open(file) {
    /** @type {typeof import('llama.rn')} */
    const { initLlama } = require('llama.rn');
    return initLlama({
      model: path(file),
      n_ctx: 2048,
      n_batch: 128,
      n_ubatch: 128,
      n_parallel: 1,
      state_cache_budget_mb: 0,
      n_threads: 3,
      n_gpu_layers: Platform.OS === 'ios' ? 99 : 0,
      use_mmap: true,
      no_extra_bufts: true,
    });
  },
});
