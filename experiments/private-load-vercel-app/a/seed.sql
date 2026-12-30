create table public.lab_notes (id int generated always as identity primary key, owner uuid not null, body text not null);
alter table public.lab_notes enable row level security;
create policy own_rows on public.lab_notes for select to authenticated using (owner = (select auth.uid()));
grant select on public.lab_notes to anon, authenticated;

create schema private;
create table private.ip_allow (ip inet primary key);
create function private.ip_allowed() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.ip_allow
    where ip = nullif(current_setting('request.headers', true)::json->>'cf-connecting-ip', '')::inet)
$$;
grant usage on schema private to anon, authenticated;
grant execute on function private.ip_allowed() to anon, authenticated;
create table public.lab_by_ip (id int primary key, body text);
alter table public.lab_by_ip enable row level security;
create policy by_ip on public.lab_by_ip for select to anon, authenticated using ((select private.ip_allowed()));
grant select on public.lab_by_ip to anon, authenticated;
insert into public.lab_by_ip values (1, 'ip-gated row');

create function public.echo_headers() returns json language sql stable as $$
  select current_setting('request.headers', true)::json $$;

insert into storage.buckets (id, name, public) values ('lab', 'lab', false);
create policy lab_read on storage.objects for select to authenticated using (bucket_id = 'lab');
notify pgrst, 'reload schema';
