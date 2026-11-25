#!/usr/bin/env python3
"""Verify Keeper's direct APK publication assets against an approved artifact digest."""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile


RELEASE_PGP_PRIMARY = "389F4CADA0785AC0E28A0C181BEBDE261DC3CF62"
STATUS_PREFIX = b"[GNUPG:] "
SIGNATURE_FAILURES = {
    b"BADSIG", b"ERRSIG", b"EXPSIG", b"EXPKEYSIG", b"REVKEYSIG",
    b"KEYEXPIRED", b"SIGEXPIRED", b"KEYREVOKED", b"NO_PUBKEY",
}


def inspect_apk(apk, manifest, certificate):
    source = Path(__file__).resolve().parents[1] / "verify-release-artifact.py"
    spec = importlib.util.spec_from_file_location("release_artifact", source)
    artifact_check = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(artifact_check)
    return artifact_check.inspect(apk, manifest, android_certificate=certificate)


def verify_signature(home, keyring, signature, payload=None):
    command = ["gpg", "--no-options", "--homedir", home, "--batch", "--no-tty",
               "--no-default-keyring", "--keyring", str(keyring), "--no-auto-key-retrieve",
               "--no-auto-key-import", "--no-autostart", "--status-fd", "2"]
    if payload is None:
        command.extend(("--output", "-", "--decrypt"))
    else:
        command.append("--verify")
    command.extend(("--", str(signature)))
    if payload is not None:
        command.append(str(payload))
    result = subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, timeout=120, check=False)
    status = [line[len(STATUS_PREFIX):].split()
              for line in result.stderr.splitlines() if line.startswith(STATUS_PREFIX)]
    signatures = [fields for fields in status if fields and fields[0] == b"VALIDSIG"]
    if (result.returncode or any(fields and fields[0] in SIGNATURE_FAILURES for fields in status)
            or len(signatures) != 1 or len(signatures[0]) not in (10, 11)):
        raise ValueError("Expected one valid Keeper release signature")
    signer = signatures[0][-1] if len(signatures[0]) == 11 else signatures[0][1]
    if signer != RELEASE_PGP_PRIMARY.encode("ascii"):
        raise ValueError("PGP signature does not match the pinned Keeper release primary key")
    return result.stdout


def file_input(path, *, limit=None):
    if path.is_symlink() or not path.is_file() or (limit is not None and path.stat().st_size > limit):
        raise ValueError(f"Invalid input file: {path.name}")
    return path.resolve(strict=True)


def sha256_file(path):
    hasher = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def verify(assets, keyring, manifest, apk_sha256, certificate):
    if not re.fullmatch(r"[0-9a-f]{64}", apk_sha256):
        raise ValueError("Expected an independently verified APK SHA-256")
    if not re.fullmatch(r"[0-9a-f]{64}", certificate):
        raise ValueError("Expected an independently verified Android certificate SHA-256")
    version = manifest["version"]
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Expected a production marketing version")
    filename = f"Bitcoin_Keeper_v{version}.apk"
    sizes = {"SHA256SUM": 512, "SHA256SUM.asc": 65536, "KEEPER_DETACHED_SIGN.sign": 65536}
    asset_names = {filename, *sizes}
    if assets.is_symlink() or {entry.name for entry in assets.iterdir()} != asset_names:
        raise ValueError("Expected exactly the four release assets")
    apk = file_input(assets / filename)
    keyring = file_input(keyring, limit=4 * 1024 * 1024)

    apk_info = inspect_apk(apk, manifest, certificate)
    if apk_info["sha256"] != apk_sha256:
        raise ValueError("APK does not match the approved artifact digest")

    expected = f"{apk_sha256}  {apk.name}\n".encode("ascii")
    hashes = {filename: apk_sha256}
    with tempfile.TemporaryDirectory(prefix="keeper-apk-verify-") as home:
        public_ring = Path(home) / keyring.name
        if public_ring.name in asset_names:
            raise ValueError("Public keyring filename collides with a release asset")
        shutil.copyfile(keyring, public_ring)
        for name, limit in sizes.items():
            copied = Path(home) / name
            shutil.copyfile(file_input(assets / name, limit=limit), copied)
            hashes[name] = sha256_file(copied)
        checksums = Path(home) / "SHA256SUM"
        signed_checksums = Path(home) / "SHA256SUM.asc"
        detached = Path(home) / "KEEPER_DETACHED_SIGN.sign"
        if not signed_checksums.read_bytes().startswith(b"-----BEGIN PGP SIGNED MESSAGE-----"):
            raise ValueError("SHA256SUM.asc must be a clear-signed checksum")
        if detached.read_bytes().startswith(b"-----BEGIN PGP"):
            raise ValueError("KEEPER_DETACHED_SIGN.sign must be a binary detached signature")
        if verify_signature(home, public_ring, signed_checksums) != expected or checksums.read_bytes() != expected:
            raise ValueError("Clear-signed and standalone checksums must match the approved APK")
        verify_signature(home, public_ring, detached, apk)

    if ({entry.name for entry in assets.iterdir()} != asset_names
            or any(sha256_file(file_input(assets / name, limit=sizes.get(name))) != expected_hash
                   for name, expected_hash in hashes.items())):
        raise ValueError("Release assets changed during verification")
    return {**apk_info, "assetSha256": hashes}

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", type=Path, required=True)
    parser.add_argument("--keyring", type=Path, required=True, help="Independently obtained public keyring")
    parser.add_argument("--manifest", type=Path, required=True, help="Reviewed release/version.json")
    parser.add_argument("--apk-sha256", required=True, help="APK digest from the approved artifact receipt")
    parser.add_argument("--certificate-sha256", required=True, help="Independently verified direct APK certificate")
    args = parser.parse_args()
    try:
        result = verify(args.assets, args.keyring, json.loads(args.manifest.read_text()),
                        args.apk_sha256, args.certificate_sha256)
    except (KeyError, OSError, TypeError, ValueError, subprocess.TimeoutExpired, zipfile.BadZipFile) as error:
        parser.exit(1, f"Direct APK verification failed: {error}\n")
    print(json.dumps({**result, "pgpChecksumVerified": True, "pgpDetachedApkVerified": True}, indent=2))


if __name__ == "__main__":
    main()
