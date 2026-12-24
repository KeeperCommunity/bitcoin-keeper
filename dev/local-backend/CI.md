# Contributor checks and analysis

## Public backend CI

The app's local backend workflow pins the public
[Relay](https://github.com/KeeperCommunity/Relay) and
[SigningServer](https://github.com/KeeperCommunity/SigningServer). It requires no
private repository token or production credential. See the [pin history](VERIFICATION.md) for the scope of earlier runs.

## Active checks in v2.6.7

[CI](../../.github/workflows/test.yml) checks out the PR head or push SHA on
its configured branches. A release tag alone does not trigger it. To mirror
the JavaScript setup for Lint and Tests in a clean Linux checkout, use
Node 22.23.4 and Yarn Classic 1.22.22 from the repository root.

```sh
node scripts/verify-node-runtime.cjs
yarn install --frozen-lockfile --ignore-scripts --non-interactive
node_modules/.bin/patch-package --error-on-fail
git diff --exit-code HEAD -- package.json yarn.lock ios/Podfile.lock
npm run lint
npm run test
```

Report lint failures even though CI allows that step to fail. Jest alone
does not cover the Tests job. It also runs Node checks, [Electrum transport
checks](../../tests/electrum/README.md), recovery with a separately installed
Realm N-API binding, version and release tests (Ruby 3.3.8), Android alignment,
APK comparison and input tests. See the workflow for the full sequence.

The public automatic backup job checks out Relay
`838049e537e07eb646a2a0393eb969fba43d0739` for its historical fixture and
uses Realm and disposable MongoDB. Keep it separate from the local backend
lock and the private protected proof. The local Relay pin lacks
`tests/support/automaticBackupHttpFixture.cjs`. See the [offline source
checks](../../docs/r5-ci-raw-source-verification.md).

[Public backend setup](../../.github/workflows/public-backend.yml) runs for
matching path changes on sprint/main pushes and PRs, or by manual dispatch.
Its default PR checkout uses the proposed merge. It tests the pinned
SigningServer adapter separately from bootstrap, API, persistence and
boundary checks. Record the actual tested SHA and job results.

Where generated, Jest's LCOV measures only the
Electrum/wallet directories listed in `jest.config.js`; this is not whole-app
coverage. Test success is evidence about the exercised cases, not a security
clearance. Maintainers retain security review and acceptance responsibility.

## SonarCloud deferred on 26 September 2026

The project owner chose to defer SonarCloud on the development branch. That job
was removed from its active workflow. The v2.6.7 tree contains no
`sonar-project.properties`. Check the workflow at the tested commit for
current artifact handling. No analysis or quality-gate pass is claimed, and no threshold has been
lowered. GitHub protection settings were not changed; if a required Sonar status
blocks merging, a maintainer must reconcile that setting with this decision.

Before deferral, PR #7014's original and updated scanners failed while retrieving
the pull request, before analysis. Public project metadata lists the repository
as `bithyve/bitcoin-keeper`, while this PR lives in
`KeeperCommunity/bitcoin-keeper`. This suggests a stale binding; an administrator
needs to verify the exact access/configuration problem when analysis is restored.

Deferred follow-up: inspect the project's Repository binding and GitHub app
access, confirm project/organization keys and the secret, restore a pinned scanner
that consumes LCOV and waits for its quality gate, then review the actual result.
Keep analyzer credentials away from fork code. See Sonar's
[repository binding instructions](https://docs.sonarsource.com/sonarqube-cloud/managing-your-projects/administering-your-projects/changing-binding).

The last existing `sprint` analysis (17 September, commit `1adf4f663`) reported a
failed quality gate: 0% new-code coverage, reliability rating C, 5.1% duplication
and 0% reviewed security hotspots, using a September 2024 previous-version
baseline. These are historical findings, not this PR's analysis. Deferral does
not resolve them or replace Keeper's review.
