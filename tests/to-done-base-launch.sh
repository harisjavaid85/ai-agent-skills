#!/usr/bin/env bash
set -uo pipefail

# Drives the real loop.mts against a local bare origin and stub agent tools,
# and asserts how startup resolves the base or refuses. 'plan' with one ticket
# and no agent/<slug> branch never starts a phase session.

REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOOP="$REPO/skills/in-progress/to-done/scripts/loop.mts"
SKILL_DIR="$REPO/skills/in-progress/to-done"
TMP_ROOT="$(mktemp -d)"
trap 'pkill -KILL -f "$TMP_ROOT" 2>/dev/null; rm -rf "$TMP_ROOT"' EXIT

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
# URL (me/fork for a URL naming fork.git); 'pr list' prints FAKE_PRS and
# 'pr view' FAKE_COMMENTS; the paged
# issues endpoint for kind:spec prints FAKE_SPECS (one issue per line), and fails
# when it is "-", and prints no issue otherwise; 'auth
# token' and 'auth git-credential' present FAKE_TOKEN (default GH_TOKEN), and
# fail when FAKE_TOKEN is "-". Every call is appended to STUB_LOG when set.
mkdir -p "$TMP_ROOT/bin"
cat >"$TMP_ROOT/bin/gh" <<'EOF'
#!/usr/bin/env bash
[ -n "${STUB_LOG:-}" ] && echo "$*" >>"$STUB_LOG"
token="${FAKE_TOKEN-$GH_TOKEN}"
case "$1 ${2:-}" in
  "--version ") echo "gh version 2.102.0 (2026-09-30)" ;;
  "auth token") [ "$token" = "-" ] && exit 1; echo "$token" ;;
  "auth git-credential")
    cat >/dev/null
    printf 'protocol=https\nhost=github.com\nusername=x-access-token\npassword=%s\n' "${FAKE_CRED-$token}" ;;
  "api user") echo "me" ;;
  "repo view")
    case "$3" in *example.invalid*) echo "push repository lookup failed: $3" >&2; exit 1 ;; *fork.git) echo "me/fork"; exit 0 ;; esac
    if [ "$3" != "--json" ]; then echo "${FAKE_ORIGIN_REPO:-me/smoke}"; else echo "${FAKE_GH_REPO:-me/smoke}"; fi ;;
  "pr list") case "$*" in *"--state merged"*) echo "[]" ;; *) echo "${FAKE_PRS:-[]}" ;; esac ;;
  "pr view") echo "${FAKE_COMMENTS:-[]}" ;;
  "api --paginate")
    case "$3" in *kind%3Aspec*) [ "${FAKE_SPECS:-}" = "-" ] && { echo "spec lookup failed" >&2; exit 1; }; printf '%s' "${FAKE_SPECS:-}" ;; esac ;;
  *) echo "[]" ;;
esac
EOF
# Stub claude and codex: a version line, or exit 1 when FAKE_BROKEN names them.
# 'codex sandbox' starts, or fails with FAKE_SANDBOX_ERROR when that is set.
for tool in claude codex; do
  cat >"$TMP_ROOT/bin/$tool" <<EOF
#!/usr/bin/env bash
case " \${FAKE_BROKEN:-} " in *" $tool "*) echo "$tool: broken" >&2; exit 1 ;; esac
[ "\$1" = "--version" ] && { echo "$tool 9.9.9"; exit 0; }
if [ "\$1" = sandbox ]; then
  [ -z "\${FAKE_SANDBOX_ERROR:-}" ] || { echo "\$FAKE_SANDBOX_ERROR" >&2; exit 1; }
  exit 0
fi
exit 1
EOF
done
chmod +x "$TMP_ROOT/bin/"*

origin="$TMP_ROOT/origin.git"
target="$TMP_ROOT/target"
git init -q --bare -b main "$origin"
git init -q -b main "$target"
git -C "$target" config user.name Tester
git -C "$target" config user.email tester@example.com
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
printf 'GH_TOKEN=placeholder\nCLAUDE_CODE_OAUTH_TOKEN=placeholder\nCODEX_API_KEY=placeholder\n' \
  >"$target/.to-done/secrets"
printf 'runs/\nsecrets\n' >"$target/.to-done/.gitignore"
printf '.sandcastle/\nnode_modules\n' >"$target/.gitignore"
ln -s "$REPO/node_modules" "$target/node_modules"
git -C "$target" add .gitignore .to-done/.gitignore
git -C "$target" commit -q -m init
weird='rel/$HOME;x'
for b in main dev "$weird"; do git -C "$target" push -q origin "HEAD:refs/heads/$b"; done
git -C "$target" fetch -q origin

