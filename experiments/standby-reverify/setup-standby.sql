create table public.lag_probe (id bigint primary key, written_at timestamptz not null, payload text, arrived_at timestamptz not null default clock_timestamp());
