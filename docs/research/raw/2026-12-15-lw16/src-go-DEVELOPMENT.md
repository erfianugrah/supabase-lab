# Developing the Supabase Go SDK

<!-- cSpell:ignore darwin deleteuser libc linux mvdan startswith -->

This file holds the Go/SDK-specific guidance for working in this repository.
General, organization-wide contribution policy lives in our [shared `.github` repository](https://github.com/supabase/.github)'s CONTRIBUTING.md file.

This document is written for human contributors first.
AI coding agents read it too, routed here by the skills in [`.agents/skills/`](.agents/skills/), and its conventions bind them just the same.
Changes to it are written for a human reader, so a note that only an agent needs, such as what to read before starting a task, belongs in a skill instead.

## Pre-GA: external code contributions are not being accepted yet

This SDK is being built first-party through its Alpha and Beta phases.
We are deliberately not accepting external code contributions until the SDK reaches its first General Availability release (`v1.0.0`).
Keeping the surface under tight first-party control through the hardening window protects velocity and avoids contention over a design that is still being settled.

## What is welcome now

- Bug reports and reproductions via GitHub issues.
- Feedback on the API surface and developer experience via GitHub issues.

## `standard.md` is frozen

[`standard.md`](standard.md) is the ratified definition of what good looks like for this SDK and changes only by explicit maintainer decision - treat it as read-only.
Nothing lands there as a side effect of other work: a new or sharpened convention belongs here in `DEVELOPMENT.md`, a decision's rationale belongs in [`decisions.md`](decisions.md) and anything that genuinely reads as a change to the standard itself is proposed to the maintainer rather than written.

## Building locally

The repository is a multi-module monorepo. Intra-repo dependencies are resolved by the committed `go.work` workspace, so each module builds against the local sources of the others without any published tags.

If you're working from a new machine or perhaps inside a minimal sandbox, then you might want to first look at [Build Prerequisites](#build-prerequisites).

There is no task runner or aggregate linter. Build and test with the standard toolchain in each module directory
([`auth`](auth/), [`core`](core/), [`postgrest`](postgrest/) and the repository root for the `supabase` module):

```bash
go build ./...
go test -race -shuffle=on ./...
```

Or, for all, from repository root:

```bash
./scripts/build-and-test.sh
```

Lint and vulnerability scanning run via two scripts that are *exactly* what CI runs - same commands, same checksum-pinned tool versions (from the `go.mod` + `go.sum` of each tool module under [`tools/go/`](tools/go/)):

```bash
./scripts/lint.sh
./scripts/vulncheck.sh
```

Spell-checking uses [cSpell](https://cspell.org), via Node/npm:

```bash
(cd tools/node && npm ci)    # install the pinned cspell, and again whenever tools/node/package-lock.json changes
./scripts/spell-check.sh     # cspell - Go and Markdown sources
```

A pull or a branch switch can change the lockfile and leave the install as it was, because git ignores `node_modules`. `spell-check.sh` then fails until you run `npm ci` again, so a local spell check always uses the cspell that CI uses.

We write American English. cspell's en-US dictionary still accepts some British spellings, so the spell check also reports every word in [`tools/scowl/non-us-spellings.txt`](tools/scowl/non-us-spellings.txt) as forbidden. The list holds the British and Canadian spellings that [SCOWL](https://github.com/en-wl/wordlist), the word database behind cspell's English dictionaries, lists outside American English. `./scripts/generate-non-us-spellings.sh` regenerates it from the pinned SCOWL release. It needs Python 3.7 and SQLite 3.33 or later, which nothing else here does.

The published module graph is guarded too: every first-party `require` in a workspace module (`go.mod` file) must name another workspace module - the modules we actually publish - so a consumer's build can resolve them. Our [`go.work`](go.work) overlay otherwise resolves siblings from local source and hides a require pointing at an unpublished or non-existent first-party path until consumers hit it after tags exist. The same check also holds the require graph to its layering DAG - core requires nothing first-party, a domain module requires only core and only the root `supabase` module composes the domains:

```bash
./scripts/check-module-paths.sh
```

Nested workspaces are guarded too: each `go.work` below the repository root - the tool modules under [`tools/go`](tools/go/) - must load, which requires its `go` line to be at least as new as the `go` directive of every module it uses. The `GOWORK=off` tool-bump routes never load those workspaces, so a bump that raises a module's `go` directive can otherwise leave the sibling `go.work` behind:

```bash
./scripts/check-workspace-consistency.sh
```

The repository's structure is guarded too. Two files must exist: [`doc.go`](doc.go) for the root package's overview on pkg.go.dev and [`.github/README.md`](.github/README.md) for the README GitHub shows. Others must not: a README at the root would lead the root module's page on pkg.go.dev, `CONTRIBUTING` and `SECURITY` files would override the ones the organization provides and a `NOTICE` file would contradict [`LICENSE`](LICENSE) as the sole licensing artifact:

```bash
./scripts/check-repository-structure.sh
```

To run them all in one go - build and unit test plus the module-path, workspace-consistency and repository-structure guards, lint, vulnerabilities and spelling - use the aggregate:

```bash
./scripts/check-all-except-integration-tests.sh
```

### Checking doc-comment URLs

Doc comments across the published modules link out to external documentation, and those links rot silently. The comment check validates every URL that `go/doc/comment` recognizes in the published packages' comments (internal packages, test files and non-published modules are out of scope): each must use HTTPS, sit on a domain listed in [`comment-checker.yaml`](comment-checker.yaml) and resolve to an HTTP 200 HTML document within two permanent-redirect (301/308) hops, and a URL fragment must match an `id` in the resolved document. An HTTP 429 response from a domain listed under `rate-limited-domains` is tolerated and announced rather than failed - rate limiting of shared CI egress IPs says nothing about link health - and each tolerated URL surfaces as a warning annotation on the GitHub Actions run. A 429 from a domain not so listed fails the run. A URL that cannot pass yet can be excused under `ignored-urls` in the same file: entries are matched exactly and never fetched, and an entry that matches no URL in the comments fails the run so the list cannot outlive its reasons. Each distinct URL (query and fragment aside) is fetched once per run - each fetch is echoed as progress - and every failing URL is reported with its file path and line number:

```bash
./scripts/comment-check.sh
```

It probes live websites, so it is deliberately not part of `./scripts/check-all-except-integration-tests.sh` or `./scripts/check-all.sh`. CI runs it as its own `comment-check` job; locally, run it on demand - typically after editing doc comments that carry URLs, or to reproduce a failure of that CI job.

### Running checks at the consumer floor

[CI](.github/workflows/ci.yml) proves consumer-facing behavior on two toolchains: the published floor (the oldest Go a consumer may hold us to - see [Supported Go versions](.github/README.md#supported-go-versions)) and current stable. A local run uses whatever Go is installed, so to reproduce the floor legs name the toolchain for that run:

```bash
GOTOOLCHAIN=go1.26.8 ./scripts/build-and-test.sh
GOTOOLCHAIN=go1.26.8 ./scripts/telemetry-test.sh
GOTOOLCHAIN=go1.26.8 ./scripts/integration-test.sh
```

Pin the toolchain this way only for those three scripts - they are exactly what CI runs at the floor. Do not pin it for the remaining checks, nor for the `check-all-except-integration-tests.sh` and `check-all.sh` aggregates that include them: `lint.sh` and `check-workspace-consistency.sh` build and load the developer tooling under [`tools/go`](tools/go/), which may legitimately require a newer Go than the SDK supports for consumers (gopls already does), so under an old pinned toolchain those scripts fail with Go version errors that say nothing about consumer compatibility.

You can discover the current, full version number for a particular major version of Go (in this example, for Go `1.26`):

```bash
curl -s "https://go.dev/dl/?mode=json" | jq -r '.[].version | select(startswith("go1.26"))' | head -n 1
```

### Fixing Formatting for `gofumpt`

When running [`lint.sh`](scripts/lint.sh), either directly or via [`check-all-except-integration-tests.sh`](scripts/check-all-except-integration-tests.sh), you may see a message in this form:

```
gofumpt would reformat:
some/path/to/a/file.go
```

In this scenario you can run the following from repository root to ask `gofumpt` to fix what it didn't like:

```
GOWORK=off go -C tools/go run mvdan.cc/gofumpt -w ../..
```

This ensures you fix the formatting using the exact versions of tools used by our [build `scripts/`](scripts/) (including in CI) as specified in [the `tools/go/` module](tools/go/).

### Integration tests

The checks above need only the repository's own toolchains (Go, plus Node for the spell check). The integration tests exercise the SDK against a local Supabase stack (Postgres, PostgREST and Auth). The stack runs on the Supabase CLI's [native runtime](https://supabase.com/docs/guides/local-development/docker-and-native-runtimes). Prerequisites:

- **A platform the native runtime supports**: macOS 14 or later on Apple silicon, or Linux on `amd64` or `arm64` with glibc 2.35 or later (Ubuntu 22.04 or later), as a user other than root - see Supabase's [native runtime requirements](https://supabase.com/docs/guides/local-development/docker-and-native-runtimes#native-runtime-requirements).
- **`curl`**: The script fetches the version-pinned Supabase CLI binary from its GitHub release on first run, verifies it against a committed SHA-256 and installs it into Go's own bin directory (`$(go env GOPATH)/bin`).
- **Network and disk on first run**: The CLI download and the stack's service archives are fetched once and cached, the archives under `~/.supabase/cache/stack`.

```bash
./scripts/integration-test.sh
```

The script starts the stack against a disposable copy of [`integration-testing/`](integration-testing/), running each `integrationtest` module's tests under `-race`, and destroys the stack on exit. A plain `go test ./...` in a published module never runs these tests - each `integrationtest` directory is its own non-published module outside its parent's package pattern, and the tests are environment-gated besides - so `./scripts/check-all-except-integration-tests.sh` never needs the stack by construction.

Before a push, run the checks and then the integration tests in one go, stopping at the first that fails:

```bash
./scripts/check-all.sh
```

On a platform the native runtime does not support, run `./scripts/check-all-except-integration-tests.sh` alone and leave the integration tests to CI.

A run killed before its cleanup leaves its stack running. `SUPABASE_EXPERIMENTAL_STACK_ENABLED=1 "$(go env GOPATH)/bin/supabase" stack list` shows it with its ID, and the same command with `stack destroy --stack ID --yes` in place of `stack list` removes it.

Integration tests live in adjacent `integrationtest` modules - one beside each module with integration coverage, sharing fixtures (stack credentials, end-user signup) through the non-published [`integration-testing/testkit` module](integration-testing/testkit/) - and are selected by the package boundary alone: the script runs every package `go list` finds in each, with no `-run` name filter, so a test there can never be silently skipped by its name. These modules sit outside the [`go.work`](go.work) workspace, which lists exactly the published set, so the script enters them with `GOWORK=off` and their `replace` directives resolve the SDK modules from the local tree; `./scripts/build-and-test.sh` gives the same modules a compile-only `go vet` pass, so integration code gets fast signal without the stack. Their sources are ordinary untagged Go, so editors need no build-tag configuration; running an integration test from the editor's test lens fails fast with the env guidance unless the stack is up and its variables are exported in the editor's environment.

One integration test waits on the wall clock. `TestAutoRefreshAgainstStack` in `auth/integrationtest/asuser` waits about ten seconds for a server-issued access token to come within the SDK's 90-second refresh lead, which `"jwt_expiry": 100` in [`integration-testing/supabase/config.jsonc`](integration-testing/supabase/config.jsonc) arranges. Keep the two numbers in step: the lifetime must stay above the lead, and every second above it is a second of every run. The test checks the lifetime before it waits and fails at once, naming the setting, when the lifetime is longer.

The stack's schema lives in [`integration-testing/supabase/migrations/`](integration-testing/supabase/migrations/), and [`seed.sql`](integration-testing/supabase/seed.sql) holds data only. Every run starts from an empty database, so the migration files describe the schema as it stands rather than a history of changes. Change a table, policy or function by editing the statement that creates it, not by adding a migration that alters it. Add a file only for a new concern, such as another schema, and give it a number that sorts after the files it depends on. The CLI compares those numbers as text, so `10_` would run before `2_`. [`decisions.md`](decisions.md) says why the schema is not declared in `supabase/schemas/` instead.

#### Two postures: `asuser` and `asproject`

Every integration test package sits under one of two directories inside its `integrationtest` module, named for the posture of the client under test.

- **A package under `asuser`** acts as a signed-in user, which is what any program you ship does: it holds the publishable key, and the script runs it with `SUPABASE_SECRET_KEY` unset.
- **A package under `asproject`** acts as the project, which is what an operator tool or a privileged backend does: it holds the secret key, and the script hands it both keys.

A test whose subject is the boundary itself, such as an admin revocation observed from the user's side, holds both keys and so lives under `asproject`.
The script refuses a package under neither directory rather than run it, so a test cannot sit in an undeclared posture.

The split makes the posture of a test a fact of its path. A test under `asuser` proves what a program holding the publishable key can do and cannot do: Row Level Security applies to every data-plane call it makes, and the admin surface refuses it. Nothing in the package can reach for the secret key to arrange a fixture or to assert an outcome, so the test cannot pass for a reason the program it models would not have. A test under `asproject` proves the privileged side. The SDK carries any key as an opaque credential and never checks which it holds, so the test tree is where the two postures become structural.

Choose the directory by what the test holds. A test that needs only the publishable key belongs under `asuser`, even when its subject is the admin surface. A test that needs the secret key belongs under `asproject`. A test placed under `asuser` that reaches for the secret key fails in `testkit.SecretCredentials` with this rule, which is the first thing a misplaced test sees.

### Example programs

Runnable consumer-shaped programs live under [`examples/`](examples/), one non-published module per example with `replace` directives to the local tree - the same shape as the `integrationtest` modules, entered with `GOWORK=off` for the same reason. `./scripts/build-and-test.sh` compile-guards them (`go vet`) and lint covers them, while `./scripts/integration-test.sh` additionally runs each one against the local stack, so a drifted example fails the build rather than a reader. Example-only dependencies (OpenTelemetry for `tracing-otel`, `golang.org/x/sync` for `auth-session-service`) stay quarantined in the example's own module and never enter a consumer's graph.

Each walkthrough under [`docs/`](docs/) builds one of these programs and shows its `main.go` in full. The integration script fails when the walkthrough's copy differs from the file, so a change to either is made to both.

### Telemetry header test

Suites in the workspace always see the unknown-version `0.0.0` in the `X-Client-Info` header, because an in-tree build cannot resolve SDK module versions from build information. The consumer-view check covers the resolution real consumers exercise: the `telemetrytest/` module requires the SDK modules at fabricated versions, `replace`s them to the local tree and asserts the exact header every entry point sends. A second leg rebuilds the same program in GOPATH mode, where binaries carry no module records, and asserts the version-unknowable `0.0.0` fallback. It needs only the Go toolchain and runs as part of `./scripts/check-all-except-integration-tests.sh`, or alone:

```bash
./scripts/telemetry-test.sh
```

### Previewing the rendered docs

`pkg.go.dev` is where consumers read our doc comments and runnable examples. To preview that rendering for your local working tree, run [`pkgsite`](https://pkg.go.dev/golang.org/x/pkgsite/cmd/pkgsite). It reads the [`go.work` workspace file](go.work), so one run from the repository root serves every workspace module on a local HTTP server (it prints the address, by default http://localhost:8080).

First you'll need to install it for your user-local environment if you've not done that before:

```bash
go install golang.org/x/pkgsite/cmd/pkgsite@latest
```

After that you can launch it with:

```bash
pkgsite
```

If the shell then reports `pkgsite: command not found`, the installer's target directory - `$(go env GOPATH)/bin`, usually `~/go/bin` - is not on your `PATH`. Note that this is a different directory from the Go toolchain's own `/usr/local/go/bin`, where `go` lives. You can add it to your `PATH` by adding `export PATH="$PATH:$(go env GOPATH)/bin"` to your shell profile (`~/.zshrc` for zsh).

If you don't want to modify your `PATH` then you can launch it directly with:

```bash
"$(go env GOPATH)/bin/pkgsite"
```

`pkgsite` is a personal, read-only previewer, not project tooling: nothing in the repo or CI invokes it and it never ships. So it sits outside the supply-chain pinning below, which covers what our build, test and release pipeline executes. Install the latest when you want to preview.

### Build Prerequisites

Our scripts require a few things of your local environment:

- [Go](https://go.dev/doc/install) - a recent version, we suggest the latest available
- Ability to run [cgo](https://go.dev/wiki/MinimumRequirements#cgo)
- [The `jq` command](https://jqlang.org/) must be available

For the cgo requirement on a minimal Ubuntu install, the following should be enough:

```bash
sudo apt update
sudo apt-get install --no-install-recommends gcc libc6-dev
```

This avoids the heavier weight `build-essential` meta-package, as well as optional dependencies like man pages and extra tooling (what `--no-install-recommends` strips away).

## Secure Design and Coding

This SDK is built for backend applications that will often hold the Supabase project's secret key, a heavy responsibility. The README's [Security](.github/README.md#security) section lists what the SDK promises its users.

- **Credentials stay with the project.** The project key travels on the `apikey` header only, and only to the origin of the project URL. A redirect to any other origin is never followed, because the key would be sent there too. An end user's access token travels on `Authorization` only and is never derived from the project key.
- **Secrets stay out of the SDK's log emissions.** No emission, at any level, holds a credential, a token, a body, a query string or a header value. Text from a server can hold one, and so can an error's text, so log neither. Log a value that cannot hold one, such as a status code, a duration or one word from a fixed set. The exception is what the application's own code raised, such as a session listener's panic, which nothing else reports.
- **The SDK puts no secret into an error.** Its own text never holds the project key, a token or a header value, and it names a failed request's URL by scheme, host and path alone. A server's message and a wrapped cause keep their own text, which goes to the caller. Where a cause would quote a secret, prevent the cause, as the SDK does for a redirect whose `Location` header does not parse.
- **Never decide by an error's wording.** The text of an error, or of a server's message, can change in any release. Classify a failure by its type, by its status or error code or by the request's context.
- **Caller input is data.** Text from the caller, such as a table name or a filter value, never changes the structure of a request or how the SDK treats it. A table named `rpc` is still a table. A method that sends the caller's own syntax says so in its doc comment, as `RawLiteralCondition` does.
- **Fail closed.** A failure never widens what a call may do. An `AccessTokenProvider` that fails stops its call rather than letting it reach the service under the project key's own role.
- **A credential written here is public.** Examples, docs and tests hold only placeholders, fixtures and values for the local stack. None tells a reader to use one on a real project.
- **Examples and docs never overstate what a privileged action does.** Banning a user, for instance, leaves the access tokens already issued valid until they expire, and the example says so.
- **A suppression is a red flag.** Before suppressing a finding of gosec or another analyzer, find out why the tool fires and look for a design that needs no suppression. One that remains states what the tool assumes and why that is false at that site.
- **A security fix proves the defect first.** Its first commit adds a test that passes with the defect in place. The second fixes the defect and changes only what that test expects.
- **Report a vulnerability privately.** Use the organization's [security policy](https://github.com/supabase/.github/blob/main/SECURITY.md), never a public issue.

## Supply-chain pinning

Everything we execute from outside the repository is pinned to an immutable digest, and that applies to **both** GitHub Actions and our Go tooling - first-party included, with no exemption.

- **GitHub Actions:** every `uses:` is pinned to a full-length 40-character commit SHA, with the human-readable version in a trailing comment - for example `uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0 # v7.0.0`. A version tag like `@v7` is a *movable* git pointer: whoever controls it (or compromises the publisher) can re-point it at malicious code that then runs with the workflow's token and secrets. Actions have no lockfile, so the SHA is the only immutable reference. This is GitHub's own [security-hardening guidance](https://docs.github.com/en/actions/security-for-github-actions/security-guidance/security-hardening-for-github-actions) and is now enforceable as a [repository policy](https://github.blog/changelog/2025-08-15-github-actions-policy-now-supports-blocking-and-sha-pinning-actions/) (which this repo has enabled); it aligns with [SLSA](https://slsa.dev/spec/). Tools like [`pinact`](https://github.com/suzuki-shunsuke/pinact) can help you resolve tags to SHAs.
- **Go tooling:** the linters and vuln scanners live in separate, non-published tool modules under [`tools/go/`](tools/go/), gopls, gosec and OSV-Scanner each in a module of their own whose `go.mod` says why, each pinned by checksum in its committed `go.sum` - the Go-native equivalent of a commit-SHA pin. The scripts build those exact, verified versions; nothing floats.
- **Companion control:** do not use `pull_request_target` in any workflow with access to secrets (see the [pwn-requests advisory](https://securitylab.github.com/research/github-actions-preventing-pwn-requests/)).
- **Node tooling:** the spell checker (cspell) is pinned the same way, one ecosystem over. Its entire dependency tree is locked by SHA-512 integrity hash in [`tools/node/package-lock.json`](tools/node/package-lock.json), the npm-native equivalent of `go.sum`, strictly used by `npm ci`.
- **Word data:** the spell check's forbidden spellings come from SCOWL, pinned in [`scripts/generate-non-us-spellings.sh`](scripts/generate-non-us-spellings.sh) to a release tag and the commit it points at. The script writes nothing unless the tag still resolves to that commit. SCOWL's README warns that its command line and database schema may still change, so a new release can need the script's query adjusting.

## Auditing tool currency

Everything pinned above goes stale by design - refreshing a pin is a deliberate, reviewed act (see [`decisions.md`](decisions.md) on the manual update cadence). To report where every pin sits against its canonical origin, with the exact bump route for each:

```bash
./scripts/tools-audit.sh
```

It covers the GitHub Actions pins, the Go tool modules (under [`tools/go`](tools/go/)), the npm tool module ([`tools/node`](tools/node/)), the SCOWL release behind the spell check's forbidden spellings, the pinned Supabase CLI and the Go consumer floor. It is read-only and report-only: an available update is information rather than a failure, so the script sits outside `check-all-except-integration-tests.sh`, `check-all.sh` and CI, and it probes live origins (GitHub tags, the Go module proxy, the npm registry, go.dev) so it needs network access.

The versioned runner image labels in the workflows sit outside its reach and are checked by eye when touched (`runs-on: ubuntu-26.04` - compare against [GitHub's available images](https://github.com/actions/runner-images?tab=readme-ov-file#available-images)).

Vulnerability advisories sit outside its reach too. In each tool module the audit names only the tools and the modules our own tool code imports. It does not name the other modules in the dependency graph. It prints only how many of them have a newer version, as in `87 transitive module update(s) exist deeper in the graph`. So it can read current while the vulnerability scan fails on one of those unnamed modules - see [When the vulnerability scan fails on a dependency](#when-the-vulnerability-scan-fails-on-a-dependency).

## Degraded Dependabot "Dependency Graph" runs on GitHub

The Actions tab lists a "Dependency Graph" workflow that this repository does not define. It is a [Dependabot graph job](https://docs.github.com/en/code-security/concepts/supply-chain-security/dependency-graph-data#dependabot-graph-jobs), run when a push to `main` changes a `go.mod`, and it feeds Dependabot alerts.

A Degraded result naming one of our modules at the zero pseudo-version (`unknown revision 000000000000`) is expected while any published module requires an untagged sibling. The job runs `go mod graph` under the root [`go.work`](go.work), where every published module's requirements apply, and that version exists nowhere.

It is safe to ignore. The dependency list survives, so alerts still cover everything and only the edges between dependencies are lost. Only tags fix it, and disabling the graph would lose the alerts too. [`tools/go`](tools/go/), [`tools/go/gopls`](tools/go/gopls/), [`tools/go/gosec`](tools/go/gosec/) and [`tools/go/osv-scanner`](tools/go/osv-scanner/) have their own `go.work`, but the examples have none, because their `go` line is the consumer floor and a `go.work` would add a second line to raise each time.

A Degraded message naming anything else, such as a third-party module, is worth investigating.

## Naming

We spell identifiers out in full. Clarity for every reader - including those newer to Go or to English - outweighs brevity. Concretely:

- **No invented or contracted abbreviations.** Write `configuration`, not `config` or `cfg`; `request`, not `req`; `response`, not `resp`; `user`, not `usr`; `index`, not `idx`. This applies to **every name you introduce** - types, methods, functions, struct fields, constants, package-level declarations, local variables, function parameters and the variables you pass as arguments. There is no Go convention requiring short type, field, function, variable or parameter names, so spelling them in full costs nothing.
- **Initialisms stay in their canonical case:** `URL`, `ID`, `HTTP`, `API`, `JSON`, `JWT` (for example `projectURL`, `userID`). Never `Url` or `Id`.
- **PostgREST operator names are domain vocabulary, not abbreviations.** Filter methods take the form of PostgREST's wire-protocol operators - `Eq`, `Neq`, `Gt`, `Gte`, `Lt`, `Lte`, `ILike` and family.
- **A small, closed set of conventional short names is permitted**, because each is either forced by the language or so universal that a longer form would be less clear, not more:
  - `err` for an `error` value (naming it `error` would shadow the builtin type);
  - `ctx` for a `context.Context` (naming it `context` would shadow the package);
  - `t`, `b`, `f` for `*testing.T`, `*testing.B`, `*testing.F` in tests;
  - single letters for pure loop indices (`i`, `j`);
  - the `Err` prefix on exported sentinel error values (for example `ErrMissingURL`) - the universal Go convention that pairs with `errors.Is`; `Error`-prefixed names would be actively non-idiomatic.
- **Method receivers are short (1-2 characters) and consistent**, following the Go standard style (for example `func (c *Configuration)`). This is the one place Go's own style guide mandates brevity, and our tooling and every Go reader expect it, so we follow it rather than fight it. Pick a receiver per type and use it on every method of that type.
- **Call-scoped functional options live in a package per call family.** An option family serving one call (or one tight family of calls) is a package of its own under its module, named for the call family in lowercase - entity then verb where the family is one call on one entity (`userinvite`, `userdelete`, never bare `invite` or verb-first `deleteuser`, which future organization- or team-scoped concepts could contest), the domain noun alone where it is already unmistakable (`signout`, `mfafactor`, `customprovider`, `pagination`) - exporting `Option` and its `With*` constructors, while the parameters they resolve to stay in an internal package of the consuming module, which alone reads them. The package qualifier carries the context, so constructors stay unprefixed and two families can own the same constructor name without contention. Options that configure a module across calls (`configuration.Option`, `postgrest.Option`) stay with their module.
- **Operation results are named `<Operation>Result`.** Every operation returns one result value plus `error`, the result type taking the operation's name with the `Result` suffix (`GetClaimsResult`, `ListUsersResult`, `SignOutResult`), so every return shape's name is derivable from the call it serves. The derivation term is operation rather than method, since the word "method" is overloaded between a Go method and an HTTP method and a future operation may orchestrate more than one endpoint. A result whose wire success is bodiless today exports no members yet: the type reserves the room, and a response body the server later grows arrives as accessors rather than as a new method beside the old one.
- **Filenames are spelled out too, with one canonical exception.** Use `configuration.go`, not `config.go`. The exception is `doc.go` - the long-established Go convention for a package's documentation file, which tooling and readers expect by that exact name, so we keep it rather than renaming it to `documentation.go`. (The `_test.go` suffix is a required toolchain convention, not a naming choice.)
- **A set of named constants is a defined string type, each constant's value its name without the set's prefix.** Declare the type over `string` (`type SignOutReason string`), not as an alias (`type SignOutReason = string`), so a value from one set cannot be passed where another set is expected. `SignOutReasonUserInitiated` holds `"UserInitiated"` and `SessionEventSignedOut` holds `"SignedOut"`, so a value prints in logs as the code names it, with no `String` method to maintain. A value the server sends or reads keeps the wire's spelling instead, as the JWT `alg` values in `auth/internal/key` do.

This is a deliberately strong stance. It keeps almost the entire surface in plain words while still reading as idiomatic Go, because the only short names left are the ones Go itself treats as conventional.

## Commentary

Every comment is read by a consumer of the boundary it sits on, so it describes the contract of that boundary and nothing else. For public doc comments the consumer is an API end-user, often an AI builder. For internal doc comments and inline comments the consumer is a maintainer of this codebase, often an AI refactoring tool. Neither reader is served by narration of the authoring process. That every exported identifier carries a doc comment at all is required by [`standard.md`](standard.md) - this section governs what any comment may say.

Concretely:

- **Contract, not rationale ("what", not "why").** A comment states behavior, inputs, outputs, guarantees and caller obligations. When considering the modification or refactoring of a comment, consider that:
    - The reasoning behind a design often belongs in [`decisions.md`](decisions.md), but check the advice at the top of that file for when to use it and when not to use
    - Working procedures belong here in [`DEVELOPMENT.md`](DEVELOPMENT.md)
    - A comment that argues for its own design has leaked
    - A security control is the exception: its comment may say what exposure it closes and why a simpler design would not, so a maintainer does not remove it as clutter
- **Self-contained at the boundary.** Never document an identifier by pointing at its neighbors: no "mirrors the reference implementation", no "same pattern as package X", no "the Y job relies on this", nor any other note about what upstream or downstream code happens to do. When a collaborator's behavior constrains this interface, state the resulting obligation as this interface's own ("the path is not escaped here, so it must be escaped on query assembly") without touring the collaborator.
- **No provenance notes on received values.** A type whose values a caller receives rather than constructs states what a value is and guarantees, never which function returns it: no "instances come only from [X]". The producer's own signature and doc carry that fact, and unexported fields already enforce exclusive construction at compile time. Pointing a type the caller must build at its constructor states an obligation, not provenance ("the zero value is not usable, so build it with [New]"), and an error naming the operations that report it states the condition under which it arises ("reported by [X] when ...").
- **No language tutoring.** State what is returned or accepted, as types and sentinels. Do not teach `errors.Is` / `errors.As` mechanics, struct tag semantics or any other standard craft - the reader, human or AI, knows their tools.
- **Exception: runnable examples may frame a convention.** Examples render on pkg.go.dev as consumer-facing documentation, and part of what an example demonstrates can be community convention rather than anything the API's types enforce. Where the intended shape is invisible from signatures alone (middleware wrapping, functional options), an example's comments may name the convention and its shape in a sentence or two. The tutoring line still holds: frame the convention being demonstrated, never teach the language itself.
- **No roadmap narration.** Nothing "arrives in a later block", is "the first real X" or holds "for now". Comments describe the code as it stands, timelessly. Sequencing lives in the issue tracker and history lives in git.
- **Each fact once, at the site that owns it.** Type-level guarantees such as immutability or concurrency safety are documented on the type, not restated by every method or call site that touches it.
- **A blank line above every doc comment inside a declaration group.** In a `const`, `var` or `type` block, a doc comment that follows another declaration is separated from it by a blank line, so each comment sits visibly with the declaration it documents.
- **Laid out for scanning.** A doc comment opens with a one-sentence summary, then gives each further topic (concurrency, failure handling, return values, lifecycle) a paragraph of its own. Cases, outcomes, conditions or guarantees that a sentence would otherwise chain with commas become a [list](https://go.dev/doc/comment#lists) under a lead-in line ending in a colon, one item each. A sentence carrying more than two clauses is split. A usage snippet sits as a [code block](https://go.dev/doc/comment#code) beside the sentence it illustrates.

These rules apply to every commentary surface in the repository: Go doc comments (exported and internal), inline comments and comments in scripts, workflows, SQL and configuration files.

## Changelogs

Each published module keeps a `CHANGELOG.md` beside its code, based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), with modules adhering to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

A module that moves keeps its changelog, and the releases it made under its earlier tag prefix keep their entries, headed by the tag they were released under rather than the bare version (`` ## `supabase/v0.1.0-alpha.4` (2026-11-09) `` in the root module's changelog). The release automation reads such a heading as history of another path, never as a version of the module's current one.

### Deviations from Keep a Changelog

#### Avoid

Our changelog files **DO NOT**:

- format the unreleased heading with enclosing square brackets, nor do they define a reference-style link for `unreleased` at the bottom of the file. The unreleased heading is always simple, unformatted text in the form:
  ```markdown
  ## Unreleased
  ```
- include an empty unreleased section at the top, because an empty section above the newest release draws the eye away from it. The heading exists only once there are entries to document, added by the first future iteration with user-facing change that follows a release.
- use the version heading form `## [1.1.1] - 2023-03-05`.
- embed links into any headings, as this is confusing in the GitHub viewing context, prompting the reader to wonder if a click would link to that heading or the underlying diff view.
- include links to GitHub-rendered diffs, and thus do not embed reliance on GitHub's `org/repo/compare/X...Y` endpoints.

#### Humans and Machines

Our changelog files are also not _just_ designed for humans. Keep a Changelog [states](https://keepachangelog.com/en/1.1.0/#who):

> **Who needs a changelog?**  
> People do. Whether consumers or developers, the end users of software are human beings who care about what's in the software. When the software changes, people want to know why and how.

We completely agree, however we also understand that our changelog files are increasingly read by and relied upon by AI builders, as a source of truth and aggregate index in the spirit of [progressive disclosure](https://agentskills.io/specification#progressive-disclosure). This is also true.

Therefore we aim to write our changelog entries so that they can be parsed by humans and machines alike, using natural language, avoiding overly mechanized content formatting or going into too much detail that ends up presenting information that could already be gleaned relatively quickly from other source files. A succinct and snappy synopsis that contains links to canonical sources of more detailed information is the sweet spot.

### Entry Shape

Entries sit under the type headings Keep a Changelog defines (`### Added`, `### Changed`, `### Fixed` and family) inside their release or unreleased section. Each entry will usually take the form of a lead line naming the consumer-visible surface, followed by terse bullets naming the key entry points that were added, changed or removed.

Choose the heading from the consumer's side, not the author's. Behavior that departed from a spec or a documented contract was a bug, even when it was built that way on purpose, so bringing it into line is `### Fixed`, and the lead line says so plainly: it aligns our implementation with the spec. Link the spec at the exact commit it was aligned to, never a branch, because specs move.

Anything a reader can discover from the entry points themselves - signatures, field lists, wire behavior, the content of doc comments - should stay out of the entry, and so should the parameter and result types, options, constants and sentinel errors that arrive with them. Such an identifier earns its own bullet only when it is itself the change, as with a sentinel error that already-released calls start to return. The reader is a consumer deciding whether and how to upgrade, not a reviewer of the work.

## Concurrency

- **Hold no lock that guards state across I/O.** Network requests and session-store writes run with it released. A call that waits for another call's result stops waiting when its own context ends.
- **Release every lock by `defer`.** Follow each `Lock` immediately with `defer Unlock`, giving a critical section that must end mid-function a function of its own, so a panic recovered further up the stack never leaves a lock held.

## Testing conventions

If you are newer to Go, a few conventions are worth knowing - they are stricter and more file-layout-driven than many other ecosystems.

- **Tests live next to the code they test**, in the same directory, in files ending `_test.go`. There is no separate `tests/` folder. The `_test.go` suffix is special: those files are compiled only by `go test` and never ship in a consumer's build.
- **Tests are discovered by convention, not registration.** [`go test`](https://pkg.go.dev/cmd/go#hdr-Test_packages) runs every function whose name and signature match a known shape - `func TestXxx(t *testing.T)`, `func BenchmarkXxx(b *testing.B)`, `func ExampleXxx()`, `func FuzzXxx(f *testing.F)`. No attributes, no suite registry, no config.
- **Prefer the standard library.** We write tests with [the standard `testing` package](https://pkg.go.dev/testing) and explicit checks (`if got != want { t.Errorf(...) }`). Where a test covers multiple scenarios then we use table-driven tests with a subtest per case via [`t.Run`](https://pkg.go.dev/testing#T.Run). We never write table-driven tests when there is only a single scenario to test (that is, the test only runs one case). We are not (yet) using an assertion or mocking library; keep new tests stdlib-only unless a change is discussed first.
- **Check each step and everything it returns.** A test that takes several steps checks the state each step leaves before taking the next, so a failure points at the step that caused it. It also reads every value a call returns: each accessor of a result whose answer the test can predict, the nil result beside an error and the error's type, status and code rather than its mere presence.
- **Runnable examples are documentation.** `ExampleXxx` functions are compiled and executed by `go test` and rendered on pkg.go.dev, so our usage docs cannot drift from reality. Add an example for notable exported API.
- **In a test helper, call [`t.Helper()`](https://pkg.go.dev/testing#T.Helper) first.** That makes a failure point at the line that called the helper rather than at a line inside it, which keeps failures readable as helpers accumulate. It's acceptable to skip the `t.Helper()` call in a helper method implementation that only does setup and [`t.Cleanup`](https://pkg.go.dev/testing#T.Cleanup) but never calls [`t.Error`](https://pkg.go.dev/testing#T.Error) or [`t.Fatal`](https://pkg.go.dev/testing#T.Fatal), since it has no failure line to relocate.

### Test from the outside in: prefer the external test package

A Go test file in a package directory can declare one of two packages, and both are allowed to sit side by side in the same directory:

- `package foo_test` - an **external test package**. It can only see `foo`'s exported (public) API, exactly as a real consumer would. This is sometimes called *black-box* (or *behavioral* / *clear-from-the-outside*) testing.
- `package foo` - an **in-package test**. It compiles as part of `foo`, so it can reach unexported (private) identifiers. This is sometimes called *white-box* (or *structural*) testing.

**Our default is the external test package (`foo_test`).** Testing through the public API tests what consumers actually use, keeps tests decoupled from internal details so refactoring internals does not spuriously break tests, and applies healthy pressure to keep the exported surface usable. Reach for an in-package test (`foo`) only when you genuinely need to exercise internals that are not observable through the public API, and prefer to keep such tests few and clearly named (for example `something_internal_test.go`).

A note on terminology: the industry terms for these are "black-box" and "white-box" testing, and we mention them so the mapping is clear, but we prefer the precise, Go-native framing - *external test package* versus *in-package test* - which also sidesteps loaded language.

## Raising the Go consumer floor

When a new Go major ships, the oldest major still supported by the Go project rises and our floor follows.
Major Go releases happen infrequently, twice a year in February and August, so the task of raising the consumer floor is classed as a 'manual' job for which you run [the `raise-consumer-floor.sh` script](./scripts/raise-consumer-floor.sh) locally:

```bash
./scripts/raise-consumer-floor.sh
```

It requires the Git working tree to be clean and creates a commit for the bump for you.

At this point it's worth checking for floor-relative claims in [`decisions.md`](decisions.md) because some entries might justify a design by where a Go version sits against the floor.
Search that document for "floor" and rewrite anything the raise has invalidated.

See also: [Running checks at the consumer floor](#running-checks-at-the-consumer-floor)

## Local development environment troubleshooting and tips

### Upgrading Go from the terminal (CLI) on macOS

Periodically required, often preferable in terms or predictability and control over downloading via browser and then running the installer interactively.
For example, upgrading from version `1.26.5` to version `1.26.6` (in this case for an M5 MacBook Pro, thus Apple silicone).

```bash
curl -fsSLO https://go.dev/dl/go1.26.6.darwin-arm64.pkg
shasum -a 256 go1.26.6.darwin-arm64.pkg
# expect 477fb579ba85bbfd44120a0a51068bfba99300968e1d9df35d9d89e316a38733 (published at https://go.dev/dl/)
# installer(8) requires -target (it is not defaulted); / selects the booted volume
sudo installer -pkg go1.26.6.darwin-arm64.pkg -target /
go version             # expect go1.26.6 darwin/arm64
./scripts/vulncheck.sh
./scripts/check-all-except-integration-tests.sh
```

And another example, on the same machine, but for a [Lima](https://lima-vm.io/)-provided Ubuntu VM installation (would be the same for any `arm64` Linux host or guest OS):

```bash
curl -fsSLO https://go.dev/dl/go1.26.6.linux-arm64.tar.gz
sha256sum go1.26.6.linux-arm64.tar.gz
# expect d0507e9e9d7fe012aae570108cbd76c15de879e17130ab8cb90d4d7445cb1f2e (published at https://go.dev/dl/)
# Remove the old tree first: tar -x unions files rather than replacing the target,
# so a stale file from 1.26.5 would otherwise linger silently under /usr/local/go.
# This is the sequence go.dev/doc/install prescribes for Linux upgrades.
sudo rm -rf /usr/local/go
sudo tar -C /usr/local -xzf go1.26.6.linux-arm64.tar.gz
go version             # expect go1.26.6 linux/arm64
./scripts/vulncheck.sh
./scripts/check-all-except-integration-tests.sh
```

### When the vulnerability scan fails on a dependency

OSV-Scanner fails the scan when a known advisory affects a dependency version declared in any `go.mod` or npm lockfile in the repository, whether or not any code reaches it. Its report lists each manifest with the affected packages and versions, the advisories and the minimal fix version for each.

- **A fixed version exists:** raise the dependency in that manifest. For a module outside the workspace, that is `GOWORK=off go -C <module> get <dependency>@<fixed version> && GOWORK=off go -C <module> mod tidy`, the same route `./scripts/tools-audit.sh` prints for a tool bump.
- **No fixed version exists yet:** accept the advisory with an ignore entry in an `osv-scanner.toml` beside that manifest, giving its `id`, a `reason` and an `effectiveUntil` date, after which the scan fails again. See [OSV-Scanner's configuration](https://google.github.io/osv-scanner/configuration/).

### When the vulnerability scan fails on the Go standard library

`govulncheck` checks both the published modules' dependencies and the standard library of whichever Go toolchain runs the scan. The `Found in:` line of a finding tells you which case you have. A module path such as `golang.org/x/crypto@v0.32.0` is a dependency, fixed in the affected module's `go.mod`. `Standard library` with a version like `crypto/tls@go1.26.4` means the flaw is in the machine's Go toolchain, which no repository file declares or can fix, and which never reaches consumers - the SDK ships as source, so their binaries carry their own toolchain's standard library. A concrete example of hitting this was [GO-2026-5856](https://pkg.go.dev/vuln/GO-2026-5856) ([CVE-2026-42505](https://www.cve.org/CVERecord?id=CVE-2026-42505)), where scans running with go1.26.4 failed until the machine's toolchain moved to go1.26.5 with no repository change needed.

Nothing here pins a build toolchain (we have directives that set a consumer floor, in respect of what we publish to users - see [`decisions.md`](decisions.md)) and Go only [switches toolchains](https://go.dev/doc/toolchain) when a version is named explicitly, so the remedy is to name one, choosing how long it should stick:

- **One run:** prefix the command, for example `GOTOOLCHAIN=go1.26.5 ./scripts/vulncheck.sh`. The toolchain is downloaded (checksum-verified) and used for that invocation only, with nothing persisted. Good for confirming a diagnosis, and later plain runs remain on the installed Go.
- **Machine-wide until removed:** `go env -w "GOTOOLCHAIN=$(curl -fsSL 'https://go.dev/VERSION?m=text' | head -n 1)+auto"` resolves the newest release and writes it to your user-level Go environment file (located by `go env GOENV`), governing every go command you run anywhere. Remove it with `go env -u GOTOOLCHAIN` once you have done the actual upgrade below, as the setting outlives Go installations and would keep forcing the older version.
- **The actual upgrade:** install a Go at or beyond the `Fixed in:` version via your original install channel. For the official distribution that means running the newest installer from [go.dev/dl](https://go.dev/dl/), which replaces `/usr/local/go` (Go has no self-update command).

**CI needs no action**: the `vulnerabilities-check` job resolves `go-version: stable` against GitHub's [go-versions manifest](https://github.com/actions/go-versions/blob/main/versions-manifest.json) on every run, so it picks up a fixed release as soon as the manifest lists it, typically within a day or two.

Do not commit a `toolchain` line to `go.work` or a `go.mod` in response: under the default `GOTOOLCHAIN=auto` it would hoist the CI matrix's consumer version floor leg onto the newer toolchain, ending the proof that the published floor still builds, and it would be a convention change requiring a [`decisions.md`](decisions.md) entry.

### Upgrading the pinned Supabase CLI

Integration tests run against a version-pinned Supabase CLI release, fetched and SHA-256-verified by [`scripts/integration-test.sh`](scripts/integration-test.sh) on first use. That script is the single source of truth for the pin: `SUPABASE_CLI_VERSION` plus the three `cli_sha256` values for the platforms the CLI's native runtime supports (Linux on `amd64` and `arm64`, macOS on `arm64`). A bump touches only that one file and is applied by:

```bash
./scripts/upgrade-to-latest-supabase-cli.sh
```

It discovers the latest release from the version tags on [supabase/cli](https://github.com/supabase/cli), fetches that release's published `checksums.txt` and rewrites `SUPABASE_CLI_VERSION` and the three `cli_sha256` values in lockstep, each checksum looked up by its archive name. It is idempotent: when the pin already matches the latest release it reports that and changes nothing. After a bump, review the [release notes](https://github.com/supabase/cli/releases) for anything affecting [`integration-testing/supabase/config.jsonc`](integration-testing/supabase/config.jsonc) and for changes to the stack backend's commands the script runs (`start`, `status --env` and `stack destroy`), since that backend is experimental. Then run the integration tests to prove the new pin fetches, verifies and starts the stack:

```bash
./scripts/integration-test.sh
```
