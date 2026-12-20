#!/usr/bin/env bash
set -uo pipefail

# Drives the real loop.mts against fixture credentials and asserts what it says
# about codex before it touches GitHub. Every credential line is printed in
# startup's first step; the run then stops at the identity probe, because the
# stub gh presents another token than GH_TOKEN. So no phase session ever
# starts: an expired credential has to be caught while the run is still cheap
# to abandon.

REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOOP="$REPO/skills/in-progress/to-done/scripts/loop.mts"
TMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TMP_ROOT"' EXIT

pass_count=0

fail() {
  echo "FAIL: $*" >&2
  [ -f "$TMP_ROOT/output" ] && sed 's/^/  | /' "$TMP_ROOT/output" >&2
  exit 1
}

pass() {
  pass_count=$((pass_count + 1))
  echo "ok $pass_count - $1"
}

# An unsigned JWT carrying nothing but the expiry the preflight decodes.
jwt() {
  local header payload
  header=$(printf '{"alg":"none"}' | base64 -w0 | tr '+/' '-_' | tr -d '=')
  payload=$(printf '{"exp":%s}' "$1" | base64 -w0 | tr '+/' '-_' | tr -d '=')
  printf '%s.%s.unsigned\n' "$header" "$payload"
}

# $1 = a directory of its own under TMP_ROOT, $2 = expiry; prints the file.
auth_file() {
  mkdir -p "$TMP_ROOT/$1"
  printf '{"tokens":{"access_token":"%s"}}\n' "$(jwt "$2")" >"$TMP_ROOT/$1/auth.json"
  printf '%s\n' "$TMP_ROOT/$1/auth.json"
}

# Stubs: gh presents another token, so a host run stops at the identity probe,
# and docker reaches no daemon, so a sandbox run stops at its Docker precondition.
mkdir -p "$TMP_ROOT/bin"
printf '#!/bin/sh\ncase "$1 $2" in "auth token") echo other ;; *) echo "gh version 2.102.0" ;; esac\n' >"$TMP_ROOT/bin/gh"
printf '#!/bin/sh\necho "stub docker: no daemon" >&2\nexit 1\n' >"$TMP_ROOT/bin/docker"
printf '#!/bin/sh\necho "$(basename "$0") 9.9.9"\n' >"$TMP_ROOT/bin/claude"
cp "$TMP_ROOT/bin/claude" "$TMP_ROOT/bin/codex"
chmod +x "$TMP_ROOT/bin/"*

# A repo the loop will accept as far as its probes.
target="$TMP_ROOT/target"
mkdir -p "$target/docs/agents" "$target/.to-done" "$target/.scratch/demo/issues"
git init -q -b base "$target"
git init -q --bare -b base "$TMP_ROOT/origin.git"
git -C "$target" config user.name Tester
git -C "$target" config user.email tester@example.com
git -C "$target" remote add origin "$TMP_ROOT/origin.git"
printf 'runs/\nsecrets\n' >"$target/.to-done/.gitignore"
printf '.sandcastle/\nnode_modules\n' >"$target/.gitignore"
git -C "$target" add .gitignore .to-done/.gitignore
git -C "$target" commit -q -m init
ln -s "$REPO/node_modules" "$target/node_modules"
cat >"$target/docs/agents/triage-labels.md" <<'EOF'
| Role | Label |
| --- | --- |
| `ready-for-agent` | `ready-for-agent` |
| `ready-for-human` | `ready-for-human` |
| `needs-info` | `needs-info` |
| `wontfix` | `wontfix` |
EOF
printf -- '---\nstatus: open\nlabels: [ready-for-agent]\n---\n# A ticket\n' \
  >"$target/.scratch/demo/issues/1.md"

# $1 = extra secrets lines, $2 = extra arguments, then texts the output holds verbatim.
# Every case stops at a refusal, so the driver exits 2.
launch() {
  {
    printf 'GH_TOKEN=placeholder\n'
    printf 'CLAUDE_CODE_OAUTH_TOKEN=placeholder\n'
    printf '%s\n' "$1"
  } >"$target/.to-done/secrets"
  local extra="$2"
  shift 2
  # shellcheck disable=SC2086
  (cd "$target" && PATH="$TMP_ROOT/bin:$PATH" node "$LOOP" demo plan skills=worktree $extra) >"$TMP_ROOT/output" 2>&1
  local status=$?
  [ "$status" = 2 ] || fail "expected exit 2, got $status"
  local out
  out="$(cat "$TMP_ROOT/output")"
  for expected in "$@"; do
    [[ "$out" == *"$expected"* ]] || fail "expected output to hold: $expected"
  done
}

