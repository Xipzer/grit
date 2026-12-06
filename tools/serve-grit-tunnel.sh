#!/usr/bin/env bash
# GRIT preview tunnel: serve dist on :4176 behind the fixed opentunnel route.
#
# Runs `kimaki tunnel` (opentunnel client) in the background with `vite
# preview` as its child, then keeps the bridge from idle-timing-out the
# route by curling the public URL every 45 s. If the tunnel process dies,
# the watch loop exits and systemd (Restart=always) brings the whole thing
# back after RestartSec — long enough for the bridge to release the stale
# route id (re-registering too fast races cleanup and yields a
# route_conflict flap, the same failure mode as clusters-tunnel).
set -uo pipefail

ROOT=/home/xipz/WebstormProjects/grit
TUNNEL_ID=45dba12b6cbb68bcf92e
PORT=4176
URL="https://${TUNNEL_ID}.vuqjxhw2htns.opentunnel.xyz"

cd "$ROOT"

# Kimaki (and thus the opentunnel client) needs a sane PATH.
export PATH="/home/xipz/.kimaki/bin:/home/xipz/.bun/bin:/home/xipz/.nvm/versions/node/v24.22.3/bin:/usr/local/bin:/usr/bin:/bin"

/home/xipz/.kimaki/bin/kimaki tunnel -p "$PORT" -t "$TUNNEL_ID" \
  -- npx vite preview --host 0.0.0.0 --port "$PORT" --bypass-lock &
TPID=$!

# Watch the tunnel; keep the route warm; exit when the tunnel dies so
# systemd can restart us.
while kill -0 "$TPID" 2>/dev/null; do
  sleep 45
  curl -s -o /dev/null --max-time 20 "$URL" || true
done

wait "$TPID"
