-- Roles and one table, created on the primary and carried to the standbys by
-- the base backup. `anon` can use the schema but read nothing, so a request
-- whose token PostgREST refuses is never served as anonymous: it is a 401.
create role anon nologin;
create role authenticated nologin;
create role authenticator login noinherit password 'authenticator';
grant anon, authenticated to authenticator;

create schema api;
create table api.items (
  id bigint generated always as identity primary key,
  note text not null default ''
);
insert into api.items (note) select 'seed ' || g from generate_series(1, 10) g;

grant usage on schema api to anon, authenticated;
grant select, insert on api.items to authenticated;
grant usage on sequence api.items_id_seq to authenticated;