# The loop with the stubs first on PATH, from the target root; the output goes to $TMP_ROOT/output.
loop() {
  (cd "$target" && PATH="$TMP_ROOT/bin:$PATH" node "$LOOP" "$@") >"$TMP_ROOT/output" 2>&1
}
expect() {
  local want="$1" got="$2"
  shift 2
  [ "$got" = "$want" ] || fail "expected exit $want, got $got"
  for expected in "$@"; do
    grep -qF -- "$expected" "$TMP_ROOT/output" || fail "expected output to contain: $expected"
  done
}
# The output holds $1 verbatim, line breaks included.
holds() {
  [[ "$(cat "$TMP_ROOT/output")" == *"$1"* ]] || fail "expected output to hold:
$1"
}
# The last run's status.json passes the JavaScript test $1 of its state s.
status_check() {
  local dir
  dir="$(sed -n 's/^Run: \(.*\) (pid [0-9]*)$/\1/p' "$TMP_ROOT/output")"
  node -e '
    const s = JSON.parse(require("fs").readFileSync(process.argv[1] + "/status.json", "utf8"));
    const [, , test, ...args] = process.argv;
    if (!new Function("s", "args", "return " + test)(s, args)) { console.error(JSON.stringify(s, null, 2)); process.exit(1); }' "$dir" "$@" || fail "status.json: expected $1"
}
# The last run's status.json has outcome.result $1 and a reason holding $2.
status_is() { status_check 's.slug === "demo" && s.outcome?.result === args[0] && s.outcome.reason.includes(args[1])' "$1" "$2"; }
# $1 = expected exit, $2 = a keyword argument or '-' for none, then grep -F patterns.
launch() {
  local want="$1" arg="$2"
  shift 2
  local args=(demo "${PHASE:-plan}" skills=worktree)
  [ "$arg" = "-" ] || args+=("$arg")
  loop "${args[@]}"
  expect "$want" "$?" "$@"
  # In every run, no attention line is also the reason.
  status_check 's.attention.every((line) => !s.outcome.reason.includes(line))'
}

# An open PR for agent/demo with base $1, its head in fork owner $2 (default me).
pr() { printf '[{"number":7,"baseRefName":"%s","isDraft":true,"headRefOid":"%s","headRepository":{"name":"smoke"},"headRepositoryOwner":{"login":"%s"},"labels":%s,"assignees":%s}]' "$1" "${PR_HEAD:-x}" "${2:-me}" "${PR_LABELS:-[]}" "${PR_ASSIGNEES:-[]}"; }

launch 0 - "Base: main (" '"base": "main"'
status_is finished ""
pass "no base= takes the branch checked out at launch"

grep -qE '^Run: .*/\.to-done/runs/demo-[0-9]{8}T[0-9]{6}Z-[0-9]+ \(pid [0-9]+\)$' "$TMP_ROOT/output" || fail "the first line names the run"
grep -qF "Settings: TO_DONE_SKILLS=worktree (keyword)" "$TMP_ROOT/output" || fail "the Settings line"
grep -qF "Runtime: host" "$TMP_ROOT/output" || fail "the Runtime line"
grep -qE "^Skills: worktree from [0-9a-f]{12}, tree [0-9a-f]{12}$" "$TMP_ROOT/output" || fail "the Skills line"
grep -qF "Agent env: CI  CLAUDE_CODE_OAUTH_TOKEN  CLAUDE_CONFIG_DIR  CODEX_API_KEY  CODEX_HOME  CROSS_CHECK_REVIEWER_SANDBOX  GH_CONFIG_DIR  GH_TOKEN  GIT_CONFIG_COUNT" "$TMP_ROOT/output" || fail "the Agent env line"
grep -qE "^Tools \(the host runtime\): claude 9\.9\.9  git [0-9.]+  gh 2\.102\.0  codex 9\.9\.9  jq [0-9.]+  node ABI [0-9]+$" "$TMP_ROOT/output" || fail "the Tools line"
grep -q "^Warning" "$TMP_ROOT/output" && fail "a healthy launch warns"
run_dir="$(sed -n 's/^Run: \(.*\) (pid.*/\1/p' "$TMP_ROOT/output")"
[ "$(stat -c %a "$run_dir")" = 700 ] || fail "the run directory is private"
[ -f "$run_dir/tools/claude/settings.json" ] && [ -d "$run_dir/skills/in-progress/to-done" ] || fail "the run directory holds the tools and the snapshot"
pass "startup names the run, its settings, skills, env and tools, in a private run directory"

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
printf '# Two\n\nStatus: ready-for-agent\n' >"$target/.scratch/demo/issues/2.md"
launch 0 base=dev "a launch would refuse: dev has commits origin/dev lacks; push dev first."
loop demo implement 2 base=dev skills=worktree
expect 2 "$?" "Refusing to start: dev has commits origin/dev lacks; push dev first."
git -C "$target" rev-parse -q --verify refs/heads/agent/demo >/dev/null && fail "agent/demo must not be cut"
rm "$target/.scratch/demo/issues/2.md"
pass "a local base ahead of origin refuses the launch that would cut from it, and plan says so"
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

STUB_LOG="$TMP_ROOT/gh.log" FAKE_PRS="$(pr main)" launch 0 -
[ -s "$TMP_ROOT/gh.log" ] || fail "the stub gh recorded no call"
grep -E "^(pr edit|label create|issue edit|api -X)" "$TMP_ROOT/gh.log" && fail "plan made a gh write call"
rm -f "$TMP_ROOT/gh.log"
pass "plan against a PR that lacks its labels and assignee writes nothing"

# 'pr' for the launches refused before any phase session starts. A launch that
# goes through runs 'review', which without an open PR stops right after it.
refused() {
  loop demo pr skills=worktree
  [ $? = 2 ] || fail "expected exit 2"
  grep -qF "Refusing to start: $1" "$TMP_ROOT/output" || fail "expected: Refusing to start: $1"
}
levelled() { PHASE=review launch 2 - "No open pull request" "$@"; }
at() { git -C "$1" rev-parse -q --verify refs/heads/agent/demo; }

