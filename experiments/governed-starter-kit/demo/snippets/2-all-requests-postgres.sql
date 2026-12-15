-- Every purchase request, as the postgres role (bypasses RLS)
select d.name as department, u.email as requester, r.item, r.vendor, r.amount, r.status
from public.purchase_requests r
join public.departments d on d.id = r.department_id
join auth.users u on u.id = r.requester_id
order by d.name, r.created_at;
