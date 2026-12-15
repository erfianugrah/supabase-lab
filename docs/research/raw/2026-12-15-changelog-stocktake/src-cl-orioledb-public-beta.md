---
slug: orioledb-public-beta
published: 2026-10-01
change_type: policy
affected_products:
  - Database
  - Studio
  - CLI
  - Auth
  - Storage
  - Realtime
  - Edge Functions
page: https://supabase.com/changelog/orioledb-public-beta
---

# OrioleDB is now in Public Beta with paid plans and paid features

[OrioleDB](https://supabase.com/docs/guides/database/orioledb) is now in Public Beta. You can create OrioleDB projects on the Pro, Team, and Enterprise plans, not only Free. These projects get the same paid features as other Supabase projects, with the exceptions listed below. OrioleDB projects are billed the same as standard Postgres projects.

Public Beta is for testing. We don't recommend OrioleDB for production workloads yet, and it has no SLA.

## What's new

- You can create OrioleDB projects in organizations on paid plans, and upgrade an organization that has OrioleDB projects to a paid plan.
- OrioleDB projects support compute and disk resizing, pause and restore, Postgres version upgrades, [read replicas](https://supabase.com/docs/guides/platform/read-replicas), and scheduled backups.
- New OrioleDB projects run [OrioleDB beta18](https://github.com/orioledb/orioledb/releases/tag/beta18) on Postgres 17.11.
- The dashboard labels OrioleDB as Public Beta.
- The [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) no longer requires `--experimental` to start a local project with OrioleDB.

## How to use it

You choose OrioleDB when you create a project. You can't add OrioleDB to an existing project or remove it later.

1. [Create a new Supabase project](https://supabase.com/dashboard/new/_).
1. Expand **Advanced Configuration**.
1. Under **Postgres Type**, select **Postgres with OrioleDB**.
1. Finish creating the project.

For local development, run:

```bash
supabase init --use-orioledb
```

## Limitations in Public Beta

- Point-in-Time Recovery (PITR) isn't available for OrioleDB projects.
- Restoring a backup to a new project isn't available for OrioleDB projects.
- Native B-tree indexes give the best performance. Other index types, including [pgvector](https://supabase.com/docs/guides/database/extensions/pgvector) HNSW indexes, run through an experimental bridge.
- The OrioleDB image doesn't include `plv8`, `plls`, `plcoffee`, or `timescaledb-apache`.

Read the full list of [OrioleDB limitations](https://www.orioledb.com/docs/usage/getting-started#current-limitations) before you choose it for a project.

## Existing OrioleDB alpha projects

We don't move existing alpha projects to the Public Beta. They keep running as they are.

## Local development (CLI) and standalone OrioleDB images

These changes come from the `supabase/postgres` image `17.11.0.001-orioledb` and later. They apply to:

- Local projects created with `supabase init --use-orioledb` on [Supabase CLI](https://supabase.com/docs/guides/local-development) v2.119.0 or later. The CLI sets `db.orioledb_version` in `supabase/config.toml` (previously `experimental.orioledb_version`, now deprecated).
- Anyone running the standalone `supabase/postgres` OrioleDB image directly.

OrioleDB isn't part of the [self-hosted Supabase](https://supabase.com/docs/guides/self-hosting) stack yet.

What changed in the image:

- Postgres moves from 17.9 to 17.11 (OrioleDB patch set 20 to 22).
- The OrioleDB extension moves from beta16 to beta18. beta18 bumps the extension SQL version to 1.10 and the WAL format from version 19 to 20. Read the [beta18 release notes](https://github.com/orioledb/orioledb/releases/tag/beta18).
- The image sets `output_plugin_libraries = 'pgoutput, test_decoding, wal2json'`. The Postgres 17.11 build for OrioleDB only loads logical decoding output plugins on this list. Add the same line if you maintain your own `postgresql.conf`.

## Why we built this

OrioleDB is an alternative storage engine for Postgres. It replaces the default heap storage through the Table Access Method interface. Old row versions go to an undo log instead of staying in the table, so Postgres reclaims dead rows without VACUUM. OrioleDB also uses 64-bit transaction IDs, which removes transaction ID wraparound.

Your project is still Postgres. You keep the same SQL, the same connection string, and the same Auth, [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security), and client libraries.

In a benchmark derived from TPC-C on an 8XL compute instance (32 vCPU, 128 GiB RAM), with a data set larger than memory, OrioleDB completed about 1.8x more transactions per minute than heap storage. [See the comparison](https://dbarena.com/compare?bound=cache-exceeding&cols=supabase:8xlarge,orioledb:8xlarge). Clients connect directly over TLS on Postgres 17 with platform defaults and no think time. Results depend on the workload, so benchmark your own. Read the full [methodology](https://dbarena.com/methodology).

This workload is derived from the TPC-C Benchmark and is not comparable to published TPC-C Benchmark results, as this implementation does not comply with all requirements of the TPC-C Benchmark.
