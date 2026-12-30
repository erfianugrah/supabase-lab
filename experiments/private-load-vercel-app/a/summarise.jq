# concurrent pool probes -> count per (instance, egress, outcome)
[.[] | {instance, egress, ok: ([.results[].ok] | map(tostring) | join("/"))}]
| group_by([.instance, .egress, .ok]) | map(.[0] + {n: length})
