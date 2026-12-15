---
name: bmad-github-story-review
description: 'Optional extra review of an open story PR: invokes bmad-code-review on the story branch, pushes fixes to the PR, and leaves the ticket in review (merging the PR is what makes it done). Use when the user asks for another code review of the current story or its PR.'
---

# Story Review (optional): `bmad-code-review` + Push

Story Build (SB) already reviews every ticket: `bmad-build` runs independent reviewers and fixes what belongs to the
change before the PR opens. This skill is the **optional extra pass** BMad describes for `bmad-code-review`: a second
opinion on the open PR, for example after you addressed PR comments, or with a different model.

`bmad-code-review` appends a `## Code Review` block to the ticket's plan and never changes the ticket's status. The ticket
stays in review: **only a merged PR makes it `done`**, through Story Sync (SY) or the Story Sync CI workflow. The user is
the sole reviewer and merger of PRs — this is the quality gate.

**IMPORTANT:** Run this skill from the ticket's worktree (created by Story Build), not from the main checkout.

---

## On Activation

### Load Config

1. `{project-root}` is the nearest folder containing `_bmad/`, from the working directory upward. In a linked git
   worktree that has no `_bmad/`, use the main checkout: the parent of
   `git rev-parse --path-format=absolute --git-common-dir`.
2. `{tickets}` stands for `uv run "{project-root}/_bmad/method/scripts/tickets.py" --project-root "{project-root}"`.
3. If `uv` is missing or `{project-root}/_bmad/method/scripts/tickets.py` does not exist, HALT:
   ```
   bmad-github 3 needs BMad v7 with the Method module, and uv. Install uv (https://docs.astral.sh/uv/), then run
   `npx bmad-method` and `bmad setup`. For BMad v6.12, use bmad-github 2.x.
   ```

---

## Pre-flight Checks

1. **Find the ticket from the branch:** `git branch --show-current` must be `story/<ticket_key>`. Otherwise STOP and tell
   the user this skill runs from a story worktree. `{ref}` is the branch suffix's leading `<epic id>.<entry id>`; for a
   2.x branch `<N>-<M>-<slug>`, `<N>.<M>`; otherwise `<ticket_key>.md`, a backlog ticket's file.
2. **Resolve the ticket:** `{tickets} find {ref}` gives `{title}`, `{issue_number}` (`tracker_id`) and `{plan_file}`
   (`plan`).
3. **A PR exists for this branch:**
   ```
   gh pr view --json number,url,state
   ```
   If there is none, tell the user to run Story Build (SB) first.

---

## Phase 1: Review with `bmad-code-review`

Invoke the `bmad-code-review` skill. Tell it to review the PR for this branch, against the plan `{plan_file}`.

If `bmad-code-review` is not installed, HALT and offer to install it the way `{skill-root}/bmod.toml` says this skill was
installed (the BMad Method module).

Its questions and triage decisions belong to the user: relay them, never answer them on the user's behalf.

---

## Phase 2: Push the Fixes

### If code changes were made

`bmad-code-review` may apply fixes. Commit each round separately, then push:

```
git add -A
git commit -m "fix({ref}): <specific fix description>"
git push
```

Also commit the plan's new `## Code Review` block with the last round.

### Update the PR

1. Regenerate the change summary from the full branch diff: `git diff --stat origin/main...HEAD`.
2. Read the current PR body: `gh pr view --json body --jq '.body'`.
3. Replace its `## Changes` section with the updated summary, keeping every other section:
   `gh pr edit <number> --body "<updated body>"`.
4. Add a PR comment that summarizes what the review found and fixed:
   ```
   gh pr comment <number> --body "## Code Review Fixes

   Applied fixes from bmad-code-review:
   <brief list of what changed>

   ---
   _Reviewed via BMad workflow_"
   ```

### Report

**All findings resolved:**
```
=== Code Review Complete ===

Ticket:  {ref} - {title}
Branch:  story/<ticket_key>
PR:      <pr_url>
Result:  PASSED - ready for your review

The ticket stays in review until you merge the PR.

Next steps:
  1. Review the PR on GitHub: <pr_url>
  2. Merge when satisfied (this closes issue #{issue_number})
  3. Run Story Sync (SY) from the main checkout, unless the Story Sync CI workflow is installed
```

**Action items remain:**
```
=== Code Review Incomplete ===

Ticket:  {ref} - {title}
Branch:  story/<ticket_key>
Result:  ACTION ITEMS REMAIN

Fixes applied so far have been pushed. Remaining findings are in the plan's Code Review block.

Next steps:
  1. Run Story Build (SB) in this worktree with the remaining findings as the intent, or fix them directly
  2. Run Story Review (SR) again if you want another pass
```
