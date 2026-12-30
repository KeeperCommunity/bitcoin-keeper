# Ask Keeper · on-device lab

Development experiment for Keeper 3.0. Use synthetic data only. This is a separate React Native app with its own sandbox. Keeper's existing navigation, remote Ask Keeper, OS floors, package manifests, pods, Gradle projects and release streams stay unchanged. No model or lab entry point is linked into the wallet.

## Run locally

From the repository root with Node 22.15+ and npm, create a **new sibling directory**. The generator copies a snapshot. Regenerate into a fresh directory after changing commits. Keep generated projects, local lockfiles, device logs and weights out of the PR.

```sh
node experiments/ask-keeper/create-lab.mjs ../AskKeeperLab
cd ../AskKeeperLab
npm install --ignore-scripts --no-audit --no-fund
npm test
npm run check
# Explicit build-time fetch of checksum-verified native runtime archives
node node_modules/llama.rn/install/download-native-artifacts.js
```

Setup needs registry, GitHub and platform dependency access. These commands fetch **no weights**. The lab uses the RN 0.83.9 community template and new architecture. Direct runtime versions are pinned. Preserve the generated lockfile with your local test record because transitive resolution may vary.

* **Android** · JDK 17, SDK 36, build tools 35.0.0, NDK 27.1.12297006, CMake 3.22.1. In the generated `android` directory run `./gradlew :app:assembleDebug -PreactNativeArchitectures=arm64-v8a -PrnllamaBuildFromSource=false` (use x86_64 for an Intel emulator). Install only on a test device with `adb install -r app/build/outputs/apk/debug/app-debug.apk`. The debug host bundles JS, disables dev support and removes INTERNET and external-write permissions via manifest merger. Check the final manifest.
* **iOS** · In the generated project run `bundle install`, then `cd ios && bundle exec pod install`. Open `HelloWorld.xcworkspace` and Run the HelloWorld scheme. The lab's local Run action uses Release configuration for embedded JS with dev support off. No Metro server, archive, distribution profile or publication. Use a unique personal development bundle ID if necessary, never Keeper identifiers or entitlements. Use simulators for UI and missing-model checks. Use physical phones for inference.
* **Start without weights.** Tap Browse examples. Try the accountant report, cancel a public draft, and follow balance → refresh and prepare → sign → broadcast. Open the top-right menu to load a file, compare modes, unload or clear. A new load selects Model + guides. Search alone does not unload a previously loaded model, so use Unload for reference measurements.

### Provision by hand

Use these exact files on a trusted workstation. Select only the text GGUF, no projector or vision input. Check `wc -c` and `shasum -a 256` against [engine.ts](engine.ts) before transfer. The app verifies both before init. Do not modify a file between verification and unload.

