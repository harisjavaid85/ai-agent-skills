#!/usr/bin/env bash
set -uo pipefail

# Drives the real loop.mts 'plan' phase against a local bare origin and a stub
# gh, and asserts how startup resolves the base or refuses. 'plan' with one
# ticket and no agent/<slug> branch never starts a container, so only the
# image's presence is needed: TO_DONE_IMAGE names any image the host has.

REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOOP="$REPO/skills/in-progress/to-done/scripts/loop.mts"
TMP_ROOT="$(mktemp -d)"
trap 'rm -rf "$TMP_ROOT"' EXIT

image="$(docker images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | head -n1)"
[ -n "$image" ] || { echo "skip: no docker image on this host"; exit 0; }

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

# Stub gh: 'repo view' prints FAKE_GH_REPO, or FAKE_ORIGIN_REPO when given a
# URL (me/fork for a URL naming fork.git); 'pr list' prints FAKE_PRS; anything
# else prints an empty list.
mkdir -p "$TMP_ROOT/bin"
cat >"$TMP_ROOT/bin/gh" <<'EOF'
#!/usr/bin/env bash
case "$1 $2" in
  "repo view")
    case "$3" in *example.invalid*) echo "push repository lookup failed: $3" >&2; exit 1 ;; *fork.git) echo "me/fork"; exit 0 ;; esac
    if [ "$3" != "--json" ]; then echo "${FAKE_ORIGIN_REPO:-me/smoke}"; else echo "${FAKE_GH_REPO:-me/smoke}"; fi ;;
  "pr list") echo "${FAKE_PRS:-[]}" ;;
  *) echo "[]" ;;
esac
EOF
chmod +x "$TMP_ROOT/bin/gh"

origin="$TMP_ROOT/origin.git"
target="$TMP_ROOT/target"
git init -q --bare -b main "$origin"
git init -q -b main "$target"
git -C "$target" remote add origin "$origin"
mkdir -p "$target/docs/agents" "$target/.to-done" "$target/.scratch/demo/issues"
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
printf 'GH_TOKEN=placeholder\nCLAUDE_CODE_OAUTH_TOKEN=placeholder\nOPENAI_API_KEY=placeholder\n' \
  >"$target/.to-done/secrets"
ln -s "$REPO/node_modules" "$target/node_modules"
git -C "$target" commit -q --allow-empty -m init
weird='rel/$HOME;x'
for b in main dev "$weird"; do git -C "$target" push -q origin "HEAD:refs/heads/$b"; done
git -C "$target" fetch -q origin

# $1 = expected exit, $2 = a base= argument or '-' for none, then grep -F patterns.
launch() {
  local want="$1" arg="$2"
  shift 2
  local args=(demo "${PHASE:-plan}")
  [ "$arg" = "-" ] || args+=("$arg")
  (cd "$target" && PATH="$TMP_ROOT/bin:$PATH" TO_DONE_IMAGE="$image" node "$LOOP" "${args[@]}") \
    >"$TMP_ROOT/output" 2>&1
  local got=$?
  [ "$got" = "$want" ] || fail "expected exit $want, got $got"
  for expected in "$@"; do
    grep -qF -- "$expected" "$TMP_ROOT/output" || fail "expected output to contain: $expected"
  done
}

# An open PR for agent/demo with base $1, its head in fork owner $2 (default me).
pr() { printf '[{"number":7,"baseRefName":"%s","isDraft":true,"headRefOid":"x","headRepository":{"name":"smoke"},"headRepositoryOwner":{"login":"%s"},"labels":[],"assignees":[]}]' "$1" "${2:-me}"; }

launch 0 - "Base: main (" '"base": "main"'
pass "no base= takes the branch checked out at launch"

launch 0 base=dev "Base: dev (" '"base": "dev"'
pass "base= picks the base"

launch 0 "base=$weird" "Base: $weird (" "\"base\": \"$weird\""
pass "a base holding \$ and ; is passed through unexpanded"

git -C "$target" checkout -q --detach
launch 2 - "Refusing to start" "detached"
pass "a detached HEAD without base= is refused"
launch 0 base=dev "Base: dev ("
pass "a detached HEAD with base= starts"
git -C "$target" checkout -q main

launch 2 base=agent/other "Refusing to start" "agent/"
pass "an agent/* base is refused"

launch 2 "base=a..b" "Refusing to start: a..b is not a valid branch name."
pass "an invalid branch name is refused"

launch 2 base=missing "Refusing to start: could not fetch origin/missing"
pass "a base origin lacks is refused"

git -C "$target" commit -q --allow-empty -m local-only
git -C "$target" branch -q -f dev HEAD
git -C "$target" reset -q --hard origin/main
launch 2 base=dev "Refusing to start" "dev"
pass "a local base ahead of origin is refused"
git -C "$target" branch -q -f dev origin/dev

FAKE_PRS="$(pr main)" launch 0 - "Base: main ("
FAKE_PRS="$(pr main)" launch 2 base=dev "Refusing to start" "#7"
pass "the open PR's base wins and a conflicting base= is refused"

FAKE_PRS="$(pr dev other)" launch 0 - "Base: main ("
pass "a same-named PR from another fork is ignored"

git -C "$target" config branch.agent/demo.toDoneBase dev
launch 0 - "Base: dev ("
launch 2 base=main "Refusing to start" "dev"
pass "the stored base is used and a conflicting base= is refused"
git -C "$target" config --unset branch.agent/demo.toDoneBase

FAKE_ORIGIN_REPO=me/fork launch 2 - "Refusing to start: gh targets me/smoke but origin fetches from me/fork"
pass "gh resolving another repository than origin is refused"

