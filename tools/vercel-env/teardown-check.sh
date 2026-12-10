#!/bin/sh
# Read back that a lab arm left nothing behind. Exits 1 when anything named with PREFIX remains.
#   teardown-check.sh --prefix ot04 [--ref SUPABASE_PROJECT_REF ...] [--team TEAM] [--no-installations]
# Reads: `vercel project ls`, `vercel integration installations`, and the Supabase Management API
# (GET /v1/projects by name prefix; GET /v1/projects/<ref> must be 404). The token is injected per
# command by `sx SUPABASE_ACCESS_TOKEN` and never printed. Env for tests: VERCEL_BIN, SX, CURL, SUPABASE_API.
VERCEL_BIN=${VERCEL_BIN:-vercel}
SX=${SX:-sx}
CURL=${CURL:-curl}
API=${SUPABASE_API:-https://api.supabase.com}
prefix=""; refs=""; team=""; strict_inst=0
while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) prefix=$2; shift 2 ;;
    --ref) refs="$refs $2"; shift 2 ;;
    --team) team=$2; shift 2 ;;
    --no-installations) strict_inst=1; shift ;;
    *) echo "usage: teardown-check.sh --prefix P [--ref REF ...] [--team T] [--no-installations]" >&2; exit 2 ;;
  esac
done
[ -n "$prefix" ] || { echo "--prefix is required" >&2; exit 2; }
scope=""; [ -n "$team" ] && scope="--scope $team"
fails=0
f_projects=$(mktemp "${TMPDIR:-/tmp}/teardown-projects.XXXXXX") || exit 2
f_inst=$(mktemp "${TMPDIR:-/tmp}/teardown-inst.XXXXXX") || exit 2
f_body=$(mktemp "${TMPDIR:-/tmp}/teardown-body.XXXXXX") || exit 2
trap 'rm -f "$f_projects" "$f_inst" "$f_body"' EXIT

# first whitespace-separated token per line that starts with the prefix (case-insensitive)
matches() { grep -viE '^ *(>|no .* found|vercel cli)' | awk -v p="$prefix" '{ for (i = 1; i <= NF; i++) if (index(tolower($i), tolower(p)) == 1) { print $i; break } }'; }
report() { # label, matches (not a pipe: a subshell would lose the fails count)
  m=$2
  if [ -n "$m" ]; then echo "REMAINS $1: $(echo "$m" | tr '\n' ' ')"; fails=$((fails + 1)); else echo "ok      $1: none named $prefix*"; fi
}

# shellcheck disable=SC2086
if "$VERCEL_BIN" project ls $scope >"$f_projects" 2>&1; then report "vercel projects" "$(matches <"$f_projects")"
else echo "ERROR   vercel project ls failed"; fails=$((fails + 1)); fi

# shellcheck disable=SC2086
if "$VERCEL_BIN" integration installations $scope >"$f_inst" 2>&1; then
  report "vercel installations" "$(matches <"$f_inst")"
  if [ "$strict_inst" = 1 ] && ! grep -qi 'no marketplace installations found' "$f_inst"; then
    echo "REMAINS vercel installations: some installation is still listed (--no-installations)"; fails=$((fails + 1))
  fi
else echo "ERROR   vercel integration installations failed"; fails=$((fails + 1)); fi

# Management API through sx: the child reads the token from its own environment.
api() { # path; prints the HTTP status, body goes to $f_body
  "$SX" SUPABASE_ACCESS_TOKEN -- sh -c '"$1" -sS -o "$2" -w "%{http_code}" -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" "$3"' _ "$CURL" "$f_body" "$API$1"
}
status=$(api /v1/projects 2>/dev/null)
if [ "$status" = 200 ]; then
  report "supabase projects (by name)" "$(jq -r '.[].name' <"$f_body" | matches)"
else echo "ERROR   GET /v1/projects returned HTTP ${status:-none}"; fails=$((fails + 1)); fi
for ref in $refs; do
  status=$(api "/v1/projects/$ref" 2>/dev/null)
  case "$status" in
    404) echo "ok      supabase project $ref: HTTP 404" ;;
    200) echo "REMAINS supabase project $ref: HTTP 200 (status $(jq -r '.status // "?"' <"$f_body"))"; fails=$((fails + 1)) ;;
    *) echo "ERROR   supabase project $ref: HTTP ${status:-none}"; fails=$((fails + 1)) ;;
  esac
done
if [ "$fails" -eq 0 ]; then echo "teardown clean"; exit 0; fi
echo "teardown NOT clean ($fails finding(s))"; exit 1