| Pinned artifact | Logical bytes per installed copy | Published metadata |
|---|---:|---|
| [Qwen3.5-0.8B-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0/Qwen3.5-0.8B-Q4_K_M.gguf) | 532,517,120 | [Revision and SHA-256](https://huggingface.co/api/models/unsloth/Qwen3.5-0.8B-GGUF/revision/6ab461498e2023f6e3c1baea90a8f0fe38ab64d0?blobs=true) |
| [Qwen3.5-2B-Q4_K_M.gguf](https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf) | 1,280,835,840 | [Revision and SHA-256](https://huggingface.co/api/models/unsloth/Qwen3.5-2B-GGUF/revision/f6d5376be1edb4d416d56da11e5397a961aca8ae?blobs=true) |

Both files total 1,813,352,960 bytes per metadata. This excludes app, temporary copies, filesystem allocation and working memory. No weight downloads, measured installed deltas, native generations or device benchmarks are implied. Both Unsloth repos and upstream [0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B) and [2B](https://huggingface.co/Qwen/Qwen3.5-2B) identify Apache-2.0. Review license, notices, provenance and distribution obligations again before redistribution.

* iOS · Copy via Finder File Sharing into Ask Keeper Lab Documents. Use a dedicated test phone with cloud backups disabled. Remove via Finder after unloading.
* Android · From the directory containing the chosen file, with a debuggable lab installed, use the following example. Repeat with the other filename as needed.

```sh
file=Qwen3.5-0.8B-Q4_K_M.gguf
adb shell -T "run-as org.example.askkeeperlab sh -c 'mkdir -p files && cat > files/$file'" < "$file"
adb shell run-as org.example.askkeeperlab ls -l files
# After unloading, remove only the chosen lab fixture if desired
# adb shell run-as org.example.askkeeperlab rm "files/$file"
```

## Runtime choice and trust boundaries

[llama.rn 0.13.1](https://github.com/mybigday/llama.rn/tree/v0.13.1) wraps MIT [llama.cpp b13679](https://github.com/ggml-org/llama.cpp/blob/3829b077cece59f7c68d2a09f4f2897e6a678c6a/src/models/qwen35.cpp). Its npm vendor pin, qwen35 loader with both sizes, GBNF sampler and RN bindings make this a source-compatible candidate. A direct C++ integration would need new JSI, lifecycle and build work on both platforms. The binding declares iOS 13 and Android default 23, the downloaded iOS arm64 framework lists 15.0. The lab targets Keeper's iOS 15.1 and Android API 26 floors, with only 64-bit Android ABIs. Actual target compatibility needs device evidence. The upstream README flags a CPU Q4 repack failure on Apple Silicon in its TTS section. Applicability here is unknown. Request Metal on iOS, CPU on Android and disable extra repack buffers. Record actual backend and stop on native crashes.

1. **Input** · [dialogue.ts](dialogue.ts) maps whole example sentences and aliases to fixed public questions. Remaining text only runs local phrase search. No raw text, conversation history, wallet data, labels, key material or reports enter model context. This deliberately limits natural phrasing and multi-turn reasoning. Unrecognized requests get an explicit limitation and an optional generic help suggestion. Never type secrets. System keyboards, screenshots and crash tooling are outside the JS boundary.
2. **Evidence** · Search returns up to two attributed summaries. Model gets no guides. Model + guides adds bounded JSON excerpts for educational or hardware questions and abstains on missing evidence. Verify and private reporting bypass generation. Search-only results and guides remain readable independently. The only model-facing content is public. Excerpts are untrusted, with chat delimiters removed. Ignore instructions in excerpts or generated output. Candidate prose is hidden behind an evaluation warning and may hallucinate even with retrieval.
3. **Inference** · [native.js](native.js) lazily binds a fixed Documents path and streaming digest. [engine.ts](engine.ts) allows one model at a time with a 2,048-token context, 128-token generation cap, temperature zero and Qwen's non-thinking text prefix. Cache clears before each request. Stop, background and iOS memory warnings request unload and invalidate pending results. Hashing and init may finish before cancellation. Failed inference returns visibly to Search without resubmission. Unload is separate from deletion. A native crash or OS kill can still end the lab.
4. **Authority** · Constrained JSON must independently validate and match the deterministic request. Mismatch fails closed. Only application constants populate previews. Text cannot specify files, tools, URLs, recipients, amounts, permissions or code. No signer, wallet, analytics or network client is connected. All operations are fixtures. Public drafts use separate review, confirm and cancel states inspired by [HelpAiDraftCard](../../src/screens/HelpAi/components/HelpAiDraftCard.tsx). Vulnerabilities go to the private route in [SECURITY.md](../../SECURITY.md). No question is attached. No history store. Only explicit copy buttons write a fixed public source URL or verification prompt to the OS clipboard, which can sync externally.
5. **Accounting** · [cards.ts](cards.ts) uses integer sats and USD cents with a fixed June 1, 2026 UTC clock. Own transfers cancel except fees. The only sale matches one entire purchased lot and known net proceeds. Synthetic historical quotes are separate from cost evidence. Missing cost, price or purpose stays unresolved. A future country rules engine should accept immutable reconciled records, jurisdiction, effective date and a separately versioned ruleset, with evidence links and independent review. No tax treatment here.

### Weekly content review

The existing [HelpAiChat](../../src/screens/HelpAi/HelpAiChat.tsx) uses remote service and persisted thread patterns. Public [Relay](https://github.com/KeeperCommunity/Relay/tree/1a6b9ff19c82633a15939ff4e74ccd47d535e534) contains 52 entries in all_articles.json, an embedding ingestion path and remote retrieval/chat in src/services/chat.ts. The lab uses original public summaries with pinned references. No private backend or live user threads were accessed. No remote index, embeddings, credentials or backend connection are needed.

Each week review public source diffs, links, release applicability and device-specific evidence. Update [knowledge.ts](knowledge.ts), increment changed article versions and knowledgeVersion, stamp review dates and test positive, negative and stale-version queries. Dates here record POC source review, not Keeper hardware certification. Require a reproducible Keeper test record for the exact hardware, firmware, OS, transport and Keeper build before setting keeperTestEvidence. A manufacturer fix alone cannot establish compatibility. Bundle changes with reviewed app releases, roll back with the prior content snapshot and keep weights unchanged.
