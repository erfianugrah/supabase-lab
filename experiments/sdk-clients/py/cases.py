"""PY01: the supabase-py v3 migration guide's silent changes, run against one
hosted project. The same file runs under a v2 venv and a v3 venv; every case
prints one JSON object per line and the TypeScript harness (../tests) compares
the two.

Environment (never printed): SDK_URL, SDK_PUBLISHABLE_KEY, SDK_SECRET_KEY,
SDK_RUN. Argument: --nf-table <name>, the per-SDK scratch table for the
unfiltered-write proof (its name is what the edge log is searched for).

Independent observers, so a claim never rests on the SDK under test alone:
  - a counting httpx client handed to the SDK records every request it sends;
  - `raw_*` helpers read the table over plain httpx (no SDK) before and after;
  - the harness reads the project's edge log afterwards (by table name).
"""

from __future__ import annotations

import argparse
import importlib.metadata as md
import json
import os
import sys
import uuid

import httpx

URL = os.environ["SDK_URL"].rstrip("/")
PUB = os.environ["SDK_PUBLISHABLE_KEY"]
SECRET = os.environ["SDK_SECRET_KEY"]
RUN = os.environ.get("SDK_RUN", "x")
VERSION = md.version("supabase")
V3 = VERSION.startswith("3")
TABLE = "py01_t"


def emit(_name: str, /, **fields) -> None:
    # _name is positional-only: cases pass `case=` as a field (run 1 crashed on
    # `emit() got multiple values for argument 'case'`).
    fields["id"] = f"PY01-{_name}"
    fields["sdk"] = VERSION
    print(json.dumps(fields, default=str), flush=True)


class Counter:
    """Records every request an httpx client sends through it."""

    def __init__(self) -> None:
        self.reqs: list[dict] = []

    def on_request(self, request: httpx.Request) -> None:
        self.reqs.append({"method": request.method, "scheme": request.url.scheme, "path": request.url.path, "query": request.url.query.decode()[:120], "status": None})

    def on_response(self, response: httpx.Response) -> None:
        for r in reversed(self.reqs):
            if r["status"] is None and r["method"] == response.request.method and r["path"] == response.request.url.path:
                r["status"] = response.status_code
                break

    def client(self, **kw) -> httpx.Client:
        return httpx.Client(event_hooks={"request": [self.on_request], "response": [self.on_response]}, timeout=30, **kw)

    def mark(self) -> int:
        return len(self.reqs)

    def since(self, mark: int) -> list[str]:
        return [f"{r['method']} {r['scheme']} {r['path'].removeprefix('/rest/v1/')}?{r['query']} -> {r['status']}".rstrip("? ") for r in self.reqs[mark:]]


def make_client(key: str, counter: Counter, url: str = URL, **kw):
    from supabase import create_client

    http = counter.client()
    if V3:
        return create_client(url, key, http_session=http, **kw)
    from supabase.lib.client_options import SyncClientOptions

    return create_client(url, key, options=SyncClientOptions(httpx_client=http, **kw))


# Plain httpx, no SDK: the independent reader and the seeder.
def raw(method: str, table: str, params: dict | None = None, body=None, key: str = SECRET):
    h = {"apikey": key, "Content-Type": "application/json", "Prefer": "return=representation"}
    r = httpx.request(method, f"{URL}/rest/v1/{table}", params=params, json=body, headers=h, timeout=30)
    try:
        data = r.json()
    except Exception:
        data = r.text[:200]
    return r.status_code, data


def raw_rows(table: str = TABLE) -> list[dict]:
    st, data = raw("GET", table, {"select": "id,body,n", "order": "id"})
    return data if isinstance(data, list) else [{"error": st, "data": data}]


def reset(table: str = TABLE, bodies=("alpha", "beta", "gamma"), n: int = 0) -> list[int]:
    raw("DELETE", table, {"id": "gt.0"})
    st, data = raw("POST", table, body=[{"body": b, "n": n} for b in bodies])
    return [r["id"] for r in data] if isinstance(data, list) else []


def attempt(fn):
    try:
        v = fn()
        return {"ok": True, "value": v}
    except BaseException as e:  # noqa: BLE001 - recording any outcome is the point
        d = {"ok": False, "exc": type(e).__name__, "module": type(e).__module__, "msg": str(e)[:240]}
        for a in ("code", "status", "details"):
            if getattr(e, a, None) is not None:
                d[a] = str(getattr(e, a))[:120]
        return d


