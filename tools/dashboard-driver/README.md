# dashboard-driver

One Node CLI that attaches to a Chrome the owner already logged into (CDP, default port 9333)
and acts in vendor dashboards where no API path exists (Vercel Marketplace install, Supabase org
picker, uninstall dialogs). Node + `playwright-core` only: Bun's WebSocket times out on
`connectOverCDP`, and the Mac has no uv/Python Playwright.

```bash
(cd tools/dashboard-driver && bun install)      # installs playwright-core 1.65.2 (install only; run with node)
S="node tools/dashboard-driver/driver.mjs"      # from the repo root
$S pages                                        # index and URL (query stripped) of every tab
$S shot vercel.com /path/evidence/01.png        # then READ the png
$S text supabase.com --regex 'Resync|Error'     # matching lines of body text
$S inv vercel.com                               # visible links, buttons, testids, inputs, selects (first 150)
$S goto vercel.com https://vercel.com/<team>/~/integrations
$S viewport vercel.com 1440x1000                # 844 px hides the Settings tab and "Delete Supabase"
$S click vercel.com --role button --name Manage --exact
$S click supabase.com --text 'Resync environment variables' --exact --capture-writes
$S click vercel.com --testid save --nth 1       # also --placeholder P, --button-containing T, --last
$S sql-snippet <ref>/sql --name 'Kit 1 - x' --file q.sql   # new private SQL editor snippet
```

`sql-snippet` exists because the Management API's `/v1/snippets` only lists and reads. It picks
"Create a new snippet" from the `+` menu, waits for a new snippet id in the URL, types with
`insertText`, saves, renames the single "Untitled query" in the sidebar (it stops if there are
none or several), and fails unless both writes return `PUT .../content 200`. Read the result back
with the API afterwards (the governed starter kit's `make demo-snippets-check`).

Rules the code enforces: the URL substring must match exactly one tab (no silent fallback to tab 0);
selector strategies are exclusive (testid, role + name, text, placeholder, button-containing); URLs
are printed without query strings; `--capture-writes` lists non-GET responses whose URL contains
`supabase` or `vercel` (method, URL and status; `--capture-body` adds the first 600 characters of the
body, redacted). `--settle MS` (default 6000) is how long it waits after the click before printing
the captured writes.

## vault-fill (owner override)

```bash
$S vault-fill vercel.com --item 'Exact Item Name' --user-sel '#username' --pass-sel '#password' \
   --submit-sel 'button[type=submit]' --owner-approved
```

Reads the login item from a local `bw serve` (127.0.0.1:8087, exact item name, exactly one match)
inside the process and fills the selectors. Values are never printed. It refuses without
`--owner-approved`, and that flag is for a session where the owner asked for it: the default
(driving-browsers rule 2) is that the owner logs in. Do not use it for 2FA, captchas or payment pages.

## Tests

`node --test` (pure parts: argument parsing, selector specs, tab picking, redaction, the vault gate;
the CLI refusal is tested by spawning it). Nothing in the tests needs a browser.
