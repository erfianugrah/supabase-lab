-- RLS status and policies on every public table
select c.relname as table_name, c.relrowsecurity as rls_on, p.policyname, p.roles, p.cmd
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
left join pg_policies p on p.schemaname = n.nspname and p.tablename = c.relname
where n.nspname = 'public' and c.relkind = 'r'
order by c.relname, p.policyname;
