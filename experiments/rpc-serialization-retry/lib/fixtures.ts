/**
 * The database objects every module uses, created as the `postgres` role (the
 * role a project owner works as) in schema `public`, which PostgREST exposes
 * to `anon`. Default privileges of the supabase/postgres image grant EXECUTE
 * on functions and the table/sequence privileges to `anon`, so nothing here
 * grants anything.
 *
 * `public.rs_attempts` is the attempt counter. A sequence is not rolled back
 * with the transaction that called `nextval`, so every entry into a function
 * that then fails still leaves a count; a table row would vanish with the
 * rollback. Functions that cannot call `nextval` (a STABLE function PostgREST
 * runs in a read-only transaction) are counted from `pg_stat_database` and the
 * server log instead.
 */
export const FIXTURES = `
create sequence public.rs_attempts;

create function public.rs_ping() returns int language sql as 'select 1';

-- RS01: raises 40001 itself, every time.
create function public.rs_raise_40001() returns void language plpgsql as $$
begin
  perform nextval('public.rs_attempts');
  raise exception 'try again' using errcode = '40001';
end $$;

-- RS01 GET arm: STABLE, so PostgREST runs it in a READ ONLY transaction where nextval is refused.
create function public.rs_get_raise_40001() returns int language plpgsql stable as $$
begin
  raise exception 'try again' using errcode = '40001';
end $$;

-- Raises 40001 on the first k entries (counted by the sequence), then returns the entry number.
-- The caller resets the sequence before a trial.
create function public.rs_flaky(k int) returns bigint language plpgsql as $$
declare n bigint;
begin
  n := nextval('public.rs_attempts');
  if n <= k then
    raise exception 'try again' using errcode = '40001';
  end if;
  return n;
end $$;

-- RS04: any SQLSTATE the caller names.
create function public.rs_raise(code text) returns void language plpgsql as $$
begin
  perform nextval('public.rs_attempts');
  raise exception 'try again' using errcode = code;
end $$;

-- RS04: PostgREST's custom-error form (SQLSTATE PGRST, JSON message and detail).
create function public.rs_raise_pgrst() returns void language plpgsql as $$
begin
  perform nextval('public.rs_attempts');
  raise sqlstate 'PGRST' using
    message = '{"code":"RS402","message":"custom body","details":"quota","hint":"retry later"}',
    detail = '{"status":402,"headers":{"X-Rs":"1"}}';
end $$;

-- RS04: the same 40001 raise, caught inside the function and re-raised as a PostgREST HTTP-status code.
create function public.rs_wrap_catch() returns void language plpgsql as $$
begin
  perform nextval('public.rs_attempts');
  begin
    raise exception 'try again' using errcode = '40001';
  exception when serialization_failure then
    raise exception 'conflict, caller should retry' using errcode = 'PT409';
  end;
end $$;

-- RS03: rows the functions lock before raising.
create table public.rs_rows (id int primary key, v int not null default 0);
insert into public.rs_rows select g, 0 from generate_series(1, 10) g;

create function public.rs_share_raise() returns void language plpgsql as $$
begin
  perform 1 from public.rs_rows where id between 1 and 10 for share;
  perform nextval('public.rs_attempts');
  raise exception 'try again' using errcode = '40001';
end $$;

create function public.rs_keyshare_raise() returns void language plpgsql as $$
begin
  perform 1 from public.rs_rows where id between 1 and 10 for key share;
  perform nextval('public.rs_attempts');
  raise exception 'try again' using errcode = '40001';
end $$;

create function public.rs_share_flaky(k int) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform 1 from public.rs_rows where id between 1 and 10 for share;
  n := nextval('public.rs_attempts');
  if n <= k then
    raise exception 'try again' using errcode = '40001';
  end if;
  return n;
end $$;

-- RS04: genuine serialization failures between two concurrent requests.
create table public.rs_acct (id int primary key, bal int not null);
insert into public.rs_acct values (1, 50), (2, 50);

-- Write skew: both calls read both rows, then each updates its own row. Under SERIALIZABLE the second to commit fails with 40001.
create function public.rs_skew(p_id int, p_nap float8) returns text language plpgsql
  set default_transaction_isolation = 'serializable' as $$
declare n bigint; tot int;
begin
  n := nextval('public.rs_attempts');
  select sum(bal) into tot from public.rs_acct;
  perform pg_sleep(p_nap);
  update public.rs_acct set bal = bal - 1 where id = p_id;
  return n || ':' || tot || ':' || current_setting('transaction_isolation');
end $$;

-- Concurrent update: a REPEATABLE READ update of a row another session changed after this snapshot fails with 40001.
create function public.rs_rr_update(p_id int) returns text language plpgsql
  set default_transaction_isolation = 'repeatable read' as $$
declare n bigint;
begin
  n := nextval('public.rs_attempts');
  perform 1 from public.rs_acct where id = p_id;
  update public.rs_acct set bal = bal + 1 where id = p_id;
  return n || ':' || current_setting('transaction_isolation');
end $$;
`;
