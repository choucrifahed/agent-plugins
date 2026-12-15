---
name: bmad-github-story-sync
description: 'Mirror GitHub issue state into BMad''s ticket tree on the main checkout: tickets whose issue a merged PR closed become done, status labels and assignees sync back, finished epics are reported, and merged story worktrees and branches are cleaned up. Use when the user asks to sync BMad with GitHub, or just merged a story PR, or when Story Build or Story Init invokes it.'
---

# Story Sync: GitHub → Ticket Tree (on main) + Worktree Cleanup

Sofia's GitHub store keeps each ticket's state on its issue: a status label (`backlog`, `in-progress`, `review` by default)
while it is open, and closed once it is done or dropped. The ticket tree only learns that state when someone mirrors it.
This skill mirrors it with `tickets.py mirror`, the same writes Sofia's Tracker sync makes, so `tickets.py next --synced`
and Sofia's board see what GitHub shows.

It writes only `tracker_status` and `assignee` in ticket files (and `tracker_id` and `remote` when adopting 2.x issues). It
never writes a plan's `status`, which belongs to `bmad-build`.

**A ticket becomes `done` only when a merged PR closed its issue.** An issue closed any other way waits for the user.

The `bmad-story-sync` GitHub Actions workflow (Story Setup CI) mirrors a merged story the same way. Both writers are
idempotent, so running both is fine.

**IMPORTANT:** Run this skill from the main checkout, on the main branch.

---

## On Activation

### Load Config

1. `{project-root}` is the nearest folder containing `_bmad/`, from the working directory upward.
2. Run:
   ```
   uv run "{project-root}/_bmad/scripts/resolve_config.py" --project-root "{project-root}" --key core.output_folder --key modules.bmad-github.worktree_root
   ```
3. Resolve from the JSON output, replacing `{project-root}` in each value:
   - `{output_folder}` — `core.output_folder`, default `{project-root}/_bmad-output`.
   - `{worktree_root}` — `modules.bmad-github.worktree_root`, default `{project-root}/../{repo-name}-worktrees`. Replace
     `{repo-name}` (or `{directory_name}`) with the basename of `{project-root}`, and resolve a relative value against
     `{project-root}`.
4. If the command fails, `uv` is missing, or `{project-root}/_bmad/method/scripts/tickets.py` does not exist, report the
   output and HALT:
   ```
   bmad-github 3 needs BMad v7 with the Method module, and uv. Install uv (https://docs.astral.sh/uv/), then run
   `npx bmad-method` and `bmad setup`. For BMad v6.12, use bmad-github 2.x.
   ```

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
| `labels_cleaned` | Closed issues whose leftover status labels were removed |
| `epics_complete` | Epics this run finished: every ticket done or dropped |
| `done_refs` | Every ticket that is `done` now |
| `adopted` | Only with `--adopt-v2`: `linked`, `unmatched`, `invalid`, `labels_moved` |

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
- **Re-open** → `gh issue reopen <n>`. The next sync mirrors its label.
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

A ticket's branch is `story/<ref>-<slug>` (for example `story/1.2-remove-from-cart`), or `story/<file stem>` for a
backlog ticket. A 2.x branch is `story/<N>-<M>-<slug>` for ticket `<N>.<M>`.

1. List worktrees and their branches: `git worktree list --porcelain`.
2. For each worktree whose branch belongs to a ticket in `done_refs`:
   ```
   git worktree remove <path>
   ```
   If the worktree has uncommitted changes, do NOT force-remove. Report and skip:
   ```
   ⚠ Worktree <path> has uncommitted changes — skipped. Inspect and remove it manually if intended.
   ```
3. Delete the remote branch (the PR merge may have done it already; ignore errors):
   `git push origin --delete <branch> 2>/dev/null || true`
4. Delete the local branch (ignore errors): `git branch -d <branch> 2>/dev/null || true`

## Phase 6: Commit and Push Ticket Files

```
git add "{output_folder}"
git status --porcelain "{output_folder}"
```

If anything is staged:
```
git commit -m "chore(sync): mirror GitHub ticket status"
git push
```

Nothing staged (CI already mirrored everything): skip the commit.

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

Commit: <"chore(sync): mirror GitHub ticket status" pushed | nothing to commit>
```

When nothing changed, print:
```
=== Story Sync Complete ===

Everything is up to date: the ticket tree matches GitHub, and no worktree needed cleanup.
```

When a calling skill invoked this one, return to it after the report.
