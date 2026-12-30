#!/usr/bin/env bash
# bash a4.sh : client certificate from the function, and whether the server asks for one.
. "$(dirname "$0")/client.sh"; H=$R.supabase.co
OSSL=$(command -v /opt/homebrew/bin/openssl || command -v openssl)
log "A4 $($OSSL version)"
for v in -tls1_3 -tls1_2; do
  o=$($OSSL s_client -connect $H:443 -servername $H $v -state -msg </dev/null 2>&1)
  log "A4 s_client $v: CertificateRequest lines=$(printf '%s' "$o" | grep -c 'CertificateRequest') ; $(printf '%s' "$o" | grep -E 'client certificate CA names|Acceptable client|Protocol *:|New, TLS' | tr '\n' ';')"
done
jwt a
for i in 1 2 3; do r=$(probe op=mtls -H @"$STATE/h_xjwt_a" | jq -c -f "$HERE/mtls.jq"); log "A4 function: $r"; done