now=$(date +%s)

launch "CODEX_AUTH_FILE=$(auth_file expired $((now - 200000)))" "" \
  "Codex: none" \
  "expired 2d ago" \
  "The review phase will refuse to start." \
  "gh in the host runtime presents another token"
pass "an expired credential is reported before anything else is checked"

launch "CODEX_AUTH_FILE=$(auth_file soon $((now + 7200)))" "" \
  "(2h left)"
grep -q "^Warning" "$TMP_ROOT/output" && fail "a credential expiring inside the run window should not warn"
pass "a credential expiring inside the run window is reported, with no warning"

launch "CODEX_AUTH_FILE=$(auth_file fresh $((now + 900000)))" "" \
  "(10d left)"
grep -q "^Warning" "$TMP_ROOT/output" && fail "a fresh credential should not warn"
pass "a fresh credential is reported and passes silently"

mkdir -p "$TMP_ROOT/malformed"
printf 'not json SENTINEL\n' >"$TMP_ROOT/malformed/auth.json"
launch "CODEX_AUTH_FILE=$TMP_ROOT/malformed/auth.json" "" \
  "Codex: none" \
  "is not valid JSON"
grep -qF SENTINEL "$TMP_ROOT/output" && fail "the problem must not quote the file"
pass "a malformed credential is refused without quoting it"

launch "CODEX_AUTH_FILE=$TMP_ROOT/absent.json" "" \
  "Codex: none" \
  "does not exist; run \`codex login\`"
pass "a missing credential is refused"

launch "CODEX_API_KEY=placeholder" "" \
  "Codex: CODEX_API_KEY (metered)"
pass "an API key wins, is marked metered, and skips the preflight"

launch "$(printf 'CODEX_AUTH_JSON={"pasted":"copy"}\nCODEX_AUTH_FILE=%s' \
  "$(auth_file fresh2 $((now + 900000)))")" "" \
  "sets CODEX_AUTH_JSON, which the loop does not read" \
  "(10d left)"
grep -qF '"pasted"' "$TMP_ROOT/output" && fail "the warning must not quote the value"
pass "a leftover CODEX_AUTH_JSON warns and does not win"

# A sandbox run mounts the login's directory, so it must hold the login alone.
# These stop at the Docker precondition, after every credential line.
docker_refusal="Docker is not reachable:
stub docker: no daemon"
mkdir -p "$TMP_ROOT/home/.codex"
printf '{"tokens":{"access_token":"%s"}}\n' "$(jwt $((now + 900000)))" >"$TMP_ROOT/home/.codex/auth.json"
HOME="$TMP_ROOT/home" launch "CODEX_AUTH_FILE=$TMP_ROOT/home/.codex/auth.json" "runtime=sandbox" \
  "Codex: none" \
  "sits in $TMP_ROOT/home/.codex, which is a Codex home, and a sandbox run mounts that directory read-write. Give the login a directory of its own once, with:" \
  "mkdir -m 700 ~/.config/codex-auth && mv -n '$TMP_ROOT/home/.codex/auth.json' ~/.config/codex-auth/auth.json" \
  "$docker_refusal"
grep -qF "}." "$TMP_ROOT/output" && fail "no period may follow the one-time command"
pass "a sandbox run refuses a login inside a Codex home"

crowded="$(auth_file crowded $((now + 900000)))"
touch "$TMP_ROOT/crowded/other.txt"
launch "CODEX_AUTH_FILE=$crowded" "runtime=sandbox" \
  "Codex: none" \
  "which also holds other.txt, and a sandbox run mounts that directory read-write." \
  "$docker_refusal"
pass "a sandbox run refuses a login whose directory holds another file"

launch "CODEX_AUTH_FILE=$(auth_file own $((now + 900000)))" "runtime=sandbox" \
  "Codex: $TMP_ROOT/own/auth.json (10d left)" \
  "$docker_refusal"
grep -qF "Give the login a directory of its own" "$TMP_ROOT/output" && fail "a login in its own directory has no problem"
pass "a sandbox run accepts a login in a directory of its own"

echo "1..$pass_count"
