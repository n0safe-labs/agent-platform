#!/bin/bash
# Starts the headless agent host.
#
# - The per-worker token arrives in $AHP_TOKEN (set by the provisioner). It is
#   moved into a 0600 file on tmpfs and removed from the environment so the
#   agent's tool processes do not inherit it and it never appears on a command line.
# - The host prints its connection URL (`ws://...?tkn=<token>`) on stdout. That
#   output is filtered so the token never reaches `docker logs`.
set -euo pipefail

: "${AHP_TOKEN:?AHP_TOKEN required}"
AHP_PORT="${AHP_PORT:-8790}"

umask 077
TOKEN_FILE="$(mktemp /tmp/ahp-token.XXXXXX)"
printf '%s' "$AHP_TOKEN" > "$TOKEN_FILE"
TOKEN_VALUE="$AHP_TOKEN"
unset AHP_TOKEN

redact() {
    # Strip tkn=<value> query params and the literal token value, line-buffered.
    TOKEN_VALUE="$TOKEN_VALUE" perl -pe 'BEGIN{$|=1; $t=$ENV{TOKEN_VALUE}} s/(tkn=)[^\s&"\x1b]+/$1\[redacted\]/g; s/\Q$t\E/[redacted]/g if length $t'
}
export -n TOKEN_VALUE 2>/dev/null || true

exec > >(redact) 2>&1

exec code agent host \
    --foreground \
    --new-instance \
    --host 0.0.0.0 \
    --port "$AHP_PORT" \
    --connection-token-file "$TOKEN_FILE" \
    --server-data-dir /home/agent/.agent-host/server \
    --user-data-dir /home/agent/.agent-host/user
