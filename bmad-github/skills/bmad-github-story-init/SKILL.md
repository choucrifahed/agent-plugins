---
name: bmad-github-story-init
description: 'Connect BMad''s ticket tree to GitHub Issues: sets up Sofia''s GitHub store, adopts the issues bmad-github 2.x created (without creating duplicates), and has Sofia publish the rest. Idempotent: safe to re-run. Use when the user asks to set up GitHub for BMad tickets, to publish tickets to GitHub, or to migrate bmad-github 2.x issues.'
---

# Story Init: Ticket Tree → GitHub Issues

BMad v7 keeps the backlog as a ticket tree that Sofia (`bmad-agent-po`) plans, slices and publishes. With her GitHub
Issues store, an initiative becomes a milestone, an epic a parent issue, and each story, spike or bug a sub-issue with
status labels (`backlog`, `in-progress`, `review`); done and dropped are closed issues. Each ticket records its issue in
its own frontmatter (`tracker_id`, `remote`).

bmad-github builds on that store instead of keeping its own issue map. This skill:

1. Checks the ticket tree exists
2. Sets up Sofia's GitHub store, if it is not set up yet
3. Adopts the issues bmad-github 2.x created, so no story gets a second issue
4. Has Sofia publish what is still missing

It is **idempotent**: safe to re-run whenever tickets were added.

**IMPORTANT:** Run this skill from the main checkout, on the main branch.

---

## On Activation

### Load Config

1. `{project-root}` is the nearest folder containing `_bmad/`, from the working directory upward.
2. Run:
   ```
   uv run "{project-root}/_bmad/scripts/resolve_config.py" --project-root "{project-root}" --key core.output_folder
   ```
   `{output_folder}` is `core.output_folder` with `{project-root}` replaced, default `{project-root}/_bmad-output`.
3. `{tickets}` stands for `uv run "{project-root}/_bmad/method/scripts/tickets.py" --project-root "{project-root}"`.
4. If the command fails, `uv` is missing, or `{project-root}/_bmad/method/scripts/tickets.py` does not exist, report the
   output and HALT:
   ```
   bmad-github 3 needs BMad v7 with the Method module, and uv. Install uv (https://docs.astral.sh/uv/), then run
   `npx bmad-method` and `bmad setup`. For BMad v6.12, use bmad-github 2.x.
   ```

---

## Pre-flight Checks

