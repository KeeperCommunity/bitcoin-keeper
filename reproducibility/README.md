# Android reproducibility status

This directory records the inputs needed to compare a Bitcoin Keeper Android
release with a build from its public source. The comparison tool in
[`scripts/compare-android-apks.py`](../scripts/compare-android-apks.py) is an
inspection aid. It is **not** a WalletScrutiny build script, and this repository
does not establish independent release equivalence for v2.6.3 or R5–R7.

## Check the released source

Use a fresh clone. Compare both Git identifiers against an independently
reviewed release record before running repository scripts.

```sh
set -e
git clone --depth=1 --branch v2.6.7 https://github.com/KeeperCommunity/bitcoin-keeper.git keeper-r7
cd keeper-r7
test "$(git rev-parse HEAD)" = 07370ef380259fe79913ecda74883d5a6e54a2f5
test "$(git rev-parse 'HEAD^{tree}')" = b4fb44bab8578ac99fea3f2214c46a1a960ca438
test -z "$(git status --porcelain)"
node scripts/verify-node-runtime.cjs
node -e 'console.log(require("./.github/scripts/verify-ci-source.cjs").verifyRawCheckout(".", process.argv[1]))' "$(git rev-parse HEAD)"
npm run version:check
```

Use Node 22.23.4. Expect 2,916 tracked files and 2.6.7 (Android 630,
iOS 623). The raw check covers tracked bytes and executable bits. Ignored
inputs and published binaries remain outside its scope. For earlier releases, use the corresponding tag and manifest.

| Tag | Commit | Android code |
| --- | --- | --- |
| v2.6.5 | `7c7fe438a31f8b68d35b00b563d9cf4b8e523df9` | 628 |
| v2.6.6 | `7eea15b15dbb6f10822894f5c120d11d6f649852` | 629 |

## Verify direct download assets

Place only the release APK, `SHA256SUM`, `SHA256SUM.asc` and
`KEEPER_DETACHED_SIGN.sign` in a separate directory. With GnuPG, Android
Build Tools (`aapt2`, `apksigner`) and independently trusted inputs, run
from the matching checkout. Supply lowercase SHA-256 hex digests from an
approved artifact record and the direct-download certificate respectively.
Keep the authenticated public keyring outside the assets directory.

```sh
python3 scripts/release/verify_direct_apk.py --assets "$ASSETS" \
  --manifest release/version.json --keyring "$KEYRING" \
  --apk-sha256 "$APK_SHA256" --certificate-sha256 "$DIRECT_CERT_SHA256"
```

If the trusted inputs are missing, report that gap. Reading both expected
digests from the APK under test would defeat the identity check. To exercise
the verifier offline with mocked signature checks, run
`python3 -B -m unittest discover -s scripts/release -p test_verify_direct_apk.py`.

## Diagnostic builds

The [Android diagnostic build workflow](../.github/workflows/android-diagnostic-build.yml)
is set up to compile an APK and AAB from the selected source with the live public
channel URL and `ENVIRONMENT=PRODUCTION`, dummy service endpoints and IDs, and
the checked-in debug key. It verifies the exact PR source and pinned Android
inputs before Gradle, and checks that Gradle rejects a retired GasFree
credential. A successful run verifies that the draft compiles in a clean CI
checkout; its outputs cannot be compared to a production release for a
reproducibility verdict. After validation, the workflow keeps only the debug
APK and its source/hash provenance as a seven-day CI artifact for package
inspection. Placeholder Relay settings block fresh account setup, so this
artifact alone does not enable native pairing smoke. Pairing QA needs a
separately reviewed disposable configuration or seeded account. The CI artifact
is not a signed production release.

## v2.6.3 reference and measured result