def summarize(resp):
    if resp is None:
        return "None"
    data = getattr(resp, "data", resp)
    if isinstance(data, list):
        return f"{type(resp).__name__} data=list[{len(data)}]"
    return f"{type(resp).__name__} data={type(data).__name__}:{str(data)[:80]}"


def sig(rows: list[dict]) -> str:
    return ",".join(f"{r.get('body')}:{r.get('n')}" for r in rows if "error" not in r)


# ---------------------------------------------------------------- cases


def case_unfiltered(nf_table: str, all_table: str) -> None:
    """update()/delete() with no filter: raised before any request, or sent?"""
    for verb in ("update", "delete"):
        reset(nf_table)
        before = raw_rows(nf_table)
        ctr = Counter()
        c = make_client(SECRET, ctr)
        t = c.table(nf_table)
        m = ctr.mark()
        q = t.update({"n": 9}) if verb == "update" else t.delete()
        out = attempt(lambda: q.execute())
        sent = ctr.since(m)
        after = raw_rows(nf_table)
        emit(
            f"unfiltered-{verb}",
            table=nf_table,
            outcome="raised" if not out["ok"] else "returned",
            exc=out.get("exc"),
            msg=out.get("msg"),
            code=out.get("code"),
            requests_sent=sent,
            rows_before=len(before),
            rows_after=len(after),
            state_before=sig(before),
            state_after=sig(after),
        )

    # The documented opt-in, v3 only.
    reset(all_table)
    ctr = Counter()
    c = make_client(SECRET, ctr)
    m = ctr.mark()
    if V3:
        out = attempt(lambda: c.table(all_table).update({"n": 7}).all().execute())
        emit("update-all", table=all_table, outcome="ok" if out["ok"] else "raised", exc=out.get("exc"), requests_sent=ctr.since(m), state_after=sig(raw_rows(all_table)))
        reset(all_table)
        m = ctr.mark()
        out = attempt(lambda: c.table(all_table).delete().all().execute())
        emit("delete-all", table=all_table, outcome="ok" if out["ok"] else "raised", exc=out.get("exc"), requests_sent=ctr.since(m), rows_after=len(raw_rows(all_table)))
    else:
        out = attempt(lambda: c.table(all_table).update({"n": 7}).all())
        emit("update-all", outcome="no .all() method" if not out["ok"] else "ok", exc=out.get("exc"), msg=out.get("msg"))


def case_filter_matrix() -> None:
    """Which builders count as 'a filter' for the v3 check. Run on both."""
    ctr = Counter()
    c = make_client(SECRET, ctr)
    cases = {
        "eq": lambda t: t.update({"n": 5}).eq("body", "alpha"),
        "in_": lambda t: t.update({"n": 5}).in_("body", ["alpha", "beta"]),
        "match": lambda t: t.update({"n": 5}).match({"body": "alpha"}),
        "or_": lambda t: t.update({"n": 5}).or_("body.eq.alpha,body.eq.beta"),
        "not_.eq": lambda t: t.update({"n": 5}).not_.eq("body", "alpha"),
        "neq": lambda t: t.update({"n": 5}).neq("body", "alpha"),
        "order+limit only": lambda t: t.update({"n": 5}).order("id").limit(1),
        "range only": lambda t: t.update({"n": 5}).range(0, 0),
        "embedded-resource filter only": lambda t: t.update({"n": 5}).eq("other.name", "x"),
        "gte on id": lambda t: t.update({"n": 5}).gte("id", 0),
    }
    for name, build in cases.items():
        reset()
        before = raw_rows()
        m = ctr.mark()
        out = attempt(lambda: build(c.table(TABLE)).execute())
        sent = ctr.since(m)
        after = raw_rows()
        changed = sum(1 for a, b in zip(before, after) if a != b)
        emit(
            "filter-matrix",
            case=name,
            outcome="raised" if not out["ok"] else "returned",
            exc=out.get("exc"),
            msg=out.get("msg") if not out["ok"] and out.get("exc") != "ValueError" else (out.get("msg") or "")[:90],
            requests_sent=sent,
            rows_changed=changed,
        )


