# Supabase Changelog

## Edge Functions: Skip unchanged deploys

2026-12-14 · Improvement · Edge Functions · [supabase.com/changelog/edge-functions-skip-unchanged-deploys](https://supabase.com/changelog/edge-functions-skip-unchanged-deploys)

Edge Functions deploys through the Management API now skip unchanged functions, so redeploys finish faster. A new source_sha256 field tracks source changes. Use `?forceBundle=true` to force a rebuild.

---

## Realtime Replay is generally available

2026-12-11 · New Feature · Realtime · [supabase.com/changelog/realtime-replay-ga](https://supabase.com/changelog/realtime-replay-ga)

Supabase Realtime Replay is generally available. Store Broadcast messages from WebSockets, the REST API, or the database for up to 72 hours. A client that opts in replays up to 100 of them on join.

---

## [Beta] Supabase Terraform provider

2026-12-11 · New Feature · supabase-terraform · [supabase.com/changelog/supabase-terraform-provider-beta](https://supabase.com/changelog/supabase-terraform-provider-beta)

The Supabase Terraform provider is now in Beta and maintained by the Supabase SDK team. v1.12.0 is the first feature release under Supabase ownership. Existing configurations keep working.

---

## [Private Alpha] Database Token Access for Trusted Partners

2026-12-09 · New Feature · Platform, Database · [supabase.com/changelog/database-token-access-trusted-partners](https://supabase.com/changelog/database-token-access-trusted-partners)

Trusted Partner OAuth integrations can now connect to your Supabase database with their own role and a short-lived token instead of your database password. Database Token Access is invite only.

---

## [Public Alpha] Scoped access for OAuth apps

2026-12-08 · New Feature · Platform, Studio · [supabase.com/changelog/scoped-access-oauth-apps-public-alpha](https://supabase.com/changelog/scoped-access-oauth-apps-public-alpha)

Limit an OAuth app to the people and projects that need it. Any member can authorize it with their own role, and people can choose which projects it can reach. Currently in public alpha.

---

## Supabase Storage: Versioning (Public Alpha)

2026-12-01 · New Feature · Storage, supabase-js · [supabase.com/changelog/object-versioning-lifecycle-policies](https://supabase.com/changelog/object-versioning-lifecycle-policies)

Supabase Storage now supports Object Versioning and Lifecycle Policies in public alpha. Turn on versioning for a bucket to recover overwritten or deleted files.

---

## Breaking Change: First official release of the Kotlin SDK moves supabase-kt to io.supabase (public alpha)

2026-12-01 · Breaking Change · supabase-kt · [supabase.com/changelog/supabase-kt-v4-alpha](https://supabase.com/changelog/supabase-kt-v4-alpha)

supabase-kt is now an official Supabase SDK. Its first official release, v4, moves to the io.supabase Maven group and package. The API is the same. Nothing changes until you upgrade.

---

## Data API: Faster JWT verification

2026-11-27 · Improvement · Data APIs · [supabase.com/changelog/data-api-faster-jwt-verification](https://supabase.com/changelog/data-api-faster-jwt-verification)

The Data API now verifies ES256-signed JWTs about nine times faster, cutting verification time by about 89%. Available in all regions. Upgrade your project to get it.

---

## Breaking Change: supabase-swift v3 public alpha with typed queries

2026-11-25 · Breaking Change · supabase-swift · [supabase.com/changelog/supabase-swift-v3-alpha](https://supabase.com/changelog/supabase-swift-v3-alpha)

supabase-swift v3 public alpha adds typed database queries and one API shape across every module. Nothing changes until you upgrade. Check the changes the compiler misses.

---

## Saved views in Unified Logs

2026-11-25 · New Feature · Studio · [supabase.com/changelog/unified-logs-saved-views](https://supabase.com/changelog/unified-logs-saved-views)

Save and reuse filter combinations in Unified Logs from the sidebar, with built-in presets for errors, failed requests, and database health.

---

## supabase init creates config.jsonc for new projects

2026-11-23 · Improvement · CLI · [supabase.com/changelog/supabase-cli-config-jsonc-default](https://supabase.com/changelog/supabase-cli-config-jsonc-default)

Since CLI v3.4.0, supabase init creates config.jsonc for new projects, with editor validation and autocomplete. Existing projects keep config.toml and nothing changes for them.

---

## Add custom OIDC providers for third-party auth from the Dashboard

2026-11-17 · New Feature · Studio, Auth · [supabase.com/changelog/custom-oidc-third-party-auth](https://supabase.com/changelog/custom-oidc-third-party-auth)

Register any OIDC provider for third-party auth from the Dashboard. Add its issuer URL on the Third-Party Auth page, and manage or delete custom issuers added through the Management API.

---

## Merging a branch now requires Production Branches read-write

2026-11-16 · Breaking Change · Dev Workflows, Platform · [supabase.com/changelog/branch-merge-requires-production-write](https://supabase.com/changelog/branch-merge-requires-production-write)

Merging a Supabase branch through the Management API or MCP now requires a scoped access token with Production Branches read-write. Development-only tokens get a permission error.

---

## Backup sign-in options for Supabase accounts

2026-11-13 · Improvement · Studio · [supabase.com/changelog/account-backup-sign-in](https://supabase.com/changelog/account-backup-sign-in)

Supabase accounts get two backup ways to sign in: a password for accounts that use GitHub, ChatGPT, or another OAuth provider, and MFA recovery codes. Set them up in Account Security.

---

## Correlated Logs

2026-11-10 · Improvement · Observability, Studio, Auth, CLI · [supabase.com/changelog/53230-correlated-logs](https://supabase.com/changelog/53230-correlated-logs)

Connect logs by request, trace, or user in Studio. CLI v3 adds a terminal log explorer, filters, JSON exports, and SQL queries.

---

## Faster, predictive search for Supabase Docs and Knowledge Base

2026-11-06 · Improvement · documentation · [supabase.com/changelog/docs-search-improvements](https://supabase.com/changelog/docs-search-improvements)

Search on Supabase Docs and the Knowledge Base now shows results as you type, handles typos and partial words, and offers Ask AI when nothing matches.

---

## Breaking Change: supabase-flutter v3 brings type safety to the whole API surface

2026-11-06 · Breaking Change · supabase-flutter · [supabase.com/changelog/supabase-flutter-v3](https://supabase.com/changelog/supabase-flutter-v3)

supabase-flutter v3 types queries, functions, realtime, and auth, and changes v2 behavior. Nothing changes until you upgrade. Follow the migration guide and check the changes the compiler misses.

---

## Breaking Change: Supabase CLI v3 is local by default and confirms hosted changes

2026-11-04 · Breaking Change · CLI · [supabase.com/changelog/supabase-cli-v3](https://supabase.com/changelog/supabase-cli-v3)

Supabase CLI v3 targets your local stack by default, asks before it changes a hosted project, and removes deprecated commands. Update your CI before you upgrade, or pin v2.

---

## Upgrade Postgres to fix local time for Vancouver, Edmonton, and Casablanca

2026-10-30 · Bug Fix · Database · [supabase.com/changelog/tzdata-local-time-vancouver-edmonton-casablanca](https://supabase.com/changelog/tzdata-local-time-vancouver-edmonton-casablanca)

Older Supabase Postgres versions return wrong local times for America/Vancouver, America/Edmonton, and Africa/Casablanca. Upgrade to 15.19.0.003 or 17.11.0.003 or later to fix it.

---

## [Public Beta] Supabase Knowledge Base

2026-10-23 · New Feature · documentation · [supabase.com/changelog/kb-launch](https://supabase.com/changelog/kb-launch)

The Supabase Knowledge Base is live in public beta at supabase.com/kb. It hosts troubleshooting and migration guides for developers and their agents.

---

## OpenTelemetry traces and metrics in the Supabase .NET SDK

2026-10-14 · New Feature · supabase-dotnet · [supabase.com/changelog/dotnet-opentelemetry-support](https://supabase.com/changelog/dotnet-opentelemetry-support)

The .NET SDK now emits traces and metrics for Auth, Postgrest, Storage, and Functions. Collect them with OpenTelemetry and export to any observability backend.

---

## An outdated subset of TLS 1.2 ciphers will be disabled on project HTTP APIs

2026-10-12 · Breaking Change · Auth, Data APIs, Storage, Realtime, Edge Functions · [supabase.com/changelog/cbc-tls-ciphers-deprecated](https://supabase.com/changelog/cbc-tls-ciphers-deprecated)

Supabase will be disabling a subset of TLS 1.2 ciphers on project HTTP APIs on November 10, 2026. Clients that don't support modern standards (<0.0001% of Supabase traffic) will fail to connect.

---

## ASP.NET Core dependency injection for the Supabase .NET SDK

2026-10-12 · New Feature · supabase-dotnet · [supabase.com/changelog/dotnet-dependency-injection-extension](https://supabase.com/changelog/dotnet-dependency-injection-extension)

The .NET SDK now ships an ASP.NET Core dependency injection package. A single method registers the main client and all sub-clients, so you don't have to wire it up by hand.

---

## The Supabase .NET SDK is now officially supported

2026-10-09 · New Feature · supabase-dotnet · [supabase.com/changelog/supabase-dotnet-official-support](https://supabase.com/changelog/supabase-dotnet-official-support)

The .NET SDK for Supabase is now officially supported. It's the recommended way to build on Supabase from any .NET platform: ASP.NET, Blazor, MAUI, Unity, Azure, and more.

---

## Status page moves to incident.io

2026-10-08 · Improvement · Website · [supabase.com/changelog/status-page-migration](https://supabase.com/changelog/status-page-migration)

status.supabase.com now runs on incident.io. Email subscribers carry over. SMS, Slack, webhook, and RSS subscribers must resubscribe; the new page supports only Email, RSS, and Slack.

---

## Scoped personal access tokens are now generally available

2026-10-06 · New Feature · Platform, Security, CLI, AI · [supabase.com/changelog/scoped-personal-access-tokens-ga](https://supabase.com/changelog/scoped-personal-access-tokens-ga)

Scoped personal access tokens are now available to everyone. Limit a token to specific projects or organizations and grant only the permissions it needs on the Management API, MCP server, and CLI.

---

## Organization invites support the No access role

2026-10-05 · Improvement · Platform, Studio, Security · [supabase.com/changelog/no-access-org-role](https://supabase.com/changelog/no-access-org-role)

Organization invites on Team and Enterprise plans now support the No access role, so admins can default new members to zero project access instead of Read-only access to every project.

---

## [Public Alpha] Supabase Go SDK

2026-10-05 · New Feature · supabase-go · [supabase.com/changelog/supabase-go-public-alpha](https://supabase.com/changelog/supabase-go-public-alpha)

The official Supabase Go SDK v0.1.0-alpha.1 is in public alpha. Its initial feature set lets your backend verify end-user access tokens and query your database as that user under Row Level Security.

---

## Framework adapters in @supabase/server are deprecated

2026-10-05 · Deprecation · supabase-server · [supabase.com/changelog/supabase-server-adapters-deprecated](https://supabase.com/changelog/supabase-server-adapters-deprecated)

The Hono, H3, Elysia, and NestJS adapters in @supabase/server are deprecated and will be removed on December 1, 2026. Move to the framework bridges in the frameworks guide.

---

## [Private Alpha] Multigres: operating system for Postgres

2026-10-01 · New Feature · Database, Multigres · [supabase.com/changelog/multigres-private-alpha](https://supabase.com/changelog/multigres-private-alpha)

Run Supabase with multi-AZ high availability (HA), automatic failover, and scalable connection pooling. Multigres is now in Private Alpha for selected Pro, Team, and Enterprise organizations.

---

## OrioleDB is now in Public Beta with paid plans and paid features

2026-10-01 · Policy · Database, Studio, CLI, Auth, Storage, Realtime, Edge Functions · [supabase.com/changelog/orioledb-public-beta](https://supabase.com/changelog/orioledb-public-beta)

OrioleDB is now in Public Beta. Create OrioleDB projects on Free, Pro, Team, and Enterprise plans, with paid features and standard Postgres pricing. Existing alpha projects don't change.

---

