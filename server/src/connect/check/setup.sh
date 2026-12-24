#!/bin/sh
# setup.sh DIR RELAYSRC [BASE]: starts the stand-in relay for T3 Connect.
# RELAYSRC is a copy of the original source with `pnpm install --ignore-scripts --filter
# 't3code-relay...'` done in it. BASE is the first of four local ports. DIR/env.sh is what run.sh reads.
set -eu
here="$(cd "$(dirname "$0")" && pwd)"
dir="$1"; src="$2"; base="${3:-48810}"
umask 077; mkdir -p "$dir"
if [ ! -f "$dir/cert.pem" ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 7 -subj "/CN=t3 stand-in CA" \
    -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign -keyout "$dir/ca-key.pem" -out "$dir/ca.pem" 2>/dev/null
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj "/CN=localhost" -keyout "$dir/key.pem" -out "$dir/csr.pem" 2>/dev/null
  printf 'subjectAltName=DNS:localhost,IP:127.0.0.1,DNS:*.tunnels.example.test\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature\nbasicConstraints=critical,CA:FALSE\n' >"$dir/ext"
  openssl x509 -req -in "$dir/csr.pem" -CA "$dir/ca.pem" -CAkey "$dir/ca-key.pem" -CAcreateserial -days 7 -extfile "$dir/ext" -out "$dir/cert.pem" 2>/dev/null
fi
mkdir -p "$src/infra/relay/stand"
cp "$here/relay.ts" "$here/phone.ts" "$src/infra/relay/stand/"
# Started by the real node, so that its command line does not change after it was written down.
{ echo "#!$(node -p process.execPath)"; tail -n +2 "$here/cloudflared"; } >"$dir/cloudflared"; chmod 700 "$dir/cloudflared"
clerk="pk_test_$(printf 'localhost:%s$' $((base + 1)) | base64)"
cat >"$dir/env.sh" <<END
export T3CODE_RELAY_URL=https://localhost:$base
export T3CODE_CLERK_PUBLISHABLE_KEY=$clerk
export T3CODE_CLERK_JWT_TEMPLATE=t3-relay T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=stand-in
export T3CODE_HOSTED_APP_URL=http://127.0.0.1:$((base + 2))
export NODE_EXTRA_CA_CERTS=$dir/ca.pem
export T3CODE_CLOUDFLARED_PATH=$dir/cloudflared STAND_IN_CONTROL=$((base + 2)) STAND_IN_ARGS=$dir/cloudflared.jsonl
END
: >"$dir/relay.jsonl"; rm -f "$dir/cloudflared.jsonl"
cd "$src/infra/relay"
nohup node stand/relay.ts "$dir" "$base" >"$dir/relay.out" 2>&1 &
echo $! >"$dir/relay.pid"
i=0; until grep -q 'relay ready' "$dir/relay.out" || [ $i -ge 60 ]; do sleep 0.5; i=$((i + 1)); done
grep 'relay ready' "$dir/relay.out" || { cat "$dir/relay.out"; exit 1; }