def case_write_returns() -> None:
    reset()
    ctr = Counter()
    c = make_client(SECRET, ctr)
    t = c.table(TABLE)
    ins = attempt(lambda: t.insert({"body": "w1", "n": 1}).execute())
    emit("write-insert", result=summarize(ins.get("value")) if ins["ok"] else ins)
    ins_sel = attempt(lambda: t.insert({"body": "w2", "n": 1}).select("id,body").execute())
    emit("write-insert-select", result=summarize(ins_sel.get("value")) if ins_sel["ok"] else ins_sel, rows=[r.get("body") for r in (getattr(ins_sel.get("value"), "data", None) or [])] if ins_sel["ok"] else None)
    upd = attempt(lambda: t.update({"n": 2}).eq("body", "w1").execute())
    emit("write-update", result=summarize(upd.get("value")) if upd["ok"] else upd)
    upd_sel = attempt(lambda: t.update({"n": 3}).eq("body", "w1").select("id,body,n").execute())
    emit("write-update-select", result=summarize(upd_sel.get("value")) if upd_sel["ok"] else upd_sel, rows=getattr(upd_sel.get("value"), "data", None) if upd_sel["ok"] else None)
    dele = attempt(lambda: t.delete().eq("body", "w2").execute())
    emit("write-delete", result=summarize(dele.get("value")) if dele["ok"] else dele)
    # What actually went on the wire: the Prefer header of a write.
    seen: list[str] = []

    def hook(req: httpx.Request) -> None:
        # One entry per request, in order (run 3 keyed a dict by method+path, so the
        # insert with select() overwrote the one without).
        seen.append(f"{req.method} {req.url.path.removeprefix('/rest/v1/')}{'?' + req.url.query.decode() if req.url.query else ''} prefer={req.headers.get('prefer')}")

    http = httpx.Client(event_hooks={"request": [hook]}, timeout=30)
    if V3:
        from supabase import create_client

        c2 = create_client(URL, SECRET, http_session=http)
    else:
        from supabase import create_client
        from supabase.lib.client_options import SyncClientOptions

        c2 = create_client(URL, SECRET, options=SyncClientOptions(httpx_client=http))
    attempt(lambda: c2.table(TABLE).insert({"body": "w3"}).execute())
    attempt(lambda: c2.table(TABLE).insert({"body": "w4"}).select("id").execute())
    emit("write-prefer-header", sent=seen)


def case_immutable() -> None:
    reset()
    ctr = Counter()
    c = make_client(SECRET, ctr)
    t = c.table(TABLE)
    q = t.select("id,body")
    q.eq("body", "alpha")  # return value deliberately dropped
    m = ctr.mark()
    out = attempt(lambda: q.execute())
    rows = [r["body"] for r in out["value"].data] if out["ok"] else out
    emit("immutable-dropped-return", rows_returned=rows, requests_sent=ctr.since(m))

    reset()
    base = t.select("id,body").eq("n", 0)
    ids = [r["id"] for r in raw_rows()]
    m = ctr.mark()
    r1 = attempt(lambda: base.in_("id", [ids[0]]).execute())
    r2 = attempt(lambda: base.in_("id", [ids[1]]).execute())
    emit(
        "immutable-reuse-base",
        first=[r["body"] for r in r1["value"].data] if r1["ok"] else r1,
        second=[r["body"] for r in r2["value"].data] if r2["ok"] else r2,
        requests_sent=ctr.since(m),
    )
    m = ctr.mark()
    b = t.select("id").eq("n", 0)
    attempt(lambda: b.execute())
    attempt(lambda: b.execute())
    emit("immutable-execute-twice", requests_sent=ctr.since(m))
    # not_ then eq
    m = ctr.mark()
    q2 = t.select("id,body")
    q2.not_  # noqa: B018 - property access whose effect is the question
    r = attempt(lambda: q2.eq("body", "alpha").execute())
    emit("immutable-not-property", rows=[x["body"] for x in r["value"].data] if r["ok"] else r, meaning="rows with body=alpha negated in v2, plain eq in v3", requests_sent=ctr.since(m))


