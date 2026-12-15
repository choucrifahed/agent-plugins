---
name: bmad-github-story-sync
description: 'Mirror GitHub issue state into BMad''s ticket tree on the main checkout: tickets whose issue a merged PR closed become done, status labels and assignees sync back, finished epics are reported, and merged story worktrees and branches are cleaned up. Also installs the CI workflow that runs the same sync when an issue closes. Use when the user asks to sync BMad with GitHub, or just merged a story PR, or when Story Build, Story Init or Story Setup CI invokes it.'
---

# Story Sync: GitHub → Ticket Tree (on main) + Worktree Cleanup

Sofia's GitHub store keeps each ticket's state on its issue: a status label (`backlog`, `in-progress`, `review` by default)
while it is open, and closed once it is done or dropped. The ticket tree only learns that state when someone mirrors it.
This skill mirrors it with `tickets.py mirror`, the same writes Sofia's Tracker sync makes, so `tickets.py next --synced`
and Sofia's board see what GitHub shows.

It writes only `tracker_status` and `assignee` in ticket files (and `tracker_id` and `remote` when adopting 2.x issues). It
never writes a plan's `status`, which belongs to `bmad-build`.

**A ticket becomes `done` only when a merged PR closed its issue.** An issue closed any other way waits for the user.

The `bmad-story-sync` GitHub Actions workflow runs this skill's script for one closed issue, so it makes the same
writes. Both are idempotent, so running both is fine.

**IMPORTANT:** Run this skill from the main checkout, on the main branch.

---

## On Activation

Invoke the `bmad-github-story-context` skill. It resolves `{project-root}`, `{repo}` and `{repo-flag}`, and HALTs when
BMad v7 or Sofia's GitHub store is missing.

