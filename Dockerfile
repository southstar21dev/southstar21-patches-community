# syntax=docker/dockerfile:1
# The stock PocketBase binary with this repo's hooks and migrations. Coolify builds this through
# docker-compose.yml.
FROM alpine:3.24

ARG PB_VERSION=0.42.3
ARG TARGETARCH
# From the PocketBase release's checksums.txt.
ARG PB_SHA256_amd64=89b1ded352404c648dd92c2d884fc8ff7858138697cb1ccb52722ccaa0bbd2a9
ARG PB_SHA256_arm64=f2af25259c5565e856aac5907a8fd9a7ce01d18375ac70b18121c9d41fd56dbe

RUN set -eu; \
    arch="${TARGETARCH:-amd64}"; \
    case "$arch" in amd64) sum="$PB_SHA256_amd64" ;; arm64) sum="$PB_SHA256_arm64" ;; *) echo "no PocketBase for $arch" >&2; exit 1 ;; esac; \
    apk add --no-cache ca-certificates tzdata wget; \
    wget -qO /tmp/pb.zip "https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_${arch}.zip"; \
    echo "$sum  /tmp/pb.zip" | sha256sum -c -; \
    mkdir -p /pb/pb_data; \
    unzip -q /tmp/pb.zip pocketbase -d /pb; \
    rm /tmp/pb.zip; \
    addgroup -S -g 10001 pb; \
    adduser -S -D -H -u 10001 -G pb -h /pb -s /sbin/nologin pb; \
    chown pb:pb /pb/pb_data

COPY pb_hooks /pb/pb_hooks
COPY pb_migrations /pb/pb_migrations

# The data volume: data.db sits at its top, as a backup expects of a PocketBase folder. A new
# named volume takes this folder's owner, so the server never needs root.
VOLUME ["/pb/pb_data"]
USER pb
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8090/api/health || exit 1
ENTRYPOINT ["/pb/pocketbase"]
CMD ["serve", "--http=0.0.0.0:8090", "--dir=/pb/pb_data", "--hooksDir=/pb/pb_hooks", "--migrationsDir=/pb/pb_migrations", "--automigrate=false", "--hooksWatch=false"]
