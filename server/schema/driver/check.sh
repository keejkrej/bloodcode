#!/bin/sh
# Compares our answers with the official server's recorded ones. usage: check.sh WORK_DIR
# Two known differences: how equal search matches rank, and that a missing thread's stream fails at once.
set -e
here=$(cd "$(dirname "$0")" && pwd)
"$here/build.sh" "$1" "$1/orch-driver"
for file in reads.sqlite reads.jsonl; do gunzip -c "$here/../fixtures/$file.gz" > "$1/$file"; done
python3 "$here/../oracle/compare.py" "$1/reads.jsonl" "$1/orch-driver" "$1/reads.sqlite"