When the calling skill asked to **install the CI workflow**, do only [Install the CI Workflow](#install-the-ci-workflow)
at the end of this file, then return to it.

---

## Pre-flight Checks

1. **Main checkout, not a worktree:** if `git rev-parse --git-dir` differs from `git rev-parse --git-common-dir`, STOP and
   tell the user to run this from the main checkout.
2. **Main branch:** if `git branch --show-current` is not the repository's main branch, warn the user and ask whether to
   proceed. HALT and wait for the answer.
3. **Pull latest** (brings in CI-written ticket files): `git pull --rebase`.
4. **`gh` is authenticated:** `gh auth status`.

---

## Phase 1: Mirror GitHub into the Tree

From `{project-root}`, run:

```
node "{skill-root}/scripts/sync-github-status.mjs"
```

`{skill-root}` is this skill's own directory. When a calling skill asked to **adopt bmad-github 2.x issues** from a map
file, add `--adopt-v2 "<map path>"`, and run it with `--dry-run` first: show the user the `adopted` section (issues
linked by ref, unmatched refs, invalid keys, label moves) and the `synced` list, and ask for approval. HALT and wait for
the answer. On approval, run it again without `--dry-run`.

The script refuses a store other than `github`: then tell the user to run Story Init (SI) and stop.

It prints one JSON report:

| Key | Meaning |
|---|---|
| `synced` | Tickets whose `tracker_status` changed: `ref`, `title`, `tracker_id`, `from`, `to`, and `pr` when it became `done` |
| `needs_decision` | Issues closed as completed with no merged PR as the closer; nothing was written for them |
| `missing_issues` | Tickets whose `tracker_id` names no issue |
| `labels_cleaned` | Closed issues whose leftover status labels were removed: tickets' issues, and closed issues that are not tickets |
| `epics_complete` | Epics this run finished: every ticket done or dropped |
| `done_tickets` | Every ticket that is `done` now: `container`, `ref`, `title`, and `branches`, the patterns its story branch matches |
| `changed_files` | The ticket files this run wrote, relative to `{project-root}` |
| `adopted` | Only with `--adopt-v2`: `initiative`, `linked`, `unmatched`, `invalid`, `labels_moved` |

Keep the `changed_files` of every run without `--dry-run` for Phase 6.

## Phase 2: Issues Closed Without a Merged PR

For each `needs_decision` entry, ask:

```
⚠ Issue #<tracker_id> (ticket <ref>: <title>) was closed without a merged PR.

  1. Skip — leave it as is (it may have been closed by accident)
  2. Mark as done — the work was finished another way
  3. Re-open — re-open the issue on GitHub
```

HALT and wait for the answers. Then:
- **Mark as done** → run the script again with `--accept-closed <n,n>` listing those issue numbers.
- **Re-open** → `gh issue reopen <n> {repo-flag}`. The next sync mirrors its label.
- **Skip** → nothing.

If the issue was really abandoned, suggest asking Sofia (`bmad-agent-po`) to drop the ticket instead: she records why.

## Phase 3: Report Missing Issues

For each `missing_issues` entry, warn that ticket `<ref>` names issue `#<tracker_id>`, which does not exist (deleted or
transferred), and suggest asking Sofia to republish it.

## Phase 4: Finished Epics

For each `epics_complete` entry, tell the user the epic's tickets are all done, and recommend, in this order:
1. Run `bmad-retrospective` on the epic.
2. Ask Sofia (`bmad-agent-po`) to close the epic: her closure check closes its parent issue.

Never close the epic's issue here.

## Phase 5: Clean Up Worktrees and Branches

Each `done_tickets` entry lists the `branches` patterns its story branch matches: `story/<ref>-*` (for example
`story/1.2-*`, plus `story/1-2-*` for a bmad-github 2.x branch), or `story/<file stem>` for a ticket named by its file,
such as a backlog ticket.

A pattern alone is not proof: two initiatives can each have a ticket `1.2`. **Clean up a branch only when its PR is
merged.**

1. List worktrees and their branches: `git worktree list --porcelain`. Keep those whose branch matches a pattern of a
   `done_tickets` entry.
2. For each, check its PR (in the checkout's repository, so without `{repo-flag}`):
   ```
   gh pr view "<branch>" --json state --jq .state
   ```
   Continue only on `MERGED`. On `OPEN`, `CLOSED`, or no PR, leave the worktree and the branch alone and report:
   ```
   ⚠ Branch <branch> matches done ticket <ref> (<container>), but its PR is <state / missing> — left alone.
   ```
3. Remove the worktree:
   ```
   git worktree remove <path>
   ```
   If the worktree has uncommitted changes, do NOT force-remove. Report and skip:
   ```
   ⚠ Worktree <path> has uncommitted changes — skipped. Inspect and remove it manually if intended.
   ```
4. Delete the remote branch (the PR merge may have done it already; ignore errors):
   `git push origin --delete <branch> 2>/dev/null || true`
5. Delete the local branch (ignore errors): `git branch -d <branch> 2>/dev/null || true`

## Phase 6: Commit and Push Ticket Files

Commit only the `changed_files` the script reported, from every run in this session. The output folder also holds
planning documents the user may be drafting: never stage the folder itself.

No `changed_files` (CI already mirrored everything): skip the commit. Otherwise, from `{project-root}`:

```
git add -- <changed_files>
git commit -m "chore(sync): mirror GitHub ticket status" -- <changed_files>
git push
```

Naming the files on `git commit` too keeps anything else the user had staged out of this commit.

## Phase 7: Report

```
=== Story Sync Complete ===

Tickets synced: <count>
  - <ref> <title>: <from> → <to>   (issue #<n>, PR #<pr or 'manual-close'>)

Finished epics:  <epic ...> — run bmad-retrospective, then ask Sofia to close it
Labels cleaned:  <N closed issues / 0>
Pending:         issue #<n> closed without a merged PR (if any)

Cleanup: <N> worktrees removed, <N> local and <N> remote branches deleted
Skipped (uncommitted changes): <path> (if any)
Left alone (PR not merged):    <branch> (if any)

Commit: <"chore(sync): mirror GitHub ticket status" pushed | nothing to commit>
```

When nothing changed, print:
```
=== Story Sync Complete ===

Everything is up to date: the ticket tree matches GitHub, and no worktree needed cleanup.
```

When a calling skill invoked this one, return to it after the report.

---

## Install the CI Workflow

Only when a calling skill asked for it (Story Setup CI does). Skip the pre-flight checks and the phases above.

The workflow, `./assets/bmad-story-sync.yml`, triggers when an issue is closed as completed and runs a copy of
`./scripts/sync-github-status.mjs` with `--issue <n>`. So the script goes into the repository with it.

1. **Issues in another repository:** if `{repo}` is set and is not the checkout's repository
   (`gh repo view --json nameWithOwner --jq .nameWithOwner`), STOP and tell the user:
   ```
   The ticket store keeps its issues in {repo}. A workflow in this repository never sees those issues close, so it
   cannot mark tickets done. Run Story Sync (SY) after merging instead.
   ```
2. **Existing workflow:** if `.github/workflows/bmad-story-sync.yml` exists:
   - It mentions `sprint-status.yaml`: it is the bmad-github 2.x workflow, which fails on BMad v7. Tell the user it will
     be replaced, and continue.
   - Otherwise ask whether to overwrite it with the latest template. HALT and wait for the answer. If the user declines,
     stop here.
3. **Install both files, unchanged** (copy them, do not retype them):
   ```
   mkdir -p .github/workflows .github/scripts
   cp "{skill-root}/assets/bmad-story-sync.yml" .github/workflows/bmad-story-sync.yml
   cp "{skill-root}/scripts/sync-github-status.mjs" .github/scripts/bmad-story-sync.mjs
   ```
4. **Check BMad is committed:** `git ls-files _bmad/scripts/resolve_config.py _bmad/method/scripts/tickets.py
   _bmad/custom/ticketing-store-config.toml` must list all three. Name any that is missing: the workflow fails without
   it.
5. Report:
   ```
   Installed .github/workflows/bmad-story-sync.yml and .github/scripts/bmad-story-sync.mjs

   When an issue is closed as completed, the workflow runs Story Sync's script for that issue. It:
     - Marks the ticket whose tracker_id is the issue done, when a merged PR closed it
     - Removes the issue's status label (also on a closed issue that is not a ticket)
     - Commits and pushes the ticket file to main
     - Warns, and writes nothing, when the issue closed without a merged PR

   Commit both files, and BMad's _bmad/ folder with _bmad/custom/ticketing-store-config.toml. Story Sync (SY) still
   cleans up local worktrees and branches, and handles issues closed without a merged PR. Re-run Story Setup CI after
   updating bmad-github, so the script copy stays current.
   ```
