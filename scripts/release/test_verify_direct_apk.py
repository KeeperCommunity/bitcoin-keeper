import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

import verify_direct_apk as verifier


class DirectApkVerifierTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.assets = Path(directory.name) / 'assets'
        self.assets.mkdir()
        self.apk = self.assets / "Bitcoin_Keeper_v2.6.6.apk"
        self.apk.write_bytes(b"synthetic Android artifact")
        self.digest = hashlib.sha256(self.apk.read_bytes()).hexdigest()
        self.certificate = "a" * 64
        self.checksum = f"{self.digest}  {self.apk.name}\n".encode("ascii")
        (self.assets / "SHA256SUM").write_bytes(self.checksum)
        (self.assets / "SHA256SUM.asc").write_bytes(b"-----BEGIN PGP SIGNED MESSAGE-----\nfixture")
        (self.assets / "KEEPER_DETACHED_SIGN.sign").write_bytes(b"\x89synthetic-detached")
        self.keyring = Path(directory.name) / "release.gpg"
        self.keyring.write_bytes(b"synthetic public keyring")
        self.inspected = mock.patch.object(verifier, "inspect_apk", return_value={"sha256": self.digest}).start()
        self.addCleanup(mock.patch.stopall)

    def verify(self, digest=None):
        return verifier.verify(self.assets, self.keyring, {"version": "2.6.6"}, digest or self.digest, self.certificate)

    def signature_status(self, primary=verifier.RELEASE_PGP_PRIMARY):
        return (
            "[GNUPG:] VALIDSIG " + "C" * 40
            + " 2026-11-25 1795600000 0 4 0 1 10 00 " + primary + "\n"
        ).encode("ascii")

    def fake_gpg(self, command, **kwargs):
        self.assertEqual(command[0], "gpg")
        self.assertEqual(Path(command[command.index("--keyring") + 1]).read_bytes(), self.keyring.read_bytes())
        signature_args = command[command.index("--") + 1:]
        if len(signature_args) == 1:
            self.assertEqual(Path(signature_args[0]).name, "SHA256SUM.asc")
            stdout = self.checksum
        else:
            self.assertEqual([Path(arg).name for arg in signature_args], ["KEEPER_DETACHED_SIGN.sign", self.apk.name])
            stdout = b""
        return subprocess.CompletedProcess(command, 0, stdout, self.signature_status())

    @mock.patch.object(verifier.subprocess, "run")
    def test_accepts_both_signature_commands_and_canonical_assets(self, run):
        run.side_effect = self.fake_gpg
        verification = self.verify()
        self.assertEqual(verification["sha256"], self.digest)
        self.assertEqual(verification["assetSha256"],
                         {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
                          for path in self.assets.iterdir()})
        self.assertEqual(run.call_count, 2)
        self.inspected.assert_called_once_with(self.apk.resolve(), {"version": "2.6.6"}, self.certificate)

    @mock.patch.object(verifier.subprocess, "run")
    def test_rejects_other_primary_or_missing_duplicate_and_bad_signatures(self, run):
        valid = self.signature_status()
        for code, status in ((0, self.signature_status("F" * 40)), (0, b""),
                             (0, valid + valid), (0, valid + b"[GNUPG:] EXPKEYSIG bad\n"),
                             (1, valid)):
            with self.subTest(code=code, status=status):
                run.return_value = subprocess.CompletedProcess([], code, self.checksum, status)
                with self.assertRaises(ValueError):
                    self.verify()

    @mock.patch.object(verifier.subprocess, "run")
    def test_rejects_substituted_detached_signature(self, run):
        run.side_effect = [subprocess.CompletedProcess([], 0, self.checksum, self.signature_status()),
                           subprocess.CompletedProcess([], 1, b"", b"[GNUPG:] BADSIG\n")]
        with self.assertRaisesRegex(ValueError, "valid Keeper release signature"):
            self.verify()

    @mock.patch.object(verifier.subprocess, "run")
    def test_rejects_mismatched_and_ambiguous_checksums(self, run):
        for checksum in (self.checksum.replace(b"Bitcoin_Keeper", b"other"),
                         self.checksum + self.checksum, b"0" * 64 + self.checksum[64:]):
            with self.subTest(checksum=checksum):
                run.return_value = subprocess.CompletedProcess([], 0, checksum, self.signature_status())
                with self.assertRaisesRegex(ValueError, "checksums must match"):
                    self.verify()
        run.side_effect = self.fake_gpg
        (self.assets / "SHA256SUM").write_bytes(self.checksum + self.checksum)
        with self.assertRaisesRegex(ValueError, "checksums must match"):
            self.verify()

    @mock.patch.object(verifier.subprocess, "run")
    def test_rejects_unapproved_and_changed_apk(self, run):
        with self.assertRaisesRegex(ValueError, "approved artifact digest"):
            self.verify("0" * 64)
        run.assert_not_called()
        self.apk.write_bytes(b"other APK")
        run.side_effect = self.fake_gpg
        with self.assertRaisesRegex(ValueError, "Release assets changed"):
            self.verify()

    @mock.patch.object(verifier.subprocess, "run")
    def test_rejects_missing_detached_signature_and_keyring_alias(self, run):
        detached = self.assets / "KEEPER_DETACHED_SIGN.sign"
        original = detached.read_bytes()
        detached.unlink()
        with self.assertRaisesRegex(ValueError, "exactly the four"):
            self.verify()
        detached.write_bytes(original)
        alias = self.keyring.parent / "alias.gpg"
        alias.symlink_to(self.keyring)
        self.keyring = alias
        with self.assertRaisesRegex(ValueError, "Invalid input file"):
            self.verify()
        run.assert_not_called()

    @mock.patch.object(verifier.subprocess, "run")
    def test_rejects_extra_and_replaced_release_assets(self, run):
        extra = self.assets / "unexpected.txt"
        extra.write_text("unexpected")
        with self.assertRaisesRegex(ValueError, "exactly the four"):
            self.verify()
        extra.unlink()

        def change_signature(command, **kwargs):
            result = self.fake_gpg(command, **kwargs)
            (self.assets / "KEEPER_DETACHED_SIGN.sign").write_bytes(b"\x89modified")
            return result

        run.side_effect = change_signature
        with self.assertRaisesRegex(ValueError, "Release assets changed"):
            self.verify()


if __name__ == "__main__":
    unittest.main()
