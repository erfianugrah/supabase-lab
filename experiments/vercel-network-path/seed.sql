create table if not exists public.vnp_probe (id int primary key, v text not null);
insert into public.vnp_probe select g, md5(g::text) from generate_series(1, 10) g on conflict do nothing;
alter table public.vnp_probe enable row level security;
create policy vnp_anon_read on public.vnp_probe for select to anon using (true);
grant select on public.vnp_probe to anon;
-- what PostgREST sees as the request's client-address headers
create or replace function public.vnp_hdrs() returns json language sql stable as $$ select current_setting('request.headers', true)::json $$;
grant execute on function public.vnp_hdrs() to anon;
notify pgrst, 'reload schema';
