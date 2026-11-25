import { keepLocalCopy, pick, saveDocuments, types } from '@react-native-documents/picker';
import RNFS from 'react-native-fs';

export async function selectTrialDocument(maxBytes: number): Promise<string> {
  const [selection] = await pick({ type: [types.allFiles], allowMultiSelection: false });
  if (!selection || (selection.size != null && selection.size > maxBytes))
    throw new Error('Unexpected document size');
  const tempName = 'keeper-assisted-' + randomName() + '.txt';
  const [copy] = await keepLocalCopy({
    files: [{ uri: selection.uri, fileName: tempName }],
    destination: 'cachesDirectory',
  });
  if (copy.status !== 'success') throw new Error('Could not read the selected document');
  const path = decodeURIComponent(copy.localUri.replace(/^file:\/\//, ''));
  try {
    if (Number((await RNFS.stat(path)).size) > maxBytes)
      throw new Error('Unexpected document size');
    return await RNFS.readFile(path, 'utf8');
  } finally {
    await RNFS.unlink(path).catch(() => undefined);
  }
}

export function randomName(): string {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function exportTrialDocument(text: string, name: string) {
  const dir = RNFS.CachesDirectoryPath + '/keeper-assisted-' + randomName();
  await RNFS.mkdir(dir);
  const path = dir + '/' + name;
  try {
    await RNFS.writeFile(path, text, 'utf8');
    const [saved] = await saveDocuments({
      sourceUris: ['file://' + path],
      fileName: name,
      mimeType: 'text/plain',
      copy: true,
    });
    if (!saved || saved.error || !saved.uri) throw new Error('Document export did not complete');
  } finally {
    await RNFS.unlink(dir).catch(() => undefined);
  }
}