git -C "$target" commit -q --allow-empty -m unpublished
git -C "$target" branch -q agent/demo HEAD
git -C "$target" reset -q --hard origin/main
levelled "   published agent/demo: 1 commit an earlier run left"
status_is refused "No open pull request"
[ "$(at "$origin")" = "$(at "$target")" ] || fail "agent/demo should be published"
pass "an unpublished agent branch with its own commits is published"

git -C "$target" push -q origin "+main:refs/heads/agent/demo"
levelled "   published agent/demo: 1 commit an earlier run left"
[ "$(at "$origin")" = "$(at "$target")" ] || fail "agent/demo should be published"
pass "an agent branch ahead of its push remote is published"

git -C "$target" config remote.origin.pushurl "$TMP_ROOT/absent.git"
refused "could not read agent/demo on its push remote. Check access with git ls-remote"
grep -qF "absent.git" "$TMP_ROOT/output" && fail "the refusal must not print the push URL"
pass "an unreadable push remote is refused, not taken as unpublished"

git init -q --bare -b main "$TMP_ROOT/push.git"
git -C "$target" push -q "$TMP_ROOT/push.git" "main:refs/heads/main" "main:refs/heads/agent/demo"
git -C "$target" config remote.origin.pushurl "$TMP_ROOT/push.git"
levelled "   published agent/demo: 1 commit an earlier run left"
[ "$(at "$TMP_ROOT/push.git")" = "$(at "$target")" ] || fail "agent/demo should be published to the push remote"
pass "the push remote decides, not the fetch remote"
git -C "$target" config --unset remote.origin.pushurl

git -C "$target" commit -q --allow-empty -m published-elsewhere
git -C "$target" push -q origin "+HEAD:refs/heads/agent/demo"
remote_tip="$(git -C "$target" rev-parse HEAD)"
git -C "$target" reset -q --hard origin/main
local_tip="$(at "$target")"
refused "agent/demo and its remote have diverged: each has commits the other lacks."
[ "$(at "$target") $(at "$origin")" = "$local_tip $remote_tip" ] || fail "neither side must move"
pass "an agent branch that diverged from its push remote is refused, and neither side moves"

git -C "$target" branch -q -f agent/demo origin/main
levelled "   fetched agent/demo: 1 commit from origin"
[ "$(at "$target")" = "$remote_tip" ] || fail "agent/demo should be at the remote tip"
pass "a local agent branch behind its push remote is fetched"

git -C "$target" branch -q -D agent/demo
levelled "   fetched agent/demo: 1 commit from origin"
[ "$(at "$target")" = "$remote_tip" ] || fail "agent/demo should be at the remote tip"
pass "a missing local agent branch is fetched"

levelled
grep -qE "^   (published|fetched) agent/demo" "$TMP_ROOT/output" && fail "a level branch needs nothing"
pass "a local agent branch level with its push remote starts"

# since=approved goes with the review phase only, and takes no other value.
usage="Usage: loop.mts <slug> [auto | plan | implement <ticket> | pr | review [since=approved]]"
for phase in auto plan "implement 1" pr; do
  loop demo $phase since=approved skills=worktree
  expect 2 "$?" "since=approved goes with the review phase only" "$usage"
done
loop demo since=approved skills=worktree
expect 2 "$?" "since=approved goes with the review phase only"
PHASE=review launch 2 since=main "since= must be approved" "$usage"
PHASE=review launch 2 since= "since= needs a value"
PHASE=review launch 2 since=approved "No open pull request"
pass "since= takes only approved, with the review phase only"

# A drained queue on agent/demo, so the review gets past the PR's state to its credentials.
drained() {
  export GIT_INDEX_FILE="$TMP_ROOT/drained-index"
  git -C "$target" read-tree "$remote_tip"
  blob="$(printf -- '---\nstatus: closed\nlabels: [ready-for-agent]\n---\n# A ticket\n' | git -C "$target" hash-object -w --stdin)"
  git -C "$target" update-index --add --cacheinfo "100644,$blob,.scratch/demo/issues/1.md"
  git -C "$target" commit-tree "$(git -C "$target" write-tree)" -p "$remote_tip" -m drained
}
drained_tip="$(drained)"
git -C "$target" update-ref refs/heads/agent/demo "$drained_tip"
git -C "$target" push -q origin agent/demo

# The review refuses without a usable codex, naming the command that reruns it.
FAKE_BROKEN=codex FAKE_PRS="$(PR_HEAD="$drained_tip" PR_LABELS='[{"name":"needs-info"},{"name":"spec:demo"}]' PR_ASSIGNEES='[{"login":"me"}]' pr main)" \
  PHASE=review launch 2 - \
  "Warning: codex is not usable in the host runtime: codex: broken." \
  "The review phase will refuse to start." \
  "Cannot review PR #7: codex is not usable in the host runtime: codex: broken." \
  "Fix that, then run the review on its own: node $LOOP demo review skills=worktree"
status_check '!s.attention.some((line) => line.startsWith("Warning: codex is not usable"))'
pass "an unusable codex warns at startup and refuses the review with its rerun command"

# Review-time checks with a usable codex: the reviewer sandbox, then the bound login itself.
review_pr="$(PR_HEAD="$drained_tip" PR_LABELS='[{"name":"needs-info"},{"name":"spec:demo"}]' PR_ASSIGNEES='[{"login":"me"}]' pr main)"
FAKE_PRS="$review_pr" FAKE_SANDBOX_ERROR="sandbox: bwrap: No permissions to create a new namespace" PHASE=review launch 2 -
holds "Cannot review PR #7: Codex's reviewer sandbox cannot start here: sandbox: bwrap: No permissions to create a new namespace.
Fix that, then run the review on its own: node $LOOP demo review skills=worktree"
pass "the review refuses when Codex's reviewer sandbox cannot start, with its rerun command"