# A publishing phase: refused before any container starts, so 'pr' is safe here.
refused() {
  (cd "$target" && PATH="$TMP_ROOT/bin:$PATH" TO_DONE_IMAGE="$image" node "$LOOP" demo pr) >"$TMP_ROOT/output" 2>&1
  [ $? = 2 ] || fail "expected exit 2"
  grep -qF "Refusing to start: $1" "$TMP_ROOT/output" || fail "expected: Refusing to start: $1"
}
git -C "$target" commit -q --allow-empty -m unpublished
git -C "$target" branch -q agent/demo HEAD
git -C "$target" reset -q --hard origin/main
refused "agent/demo has commits that were never published."
pass "an unpublished agent branch with its own commits is refused"

git -C "$target" push -q origin "main:refs/heads/agent/demo"
refused "agent/demo has commits its remote lacks, left by an earlier run."
pass "an agent branch ahead of its push remote is refused"

git -C "$target" config remote.origin.pushurl "$TMP_ROOT/absent.git"
refused "could not read agent/demo on its push remote. Check access with git ls-remote"
grep -qF "absent.git" "$TMP_ROOT/output" && fail "the refusal must not print the push URL"
pass "an unreadable push remote is refused, not taken as unpublished"

git init -q --bare -b main "$TMP_ROOT/push.git"
git -C "$target" push -q "$TMP_ROOT/push.git" "main:refs/heads/main" "agent/demo:refs/heads/agent/demo"
git -C "$target" config remote.origin.pushurl "$TMP_ROOT/push.git"
git -C "$target" push -q "$origin" "agent/demo:refs/heads/agent/demo"
git -C "$TMP_ROOT/push.git" update-ref refs/heads/agent/demo "$(git -C "$target" rev-parse main)"
refused "agent/demo has commits its remote lacks, left by an earlier run."
pass "the push remote decides, not the fetch remote"
git -C "$target" config --unset remote.origin.pushurl

# Behind or missing locally: refused with the command that levels it; nothing is moved.
git -C "$target" commit -q --allow-empty -m published-elsewhere
git -C "$target" push -q origin "+HEAD:refs/heads/agent/demo"
remote_tip="$(git -C "$target" rev-parse HEAD)"
git -C "$target" reset -q --hard origin/main
git -C "$target" branch -q -f agent/demo origin/main
local_tip="$(git -C "$target" rev-parse agent/demo)"
refused "agent/demo is behind its remote. Bring it level first: git fetch \"\$(git remote get-url --push origin)\" 'agent/demo:agent/demo'"
[ "$(git -C "$target" rev-parse agent/demo)" = "$local_tip" ] || fail "agent/demo must not move"
pass "a local agent branch behind its push remote is refused, not levelled"

git -C "$target" branch -q -D agent/demo
refused "agent/demo exists on its remote but is missing locally. Fetch it first: git fetch \"\$(git remote get-url --push origin)\" 'agent/demo:agent/demo'"
git -C "$target" rev-parse -q --verify refs/heads/agent/demo >/dev/null && fail "agent/demo must not be created"
pass "a missing local agent branch is refused, not created"

# 'review' with no open PR stops right after the guard: a level branch passes it.
git -C "$target" fetch -q origin "agent/demo:agent/demo"
PHASE=review launch 2 - "No open pull request"
[ "$(git -C "$target" rev-parse agent/demo)" = "$remote_tip" ] || fail "agent/demo should be at the remote tip"
pass "a local agent branch level with its push remote starts"

git -C "$target" config remote.origin.pushurl "https://user:s3cret@example.invalid/x.git"
(cd "$target" && PATH="$TMP_ROOT/bin:$PATH" TO_DONE_IMAGE="$image" node "$LOOP" demo pr) >"$TMP_ROOT/output" 2>&1
[ $? = 2 ] || fail "expected exit 2"
grep -qF "gh could not resolve the repository of git remote get-url --push origin" "$TMP_ROOT/output" || fail "expected the push repository lookup to fail"
grep -qF "s3cret" "$TMP_ROOT/output" && fail "a failed lookup must not print the push URL"
git -C "$target" config --unset remote.origin.pushurl
pass "a failed repository lookup does not print the push URL"

git -C "$target" remote set-url origin "https://user:s3cret@example.invalid/x.git"
(cd "$target" && PATH="$TMP_ROOT/bin:$PATH" TO_DONE_IMAGE="$image" node "$LOOP" demo pr) >"$TMP_ROOT/output" 2>&1
[ $? = 2 ] || fail "expected exit 2"
grep -qF "gh could not resolve the repository of git remote get-url origin" "$TMP_ROOT/output" || fail "expected the fetch repository lookup to fail"
grep -qF "s3cret" "$TMP_ROOT/output" && fail "a failed lookup must not print the fetch URL"
git -C "$target" remote set-url origin "$origin"
pass "a failed fetch repository lookup does not print its URL"

git -C "$target" config remote.origin.pushurl "$TMP_ROOT/fork.git"
refused "origin pushes to me/fork but fetches from me/smoke"
git -C "$target" config --unset remote.origin.pushurl
pass "origin pushing to another repository is refused"

# A shared branch whose queue cannot be read refuses, rather than reading as no queue.
missing_tree=$(printf '040000 tree %s\t.scratch\n' 1111111111111111111111111111111111111111 | git -C "$target" mktree --missing)
git -C "$target" update-ref refs/heads/agent/demo "$(git -C "$target" commit-tree "$missing_tree" -m unreadable)"
launch 2 - "Could not read agent/demo to find the demo queue"
pass "an unreadable queue on the shared branch is refused"

echo "1..$pass_count"
