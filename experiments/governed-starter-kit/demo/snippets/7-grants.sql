-- What anon and signed-in users may do, table by table and column by column
select table_name, grantee, privilege_type, null as column_name
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated')
union all
select table_name, grantee, privilege_type, column_name
from information_schema.column_privileges
where table_schema = 'public' and grantee in ('anon', 'authenticated')
  and privilege_type in ('INSERT', 'UPDATE')
order by table_name, grantee, privilege_type, column_name;
