#!/bin/sh
# append a UTC-stamped line to RUNLOG.md
printf -- '- %s UTC - %s\n' "$(date -u +%H:%M:%S)" "$*" >> "$(dirname "$0")/RUNLOG.md"
