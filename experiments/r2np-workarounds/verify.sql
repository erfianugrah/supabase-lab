-- r2np-workarounds: what a data branch carries. Run on the branch (and the source for comparison).
select phase, count(*), md5(string_agg(payload, '' order by id)) as md5, min(at), max(at) from public.r2np_marker group by phase order by phase;
select jobname, schedule, active from cron.job;
select count(*) as ticks, min(at), max(at) from public.cron_ticks;
select id, email, email_confirmed_at is not null as confirmed from auth.users;
select bucket_id, name, metadata->>'size' as size from storage.objects;
select pg_is_in_recovery(), now(), current_setting('server_version');
