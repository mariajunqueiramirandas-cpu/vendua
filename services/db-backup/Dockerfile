# Build: docker build -t vendua-db-backup services/db-backup
FROM alpine:3.24

# pg_restore 16 rejects pg_dump 17 archives; keep the client on the server's major.
RUN apk add --no-cache aws-cli jq postgresql16-client

COPY backup.sh entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/backup.sh /usr/local/bin/entrypoint.sh \
  && ln -s /usr/local/bin/backup.sh /backup.sh

ENV TZ=UTC
CMD ["/usr/local/bin/entrypoint.sh"]