cp "$target/.to-done/secrets" "$TMP_ROOT/secrets.keep"
printf 'GH_TOKEN=placeholder\nCLAUDE_CODE_OAUTH_TOKEN=placeholder\nCODEX_AUTH_FILE=%s\n' "$TMP_ROOT/no-login.json" >"$target/.to-done/secrets"
FAKE_PRS="$review_pr" PHASE=review launch 2 -
holds "Cannot review PR #7: $TMP_ROOT/no-login.json does not exist; run \`codex login\`.
Fix that, then run the review on its own: node $LOOP demo review skills=worktree"
cp "$TMP_ROOT/secrets.keep" "$target/.to-done/secrets"
pass "the review refuses a Codex login that is not usable, with its rerun command"

# A review since the last approval: refused without one, before the credentials are looked at; with one, its rerun command keeps since=approved.
FAKE_PRS="$review_pr" FAKE_BROKEN=codex PHASE=review launch 2 since=approved \
  "Not reviewing: PR #7 has no approved commit to review from. Run a full review: node $LOOP demo review skills=worktree"
grep -qF "Cannot review" "$TMP_ROOT/output" && fail "the refusal comes before the reviewer's credentials"
fork="$(git -C "$target" merge-base origin/main "$drained_tip")"
approval='[{"id":"v1","viewerDidAuthor":true,"body":"<!-- to-done:reviewed -->\n## Cross-check report\n\nStatus: approved\nReviewed: '"$fork..$remote_tip"'"}]'
FAKE_COMMENTS="$approval" FAKE_PRS="$review_pr" FAKE_BROKEN=codex PHASE=review launch 2 since=approved \
  "Fix that, then run the review on its own: node $LOOP demo review since=approved skills=worktree"
pass "a review since the last approval refuses without one, and its rerun command keeps since=approved"
git -C "$target" update-ref refs/heads/agent/demo "$remote_tip"
git -C "$target" push -q origin "+agent/demo"

git -C "$target" config remote.origin.pushurl "https://user:s3cret@example.invalid/x.git"
refused "origin's push URL carries credentials (https://***@example.invalid/x.git). A run reaches GitHub with GH_TOKEN only; remove them: git remote set-url --push origin https://example.invalid/x.git"
grep -qF "s3cret" "$TMP_ROOT/output" && fail "the refusal must not print the credential"
git -C "$target" config --unset remote.origin.pushurl
pass "a push URL carrying credentials is refused without printing them"

git -C "$target" remote set-url origin "https://user:s3cret@example.invalid/x.git"
refused "origin's fetch URL carries credentials (https://***@example.invalid/x.git)"
grep -qF "s3cret" "$TMP_ROOT/output" && fail "the refusal must not print the credential"
git -C "$target" remote set-url origin "$origin"
pass "a fetch URL carrying credentials is refused without printing them"

git -C "$target" config remote.origin.pushurl "$TMP_ROOT/fork.git"
refused "origin pushes to me/fork but fetches from me/smoke"
git -C "$target" config --unset remote.origin.pushurl
pass "origin pushing to another repository is refused"

# --- identity (I6): a GitHub push URL, stopping at the probes -----------------
gh_push="https://github.com/me/smoke.git"
git -C "$target" config remote.origin.pushurl "$gh_push"

git -C "$target" config credential.helper '!f() { echo password=other; }; f'
git -C "$target" config http.extraHeader "X-Generic: 1"
launch 0 - "Base: main ("
pass "a repo-local credential helper and a generic extra header do not reach the run"
git -C "$target" config --unset credential.helper
git -C "$target" config --unset http.extraHeader

FAKE_TOKEN=other launch 2 - "gh in the host runtime presents another token than GH_TOKEN in .to-done/secrets. Every GitHub call of a run acts as one identity; look for a gh wrapper or token source on PATH (command -v gh)."
pass "gh presenting another token is refused"

FAKE_TOKEN=- launch 2 - "gh in the host runtime cannot present a token"
pass "gh presenting no token is refused"

FAKE_CRED=other launch 2 - "git in the host runtime presents another credential for $gh_push than GH_TOKEN in .to-done/secrets."
pass "git presenting another credential is refused"

FAKE_CRED= launch 2 -
grep -qxF "Refusing to start: git in the host runtime presents no credential for $gh_push" "$TMP_ROOT/output" || fail "the no-credential refusal"
pass "git presenting no credential is refused"

git -C "$target" config http.https://github.com/.extraHeader "Authorization: SECRETHEADER"
launch 2 - "Refusing to start: git sends an extra HTTP header to $gh_push, which would stand in for GH_TOKEN. Find it with: git config --show-origin --name-only --get-regexp '^http\..*extraheader$' and remove it."
grep -qF "SECRETHEADER" "$TMP_ROOT/output" && fail "the refusal must not print the header"
git -C "$target" config --unset http.https://github.com/.extraHeader
pass "an extra header scoped to GitHub is refused without its value"

git -C "$target" config --add remote.origin.pushurl "$TMP_ROOT/push.git"
launch 2 - "Refusing to start: origin has 2 push URLs; a run pushes to exactly one. Keep one: git remote set-url --delete --push origin $TMP_ROOT/push.git"
git -C "$target" config --unset-all remote.origin.pushurl
pass "two push URLs are refused"

