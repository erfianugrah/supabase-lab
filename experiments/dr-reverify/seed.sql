-- dr-reverify seed: ~300 MB of synthetic rows plus a few object kinds
create table public.dr_big (id bigint primary key, tenant int not null, payload text not null, created_at timestamptz not null default now());
create index dr_big_tenant_idx on public.dr_big (tenant);
create table public.dr_small (id serial primary key, label text not null);
insert into public.dr_small(label) select 'row-' || g from generate_series(1, 1000) g;
create view public.dr_small_v as select id, label from public.dr_small where id % 2 = 0;
create function public.dr_count() returns bigint language sql stable as $$ select count(*) from public.dr_big $$;
insert into public.dr_big select g, g % 100, repeat(md5(g::text), 26), now() from generate_series(1, 100000) g;
insert into public.dr_big select g, g % 100, repeat(md5(g::text), 26), now() from generate_series(100001, 200000) g;
insert into public.dr_big select g, g % 100, repeat(md5(g::text), 26), now() from generate_series(200001, 300000) g;
analyze public.dr_big;
select 'rows' k, count(*) v from public.dr_big;
select 'db_size_bytes' k, pg_database_size(current_database()) v;
select 'dr_big_total_bytes' k, pg_total_relation_size('public.dr_big') v;
select 'checksum' k, md5(string_agg(md5(payload), '' order by id)) v from public.dr_big where id <= 5000;
