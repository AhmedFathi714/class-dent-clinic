# Git Whitespace Prevention Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reject staged trailing whitespace before QA fingerprint approval and before every local commit.

**Architecture:** A repository-owned read-only check script is the single validation entrypoint. A lightweight `.githooks/pre-commit` wrapper calls it, a setup script configures `core.hooksPath`, and an isolated shell test exercises the real hook in a temporary Git repository.

**Tech Stack:** POSIX shell, Git, EditorConfig, Markdown.

**Spec:** User-approved “Fix Recurring Git Whitespace Problem Permanently” task; workflow constraints remain governed by [`docs/engineering-guidelines.md`](../../engineering-guidelines.md).

## Global Constraints

- Do not autoformat or rewrite existing candidate files.
- Do not add a hook dependency or bypass validation with `--no-verify`.
- Do not commit this hygiene change without separate authorization.
- The test must use a disposable temporary Git repository and leave the current index untouched.

## Review Focus

- Untracked candidate files must be staged before their whitespace is considered approved.
- The hook must reject an added trailing space and accept the corrected content.
- The hook must inspect the staged index, not unstaged working-tree content.
- Hook installation must be explicit and reproducible, never silently change global Git configuration.
- Validation must not edit candidate files or staging.

---

### Task 1: Executable whitespace guard

**Files:**
- Create: `scripts/test-pre-commit-whitespace.sh`
- Create: `scripts/check-staged-whitespace.sh`
- Create: `.githooks/pre-commit`
- Create: `scripts/setup-git-hooks.sh`

**Interfaces:**
- Consumes: the current repository’s staged index.
- Produces: a zero exit code for a clean staged diff and a non-zero exit code for Git whitespace errors.

- [x] Write the isolated hook test and run it RED while the guard is absent.
- [x] Add the minimal read-only check, hook wrapper, and explicit setup script.
- [x] Run the isolated test GREEN and confirm the current repository index is unchanged.

### Task 2: Editor and release workflow prevention

**Files:**
- Create: `.editorconfig`
- Create: `docs/release-checklist.md`
- Modify: `docs/engineering-guidelines.md`

**Interfaces:**
- Consumes: candidate allowlist and staged blobs.
- Produces: a documented ordering that stages intended untracked files before whitespace checks and SHA-256 fingerprint approval.

- [x] Configure trailing-whitespace trimming for repository text files without bulk formatting.
- [x] Document pre-QA `git diff HEAD --check`, post-staging `git diff --cached --check`, and staged-blob fingerprinting.
- [x] Link the release checklist from the engineering guidelines.
- [x] Run the hook test, both whitespace checks, and inspect the complete Part B diff.