1. **`gh` is authenticated, version 2.94 or later** (Sofia's store needs sub-issues and blocked-by): `gh auth status` and
   `gh --version`. If not authenticated, STOP and tell the user to run `gh auth login`. If older, STOP and tell the user
   to update `gh`.
2. **Main checkout, not a worktree:** if `git rev-parse --git-dir` differs from `git rev-parse --git-common-dir`, STOP
   and tell the user to run this from the main checkout.
3. **Main branch:** if `git branch --show-current` is not the main branch, warn the user and ask whether to proceed.
   HALT and wait for the answer.
4. **Pull latest:** `git pull --rebase`.

---

## Phase 1: The Ticket Tree

Run `{tickets} status`.

- **It fails with "no active initiative"**: several containers exist and none is active. Ask the user which one to use,
  and tell them to set it in `_bmad/custom/config.user.toml`:
  ```toml
  [core]
  active_initiative = "initiative-<slug>"
  ```
  HALT.
- **It fails another way, or lists no tickets:**
  - If v6 planning files are still in place (an `epics.md` or `sprint-status.yaml` under `{output_folder}`, outside any
    `archive-v6/` folder), HALT: "Run `bmad migrate method` first: it turns `epics.md` and `sprint-status.yaml` into the
    ticket tree. Then re-run Story Init."
  - Otherwise HALT: "There are no tickets yet. Plan them with Sofia (`bmad-agent-po`), then re-run Story Init."

---

## Phase 2: Sofia's GitHub Store

Read `{project-root}/_bmad/custom/ticketing-store-config.toml`.

- **`[tickets] store = "github"`**: the store is set up. Continue.
- **No file, or another store**: invoke the `bmad-agent-po` skill and ask it to **set up the ticket store: GitHub Issues
  for this repository**, and to run the store's `setup` verb, which creates the type and status labels. Relay Sofia's
  questions to the user; never answer them on the user's behalf. When she is done, read the file again. If the store is
  still not `github`, HALT: bmad-github 3 needs it.

If another store held published tickets (Jira, Linear, ...), tell the user that switching stores does not move them, and
ask whether to continue. HALT and wait for the answer.

---

## Phase 3: Adopt bmad-github 2.x Issues

bmad-github 2.x created one issue per story and kept the numbers in `github-issue-map.json`. Those issues must be linked
to their tickets **before** Sofia publishes, or she would file every story a second time.

1. Find the map: `git ls-files "*github-issue-map.json"`. `bmad migrate method` may have moved it under an initiative's
   `archive-v6/` folder, or left it in the old implementation artifacts folder.
2. **None found**: skip to Phase 4.
3. **Several found**: ask the user which one belongs to the active initiative. HALT and wait for the answer.
4. Invoke the `bmad-github-story-sync` skill and ask it to **adopt the bmad-github 2.x issues from `<map path>`**. It
   previews the adoption, waits for the user's approval, then links each 2.x story `<N>-<M>` to ticket `<N>.<M>`, swaps
   the 2.x `status:*` labels for the store's, mirrors status and assignees, and commits the ticket files.
5. If it reports `unmatched` refs, show them: those stories have no ticket with that ref (renumbered or dropped in the
   migration). Ask the user to match each by hand: `{tickets} find "<title words>"`, then set `tracker_id` and `remote`
   on it by asking Sofia. Never create a new issue for them.
6. **Retire 2.x leftovers.** Ask the user, one question for all three, which to do:
   - Delete the map: `git rm "<map path>"`, then `git commit -m "chore(bmad-github): retire the 2.x issue map"` and
     `git push`.
   - Delete the 2.x status labels: `gh label delete <name> --yes` for `status:backlog`, `status:ready`,
     `status:in-progress`, `status:review`, `status:done`. Check first that no open issue still uses them:
     `gh issue list --state open --label <name> --json number`.
   - Close the 2.x epic milestones (`Epic <N>: <title>`) whose issues are all closed:
     `gh api repos/{owner}/{repo}/milestones --jq '.[] | select(.title | startswith("Epic ")) | {number, title, open_issues}'`,
     then `gh api -X PATCH repos/{owner}/{repo}/milestones/<number> -f state=closed`. Sofia puts initiatives on
     milestones; epics are now parent issues.

   HALT and wait for the answer, then do only what the user approved.

---

## Phase 4: Publish with Sofia

Invoke the `bmad-agent-po` skill and ask it to **publish the active initiative to GitHub Issues**. Tell it that tickets
already carrying a `tracker_id` are published and must not be filed again. Sofia creates the initiative's milestone, an
issue per epic, an issue per unpublished ticket, and the sub-issue and blocked-by links, then mirrors the new issue
numbers into the tree. Relay her questions and approvals to the user.

---

## Phase 5: CI Workflow

If `.github/workflows/bmad-story-sync.yml` exists and still mentions `sprint-status.yaml`, it is the 2.x workflow and fails
on every closed issue. Recommend Story Setup CI (SCI) to replace it.

---

## Phase 6: Report

```
=== Story Init Complete ===

Store:       GitHub Issues (<repo>)
Tickets:     <N> published, <N> still unpublished
2.x issues:  <N adopted / none found>   <unmatched: N, if any>
Retired:     <issue map, status:* labels, epic milestones — what the user approved / nothing>

Next steps:
  1. Optional: run Story Setup CI (SCI) to mark tickets done automatically when their PR merges
  2. Run Story Build (SB) to build the next ready ticket
```
