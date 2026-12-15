---
slug: edge-functions-skip-unchanged-deploys
published: 2026-12-14
change_type: improvement
affected_products:
  - Edge Functions
page: https://supabase.com/changelog/edge-functions-skip-unchanged-deploys
---

# Edge Functions: Skip unchanged deploys

The Management API `/deploy` endpoint now checks whether a function's source changed before it processes the bundle. If nothing changed, the endpoint returns early and skips vendor fetching, compression, and saving the bundle. Redeploying unchanged functions is faster, which helps projects that redeploy many functions often.

Function metadata has a new `source_sha256` field. It differs from the existing `ezbr_sha256` which is only calculated after the bundle is built and compressed, so a different platform (CLI, API, or Branching) doesn't always give the same checksum. Instead, the `source_sha256` is calculated only from the source files and the function metadata, so the same code always gives the same value. 
To check whether a function's source changed, use `source_sha256` and not `ezbr_sha256`.

A function is skipped when its source matches the stored `source_sha256`, so the first deploy after this release still bundles and stores the value.
Because unchanged source is skipped, a function whose vendor imports don't specify an exact version, such as `npm:@supabase/server` (which resolves to the latest release), is not rebundled on redeploy and keeps the dependency versions from its last bundle. To pick up newer versions, pin an exact vendor version (for example `npm:@supabase/server@^1`) or deploy with [`/deploy?forceBundle=true`](https://api.supabase.com/api/v1#tag/edge-functions/POST/v1/projects/{ref}/functions/deploy.query.forceBundle).

On `/deploy`, the function version only increases when the source changes or when you set `forceBundle=true`. When it happens, the function is bundled and the response returns the new `source_sha256` and version, as before.
