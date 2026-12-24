#!/bin/sh
# Compares orchestration with what the official server answered and stored. usage: check.sh WORK_DIR [DRIVER]
# DRIVER is one that is already built, as `tools/platforms/build.sh linux-x64 FILE driver` does for a machine without Blood.
#   reads   its recorded answers. Two known differences: how equal search matches rank, and that a
#           missing thread's stream fails at once.
#   writes  the same commands on an empty database, up to the first message handed to a provider
#   turns   whole turns with a scripted provider
#   queue   work on waiting messages and a command's output, against the official server's record
#   carries forks, side chats, merging back and another provider, with the same provider
#   rewinds checkpoints, turn diffs and rewinds in Git repositories, with the same provider
# The parts run at the same time, each on its own copy. Their output is in WORK_DIR/*.log.
set -e
here=$(cd "$(dirname "$0")" && pwd)
oracle=$here/../oracle
mkdir -p "$1"
work=$(cd "$1" && pwd)
driver=${2:-$work/orch-driver}
[ -n "${2:-}" ] || "$here/build.sh" "$work" "$driver"
for file in reads.sqlite reads.jsonl writes.jsonl queue.json; do gunzip -c "$here/../fixtures/$file.gz" > "$work/$file"; done
# The record is of a database at migration 178. It is brought up to ours first, as a starting server does.
mkdir -p "$work/home/userdata"
mv "$work/reads.sqlite" "$work/home/userdata/statev2.sqlite"
"$driver" upgrade "$work/home" 2> "$work/upgrade.log" || { cat "$work/upgrade.log"; exit 1; }
mv "$work/home/userdata/statev2.sqlite" "$work/reads.sqlite"
for part in writes turns carries rewinds queue; do
    rm -rf "$work/$part"
    mkdir -p "$work/$part/files"
    python3 "$oracle/empty.py" "$work/reads.sqlite" "$work/$part/state.sqlite"
done

writes() {
    origin=driver:$driver:$work/writes/state.sqlite
    node "$oracle/scenario.mjs" "$origin" - "$work/writes/files" a > "$work/writes/answers.jsonl"
    # The fixture's first turn began with this message.
    node "$oracle/start-turn.mjs" "$origin" - a-thread-1 a-thread-1-turn-1798058359654 \
        "Run the shell command \`echo hi\`, then reply with the single word ok."
    python3 "$oracle/compare-writes.py" "$work/writes.jsonl" "$work/reads.sqlite" \
        "$work/writes/answers.jsonl" "$work/writes/state.sqlite" 44 a-
}

python3 "$oracle/compare.py" "$work/reads.jsonl" "$driver" "$work/reads.sqlite" > "$work/reads.log" 2>&1 & reads=$!
writes > "$work/writes.log" 2>&1 & writes=$!
node "$oracle/turns.mjs" "$driver" "$work/turns/state.sqlite" "$work/turns/files" > "$work/turns.log" 2>&1 & turns=$!
node "$oracle/turns.mjs" "$driver" "$work/carries/state.sqlite" "$work/carries/files" carries > "$work/carries.log" 2>&1 & carries=$!
node "$oracle/turns.mjs" "$driver" "$work/rewinds/state.sqlite" "$work/rewinds/files" rewinds > "$work/rewinds.log" 2>&1 & rewinds=$!
queue() {
    node "$oracle/queue.mjs" "engine:$driver:$work/queue/state.sqlite" - "$work/queue/state.sqlite" "$work/queue/files" "$work/queue/ours.json"
    python3 "$oracle/compare-queue.py" "$work/queue.json" "$work/queue/ours.json"
}
queue > "$work/queue.log" 2>&1 & queue=$!
status=0
for part in "reads $reads" "writes $writes" "turns $turns" "carries $carries" "rewinds $rewinds" "queue $queue"; do
    set -- $part
    if wait "$2"; then said=ok; else said=FAILED; status=1; fi
    echo "== $1: $said"
    cat "$work/$1.log"
done
exit $status
