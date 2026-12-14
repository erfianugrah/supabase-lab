// RC (catalogue scale): generate a synthetic multi-tenant catalogue with RLS.
// usage: bun catalog-gen.ts <tables> > catalog.sql
// Per table: 2 helper functions, 6 policies (select, insert, update, delete,
// two extra permissive select policies by role), plus a 7th policy on every
// second table and an 8th on every 12th, so 1,200 tables give 7,900 policies
// and 2,400 + 350 shared functions = 2,750 functions.
const n = Number(process.argv[2] ?? 12);
const rowsPer = 200;
const shared = Math.round((n * 350) / 1200);
const out: string[] = [];
const p = (s: string) => out.push(s);
const t = (i: number) => `t_${String(i).padStart(4, "0")}`;

p(`create schema if not exists app;`);
p(`create table app.membership (user_id uuid, tenant_id int, role text, primary key (user_id, tenant_id));`);
p(`insert into app.membership select '00000000-0000-0000-0000-000000000001'::uuid, g, 'member' from generate_series(1,5) g;`);
p(`grant usage on schema app to authenticated;`);
p(`grant select on app.membership to authenticated;`);
for (let s = 0; s < shared; s++) {
  p(`create function app.shared_${s}(x int) returns boolean language sql stable as $$ select x % ${s + 2} >= 0 $$;`);
}
for (let i = 1; i <= n; i++) {
  const tb = `public.${t(i)}`;
  p(`create table ${tb} (id bigint generated always as identity primary key, tenant_id int not null, owner uuid, body text, created_at timestamptz default now());`);
  p(`create index on ${tb} (tenant_id);`);
  p(`insert into ${tb} (tenant_id, owner, body) select (g % 10) + 1, '00000000-0000-0000-0000-000000000001', md5(g::text) from generate_series(1, ${rowsPer}) g;`);
  p(`alter table ${tb} enable row level security;`);
  p(`grant select, insert, update, delete on ${tb} to authenticated;`);
  p(`create function app.${t(i)}_can_read(tid int) returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from app.membership m where m.tenant_id = tid and m.user_id = (select auth.uid())) $$;`);
  p(`create function app.${t(i)}_can_write(tid int) returns boolean language sql stable security definer set search_path = '' as $$ select exists (select 1 from app.membership m where m.tenant_id = tid and m.user_id = (select auth.uid()) and m.role in ('member','admin')) $$;`);
  p(`create policy sel on ${tb} for select to authenticated using (app.${t(i)}_can_read(tenant_id));`);
  p(`create policy ins on ${tb} for insert to authenticated with check (app.${t(i)}_can_write(tenant_id));`);
  p(`create policy upd on ${tb} for update to authenticated using (app.${t(i)}_can_write(tenant_id)) with check (app.${t(i)}_can_write(tenant_id));`);
  p(`create policy del on ${tb} for delete to authenticated using (app.${t(i)}_can_write(tenant_id) and owner = (select auth.uid()));`);
  p(`create policy sel_owner on ${tb} for select to authenticated using (owner = (select auth.uid()));`);
  p(`create policy sel_admin on ${tb} for select to authenticated using (exists (select 1 from app.membership m where m.tenant_id = ${tb}.tenant_id and m.user_id = (select auth.uid()) and m.role = 'admin'));`);
  if (i % 2 === 0) p(`create policy sel_shared on ${tb} for select to authenticated using (app.shared_${i % Math.max(shared, 1)}(tenant_id) and owner = (select auth.uid()));`);
  if (i % 12 === 0) p(`create policy sel_recent on ${tb} for select to authenticated using (created_at > now() - interval '30 days' and owner = (select auth.uid()));`);
}
p(`analyze;`);
console.log(out.join("\n"));
