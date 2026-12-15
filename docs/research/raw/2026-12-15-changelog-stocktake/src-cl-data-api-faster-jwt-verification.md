---
slug: data-api-faster-jwt-verification
published: 2026-11-27
change_type: improvement
affected_products:
  - Data APIs
page: https://supabase.com/changelog/data-api-faster-jwt-verification
---

# Data API: Faster JWT verification

The Data API verifies the JWT on every request. Verification of tokens signed with the ES256 algorithm is now about nine times faster, which reduces the verification time by about 89% in PostgREST's benchmarks.

This is available in all regions. To get it, [upgrade your project](https://supabase.com/docs/guides/platform/upgrading). You don't need to change any configuration or code.

Because of the urgency of this fix, we deployed a development release of PostgREST instead of waiting for v18. We tagged it [v17.1](https://github.com/supabase/postgrest/releases/tag/v17.1) in the Supabase PostgREST repository. It doesn't diverge from upstream PostgREST, and we'll deploy v18 once it's released upstream.
