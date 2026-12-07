#!/usr/bin/env bash
# Fails when a tracked file is also matched by git ignore rules.
#
# A tracked file that matches an ignore rule disappears from `git status` the
# moment it leaves the index, so an accidental `git rm --cached` (or a tool that
# prunes "ignored" files) leaves no visible trace: no modified file, no
# untracked file, just a silently staged deletion. Run this check locally
# (pre-commit hook) and in CI to catch that state before it is committed.
#
# Exit status: 0 when clean, 1 when a tracked file is ignored.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

offenders="$(git ls-files -ci --exclude-standard)"

if [ -n "$offenders" ]; then
    echo "FAIL: tracked files are matched by git ignore rules:" >&2
    while IFS= read -r file; do
        [ -n "$file" ] && printf '  %s\n' "$file" >&2
    done <<< "$offenders"
    echo >&2
    echo "Such a file can be untracked without any visible trace in git status." >&2
    echo "Add an explicit '!' negation for each path in .gitignore (or stop" >&2
    echo "ignoring it) so the repository keeps tracking it." >&2
    exit 1
fi

echo "OK: no tracked file is matched by git ignore rules."
