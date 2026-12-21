# Ask Keeper release notes recovery for v2.6.5 through v2.6.7

**Plan only. All three production states are unknown.** Missing workflow history
cannot establish missing content. This document authorizes no production read
or write. Keep human-reviewed articles, support drafts and app development
notes outside this process.

## What changed

Public `sprint` at `6ca92373fbc8f8354c5550551ade224ce3ff9498` and v2.6.4
at `1d8a86a7462d935cbd0e28b857934b5718c152fc` contain the same
[workflow](https://github.com/KeeperCommunity/bitcoin-keeper/blob/6ca92373fbc8f8354c5550551ade224ce3ff9498/.github/workflows/rag-ingest-release.yml).
The last reported successful release run was v2.6.4. On the release line,
[37d95d38d](https://github.com/KeeperCommunity/bitcoin-keeper/commit/37d95d38d5e0c2d435b1dd9993f392aeb2faf402)
removed that file for [private diagnostics](https://github.com/KeeperCommunity/bitcoin-keeper/blob/v2.6.7/docs/r5/PRIVATE-DIAGNOSTIC-ROUTE.md).
All three tagged trees below lack it. The default branch and the tagged
source diverged.

| GitHub Release | Release ID | Published (UTC) | Tag commit and release target |
| --- | --- | --- | --- |
| [v2.6.5](https://github.com/KeeperCommunity/bitcoin-keeper/releases/tag/v2.6.5) | 428829059 | 2026-10-30 09:08:09 | `7c7fe438a31f8b68d35b00b563d9cf4b8e523df9` |
| [v2.6.6](https://github.com/KeeperCommunity/bitcoin-keeper/releases/tag/v2.6.6) | 463193700 | 2026-11-30 10:12:43 | `7eea15b15dbb6f10822894f5c120d11d6f649852` |
| [v2.6.7](https://github.com/KeeperCommunity/bitcoin-keeper/releases/tag/v2.6.7) | 490685573 | 2026-12-21 04:03:49 | `07370ef380259fe79913ecda74883d5a6e54a2f5` |

All three are public, non-draft, non-prerelease Releases with nonempty notes
and author `antuz123`. Four assets per release were created before publication,
consistent with staging a draft and publishing it. The [public events feed](https://api.github.com/repos/KeeperCommunity/bitcoin-keeper/events)
showed `ReleaseEvent` action `published` for v2.6.6 and v2.6.7 (events
`21716501638` and `24204486048`). Its observed window started after v2.6.5.
Public data does not establish UI versus CLI/API, credential, Actions delivery
or ingestion. Consult the publisher's existing audit records if needed.

## Future publications

- Check that the same reviewed workflow path is enabled on the public default
  branch and present in the exact commit being tagged. The [release event](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#release)
  uses the release tag ref and commit. Confirm the intended Actions secret
  binding by name only. Never test by publishing a release.
- Only a full public release in the canonical repository qualifies. The
  `release.published` event can also fire for prereleases. The job requires
  both `draft` and `prerelease` to be false. Tag pushes, draft saves, edits,
  store uploads and private diagnostics do not qualify. The UI or an
  authorized CLI/API publisher can generate the event.
  A workflow publishing via its own [GITHUB_TOKEN](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)
  suppresses downstream release workflows. Confirm the publication route
  before release. Do not add a second trigger.
- Verify the first authorized publication against the tag SHA and release ID.
  Check one successful ingestion and the resulting record and retrieval as below.
  Runs serialize by release ID and manual reruns are blocked. Separate
  publication events can still duplicate a write. Do not republish to recover.
- **Send once.** This safety rule supersedes the retry scenario in the
  [spec](../openspec/specs/rag-release-ingestion/spec.md). There is no verified
  server-side deduplication guarantee. A timeout, disconnect or 5xx can follow
  a successful write. Treat any failed or interrupted submission as unconfirmed.
  Stop, audit stored and pending work as below, and require explicit recovery
  authorization for a confirmed gap. Never automatically retry the POST.

## Recovery procedure for a separately authorized operator

1. **Audit read-only first.** For each row, pin GitHub release ID, tag SHA,
   publication time, exact title and unmodified Markdown. Compare the decoded
   UTF-8 body SHA-256 below, including final newlines. Stop on source drift.
   Construct the expected content as `Bitcoin Keeper <tag>\n\n<body>` with
   literal newlines. Preserve the leading `v` in the tag and use the release
   name verbatim for the title. Record the expected content digest privately.
2. **Reconcile before deciding.** Check ingestion receipts, pending jobs and
   authoritative stored sources for `type=release_notes` and exact `version=<tag>`.
   Cross-check by release ID where available, bare version, title and content
   digest for older imports. Group indexed chunks by source. Retrieval alone
   cannot prove absence. Record each decision and matching IDs privately.
   - One matching source and correct index → verify and skip.
   - Present but unindexed, mismatched, partially written, duplicated, pending,
     or uncertain → stop and reconcile with the owner. Never append to repair it.
   - Confirmed absent from storage and pending work → list as a candidate only.
3. **Recover only explicitly authorized missing versions.** Use a single
   operator and an exclusive per-repository and tag claim in the recovery log.
   Recheck absence immediately before each write, oldest first. Through the
   approved ingestion channel submit the exact contract once per missing tag.
   No automatic replay, release edits, retagging, dispatch or workflow reruns.
   On timeout, ambiguous acknowledgement or failure, stop and re-audit before
   considering any further submission.
4. **Verify before moving on.** Confirm one logical source, expected digest,
   title and metadata, completed indexing, then a version-specific Ask Keeper
   query retrieving that release with the correct supporting text. Check for
   cross-version results and duplicates. Log the sanitized receipt, source ID,
   UTC time and result. If verification fails, halt and refer the exact record
   IDs for separately authorized correction. Never delete by title or tag.

### Public body fingerprints

| Version | Release name | SHA-256 of GitHub `body` |
| --- | --- | --- |
| v2.6.5 | Bitcoin Keeper 2.6.5 | `5477dfdeec843602a2bf4d820756c4d5fa3a4f82e9bf13cca00abefd0350dbdd` |
| v2.6.6 | Bitcoin Keeper 2.6.6 | `1e63b3c60e743876cfe68eaa70d06deabdcfcea81e9af0fc45f523227fe7f3be` |
| v2.6.7 | Bitcoin Keeper 2.6.7 | `e20b836243ebb6a41bb9640364648c1a0623e54a0bb364f69aa3ba16d38bbbc0` |
