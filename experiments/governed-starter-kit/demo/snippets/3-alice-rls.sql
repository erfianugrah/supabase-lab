-- What alice (Sales, employee) sees: same table, RLS applied
select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = 'alice@example.com'), 'role', 'authenticated')::text, true);
set local role authenticated;
select item, vendor, amount, status from public.purchase_requests order by created_at;
