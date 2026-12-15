-- Who is in which department (department and role come from app_metadata)
select u.email, d.name as department, p.role
from public.profiles p
join auth.users u on u.id = p.id
join public.departments d on d.id = p.department_id
order by d.name, p.role;
