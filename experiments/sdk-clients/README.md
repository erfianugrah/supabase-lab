# sdk-clients

Launch Week 16 ("Official Supabase SDKs", blog dated 2026-12-11) client
checks: the Go SDK alpha (GO01, GO02) and supabase-py v3 against v2 (PY01).
Swift, Flutter and Kotlin are out of scope (plan: "Not planned"; toolchain
cost). Plan: `docs/research/2026-12-15-lw16-test-plan.md`; claims and sources:
`docs/research/raw/2026-12-15-lw16/sdks-terraform.md` section 6 and the `src-go-*`
and `src-py-MIGRATION.md` copies beside it.

## Layout

- `tests/sdk01-go-python.ts` - one self-provisioning module (`SDK01`). It
  creates one `sdk-lw16-` project in the org passed as `PVLAB_ORG_PRO` (the
  Team-plan lab org by lab default), ap-southeast-1, default compute, no
  add-ons, builds the schema, runs the arms and deletes the project in
  `finally`, then deletes any other `sdk-lw16-` project it finds.
- `go/` - the Go program (`main.go`, subcommands `main`, `expiry`, `storage`)
  against `github.com/supabase/supabase-go` v0.1.0-alpha.9. `go/_gap/` is a
  program that is expected NOT to compile (GO02). The harness builds the
  binary into the gitignored evidence dir and removes it when the run ends;
  nothing compiled stays in the tree.
- `py/cases.py` - the Python cases, run under five venvs: supabase 2.34.1,
  2.34.2, 3.0.0a3, 3.0.0a4, 3.0.0a5 (`make venvs`; stdlib `venv` on Python
  3.13, nothing installed globally). The guide's claims are judged on 3.0.0a3
  against 2.34.1; the other columns show whether later alphas changed them.
- `lib/sdk.ts` (+ test) - output-line parsing and measurement folding.
- `evidence/<stamp>/` (gitignored) - raw logs per Go and Python run, the edge
  log capture, the run artifact. `evidence/sdk-lw16-progress.md` is the
  running log of one session.

## Run

```
sx SUPABASE_ACCESS_TOKEN -- env PVLAB_ORG_PRO=<team-org-slug> make probe ARMS=GO01,PY01,GO02
make cleanup     # safety net: deletes sdk-lw16- projects by name prefix
make publish-evidence RUN=evidence/<stamp>/SDK01/run-<ts>.json   # redacted copy into out/<date>/
```

`ARMS` selects a subset. About 25 minutes: the GO01 expiry check waits out the
shortest JWT lifetime the project accepts.

## Arms

| Arm | Claim | Method |
| --- | --- | --- |
| GO01 | Backend verifies a user token with `GetClaims`, then queries as that user so RLS applies; Auth Admin API covered | Admin create two users, password sign-in, `GetClaims` valid / tampered / expired, `postgrest.Collect` with `WithAccessTokenProvider`, controls |
| PY01 | v3 migration guide's silent changes | Same cases under v2 and v3 venvs; counting httpx client, SDK-free reads and the edge log as observers |
| GO02 | Storage, Functions and Realtime "come in later releases" | Compile check, package list, `net/http` fallback with RLS on `storage.objects` |

Results and the figures: `RUNLOG.md`.
