### Requirement: Ingest release notes on publish
The workflow SHALL process only `release.published` events from `KeeperCommunity/bitcoin-keeper` (repository ID `470904030`). `repository.private`, `release.draft` and `release.prerelease` MUST all be the boolean `false`.

#### Scenario: Stable public release
- **WHEN** the first run attempt processes an eligible publication with a valid tag and admin key
- **THEN** the workflow automatically sends one HTTPS POST to `https://relay.bitcoinkeeper.app/addRagChunk` with `Content-Type: application/json`

#### Scenario: Ineligible event
- **WHEN** the event is not a publication, the repository name or ID differs, or any required flag is missing or not explicitly false
- **THEN** the ingestion job does not run

#### Scenario: Rerun or invalid tag
- **WHEN** `GITHUB_RUN_ATTEMPT` differs from `1` or `release.tag_name` is missing, blank or of a non-string type
- **THEN** the step fails before connecting to the ingestion endpoint

### Requirement: Admin key kept secret
The RAG admin key SHALL never be hardcoded in workflow files or printed in workflow logs.

#### Scenario: Workflow runs with secret configured
- **WHEN** the `RAG_ADMIN_KEY` GitHub Actions secret contains a valid key
- **THEN** the workflow passes it as the `admin-key` header without echoing it to logs

#### Scenario: Missing or invalid secret
- **WHEN** `RAG_ADMIN_KEY` is missing, blank or contains non-ASCII or non-printable characters
- **THEN** the step fails before connecting and sends no request

### Requirement: Safe JSON construction
The workflow SHALL encode the GitHub release fields as JSON data and preserve the tag, title and Markdown verbatim, including quotes, backticks, Unicode and line breaks.

#### Scenario: Release published with body
- **WHEN** the workflow builds the payload for a release with a non-empty body
- **THEN** `content` is `"Bitcoin Keeper <tag_name>\n\n<release_body>"`, `title` is the release name and `metadata` is `{"type":"release_notes","version":"<tag_name>"}`

#### Scenario: Empty or missing fields
- **WHEN** the release body or name is empty, null or absent
- **THEN** the workflow uses an empty string for each such field, retaining both newlines in `"Bitcoin Keeper <tag_name>\n\n"` when the body is empty

### Requirement: Single submission and delivery status
The workflow SHALL serialize runs by release ID and send at most one POST per eligible run. It SHALL NOT follow redirects or retry automatically. Separate publication events can still produce duplicate writes.

#### Scenario: Request accepted
- **WHEN** the endpoint returns an HTTP 2xx status
- **THEN** the step succeeds without further requests. Verify indexing separately.

#### Scenario: Delivery unconfirmed
- **WHEN** a timeout, disconnect or other transport or HTTP protocol error occurs, or the endpoint returns a non-2xx status such as a redirect or 5xx
- **THEN** the step fails and reports delivery as unconfirmed because a write may already have occurred
- **AND** recovery requires an audit of stored and pending notes, a confirmed gap and explicit authorization. Do not rerun or republish to recover.
