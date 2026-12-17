# vercel-env

Env var evidence and teardown read-backs for Vercel/Supabase dashboard arms. Names, counts and
sha256 prefixes only; no value is ever printed. Run from the linked project dir or pass `--cwd`.

```bash
E="node tools/vercel-env/env.mjs"
$E counts --cwd <app-dir> --names                    # production=18 preview=18 development=18 (+ names)
$E snap r1-post --out $EVIDENCE/snaps --cwd <app-dir> # <label>.<env>.tsv: NAME<TAB>sha256[:12]; pulled file removed
$E watch --out $EVIDENCE/watch.log --interval 8 --cwd <app-dir> &   # "13:04:26Z production=18 ..."
touch $EVIDENCE/watch.log.stop                       # stop (or --stop-file PATH)
tools/vercel-env/teardown-check.sh --prefix ot04 --ref <supabase-ref> [--team <slug>] [--no-installations]
```

- `--pattern RE` changes the name filter (default `SUPABASE|POSTGRES`).
- `teardown-check.sh` exits 1 if `vercel project ls`, `vercel integration installations` or
  `GET /v1/projects` (via `sx SUPABASE_ACCESS_TOKEN`) show anything starting with the prefix, or a
  `--ref` still answers 200; an API error is a failure, not a pass. `--no-installations` also fails
  on any listed installation (an empty installation has no prefixed name).
- Fixture caveat: `fixtures/env-ls.txt` has fake names and was shaped from the OT04 captures
  (header `name value environments created`; value shows the type, created an age like `6m ago`); the
  parser takes the first cell as the name, the last as the age and finds the environments cell by
  content. Re-check it against `vercel env ls` output if the CLI changes its table.

Tests: `node --test` (parser against the fixture, digests, watcher stop, `snap` and `teardown-check.sh`
through stub binaries). `VERCEL_BIN` (default `vercel`) and, for `teardown-check.sh`, `SUPABASE_API`
(default `https://api.supabase.com`) let the tests swap in stubs. The probe app these scripts were built for is
`experiments/org-transfer/ot04-app` (README there).
