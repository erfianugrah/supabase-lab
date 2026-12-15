# #53343 Docs: dashboard password reset still leaves the SCRAM verifier in pg_stat_statements
https://github.com/orgs/supabase/discussions/53343 2026-11-12T22:08:56Z

Hi. The KB article “Provisioning Postgres role credentials without exposing them in logs” recommends setting or rotating passwords through the Dashboard or Management API because “when there is no password statement, there is nothing to appear in a log”.

On a Free-plan test project I reset the database password in the Dashboard. Afterwards, `extensions.pg_stat_statements` contained a new entry, run by `supabase_admin`, whose stored query text includes what appears to be a SCRAM-SHA-256 verifier for the `postgres` role. Its `stats_since` closely matches the time of the reset. The entry is readable by `postgres` and `dashboard_user`. (The statement log itself showed nothing, as the article says.)

Could the docs make clear that log masking does not cover `pg_stat_statements`, and say whether the platform can avoid recording these platform-issued password statements (e.g. `pg_stat_statements.track = 'none'` for that transaction)? Is removing that single entry with `pg_stat_statements_reset(userid, dbid, queryid)` the recommended clean-up?

Thank you.
