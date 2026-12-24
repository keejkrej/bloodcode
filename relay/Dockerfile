# Build a static Linux x86-64 relay and run it without a compiler or build cache.
# Build it from the repository's root:  docker build -f relay/Dockerfile -t t3-relay .
# On Railway, relay/.railway/railway.ts names this file.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS build
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git clang-19 lld-19 llvm-19 make perl nodejs unzip xz-utils && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:84c56ebaf9043debfb346ecb1e1463bfe58f95ad533884f2b26b890d7d7d91c7 https://github.com/anomalyco/blood/releases/download/v0.0.20/blood-0.0.20-linux-x86_64.tar.gz /tmp/blood.tar.gz
WORKDIR /src
COPY . .
# The compiler checks the times of its own files, so it is unpacked in the step that uses it.
RUN mkdir -p /root/.blood/toolchains/v0.0.20 /out \
    && tar -xzpf /tmp/blood.tar.gz -C /root/.blood/toolchains/v0.0.20 \
    && ln -s toolchains/v0.0.20 /root/.blood/default \
    && export PATH=/root/.blood/default:/usr/lib/llvm-19/bin:$PATH \
    && relay/build.sh linux-x64 /out/t3-relay \
    && web/build /out/client --fleet \
    && node relay/fleet.mjs /out/client /out/fleet.bundle

FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
RUN test -s /etc/ssl/certs/ca-certificates.crt && adduser -D -H -u 10001 relay
COPY --from=build /src/docs/licenses/OpenSSL.txt /usr/local/share/licenses/OpenSSL.txt
COPY --from=build /src/NOTICE.md /usr/local/share/licenses/NOTICE.md
COPY --from=build /src/vendor/httpd/LICENSE /usr/local/share/licenses/httpd-MIT.txt
COPY --from=build /out/t3-relay /usr/local/bin/t3-relay
COPY --from=build /out/fleet.bundle /usr/local/share/bloodcode/fleet.bundle
ENV RELAY_FLEET_DIR=/usr/local/share/bloodcode
COPY relay/start.sh /usr/local/bin/start-relay
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT:-8080}/-relay/health" >/dev/null || exit 1
CMD ["start-relay"]