git -C "$target" config remote.origin.pushurl "ssh://github.com/me/smoke.git"
launch 2 - "Refusing to start: origin's push URL ssh://github.com/me/smoke.git reaches GitHub over ssh, which this run cannot authenticate; use https://github.com/me/smoke.git"
git -C "$target" config --unset remote.origin.pushurl
pass "a GitHub URL over ssh is refused"

# --- local refusals -------------------------------------------------------------
loop API plan
expect 2 "$?" "Refusing to start: API is not a spec slug; use lowercase letters, digits and single hyphens (it names the spec's branches)."
pass "a slug outside the grammar is refused"

loop demo plan runtime=bogus
expect 2 "$?" "runtime= must be one of host, sandbox"
loop demo plan base=main base=dev
expect 2 "$?" "base= given more than once"
loop demo plan skills=
expect 2 "$?" "skills= needs a value"
status_is refused "skills= needs a value"
pass "keyword errors, each leaving status.json refused"

TO_DONE_EFFORT_PLANNER=extreme launch 2 - 'TO_DONE_EFFORT_PLANNER or TO_DONE_EFFORT is "extreme"; expected one of: low, medium, high, xhigh, max.'
status_is refused 'TO_DONE_EFFORT_PLANNER or TO_DONE_EFFORT is "extreme"'
pass "an invalid effort is refused, and status.json says so"

mkdir "$target/.to-done/config"
launch 2 - "EISDIR"
status_is refused "EISDIR"
rmdir "$target/.to-done/config"
pass "a .to-done/config that cannot be read is refused, and status.json names the error"

xdg="$TMP_ROOT/xdg"
mkdir -p "$xdg/git"
echo "runs/" >"$xdg/git/ignore"
printf 'secrets\n' >"$target/.to-done/.gitignore"
XDG_CONFIG_HOME="$xdg" launch 2 - "is not gitignored by this repo; .to-done/.gitignore needs runs/ and secrets, and the root .gitignore needs .sandcastle/ (or .sandcastle/.gitignore needs worktrees/)"
printf 'runs/\nsecrets\n' >"$target/.to-done/.gitignore"
pass "a runs/ rule only in the global ignore file is refused"

mkdir -p "$target/.sandcastle"
printf 'ROGUE=1\n' >"$target/.sandcastle/.env"
launch 0 - "Warning: $target/.sandcastle/.env is ignored; a run's environment comes only from .to-done/secrets, .to-done/config and the launching environment."
status_check 's.attention.length === 1 && s.attention[0].startsWith("Warning: ")'
rm -rf "$target/.sandcastle"
pass "a .sandcastle/.env warns and the run starts"

loop demo plan skills=no-such-ref
expect 2 "$?" "Refusing to start: skills=no-such-ref names no commit in $REPO. Fetch it first: git -C $REPO fetch origin no-such-ref"
pass "an unknown skills ref is refused with the fetch command"

older="$(git -C "$REPO" rev-list -1 HEAD -- skills/in-progress/to-done)^"
loop demo plan "skills=$older"
code=$?
snapshot_td="$(git -C "$REPO" rev-parse "$older:skills/in-progress/to-done" | cut -c1-12)"
index="$TMP_ROOT/running-index"
GIT_INDEX_FILE="$index" git -C "$REPO" add -A -- skills/in-progress/to-done
running_td="$(git -C "$REPO" rev-parse "$(GIT_INDEX_FILE="$index" git -C "$REPO" write-tree):skills/in-progress/to-done" | cut -c1-12)"
rm -f "$index"
expect 2 "$code"
holds "Refusing to start: this run's skills tree holds another to-done ($snapshot_td) than the loop.mts running now ($running_td). Launch the loop.mts of the same skills, or pass skills=worktree."
pass "a skills tree with another to-done than the running loop is refused"

git -C "$target" config --unset user.name
git -C "$target" config --unset user.email
(cd "$target" && PATH="$TMP_ROOT/bin:$PATH" GIT_CONFIG_GLOBAL=/dev/null node "$LOOP" demo plan skills=worktree) >"$TMP_ROOT/output" 2>&1
expect 2 "$?" \
  'git has no user.name in this repo. Set it: git config --global user.name "<name>"' \
  'git has no user.email in this repo. Set it: git config --global user.email "<email>"'
git -C "$target" config user.name Tester
git -C "$target" config user.email tester@example.com
pass "a missing git identity is refused"

cat >"$TMP_ROOT/bin/git" <<EOF
#!/usr/bin/env bash
[ "\$1" = "--version" ] && { echo "git version 2.31.0"; exit 0; }
exec $(command -v git) "\$@"
EOF
chmod +x "$TMP_ROOT/bin/git"
launch 2 - "git 2.31 in the host runtime is older than 2.32, which GIT_CONFIG_GLOBAL needs"
rm "$TMP_ROOT/bin/git"
pass "an old git is refused"

FAKE_BROKEN=claude launch 2 - "claude is not usable in the host runtime: claude: broken"
pass "an unusable claude is refused"

printf '#!/bin/sh\nexit 1\n' >"$TMP_ROOT/bin/jq"
chmod +x "$TMP_ROOT/bin/jq"
launch 2 - "jq is not usable in the host runtime: "
rm "$TMP_ROOT/bin/jq"
pass "an unusable jq is refused"

