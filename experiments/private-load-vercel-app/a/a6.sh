#!/usr/bin/env bash
# bash a6.sh stage <my-ip> : stage the two rules as drafts (uses $PLVA_STATE/deploy).
# bash a6.sh probe <label> : call the alias (and $DEPLOYMENT_URL if set); run before and after each publish.
# Publishing needs a person: the CLI refuses --yes and prints a --confirm-name command.
. "$(dirname "$0")/lib.sh"; D=$(cd "$(dirname "$0")" && pwd); cd "$STATE/deploy" || exit 1
A=https://lab-plva-a.vercel.app
log() { printf '%s %s\n' "$(date -u +%T)" "$*" | tee -a "$STATE/results.md"; }
case ${1:-} in
  stage)
    vercel firewall rules add allow-list-only --condition "$(jq -cn --arg ip "$2" '{type:"ip_address",op:"inc",neg:true,value:["192.0.2.10",$ip]}')" --action deny --yes
    vercel firewall rules add --data "$(cat "$D/rl-rule.json")" --yes
    vercel firewall diff ;;
  probe)
    for u in "$A/app.js" "$A/api/page" ${DEPLOYMENT_URL:+"$DEPLOYMENT_URL/api/page"}; do
      log "A6 $2 $u $(curl -sS -m 20 -D - -o /dev/null "$u" | grep -iE '^HTTP|x-vercel-mitigated' | tr -d '\r' | tr '\n' ' ')"
    done ;;
  *) echo "usage: a6.sh stage <ip> | probe <label>"; exit 1 ;;
esac
