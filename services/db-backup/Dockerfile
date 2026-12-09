# Build: docker build -t vendua-db-backup services/db-backup
FROM alpine:3.25

# pg_dump 17 reads Postgres 16; the client package avoids carrying a server image.
RUN apk add --no-cache aws-cli postgresql17-client

COPY backup.sh entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/entrypoint.sh \
  && ln -s /usr/local/bin/backup.sh /backup.sh

ENV TZ=UTC
CMD ["/usr/local/bin/entrypoint.sh"]
