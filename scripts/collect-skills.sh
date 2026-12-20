#!/usr/bin/env bash
set -euo pipefail

# Prints every skill directory under <skills-dir>, NUL-separated and sorted:
# each directory holding a SKILL.md. The one implementation of which skills
# are collected, shared by link-skills.sh and to-done's per-run snapshot.
#
# Skips `deprecated/` (retired) and `misc/` (rarely used, not promoted):
# neither belongs in a daily-driver skill directory. Collects `in-progress/`:
# a local install is where its feedback loop runs.

if [ "$#" -ne 1 ]; then
  echo "Usage: scripts/collect-skills.sh <skills-dir>" >&2
  exit 2
fi

dir="${1%/}"
# Relative paths, so the exclusions never match a directory above <skills-dir>.
(cd "$dir" && find . -name SKILL.md \
  -not -path '*/node_modules/*' \
  -not -path '*/deprecated/*' \
  -not -path '*/misc/*' \
  -print0 | sort -z) |
  while IFS= read -r -d '' skill_md; do
    rel="${skill_md#./}"
    printf '%s\0' "$dir/${rel%/SKILL.md}"
  done
