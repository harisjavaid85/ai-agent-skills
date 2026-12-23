# Runtimes

What each runtime needs before its first run, and what it leaves shared. Startup's refusals name the fix for each item here.

## Both

- **Git config is the run's own**: your `user.name` and `user.email`, the rewrite of `git@github.com:` and `ssh://git@github.com/` to `https://github.com/`, and `gh` as the only credential helper. Nothing else of your global git config applies in phase sessions: no global excludes, signing, aliases or LFS filters.
- **The target repo's Claude configuration joins every phase session**, trusted like the repo's code: its root `.claude/` (except `settings.local.json`), root `CLAUDE.md` and `.mcp.json`. They must be committed; an uncommitted or ignored file among them, or a link out of the worktree, stops the session. A repo skill may not share a name with a run skill.
- **Your own Claude config does not apply**: not `~/.claude/settings.json`, nor `settings.local.json` or `CLAUDE.local.md`. An action the policy denies too often needs an allow rule in the repo's committed `.claude/settings.json` (that repo) or in setup-claude-code's `profiles.json` under `host` (every repo).
- **Not isolated in either runtime**: the repo's Claude configuration above, which can switch the hook off or set environment variables or an `apiKeyHelper`, and whose SessionStart hooks run before the permission-mode check; Claude Code's managed settings.
- **Limits of the save and check guarantees**:
  - The pr-composer works on `agent/<slug>` itself, which the loop has already published; it writes no code, so nothing of it is saved or checked like an implementer's attempt.
  - The permission-mode check reads each invocation's init event, which Claude Code emits before the model's first turn but does not wait for. A session of several invocations can act in one and fail the check in the next; what it did stays on its own branch and is saved, not landed.
  - Sandcastle reads a failed `git status` as clean and removes that worktree with `--force`.

## Host

**Prerequisites**: `claude`, `git` 2.32 or newer, `gh` and `jq` on `PATH`, and `codex` for the review; `secrets` with `GH_TOKEN` and a Claude credential (a host run uses no stored login).

**Policy**: setup-claude-code's `host` deny, ask and allow lists, its Bash hook, and `auto` mode, where the classifier judges what no rule decided. The loop checks at every agent invocation that the session really started in `auto`; Claude Code starts in Manual mode when `auto` is unavailable to the account or model.

**Not isolated**: the host runtime is not a security boundary.

- The target repo's `.git`: refs, worktree metadata, `.git/info/exclude`, branch config from `git push -u`, and repo-local config.
- Local services: shared with you and with other specs' runs; a repo isolates them itself through `TO_DONE_SETUP`.
- A process that starts its own session (`setsid`) and so leaves its phase session's process group; a process that survives `SIGKILL`, which the loop reports and leaves running.
- A driver killed with `SIGKILL`: its open session's processes outlive it.
- Wrappers of the agent tools on `PATH`; startup's identity check catches a `gh` wrapper that changes the token.
- Codex's own skill discovery (`~/.agents/skills`, `/etc/codex/skills`) and `/etc/codex/`, so the reviewer sees your installed skills beside the run's.
- `$TMPDIR`, `~/.local/state/claude/locks`, and the Codex lock beside the login file.
- Anything a phase session can do as you: private config keeps agents from changing or inheriting your tool config, not from acting as you.

## Sandbox

**Image**: two layers, `to-done:base` (node, `gh`, `claude`, `codex`) and `to-done:<repo>` on top of it; the run's skills are mounted, never baked. Build it from the target repo's root with `scripts/build-image.sh`; rebuild only when a Dockerfile changes, or with `--no-cache` to refresh the CLIs.

A repo a bare checkout can already build needs nothing: `build-image.sh` labels the base as `to-done:<repo>`. A repo needing more adds `.to-done/Dockerfile` starting `FROM ${BASE_IMAGE}`; the build context is the repo root, so it can `COPY` lockfiles.

Every sandbox phase session is a fresh container, so anything installed at container start is paid once per ticket. Warm the package store and interpreter cache in the image and let `TO_DONE_SETUP` link from them. Do not bake the installed `node_modules` or virtualenv, because those go *wrong* when a ticket edits a lockfile, where a stale cache only costs time.

Two things that bite:

- The host `node_modules` is copied into every worktree, so a native addon built against the host's Node ABI is loaded by the runtime's Node. Anything that is not N-API then fails to load, and it surfaces as the repo's own suite throwing from a package no ticket touched. Startup warns when the two ABIs differ; the rebuild goes in `TO_DONE_SETUP`, e.g. `pnpm rebuild better-sqlite3`.
- If the repo's root `.dockerignore` was written for another image, add `.to-done/Dockerfile.dockerignore`. BuildKit prefers it when the Dockerfile is passed with `--file`, and without one the other image's exclusions apply and the whole repo uploads on every build.

**Codex login**: a sandbox run mounts the login file's directory read-write, because a refresh rewrites the file in place, so the login must sit in a directory of its own, not in `~/.codex`. Otherwise startup only warns, and the review phase refuses after the run has implemented its tickets and opened its PR: move the login before the first sandbox run. The warning prints the one-time move, which leaves a link at the old path so `codex` keeps working:

```sh
mkdir -m 700 ~/.config/codex-auth && mv -n ~/.codex/auth.json ~/.config/codex-auth/auth.json && { ln -s ~/.config/codex-auth/auth.json ~/.codex/auth.json || mv -n ~/.config/codex-auth/auth.json ~/.codex/auth.json; }
```

**Not isolated**: the sandbox confines an agent's processes and its writes outside its mounts. It still reaches the target repo's `.git` (mounted read-write), the run directory, the Codex login directory, and the network; a container sandcastle fails to remove stays behind.
