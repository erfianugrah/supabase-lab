#!/bin/sh
# Let the standbys on the compose network stream from this primary without a
# password (the default pg_hba.conf only allows replication from loopback).
echo "host replication all all trust" >> "$PGDATA/pg_hba.conf"
