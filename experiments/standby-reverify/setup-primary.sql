create table public.lag_probe (id bigint primary key, written_at timestamptz not null default clock_timestamp(), payload text);
insert into public.lag_probe (id, payload) select -g, 'seed' from generate_series(1,3) g;
create publication stb_pub for table public.lag_probe;
select pg_create_logical_replication_slot('stb_slot', 'pgoutput');
