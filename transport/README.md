# Native TLS

The native connector, desktop client and relay use [OpenSSL 3.5 LTS](https://openssl-library.org/source/).
The source archive and SHA-256 are pinned in [openssl.sh](../tools/platforms/openssl.sh).
The archive comes from the OpenSSL project's release, and the script verifies its checksum before extraction.
The [Apache 2.0 licence](../docs/licenses/OpenSSL.txt) accompanies distributed binaries.

## Build

On Apple silicon, run `tools/platforms/openssl.sh mac` once before the first `blood test` or
`blood build` in a checkout, and again after updating the dependency. It needs the Apple command line
tools, Perl and make. It targets macOS 15 and stages two static libraries and headers under ignored
`.openssl` directories in the native packages. The resulting programs have no OpenSSL dependency at
runtime. No Homebrew paths or system changes are needed.

For Linux x86-64, Linux arm64 and Windows x64 cross builds from macOS or Linux, the existing
`tools/platforms/build.sh` and `relay/build.sh` commands prepare OpenSSL in the target sysroot.
The compiler also needs Perl and make. On a native Linux development host use OpenSSL 3 headers
and libraries from the distribution. A Linux runtime needs a populated system CA bundle.

The cache location is `$BLOODCODE_CACHE` or `~/.cache/bloodcode`. To prepare offline builds, retain
the populated cache or place the pinned `openssl-3.5.10.tar.gz` in its `downloads` directory alongside
the other pinned archives for the target. Staging and normal Blood compilation then need no download.
Keep staged files, caches, local credentials and test certificates out of Git.

## Connection policy

Blood owns the nonblocking socket, poller, deadlines, cancellation and all HTTP and WebSocket
framing. The C adapter passes records through a bounded OpenSSL BIO pair. A verified TLS 1.3
handshake is required before application writes. DNS names use SNI and a DNS subject alternative
name. IP literals use an IP subject alternative name and omit SNI. Only HTTP/1.1 is offered by ALPN.

The trust source is `std.sys.TlsRoots`, including platform CA-only and explicit distrust settings
for DER stores. The native connector also accepts its host application's explicit CA file
(`BLOODCODE_RELAY_CA` when embedded, `T3_RELAY_CA` for the standalone connector). That file
replaces the system trust list for the connector. Failure to load or verify it ends the attempt.
An HTTPS failure never retries in cleartext. The only plain connections are the existing explicitly
allowed HTTP routes, including local checks. The sign-in transport validates all resolved addresses,
rejects private destinations for HTTPS and does not follow redirects.

## Local checks

With the development environment sourced and the pinned dependencies cached, run
`blood test transport/src` and `node transport/check.mjs`. The latter needs Node 22 or later
and an OpenSSL command-line executable on the path. It builds its driver in a separate temporary
workspace with one compiler job, generates a throwaway CA and leaf, binds exclusively to loopback,
and removes the workspace and certificates on exit. The driver has no external name resolver.
The checks exercise HTTP framing, certificate trust, denied certificates, DNS and IP names,
TLS version and timeout failures, WebSocket upgrade validation and persistent masked traffic.

Run `tools/platforms/cache-check.sh` to exercise interrupted and concurrent publication without
building libraries or accessing the network.
