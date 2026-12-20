#!/usr/bin/env bash
set -uo pipefail

# Drives the real loop.mts with runtime=sandbox against Docker: the image
# contract, both probe environments, and phase sessions run in containers by a
# stub claude baked into a test image built on the contract-labelled one. The
# host keeps stub gh and codex on PATH; every fixture's origin is a local bare
# repo. Skips when Docker is not reachable.

docker info >/dev/null 2>&1 || { echo "skip: docker is not reachable"; exit 0; }

REPO="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPTS="$REPO/skills/in-progress/to-done/scripts"
LOOP="$SCRIPTS/loop.mts"
TMP_ROOT="$(mktemp -d)"
IMG="to-done:sandbox-test-$$"
IMAGES=("$IMG" "$IMG-stub" "$IMG-nocodex" "$IMG-nolabel" "$IMG-wrong")

cleanup() {
  for image in "${IMAGES[@]}"; do
    docker ps -aq --filter "ancestor=$image" | xargs -r docker rm -f >/dev/null 2>&1
  done
  docker rmi -f "${IMAGES[@]}" >/dev/null 2>&1
  pkill -KILL -f "$TMP_ROOT" 2>/dev/null
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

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

# Host stubs: to-done's stateful gh and claude (scripts/stubs), and a codex
# that answers --version. Both claude copies keep their state in STUB_DIR,
# which is <target>/.git/stub: every session mounts the common dir, so the
# host and a container see the same files.
mkdir -p "$TMP_ROOT/bin"
cp "$SCRIPTS/stubs/gh" "$SCRIPTS/stubs/claude" "$TMP_ROOT/bin/"
printf '#!/bin/sh\necho codex 9.9.9\n' >"$TMP_ROOT/bin/codex"
chmod +x "$TMP_ROOT/bin/"*

# A target repo with a bare origin, the run's secrets, and $2 tickets on main.
fixture() {
  local dir="$1" tickets="$2"
  git init -q --bare -b main "$dir.origin.git"
  git init -q -b main "$dir"
  git -C "$dir" config user.name Tester
  git -C "$dir" config user.email tester@example.com
  git -C "$dir" remote add origin "$dir.origin.git"
  mkdir -p "$dir/docs/agents" "$dir/.to-done" "$dir/.scratch/demo/issues" "$dir/.git/stub"
  printf '| Role | Label |\n| --- | --- |\n' >"$dir/docs/agents/triage-labels.md"
  for l in ready-for-agent ready-for-human needs-info wontfix; do
    printf '| `%s` | `%s` |\n' "$l" "$l" >>"$dir/docs/agents/triage-labels.md"
  done
  for n in $(seq 1 "$tickets"); do
    printf '# 0%s: T%s\n\nStatus: ready-for-agent\n' "$n" "$n" >"$dir/.scratch/demo/issues/0$n-t.md"
  done
  printf 'GH_TOKEN=tok-1\nCLAUDE_CODE_OAUTH_TOKEN=cc-1\nCODEX_API_KEY=ck-1\n' >"$dir/.to-done/secrets"
  printf 'runs/\nsecrets\n' >"$dir/.to-done/.gitignore"
  printf '.sandcastle/\nnode_modules/\n' >"$dir/.gitignore"
  git -C "$dir" add -A
  git -C "$dir" commit -q -m seed
  git -C "$dir" push -q origin main
}

# The loop from $1 with image $IMAGE (default $IMG), and $FRONT first on PATH when
# set; the output goes to $TMP_ROOT/output.
loop() {
  local dir="$1"
  shift
  (cd "$dir" && PATH="${FRONT:+$FRONT:}$TMP_ROOT/bin:$PATH" STUB_DIR="$(git rev-parse --path-format=absolute --git-common-dir)/stub" \
    TO_DONE_IMAGE="${IMAGE:-$IMG}" node "$LOOP" demo "$@" skills=worktree) >"$TMP_ROOT/output" 2>&1
}
expect() {
  local want="$1" got="$2"
  shift 2
  [ "$got" = "$want" ] || fail "expected exit $want, got $got"
  for expected in "$@"; do
    grep -qF -- "$expected" "$TMP_ROOT/output" || fail "expected output to contain: $expected"
  done
}
lacks() { grep -qF -- "$1" "$TMP_ROOT/output" && fail "expected output not to contain: $1"; true; }
# No container is left from the stub image, nor one mounting the worktree the
# last session of $1 recorded (WORKTREE) or $1's common dir.
no_container() {
  local wt left
  wt="$(cat "$1/.git/stub/worktree")" || fail "no session recorded its worktree"
  left="$(docker ps -aq --filter "ancestor=$IMG-stub"; docker ps -aq --filter "volume=$wt"; docker ps -aq --filter "volume=$1/.git")"
  [ -z "$left" ] || fail "containers left: $left"
}

start="$TMP_ROOT/start"
fixture "$start" 1

# --- the image contract ---------------------------------------------------------
printf 'FROM scratch\n' | docker build -q --tag "$IMG-nolabel" - >/dev/null || fail "could not build a FROM scratch image"
IMAGE="$IMG-nolabel" loop "$start" plan runtime=sandbox
expect 2 "$?" "Refusing to start: image $IMG-nolabel carries no to-done.contract label, so it predates this version. Rebuild it: " \
  "build-image.sh --image-name $IMG-nolabel"
pass "an image with no contract label is refused"

printf 'FROM scratch\n' | docker build -q --label to-done.contract=0123456789abcdef --tag "$IMG-wrong" - >/dev/null || fail "could not build a labelled image"
IMAGE="$IMG-wrong" loop "$start" plan runtime=sandbox
expect 2 "$?" "Refusing to start: image $IMG-wrong was built from other Dockerfiles (contract 0123456789ab; this run needs " \
  "Rebuild it from a checkout whose to-done Dockerfile matches this run's skills: " "build-image.sh --image-name $IMG-wrong"
pass "an image with another contract is refused"

(cd "$start" && bash "$SCRIPTS/build-image.sh" --image-name "$IMG") >"$TMP_ROOT/output" 2>&1 || fail "build-image.sh failed"
contract="$(docker image inspect --format '{{ index .Config.Labels "to-done.contract" }}' "$IMG")"
[[ "$contract" =~ ^[0-9a-f]{64}$ ]] || fail "build-image.sh left no contract label: $contract"

loop "$start" plan runtime=sandbox
expect 0 "$?" "Image: $IMG (contract ${contract:0:12})" "Base: main ("
grep -qE '^Tools \(the driver\): git [0-9.]+  gh 2\.102\.0$' "$TMP_ROOT/output" || fail "the driver's Tools line"
grep -qE '^Tools \(the sandbox runtime\): claude [0-9.]+  git [0-9.]+  gh [0-9.]+  codex [0-9.]+  jq [0-9.]+  node ABI [0-9]+$' "$TMP_ROOT/output" || fail "the sandbox runtime's Tools line"
pass "an image built by build-image.sh passes the contract, and both probe environments run"

# A gh first on the host PATH presenting another token: the driver's identity
# fails; the image's own gh presents GH_TOKEN.
mkdir -p "$TMP_ROOT/other"
printf '#!/bin/sh\n[ "$1 $2" = "auth token" ] && { echo other; exit 0; }\nexec "%s" "$@"\n' "$TMP_ROOT/bin/gh" >"$TMP_ROOT/other/gh"
chmod +x "$TMP_ROOT/other/gh"
FRONT="$TMP_ROOT/other" loop "$start" plan runtime=sandbox
expect 2 "$?" "gh in the driver presents another token than GH_TOKEN in .to-done/secrets."
grep -qF "Tools (the sandbox runtime): " "$TMP_ROOT/output" || fail "the sandbox runtime was not probed"
lacks "gh in the sandbox runtime"
pass "a host gh presenting another token refuses for the driver only"

# --- identity from a linked worktree -------------------------------------------
# Its common dir lies outside it, so the probe container must mount it to read
# the repo-local credential configuration the run overrides.
linked="$TMP_ROOT/linked"
git -C "$start" worktree add -q -b linked "$linked" main
cp "$start/.to-done/secrets" "$linked/.to-done/secrets"
git -C "$start" config remote.origin.pushurl https://github.com/me/smoke.git
git -C "$start" config credential.helper '!f() { echo password=other; }; f'
loop "$linked" plan runtime=sandbox base=main
expect 0 "$?" "Tools (the driver): " "Tools (the sandbox runtime): " "Base: main ("
lacks "presents"
git -C "$start" config --unset remote.origin.pushurl
git -C "$start" config --unset credential.helper
pass "from a linked worktree with a repo-local credential helper, both environments pass identity"

# --- phase sessions in containers ----------------------------------------------
# A test image on the contract-labelled one: its claude runs the stub with
# STUB_DIR in the session's common dir, and its label is the same contract.
ctx="$TMP_ROOT/image"
mkdir -p "$ctx"
cp "$SCRIPTS/stubs/claude" "$ctx/claude"
cat >"$ctx/wrapper" <<'EOF'
#!/bin/sh
STUB_DIR="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)/stub"
export STUB_DIR
exec /usr/local/lib/to-done-stub/claude "$@"
EOF
cat >"$ctx/Dockerfile" <<EOF
FROM $IMG
COPY --chmod=755 claude wrapper /usr/local/lib/to-done-stub/
RUN ln -sf /usr/local/lib/to-done-stub/wrapper /home/agent/.local/bin/claude
EOF
docker build -q --label "to-done.contract=$contract" --tag "$IMG-stub" "$ctx" >"$TMP_ROOT/output" 2>&1 || fail "could not build the stub image"
# And one whose codex is broken, for the review's refusal.
printf '#!/bin/sh\necho "codex: broken" >&2\nexit 1\n' >"$ctx/codex"
cat >"$ctx/nocodex.Dockerfile" <<EOF
FROM $IMG-stub
COPY --chmod=755 codex /usr/local/lib/to-done-stub/
USER 0:0
RUN ln -sf /usr/local/lib/to-done-stub/codex /usr/local/bin/codex
USER $(id -u):$(id -g)
EOF
docker build -q --label "to-done.contract=$contract" --tag "$IMG-nocodex" --file "$ctx/nocodex.Dockerfile" "$ctx" >"$TMP_ROOT/output" 2>&1 || fail "could not build the no-codex image"
export IMAGE="$IMG-stub"

# An implementer that closes the first ready ticket on its branch, with an outcome.
CLOSES='for f in .scratch/demo/issues/*.md; do grep -q ready-for-agent "$f" && break; done
sed -i "s/Status: ready-for-agent/Status: closed/" "$f"
git add -A && git commit -q -m "close $f"'
OUTCOME='done_ "<outcome>{\"result\":\"closed\",\"reason\":\"\"}</outcome>"'
# Records the session's worktree, as the host sees it, for no_container.
WORKTREE='dirname "$(cat "$(git rev-parse --git-dir)/gitdir")" >"$STUB_DIR/worktree"'
script() { printf '%s\n' "$3" >"$1/.git/stub/$2.sh"; }
calls() { cat "$1/.git/stub/calls" 2>/dev/null; }

drive="$TMP_ROOT/drive"
fixture "$drive" 2
script "$drive" implementer "init; transcript; $WORKTREE; $CLOSES; $OUTCOME"
loop "$drive" implement 1 runtime=sandbox
expect 0 "$?"
[ "$(calls "$drive")" = "implementer mode=bypassPermissions" ] || fail "calls: $(calls "$drive")"
grep -q '^TO_DONE_RUNTIME=sandbox$' "$drive/.git/stub/env.implementer" || fail "the session did not run in the sandbox"
git -C "$drive" show agent/demo:.scratch/demo/issues/01-t.md | grep -q "Status: closed" || fail "ticket 1 did not land"
no_container "$drive"
pass "a stub claude session in a container passes the session checks, and no container is left"

# A structured-output retry: the first answer is invalid, the resumed session corrects it.
rm -f "$drive/.git/stub/calls"
script "$drive" implementer "init; transcript; $WORKTREE; done_ '<outcome>not json</outcome>'"
script "$drive" implementer-retry "init; transcript; $CLOSES; result '<outcome>{\"result\":\"closed\",\"reason\":\"\"}</outcome>'"
loop "$drive" implement 2 runtime=sandbox
expect 0 "$?"
[ "$(calls "$drive")" = "$(printf 'implementer mode=bypassPermissions\nimplementer-retry mode=bypassPermissions')" ] || fail "calls: $(calls "$drive")"
run_dir="$(sed -n 's/^Run: \(.*\) (pid.*/\1/p' "$TMP_ROOT/output")"
[ "$(find "$run_dir/tools/claude/projects" -name '*.jsonl' | wc -l)" = 1 ] || fail "expected one transcript, resumed in place"
git -C "$drive" show agent/demo:.scratch/demo/issues/02-t.md | grep -q "Status: closed" || fail "ticket 2 did not land"
no_container "$drive"
pass "a structured-output retry captures the session and resumes it in the container"

# A committed SessionStart hook: Claude Code reports hook events before init.
# The stub emits them only when the worktree holds the hook.
hooked="$TMP_ROOT/hooked"
fixture "$hooked" 2
mkdir -p "$hooked/.claude"
printf '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"true"}]}]}}\n' >"$hooked/.claude/settings.json"
git -C "$hooked" add .claude/settings.json
git -C "$hooked" commit -q -m hook
git -C "$hooked" push -q origin main
script "$hooked" implementer 'grep -q SessionStart .claude/settings.json && { hooks; touch "$STUB_DIR/hooked.$TO_DONE_RUNTIME"; }
init; transcript; '"$WORKTREE; $CLOSES; $OUTCOME"
loop "$hooked" implement 1 runtime=host
expect 0 "$?"
loop "$hooked" implement 2 runtime=sandbox
expect 0 "$?"
[ -f "$hooked/.git/stub/hooked.host" ] && [ -f "$hooked/.git/stub/hooked.sandbox" ] || fail "the hook events were not emitted in both runtimes"
no_container "$hooked"
pass "a committed SessionStart hook passes the init check in the container as on the host"

# A stub reporting permission mode default: stopped at its init event.
faulty="$TMP_ROOT/faulty"
fixture "$faulty" 2
script "$faulty" planner "$WORKTREE; hooks; init default; sleep 3; touch \"\$STUB_DIR/marker\"; done_"
loop "$faulty" auto runtime=sandbox
expect 1 "$?" "Incomplete: planner hit a systemic fault: the planner session started in permission mode default, not bypassPermissions."
grep -q '^implementer' "$faulty/.git/stub/calls" && fail "an implementer session started after the fault"
sleep 4
[ -f "$faulty/.git/stub/marker" ] && fail "the stub ran on past its init event"
no_container "$faulty"
pass "a stub reporting permission mode default ends the run as a systemic fault, and no container is left"

# --- the review's refusal ------------------------------------------------------
# A drained queue on a published agent/demo with an open stalled PR #7, and an
# image whose codex is broken: the review refuses with its rerun command.
review="$TMP_ROOT/review"
fixture "$review" 1
git -C "$review" checkout -q -b agent/demo
sed -i 's/Status: ready-for-agent/Status: closed/' "$review/.scratch/demo/issues/01-t.md"
git -C "$review" commit -q -am drained
git -C "$review" push -q origin agent/demo
git -C "$review" checkout -q main
printf '{"labels":["spec:demo","needs-info"]}\n' >"$review/.git/stub/pr.json"
IMAGE="$IMG-nocodex" loop "$review" review runtime=sandbox
expect 2 "$?" "Warning: codex is not usable in the sandbox runtime: codex: broken." \
  "Cannot review PR #7: codex is not usable in the sandbox runtime: codex: broken." \
  "Fix that, then run the review on its own: node $LOOP demo review "
grep -F "Fix that, then run the review on its own:" "$TMP_ROOT/output" | grep -qF "runtime=sandbox" || fail "the rerun command lacks runtime=sandbox"
pass "a sandbox review that refuses prints a rerun command carrying runtime=sandbox"

echo "1..$pass_count"
