-- The same rows through GraphQL (pg_graphql), signed in as carol
select set_config('request.jwt.claims', json_build_object('sub', (select id from auth.users where email = 'carol@example.com'), 'role', 'authenticated')::text, true);
set local role authenticated;
select graphql.resolve($$ { purchase_requestsCollection { edges { node { item vendor amount status } } } } $$) as graphql_result;