FAKE_SANDBOX_ERROR="sandbox: bwrap: No permissions to create a new namespace" launch 0 -
holds "Warning: Codex's reviewer sandbox cannot start here: sandbox: bwrap: No permissions to create a new namespace.
  The review phase will refuse to start."
status_check 's.attention.length === 1 && s.attention[0].startsWith("Warning: Codex")'
pass "a reviewer sandbox that cannot start warns and the run starts"

# A node first on PATH that reports another ABI to the probe and runs the real node otherwise.
host_abi="$(node -p process.versions.modules)"
cat >"$TMP_ROOT/bin/node" <<EOF
#!/usr/bin/env bash
[ "\$*" = "-p process.versions.modules" ] && { echo $((host_abi + 1)); exit 0; }
exec $(printf %q "$(command -v node)") "\$@"
EOF
chmod +x "$TMP_ROOT/bin/node"
launch 0 - "node ABI $((host_abi + 1))"
holds "Warning: this host builds native modules for Node ABI $host_abi; the host runtime runs ABI $((host_abi + 1)).
  node_modules is copied from here for the implementer and the reviewer, so any dependency
  with an ABI-bound binary will fail to load in their sessions. N-API packages are unaffected.
  Rebuild the ones that are not, from TO_DONE_SETUP: \`pnpm rebuild <pkg>\`."
rm "$TMP_ROOT/bin/node"
pass "a runtime node with another ABI warns and the run starts"

# A stub docker, so the sandbox cases need no daemon: 'info' fails with
# FAKE_DOCKER_ERROR when that is set, and 'image inspect' finds no image.
cat >"$TMP_ROOT/bin/docker" <<'EOF'
#!/usr/bin/env bash
case "$1 ${2:-}" in
  "info "*) [ -z "${FAKE_DOCKER_ERROR:-}" ] || { echo "$FAKE_DOCKER_ERROR" >&2; exit 1; }; exit 0 ;;
  "image inspect") echo "Error: No such image: ${*: -1}" >&2; exit 1 ;;
esac
echo "stub docker: unexpected call: $*" >&2
exit 1
EOF
chmod +x "$TMP_ROOT/bin/docker"

FAKE_DOCKER_ERROR="Cannot connect to the Docker daemon at unix:///stub/docker.sock. Is the docker daemon running?" launch 2 runtime=sandbox
holds "Docker is not reachable:
Cannot connect to the Docker daemon at unix:///stub/docker.sock. Is the docker daemon running?"
pass "an unreachable Docker is refused with the daemon's error"

echo "TO_DONE_IMAGE=to-done:no-such-image" >"$target/.to-done/config"
launch 2 runtime=sandbox "Docker image \"to-done:no-such-image\" not found. Build it with:" "build-image.sh --image-name to-done:no-such-image"
rm "$target/.to-done/config"
rm "$TMP_ROOT/bin/docker"
pass "the sandbox image refusal names the image from .to-done/config"

# --- the background launch, the run directory, and the lock ------------------------
# The skill's launch, from the target root: prints the run directory.
background() {
  (cd "$target" && PATH="$TMP_ROOT/bin:$PATH" node "$LOOP" demo --background "$@")
}
# Waits until the run in directory $1 has recorded its outcome.
ended() {
  for _ in $(seq 1 100); do grep -q '"outcome": {' "$1/status.json" 2>/dev/null && break; sleep 0.1; done
}

held="$(background plan skills=worktree)"
[[ "$held" = /* ]] || fail "--background prints an absolute directory, got: $held"
ended "$held"
[ "$(stat -c %a "$held")" = 700 ] || fail "the run directory is private"
[ "$(head -n 1 "$held/console.log")" = "Run: $held (pid $(cat "$held/run.pid"))" ] || fail "console.log starts with the Run: line, and run.pid holds its pid"
pass "--background prints a private run directory the loop adopts"

cp "$held/status.json" "$TMP_ROOT/held-status"
loop demo plan skills=worktree "run=$held"
expect 2 "$?" "Refusing to start: run=$held must be a fresh directory under $target/.to-done/runs, mode 0700, holding only console.log; the loop's launch creates it."
cmp -s "$held/status.json" "$TMP_ROOT/held-status" || fail "the refused launch rewrote the earlier run's status.json"
pass "run= naming an earlier run's directory is refused, and that run's record is kept"

mkdir -m 700 "$target/.to-done/runs/demo-both"
touch "$target/.to-done/runs/demo-both/console.log"
loop demo plan skills=worktree --background run=.to-done/runs/demo-both
expect 2 "$?" "--background goes without run=" "$usage"
status_is refused "--background goes without run="
pass "--background with run= is a usage error"

chmod 500 "$target/.to-done/runs"
out="$(background plan skills=worktree 2>"$TMP_ROOT/output")"
code=$?
chmod 700 "$target/.to-done/runs"
expect 2 "$code" "Refusing to start: could not create $target/.to-done/runs/demo-"
[ -z "$out" ] || fail "a launch that made no run printed: $out"
pass "--background refuses, printing nothing, when the run directory cannot be created"

printf 'process.execPath = "/nonexistent/node";\n' >"$TMP_ROOT/no-node.mjs"
out="$(NODE_OPTIONS="--import=$TMP_ROOT/no-node.mjs" background plan skills=worktree 2>"$TMP_ROOT/output")"
expect 2 "$?" "Refusing to start: could not run /nonexistent/node: spawn /nonexistent/node ENOENT"
[ -z "$out" ] || fail "a launch whose loop never started printed: $out"
pass "--background refuses, printing nothing, when the loop cannot be spawned"

# With run=, the run directory is located without the slug: a malformed one is refused into status.json.
mkdir -m 700 "$target/.to-done/runs/bad-slug"
touch "$target/.to-done/runs/bad-slug/console.log"
loop API plan skills=worktree run=.to-done/runs/bad-slug
expect 2 "$?" "Refusing to start: API is not a spec slug"
node -e '
  const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  if (s.outcome?.result !== "refused" || !s.outcome.reason.includes("API is not a spec slug")) { console.error(JSON.stringify(s, null, 2)); process.exit(1); }' \
  "$target/.to-done/runs/bad-slug/status.json" || fail "status.json: expected refused for the slug"
pass "run= with a malformed slug leaves status.json refused"

mkdir -m 700 "$target/.to-done/runs/demo-x"
touch "$target/.to-done/runs/demo-x/other"
loop demo plan skills=worktree run=.to-done/runs/demo-x
expect 2 "$?" "Refusing to start: run=$target/.to-done/runs/demo-x must be a fresh directory under $target/.to-done/runs, mode 0700, holding only console.log; the loop's launch creates it."
pass "run= naming a directory that holds another file is refused"

# A driver held in a phase session by a sleeping claude holds the spec's lock.
cat >"$TMP_ROOT/bin/claude" <<'EOF'
#!/usr/bin/env bash
[ "$1" = "--version" ] && { echo "claude 9.9.9"; exit 0; }
cat >/dev/null
sleep 60
EOF
chmod +x "$TMP_ROOT/bin/claude"
git -C "$target" update-ref -d refs/heads/agent/demo
git -C "$target" push -q origin :refs/heads/agent/demo
printf '# Two\n\nStatus: ready-for-agent\n' >"$target/.scratch/demo/issues/2.md"
# Launched from a shell in a session of its own, which stays until it is killed.
setsid bash -c 'echo $$ >"$4/shell"; cd "$1" && PATH="$2:$PATH" node "$3" demo --background implement 2 skills=worktree >"$4/first"; exec sleep 60' \
  _ "$target" "$TMP_ROOT/bin" "$LOOP" "$TMP_ROOT" &
launcher=$!
for _ in $(seq 1 150); do pgrep -f "$TMP_ROOT/bin/claude --print" >/dev/null && break; sleep 0.1; done
first="$(cat "$TMP_ROOT/first")"
pgrep -f "$TMP_ROOT/bin/claude --print" >/dev/null || { cat "$first/console.log"; fail "the first run never reached its session"; }
pid="$(cat "$first/run.pid")"
[ "$(ps -o sid= -p "$pid" | tr -d ' ')" = "$pid" ] || fail "the loop leads a session of its own"
tr '\0' '\n' <"/proc/$pid/cmdline" | grep -qxF "run=$first" || fail "the loop's argv names its run directory"
tr '\0' '\n' <"/proc/$pid/cmdline" | grep -qxF -- --background && fail "the loop's argv still carries --background"
shell="$(cat "$TMP_ROOT/shell")"
kill -KILL -- "-$shell"
wait "$launcher" 2>/dev/null
for _ in $(seq 1 50); do kill -0 "$shell" 2>/dev/null || break; sleep 0.1; done
kill -0 "$shell" 2>/dev/null && fail "the launching shell did not stop"
kill -0 "$pid" 2>/dev/null || fail "the run died with the shell that launched it"
pgrep -f "$TMP_ROOT/bin/claude --print" >/dev/null || fail "the run's session died with the shell that launched it"
pass "--background returns while the loop runs in a session of its own, named by run=, and the run outlives its shell"

launch 2 - "Refusing to start: another to-done run of demo is running in this repository: pid $pid, run $first. Wait for it, or stop it: kill $pid"
pass "a second launch of the spec is refused, naming the holder"

second="$(background implement 2 skills=worktree)"
ended "$second"
cp "$second/console.log" "$TMP_ROOT/output"
status_is refused "another to-done run of demo is running in this repository: pid $pid"
pass "a refusal of a background launch lands in its status.json"

kill "$pid"
for _ in $(seq 1 100); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
kill -0 "$pid" 2>/dev/null && fail "the driver did not stop"
pgrep -f "$TMP_ROOT/bin/claude --print" >/dev/null && fail "the session outlived its driver"
pass "kill <pid> ends the driver and its session's processes"

node --input-type=module -e '
  import net from "node:net"; import { createHash } from "node:crypto"; import { realpathSync } from "node:fs";
  const dir = realpathSync(process.argv[1] + "/.git");
  const name = "\0to-done:" + createHash("sha256").update(dir + "\0demo").digest("hex");
  net.createServer(() => {}).listen(name, () => console.log("ready"));
  setTimeout(() => process.exit(0), 20000);' "$target" >"$TMP_ROOT/mute" &
mute=$!
for _ in $(seq 1 50); do grep -q ready "$TMP_ROOT/mute" && break; sleep 0.1; done
launch 2 - "Refusing to start: another to-done run of demo is running in this repository; its pid could not be read."
kill "$mute"
pass "a lock holder that answers nothing is refused with the no-pid text"

# Secrets are never committed, so a linked worktree reads the main worktree's.
linked="$TMP_ROOT/linked"
git -C "$target" worktree add -q --detach "$linked" origin/main
cp -r "$target/docs" "$target/.scratch" "$linked/"
(cd "$linked" && PATH="$TMP_ROOT/bin:$PATH" node "$LOOP" demo plan skills=worktree base=main) >"$TMP_ROOT/output" 2>&1
grep -qF "not found. Copy the template" "$TMP_ROOT/output" && fail "the linked worktree looked for its own secrets"
grep -qF "Agent env:" "$TMP_ROOT/output" || fail "the run did not get past reading its secrets"
grep -qxF "Secrets: $target/.to-done/secrets" "$TMP_ROOT/output" || fail "the console does not name the main worktree's secrets"
pass "a launch from a linked worktree with a detached HEAD and base= reads the main worktree's secrets"

# The secrets are checked where they live: the main worktree's ignore rules and index, not the linked one's.
linked_plan() { (cd "$linked" && PATH="$TMP_ROOT/bin:$PATH" node "$LOOP" demo plan skills=worktree base=main) >"$TMP_ROOT/output" 2>&1; }
printf 'runs/\n' >"$target/.to-done/.gitignore"
linked_plan
expect 2 "$?" "$target/.to-done/secrets is not gitignored by this repo"
printf 'runs/\nsecrets\n' >"$target/.to-done/.gitignore"
git -C "$target" add -f .to-done/secrets
linked_plan
expect 2 "$?" "$target/.to-done/secrets is tracked; untrack it: git -C $target rm -r --cached .to-done/secrets"
git -C "$target" rm -q --cached .to-done/secrets
git -C "$target" worktree remove --force "$linked"
pass "a linked-worktree launch checks the main worktree's secrets for ignore rules and tracking"

# A killed run's leftover that holds a hand-back is recorded before the queue is read, so nothing is dispatched.
cp "$target/docs/agents/triage-labels.md" "$TMP_ROOT/labels.keep"
sed -i 's/| `needs-info` |$/| `waiting on us` |/' "$target/docs/agents/triage-labels.md"
git -C "$target" worktree prune
for b in $(git -C "$target" for-each-ref --format='%(refname)' refs/heads/agent/); do git -C "$target" update-ref -d "$b"; done
seat="$TMP_ROOT/seat"
git -C "$target" worktree add -q -b agent/demo "$seat" origin/main
mkdir -p "$seat/.scratch/demo/issues"
printf '# Two\n\nStatus: ready-for-agent\n' >"$seat/.scratch/demo/issues/2.md"
git -C "$seat" add -A
git -C "$seat" commit -q -m queue
git -C "$target" push -q origin +agent/demo
queue_tip="$(git -C "$target" rev-parse agent/demo)"
git -C "$seat" checkout -q -b agent/demo.2
printf '# Two\n\nStatus: waiting on us\n\n## Comments\n\nWhich date format?\n' >"$seat/.scratch/demo/issues/2.md"
echo half >"$seat/half.txt"
printf '#!/bin/sh\n[ "$1" = "--version" ] && { echo "claude 9.9.9"; exit 0; }\nexit 1\n' >"$TMP_ROOT/bin/claude"
PHASE=auto launch 1 - "kept ticket 2's earlier attempt as agent/demo.wip-2-1" "1 ticket(s) remain, none workable: 1 handed back (2)"
status_check 's.attention.includes("ticket 2 was handed back; leaving it for a human")'
grep -q "^→ ticket" "$TMP_ROOT/output" && fail "a handed-back ticket was dispatched"
[ "$(git -C "$origin" rev-parse agent/demo~1)" = "$queue_tip" ] || fail "the hand-back is one published commit"
[ "$(git -C "$origin" diff --name-only "$queue_tip" agent/demo)" = .scratch/demo/issues/2.md ] || fail "the hand-back commit touches only the ticket file"
[ "$(git -C "$target" show agent/demo.wip-2-1:half.txt)" = half ] || fail "the attempt's code is saved"
cp "$TMP_ROOT/labels.keep" "$target/docs/agents/triage-labels.md"
git -C "$target" push -q origin :refs/heads/agent/demo
pass "a relaunch records a killed run's hand-back before reading the queue, and does not dispatch it"

# A GitHub queue's parent spec: more than one, or a failed lookup, refuses rather than reading as none.
git -C "$target" update-ref -d refs/heads/agent/demo
mv "$target/.scratch" "$TMP_ROOT/scratch.keep"
FAKE_SPECS=$'{"number":3}\n{"number":4}' launch 2 - "Refusing to start: more than one open kind:spec issue carries spec:demo (#3, #4); close all but one."
status_is refused "more than one open kind:spec issue"
FAKE_SPECS=- launch 2 - "Refusing to start: could not look up the demo queue's parent spec:" "spec lookup failed"
FAKE_SPECS='{"number":3}' launch 0 -
mv "$TMP_ROOT/scratch.keep" "$target/.scratch"
pass "a GitHub queue with two parent specs, or an unreadable one, is refused"

# A shared branch whose queue cannot be read refuses, rather than reading as no queue.
missing_tree=$(printf '040000 tree %s\t.scratch\n' 1111111111111111111111111111111111111111 | git -C "$target" mktree --missing)
git -C "$target" update-ref refs/heads/agent/demo "$(git -C "$target" commit-tree "$missing_tree" -m unreadable)"
launch 2 - "Could not read agent/demo to find the demo queue"
pass "an unreadable queue on the shared branch is refused"

echo "1..$pass_count"