The public source tag is [`v2.6.3`](https://github.com/KeeperCommunity/bitcoin-keeper/releases/tag/v2.6.3),
commit `872cbc4b16ddcb0a8f3b5b1d7ebcde28e06ed096`. The GitHub release APK
`Bitcoin_Keeper_v2.6.3.apk` has SHA-256
`a20d934ebd80ece779d3c171c7906bb4aff010337989ec1b826cab55c50eba46`.
Its package is `io.hexawallet.bitcoinkeeper`, version `2.6.3`, version code
`626`.

An isolated build of that tag with a placeholder production configuration and
the checked-in debug signing key produced a valid 2.6.3 APK. Its SHA-256 was
`cc4102251a11cbbfa104808adc4906a3a0e3b2efd9a14ab0785d66f5c9d5143b`.
Comparing uncompressed APK entries found **1,424 matching payload entries and
192 differences**: one manifest, one baseline profile, one Hermes bundle, five
DEX files, 56 native libraries, and 128 resources. The placeholder
configuration and different build environment can affect these files. This is
a diagnostic mismatch, not evidence that the published binary was built from
different source. The measured result and remaining work are tracked in
[#6097](https://github.com/KeeperCommunity/bitcoin-keeper/issues/6097).

For an SDK 33, arm64-v8a, xxhdpi, English-only profile, the four official
Play-generated APKs were also retrieved and verified. All 42 corresponding
code entries (six DEX files, Hermes, and 35 arm64 libraries) match the GitHub
release APK byte for byte. This establishes published-channel code parity for
that profile, not a rebuild from public source. In later [#6097 reports](https://github.com/KeeperCommunity/bitcoin-keeper/issues/6097),
WalletScrutiny rebuilt the v2.6.3 AAB. After recreating a shared dependency
layout and Metro watch folder, they reported matching base code, profile and
resources, with Play additions. Fourteen arm64 libraries still differed in
compiler identification and build IDs. Config split `META-INF/` contents
remained to be confirmed. This historical workaround supplies no R7 result.
For each release, record a clean independent APK and AAB rebuild, toolchain,
device profile and complete corresponding split diff. Investigate native
path mapping and classify every remaining difference.

| Play split | SHA-256 |
| --- | --- |
| SDK 29+ base | `e384b966359aa4937bf4353316ddda471adf1e17f6bb08fe53f9945e8ea9bc1d` |
| arm64-v8a | `11740257e813455501301d5dc0f9870dc476e15947d912523e051d9a3400ab8c` |
| xxhdpi | `da3b93b89e98cff52bbea6c593fc26193139d53f400139ebd44ac51118f08195` |
| English | `a5cae92f6e9c2d725bcf8fc3ebcfb397573fda38e1413dde7e40c395430f0a73` |

## Compare two APKs

Run with Python 3 and no extra packages:

```sh
python3 scripts/compare-android-apks.py published.apk rebuilt.apk > comparison.json
```

Exit code 0 means all **uncompressed ZIP file entries** match after the narrow
signing exceptions below. Exit code 1 means at least one payload difference;
exit code 2 means invalid input. JSON includes whole-APK SHA-256 hashes, entry
counts, and every changed, added, or removed file path. ZIP directory records,
compression, entry order, and APK v2/v3 signing blocks are outside this payload
comparison. The tool assumes its inputs are APKs; verify their signatures,
package names, and versions separately.

The only exempt entries are root-level JAR/v1 signature material
(`META-INF/MANIFEST.MF`, `META-INF/*.SF`, `*.RSA`, `*.DSA`, `*.EC`) and Play's
root `stamp-cert-sha256`. Their differences still appear in
`ignored_signing_entries`. DEX, Hermes, native libraries, manifests, resource
tables and files, baseline profiles, other assets, and other `META-INF` files
remain comparison-critical. A payload match does not authenticate either
signer or prove that the APK came from the claimed source.

Synthetic tests cover signing exceptions, each payload category, added and
removed files, duplicate ZIP paths, and CLI exit codes:

```sh
python3 -m unittest scripts/test_compare_android_apks.py
```

Compare one APK with one APK. Google Play delivers APKs generated from an AAB;
a Play base split cannot be equated with a standalone GitHub APK. Play
verification needs the complete delivered split set and corresponding splits
from a rebuilt AAB, with transformations examined separately.

## Inputs needed for an independent build

The tagged production lane requires an ignored `.env.production`. Its exact
v2.6.3 contents are not public. Names-only inspection of the published APK
found 13 environment-derived fields in `BuildConfig`. `react-native-config`
embeds supplied environment values in Android build outputs, including fields
outside the app's TypeScript configuration object. Placeholder values cannot
support an exact payload verdict. Some fields appear credential-bearing and
require owner security review before public build inputs are released; do not
commit an unchecked production environment file.

The source pins Gradle wrapper 8.14.3, Android Gradle Plugin 8.8.0, Android
SDK/target 36, Build Tools 35.0.0, NDK 27.1.12297006, and React Native
0.83.9. The locked Realm dependency requests CMake 3.22.1. The dependency
tree is recorded in `yarn.lock` and checked-in `patch-package` patches. The
successful diagnostic used Node
22.23.3, Yarn 1.22.22, and JDK 17.0.19; these are measured diagnostic inputs,
not a claim about the publisher's complete toolchain. New builds must use
the Node 22 security floor of 22.23.4 (OpenSSL 3.5.9 and the
refreshed CA bundle); `android-inputs.json` pins that corrected toolchain.
The historical 22.23.3 diagnostic above does not validate this new input.
A third-party recipe still needs a digest-pinned Linux container image, exact JDK/Node/Yarn and SDK
package checksums, a fixed checkout and dependency layout, and verified build
commands. The Gradle wrapper now has a distribution checksum pin, but the
Android project has no dependency lock or verification metadata. The published
Hermes bundle contains a Node 25.9.0
literal injected by `rn-nodeify` and a path through a sibling
`keeper-release-2.5.15/node_modules` directory. These historical build inputs
must be investigated; copying them into a future release recipe would not by
itself reproduce v2.6.3. Realm and Screens also have native executable/data
differences in the placeholder rebuild.

For the Android-only path, the diagnostic installed JavaScript packages with
`yarn install --frozen-lockfile --ignore-scripts`, then ran the checked-in
`patch-package` patches and the Android `rn-nodeify` step before invoking
`./gradlew :app:assembleProductionRelease`. In v2.6.7, `setup.sh` runs only
`rn-nodeify`. Configure the SDK separately. A container recipe needs the verified
production environment input, and a disposable signing identity. It should
also run `:app:bundleProductionRelease` for Play split comparisons. These
commands describe the diagnostic path; they are not a complete reproducible
build recipe.

The release Fastlane lane validates time-sensitive store baselines and uploads
an AAB to Play. An independent verifier should build locally without store
access or upload. It can use a disposable signing key and compare payloads
while explicitly accounting for signing differences. A complete recipe must
then build the production APK and AAB under pinned tools and compare the
actual distributed artifacts.

[WalletScrutiny's script rules](https://github.com/WalletScrutiny/WalletScrutinyCom/blob/master/docs/script_verifications.md)
require Docker, Podman, or Nix; a script ending in `build.sh`; a `--binary`
argument; and an adjacent `COMPARISON_RESULTS.yaml`. No such script or results
file is included here because the exact production input and complete
third-party build path have not yet been established.

## Fail closed on future build inputs

`android-inputs.json` pins the Node, Yarn, JDK, Gradle wrapper, lockfile, and
Android SDK package versions chosen for the next independent build attempt.
These are **chosen future inputs**, not a reconstruction of the v2.6.3
publisher's environment. Set `REVIEWED_COMMIT` to the independently
reviewed 40-character commit. The preflight requires both NDK 27.0.12077973
and 27.1.12297006, plus the local dependency install. Run it before building.

```sh
python3 reproducibility/verify-android-inputs.py \
  --source-commit "$REVIEWED_COMMIT" \
  --env-file /path/to/reviewed/.env.production \
  --android-sdk-root /path/to/android-sdk
```

The tracked manifest contains seven source-audited environment names and no
values. This is a **provisional future-release allowlist**: the GasFree pause
was discussed in [PR #7035](https://github.com/KeeperCommunity/bitcoin-keeper/pull/7035),
and integration checks for four candidate omissions must be reviewed before
using it for a release. Changing the list requires a tracked source change.
The checker rejects
missing or extra names, a dirty or wrong source checkout, changed dependency
hashes, mismatched tool versions, missing SDK packages, a symlinked
`node_modules` root, and links from dependencies to files outside the checkout.
It does not output environment values. A local dependency install is necessary;
linking to a sibling `node_modules` directory recreates an observed historical
build-path dependency and fails this check.

This check does not yet pin the container image, Android command-line tools
download, Maven artifacts, or every transitive native input. It does not run
the build or compare a binary and is not a WalletScrutiny `build.sh`. The exact
production environment names and values still need release-owner review before
any public recipe or verdict. Run its focused tests with:

```sh
python3 -m unittest reproducibility/test_verify_android_inputs.py
```
