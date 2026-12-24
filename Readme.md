# Bitcoin Keeper

Bitcoin Keeper is a **fully open-source, non-custodial Bitcoin multisig wallet**, designed to help individuals and families securely self-custody bitcoin without lock-ins, proprietary formats, or dependency on a single company.

This repository is the **canonical home of Bitcoin Keeper** and is maintained as a **community-led project**.

![image](https://github.com/user-attachments/assets/77c58e40-0172-4f73-aeb9-8a7851eb43eb)

<a href="https://play.google.com/store/apps/details?id=io.hexawallet.bitcoinkeeper">
  <img src="https://bitcoinkeeper.app/wp-content/uploads/2025/02/Google-Play.svg" alt="Playstore" width="150" style="border: none; outline: none;"/>
</a>
<a href="https://apps.apple.com/us/app/bitcoin-keeper/id1545535925">
  <img src="https://bitcoinkeeper.app/wp-content/uploads/2025/02/App-Store.svg" alt="Appstore" width="150" style="border: none; outline: none;"/>
</a>
<a href="https://github.com/KeeperCommunity/bitcoin-keeper/releases">
  <img src="https://github.com/bithyve/bitcoin-keeper/assets/50690016/67693cf0-a059-4391-8b48-a9d46a55e71c" alt="PGP_APK" width="150" style="border: none; outline: none;"/>
</a>

## Features
Create and manage *Bitcoin multisig wallets
Hardware wallet support for multisig setups
Recovery planning and inheritance-friendly structures
No custody of keys or funds
Fully interoperable with standard Bitcoin wallets and tools
No proprietary formats or walled gardens
All features are **free to use**. There are no subscriptions or paid tiers.

## Project Status
Bitcoin Keeper is maintained openly by independent contributors.
Ongoing development and maintenance are supported by **grants and optional user tips**, allowing the project to remain independent, resilient, and aligned with its original principles.
The wallet is built so that users can always move their keys and funds elsewhere, regardless of the project’s future.


## Prerequisites

Before getting started, make sure you have a proper [React Native development environment](https://reactnative.dev/docs/environment-setup) on your machine

To run or build Bitcoin Keeper locally, you will need:
Node.js 22.23.4 or a later stable Node 22 patch
Yarn Classic 1.22.22
Android Studio (for Android builds)
Xcode (for iOS builds)
Refer to platform-specific documentation for detailed setup requirements.

## Getting Started

1. Clone this repository to your local machine:

   ```shell
   git clone https://github.com/KeeperCommunity/bitcoin-keeper.git
   ```

2. Navigate to the project directory:
   ```shell
   cd bitcoin-keeper
   ```
3. Install the project dependencies using Yarn:
   The prepare script configures the crypto-related React Native packages.
   CocoaPods is an explicit iOS setup step; follow [CONTRIBUTING.md](CONTRIBUTING.md)
   after dependency installation.
   ```shell
   yarn install --frozen-lockfile --non-interactive
   ```

## Contributing and local backends

See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution process and
[the local development guide](dev/local-backend/README.md) for a reproducible
backend setup using public [Relay](https://github.com/KeeperCommunity/Relay)
and [SigningServer](https://github.com/KeeperCommunity/SigningServer) sources.
The local stack uses disposable testnet fixtures and needs no production
credentials. Keep native app builds on your host; the backend runs in Docker.
Report suspected vulnerabilities through [private reporting](SECURITY.md).

## Build and Run

For the disposable local stack, follow the [Android](dev/local-backend/README.md#android)
or [iOS](dev/local-backend/README.md#ios) steps. Both require `ENVFILE=.env.local`.
The `androidDevelopmentDebug` shortcut explicitly selects `.env`, and the iOS
scheme alone does not select the local file.

To check a released checkout, see [source and APK verification](reproducibility/README.md#check-the-released-source).

## PGP

```bash
389F 4CAD A078 5AC0 E28A 0C18 1BEB DE26 1DC3 CF62
```

## Verify Authenticity of Android APK

Download the four files from the same [Keeper release](https://github.com/KeeperCommunity/bitcoin-keeper/releases).
Keep the original names. For v2.6.7, run the following in that directory
with GnuPG and the Keeper public key. Authenticate the fingerprint above
through an independent trusted channel before importing the key.
Check the full primary fingerprint for **both** signatures and stop on failure.

```bash
set -eo pipefail
gpg --verify SHA256SUM.asc
gpg --decrypt SHA256SUM.asc | cmp - SHA256SUM
shasum -a 256 --check SHA256SUM
gpg --verify KEEPER_DETACHED_SIGN.sign Bitcoin_Keeper_v2.6.7.apk
```

Require a single checksum for `Bitcoin_Keeper_v2.6.7.apk` and an OK result.
See the [direct APK verifier](reproducibility/README.md#verify-direct-download-assets)
for Android certificate and package checks. Google Play uses a different signer.
Authenticity alone cannot establish source reproducibility.

## Testing

This project uses **Jest** as the testing framework. To run the tests, use the following command:

```bash
yarn test
```

## License

This project is licensed under the **MIT License.**

## Community

- Follow us on [Twitter](https://twitter.com/bitcoinKeeper_)
- Join our [Telegram](https://t.me/bitcoinkeeper)
