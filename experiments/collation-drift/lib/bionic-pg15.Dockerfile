# glibc 2.27 (Ubuntu 18.04) + PostgreSQL 15.3 from the PGDG archive, for the
# "glibc before 2.28" arm of collation-drift. Ubuntu 18.04 is end of life and
# so is its PGDG branch: the archive Release signatures did not verify in the
# 2026-12-03 session ("At least one invalid signature was encountered" on
# ports.ubuntu.com), so both sources are marked trusted=yes. That is
# acceptable for a throwaway lab image built from fixed archive paths and is
# not a pattern for anything else.
#
# Layout mirrors the official postgres image where the experiment needs it:
# uid 999 owns the data directory, PGDATA is /var/lib/postgresql/data, the
# entrypoint runs initdb on an empty data directory (locale en_US.utf8) and
# appends the same host rule the official entrypoint appends, then execs the
# command. A data directory made here is startable by postgres:15-bookworm.
FROM ubuntu:18.04@sha256:152dc042452c496007f07ca9127571cb9c29697f42acbfad72324b2bb2e43c98
ENV DEBIAN_FRONTEND=noninteractive LANG=en_US.utf8 PGDATA=/var/lib/postgresql/data PATH=/usr/lib/postgresql/15/bin:$PATH
RUN groupadd -r -g 999 postgres \
 && useradd -r -g postgres -u 999 -d /var/lib/postgresql -s /bin/bash postgres \
 && sed -i 's/^deb http/deb [trusted=yes] http/' /etc/apt/sources.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates locales \
 && sed -i 's/^# *en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen \
 && locale-gen \
 && mkdir -p /etc/postgresql-common \
 && printf 'create_main_cluster = false\n' > /etc/postgresql-common/createcluster.conf \
 && echo 'deb [trusted=yes] https://apt-archive.postgresql.org/pub/repos/apt bionic-pgdg main' > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-15=15.3-1.pgdg18.04+1 \
 && apt-get clean \
 && mkdir -p "$PGDATA" /var/run/postgresql \
 && chown -R postgres:postgres "$PGDATA" /var/run/postgresql \
 && chmod 1777 "$PGDATA" /var/run/postgresql
COPY bionic-entrypoint.sh /usr/local/bin/bionic-entrypoint.sh
VOLUME /var/lib/postgresql/data
USER postgres
ENTRYPOINT ["bionic-entrypoint.sh"]
CMD ["postgres"]
