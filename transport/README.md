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
