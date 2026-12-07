#!/usr/bin/env bash
# Fails when a tracked file is hidden by git ignore rules, in either shape:
#
#   1. A tracked file is still matched by an ignore rule. It disappears from
#      `git status` the moment it leaves the index, so an accidental
#      `git rm --cached` (or a tool that prunes "ignored" files) leaves no
#      visible trace.
#   2. A file is staged as deleted but still exists on disk and would be
#      ignored once untracked. That is exactly what `git rm --cached` produces,
#      and it is how the AGENTS.md/.gemini rules were nearly lost: a staged
#      deletion that reads like an ordinary change because the surviving file
#      is invisible to `git status`.
#
# Exit status: 0 when clean, 1 when either shape is present.
#
# Manual check:
#   bash scripts/check-tracked-ignored.sh             # check the current repo
#   bash scripts/check-tracked-ignored.sh --self-test # exercise both shapes
#
# The self-test builds a throwaway repository, so it never touches this one.
set -euo pipefail

self_test() {
    local tmp
    tmp="$(mktemp -d)"
    trap "rm -rf '$tmp'" EXIT

    (
        cd "$tmp"
        git init -q .
        git config user.email "selftest@example.com"
        git config user.name "selftest"
        printf 'ignored.txt\n' > .gitignore
        printf 'tracked\n' > tracked.txt
        printf 'ignored\n' > ignored.txt
        git add .gitignore tracked.txt
        git add -f ignored.txt
        git commit -qm "fixture: one tracked, one tracked-while-ignored"
    )

    expect() {
        local want="$1" desc="$2" out status
        set +e
        out="$(cd "$tmp" && bash "$SELF" 2>&1)"
        status=$?
        set -e
        if [ "$status" -ne "$want" ]; then
            echo "self-test FAILED: $desc (exit $status, wanted $want)" >&2
            printf '%s\n' "$out" >&2
            return 1
        fi
        echo "self-test ok: $desc"
    }

    # Shape 1: ignored.txt is tracked and matched by .gitignore.
    expect 1 "tracked file matched by ignore rules"

    # Shape 2: the untracking that produced the AGENTS.md incident.
    (cd "$tmp" && git rm -q --cached ignored.txt)
    expect 1 "staged deletion of a file that still exists and would be ignored"

    # A real deletion is not this hazard: no file survives on disk.
    rm -f "$tmp/ignored.txt"
    expect 0 "staged deletion with no surviving file is allowed"

    echo "self-test: all scenarios passed"
}

if [ "${1:-}" = "--self-test" ]; then
    SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
    self_test
    exit 0
fi

cd "$(git rev-parse --show-toplevel)"

status=0

# Shape 1: tracked and still ignored.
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
    status=1
fi

# Shape 2: staged as deleted, file still on disk, and ignoring would hide it.
deleted_present=()
while IFS= read -r file; do
    [ -n "$file" ] || continue
    [ -e "$file" ] || continue
    if git check-ignore --no-index -- "$file" >/dev/null 2>&1; then
        deleted_present+=("$file")
    fi
done < <(git diff --cached --name-only --diff-filter=D)

if [ "${#deleted_present[@]}" -gt 0 ]; then
    echo "FAIL: files are staged as deleted but still exist and would be ignored:" >&2
    printf '  %s\n' "${deleted_present[@]}" >&2
    echo >&2
    echo "This is the 'git rm --cached' shape: the surviving file is hidden from" >&2
    echo "git status, so the deletion looks ordinary. Restore the index entry with" >&2
    echo "'git restore --staged <file>' or negate the ignore rule in .gitignore." >&2
    status=1
fi

if [ "$status" -eq 0 ]; then
    echo "OK: no tracked file is hidden by ignore rules."
fi

exit "$status"
