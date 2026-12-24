#!/bin/sh
# Runs a check of a real window and ends with an error when the check says FAIL anywhere, stops
# before its end, or ends with an error itself. The window alone cannot tell: it closes with 0 also
# after a step that never came. What is said still shows at once.
# usage: strict.sh CHECK ARGS…     (the checks call it themselves)
SAID=$(mktemp "${TMPDIR:-/tmp}/t3-strict.XXXXXX")
trap 'rm -f "$SAID" "$SAID.rc"' EXIT
{ RC=0; T3_STRICT=1 sh "$@" 2>&1 || RC=$?; echo "$RC" > "$SAID.rc"; } | tee "$SAID"
RC=$(cat "$SAID.rc" 2>/dev/null || echo 1)
if grep -q '^FAIL' "$SAID"; then [ "$RC" -eq 0 ] && RC=1; fi
if ! grep -q '^ok   the check came to its end$' "$SAID"; then echo "FAIL the check did not come to its end"; [ "$RC" -eq 0 ] && RC=1; fi
exit "$RC"
