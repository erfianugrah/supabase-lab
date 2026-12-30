{egress, without_cert: (.without_cert | {status, rows: (.body | fromjson | length), error}), with_cert: (.with_cert | {status, rows: (.body | fromjson | length), error})}
