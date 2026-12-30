fetch("/api/page?format=json").then((r) => r.json()).then((rows) => console.log(rows.length));
