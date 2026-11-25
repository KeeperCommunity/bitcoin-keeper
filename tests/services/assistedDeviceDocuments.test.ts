import { saveDocuments } from '@react-native-documents/picker';
import RNFS from 'react-native-fs';
import { exportTrialDocument } from 'src/services/assistedMultisig/deviceDocuments';

jest.mock('@react-native-documents/picker', () => ({ saveDocuments: jest.fn() }));
jest.mock('react-native-fs', () => ({
  __esModule: true,
  default: {
    CachesDirectoryPath: '/fixture/cache',
    mkdir: jest.fn(),
    writeFile: jest.fn(),
    unlink: jest.fn(),
  },
}));

beforeEach(() => {
  jest.resetAllMocks();
  (RNFS.mkdir as jest.Mock).mockResolvedValue(undefined);
  (RNFS.unlink as jest.Mock).mockResolvedValue(undefined);
  (RNFS.writeFile as jest.Mock).mockResolvedValue(undefined);
});

it.each(['utf8', 'base64'] as const)(
  'cancels %s export during cache write before the OS picker opens',
  async (encoding) => {
    let active = true;
    let enterWrite!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      enterWrite = resolve;
    });
    const writing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    (RNFS.writeFile as jest.Mock).mockImplementationOnce(() => {
      enterWrite();
      return writing;
    });
    const canceled = expect(
      exportTrialDocument('file data', 'controlled.txt', { encoding, isCurrent: () => active })
    ).rejects.toThrow('export was canceled');
    await started;
    active = false;
    finish();
    await canceled;
    expect(saveDocuments).not.toHaveBeenCalled();
    expect(RNFS.unlink).toHaveBeenCalledWith((RNFS.mkdir as jest.Mock).mock.calls[0][0]);
  }
);

it('saves a live binary PSBT through the OS picker and cleans its own cache', async () => {
  (saveDocuments as jest.Mock).mockResolvedValue([{ uri: 'file:///fixture/owner-selected.psbt' }]);
  await exportTrialDocument('cHNidP8=', 'payment.psbt', {
    encoding: 'base64',
    isCurrent: () => true,
  });
  expect(RNFS.writeFile).toHaveBeenCalledWith(
    expect.stringMatching(/\/payment\.psbt$/),
    'cHNidP8=',
    'base64'
  );
  expect(saveDocuments).toHaveBeenCalledWith(
    expect.objectContaining({ mimeType: 'application/octet-stream' })
  );
  expect(RNFS.unlink).toHaveBeenCalledWith((RNFS.mkdir as jest.Mock).mock.calls[0][0]);
});
