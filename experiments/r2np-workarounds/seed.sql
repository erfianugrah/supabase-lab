-- r2np-workarounds seed: marker rows (phase M1), a pg_cron job, a checksum view.
create table if not exists public.r2np_marker (
  id bigint generated always as identity primary key,
  phase text not null,
  at timestamptz not null default now(),
  payload text not null
);
insert into public.r2np_marker (phase, payload)
select 'M1', md5(g::text) from generate_series(1, 1000) g;
create extension if not exists pg_cron;
create table if not exists public.cron_ticks (at timestamptz not null default now());
select cron.schedule('r2np-tick', '* * * * *', 'insert into public.cron_ticks default values');
select phase, count(*), md5(string_agg(payload, '' order by id)) from public.r2np_marker group by phase;