def case_maybe_single() -> None:
    ctr = Counter()
    c = make_client(SECRET, ctr)
    t = c.table(TABLE)
    reset()
    for label, build in {
        "read-0-rows": lambda: t.select("id,body").eq("body", "nope").maybe_single().execute(),
        "read-1-row": lambda: t.select("id,body").eq("body", "alpha").maybe_single().execute(),
        "read-3-rows": lambda: t.select("id,body").eq("n", 0).maybe_single().execute(),
    }.items():
        out = attempt(build)
        v = out.get("value")
        emit(
            "maybe-single",
            case=label,
            outcome="raised" if not out["ok"] else ("None" if v is None else summarize(v)),
            exc=out.get("exc"),
            code=out.get("code"),
            msg=out.get("msg"),
        )
    # a multi-row write through maybe_single: committed or rolled back?
    for label, build in {
        "write-3-rows": lambda: (t.update({"n": 4}).eq("n", 0).select("id,body").maybe_single() if V3 else t.update({"n": 4}).eq("n", 0).maybe_single()).execute(),
        "write-0-rows": lambda: (t.update({"n": 4}).eq("body", "nope").select("id,body").maybe_single() if V3 else t.update({"n": 4}).eq("body", "nope").maybe_single()).execute(),
    }.items():
        reset()
        before = sig(raw_rows())
        out = attempt(build)
        v = out.get("value")
        emit(
            "maybe-single-write",
            case=label,
            outcome="raised" if not out["ok"] else ("None" if v is None else summarize(v)),
            exc=out.get("exc"),
            code=out.get("code"),
            msg=out.get("msg"),
            state_before=before,
            state_after=sig(raw_rows()),
        )


def case_http_url() -> None:
    plain = URL.replace("https://", "http://")
    # What the network does to a plain-http request, SDK-free.
    r = httpx.get(f"{plain}/rest/v1/{TABLE}?select=id&limit=1", headers={"apikey": PUB}, follow_redirects=False, timeout=30)
    emit("http-raw", status=r.status_code, location=(r.headers.get("location") or "")[:60].replace(URL.split("//")[1], "<host>"))
    ctr = Counter()
    out = attempt(lambda: make_client(PUB, ctr, url=plain))
    if out["ok"]:
        c = out["value"]
        m = ctr.mark()
        q = attempt(lambda: c.table(TABLE).select("id").limit(1).execute())
        emit("http-default", client="created", query=("ok " + summarize(q["value"])) if q["ok"] else q, requests_sent=[s.replace(URL.split("//")[1], "<host>") for s in ctr.since(m)])
    else:
        emit("http-default", client="not created", exc=out["exc"], msg=out["msg"].replace(URL.split("//")[1], "<host>"), requests_sent=[])
    if V3:
        ctr = Counter()
        out = attempt(lambda: make_client(PUB, ctr, url=plain, allow_insecure_http=True))
        if out["ok"]:
            c = out["value"]
            m = ctr.mark()
            q = attempt(lambda: c.table(TABLE).select("id").limit(1).execute())
            emit("http-allow-insecure", client="created", query=("ok " + summarize(q["value"])) if q["ok"] else {k: (str(v).replace(URL.split("//")[1], "<host>")) for k, v in q.items()}, requests_sent=[s.replace(URL.split("//")[1], "<host>") for s in ctr.since(m)])
        else:
            emit("http-allow-insecure", client="not created", exc=out["exc"], msg=out["msg"])


def case_http_default_session() -> None:
    """Same plain-http question with the SDK's own default httpx client (no injected one)."""
    from supabase import create_client

    plain = URL.replace("https://", "http://")
    host = URL.split("//")[1]
    kw = {"allow_insecure_http": True} if V3 else {}
    out = attempt(lambda: create_client(plain, PUB, **kw))
    if not out["ok"]:
        emit("http-default-session", client="not created", exc=out["exc"])
        return
    q = attempt(lambda: out["value"].table(TABLE).select("id").limit(1).execute())
    emit("http-default-session", client="created", allow_insecure_http=V3, query=("ok " + summarize(q["value"])) if q["ok"] else {k: str(v).replace(host, "<host>")[:100] for k, v in q.items() if k in ("exc", "code", "msg")})


