#!/bin/sh
set -eu

repository_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
guard="$repository_root/scripts/check-staged-whitespace.sh"
hook="$repository_root/.githooks/pre-commit"

if [ ! -x "$guard" ] || [ ! -x "$hook" ]; then
  echo "FAIL: repository-managed staged-whitespace guard is not installed" >&2
  exit 1
fi

test_repository=$(mktemp -d "${TMPDIR:-/tmp}/class-dent-whitespace-hook.XXXXXX")
trap 'rm -rf "$test_repository"' EXIT HUP INT TERM

mkdir -p "$test_repository/scripts" "$test_repository/.githooks"
cp "$guard" "$test_repository/scripts/check-staged-whitespace.sh"
cp "$hook" "$test_repository/.githooks/pre-commit"
chmod +x "$test_repository/scripts/check-staged-whitespace.sh" "$test_repository/.githooks/pre-commit"

git -C "$test_repository" init -q
git -C "$test_repository" config user.name "Class Dent Hook Test"
git -C "$test_repository" config user.email "hook-test@classdent.invalid"
git -C "$test_repository" config core.hooksPath .githooks

printf 'clean\n' > "$test_repository/example.txt"
git -C "$test_repository" add -- example.txt
git -C "$test_repository" commit -qm "test: baseline"

printf 'trailing whitespace \n' > "$test_repository/example.txt"
git -C "$test_repository" add -- example.txt
if git -C "$test_repository" commit -qm "test: must be rejected" >"$test_repository/rejected.log" 2>&1; then
  echo "FAIL: staged trailing whitespace was committed" >&2
  exit 1
fi
if ! grep -q 'trailing whitespace' "$test_repository/rejected.log"; then
  echo "FAIL: hook rejected the commit for an unexpected reason" >&2
  cat "$test_repository/rejected.log" >&2
  exit 1
fi

printf 'corrected content\n' > "$test_repository/example.txt"
git -C "$test_repository" add -- example.txt
git -C "$test_repository" commit -qm "test: corrected content passes"

echo "PASS: staged trailing whitespace is rejected and corrected content passes"