def case_auth_types() -> None:
    ctr = Counter()
    c = make_client(SECRET, ctr)
    admin_attr = hasattr(c.auth, "admin")
    if admin_attr:
        admin = c.auth.admin
    else:
        # v3 http_session is a supabase_utils HttpSession protocol object, not a
        # raw httpx.Client (run 3: 'Request' object has no attribute 'extensions').
        from supabase_auth import SyncSupabaseAuthAdmin
        from supabase_utils.http.adapters.httpx import HttpxSession

        admin = SyncSupabaseAuthAdmin(url=f"{URL}/auth/v1", http_session=HttpxSession(httpx.Client(timeout=30)), default_headers={"apikey": SECRET})
    emit("auth-admin-access", client_auth_has_admin_attribute=admin_attr, built_by_hand="no" if admin_attr else "SyncSupabaseAuthAdmin(url, HttpxSession(httpx.Client()), default_headers)")
    email = f"py01-{VERSION.replace('.', '')}-{RUN}-{uuid.uuid4().hex[:6]}@example.com"
    pw = f"Pw-{RUN}-Aa1!x"
    out = attempt(lambda: admin.create_user({"email": email, "password": pw, "email_confirm": True}))
    emit("auth-create-user-dict", dict_form="ok" if out["ok"] else {k: out.get(k) for k in ("exc", "msg")})
    if not out["ok"] and V3:
        from supabase_auth import AdminUserAttributes

        out = attempt(lambda: admin.create_user(AdminUserAttributes(email=email, password=pw, email_confirm=True)))
        emit("auth-create-user-model", model_form="ok" if out["ok"] else {k: out.get(k) for k in ("exc", "msg")})
    if not out["ok"]:
        emit("auth-create-user", result=out)
        return
    user = out["value"].user
    emit(
        "auth-types",
        user_id_type=type(user.id).__name__,
        id_equals_str=(user.id == str(user.id)),
        id_equals_uuid=(user.id == uuid.UUID(str(user.id))),
        created_at_type=type(user.created_at).__name__,
        banned_until_type=type(getattr(user, "banned_until", None)).__name__,
    )
    lu = attempt(lambda: admin.list_users())
    v = lu.get("value")
    emit("auth-list-users", return_type=type(v).__name__ if lu["ok"] else lu, iterable_as_list=isinstance(v, list), has_users_attr=hasattr(v, "users"))
    # sign-in call shape
    pub = make_client(PUB, ctr)
    if V3:
        s = attempt(lambda: pub.auth.sign_in_with_password(email=email, password=pw))
        s2 = attempt(lambda: pub.auth.sign_in_with_password({"email": email, "password": pw}))
        emit("auth-signin-shape", kwargs_form="ok" if s["ok"] else s, dict_form="ok" if s2["ok"] else {k: s2.get(k) for k in ("exc", "msg")})
    else:
        s = attempt(lambda: pub.auth.sign_in_with_password({"email": email, "password": pw}))
        s2 = attempt(lambda: pub.auth.sign_in_with_password(email=email, password=pw))
        emit("auth-signin-shape", dict_form="ok" if s["ok"] else s, kwargs_form="ok" if s2["ok"] else {k: s2.get(k) for k in ("exc", "msg")})
    attempt(lambda: admin.delete_user(user.id))


def case_options() -> None:
    from supabase import create_client

    if V3:
        out = attempt(lambda: create_client(URL, PUB, options=object()))
        emit("options-legacy-arg", outcome="raised" if not out["ok"] else "accepted", exc=out.get("exc"), msg=out.get("msg"))
        out = attempt(lambda: __import__("supabase.lib.client_options", fromlist=["x"]))
        emit("options-legacy-module", outcome="importable" if out["ok"] else "ImportError", exc=out.get("exc"))
    else:
        out = attempt(lambda: create_client(URL, PUB, request_timeout=5))
        emit("options-kwarg-timeout", outcome="accepted" if out["ok"] else "raised", exc=out.get("exc"), msg=out.get("msg"))
        out = attempt(lambda: __import__("supabase.lib.client_options", fromlist=["x"]))
        emit("options-legacy-module", outcome="importable" if out["ok"] else "ImportError", exc=out.get("exc"))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--nf-table", required=True)
    ap.add_argument("--all-table", required=True)
    ap.add_argument("--only", default="")
    args = ap.parse_args()
    emit("versions", python=sys.version.split()[0], supabase=VERSION, postgrest=md.version("postgrest"), httpx=md.version("httpx"), auth=md.version("supabase-auth" if not V3 else "supabase_auth"))
    cases = {
        "unfiltered": lambda: case_unfiltered(args.nf_table, args.all_table),
        "matrix": case_filter_matrix,
        "writes": case_write_returns,
        "immutable": case_immutable,
        "maybe": case_maybe_single,
        "http": case_http_url,
        "http-default": case_http_default_session,
        "auth": case_auth_types,
        "options": case_options,
    }
    for name, fn in cases.items():
        if args.only and name not in args.only.split(","):
            continue
        try:
            fn()
        except BaseException as e:  # noqa: BLE001
            emit("case-crashed", case=name, exc=type(e).__name__, msg=str(e)[:300])


if __name__ == "__main__":
    main()
