---
name: bmad-github-story-open-pr
description: 'Push a story branch and open (or update) its GitHub PR: closes the ticket''s issue, shares labels between the PR and the issue, and moves the issue to review. Use when Story Build invokes it, or when the user asks to open the PR for the current story worktree.'
---

# Story Open PR: Push + PR + `review`

Opens the pull request for one ticket's branch. Story Build (SB) invokes this skill once `bmad-build` has built the
ticket. It also runs on its own from a `story/<ref>-<slug>` worktree, for example after finishing a ticket by hand.

## Inputs

A calling skill passes:
- `{ref}` — the ticket ref, e.g. `1.2`
- `{type}` — `story`, `spike` or `bug`
- `{title}`
- `{ticket_key}` — the branch suffix, e.g. `1.2-remove-from-cart`
- `{issue_number}`
- `{plan_file}` — the ticket's `bmad-build` plan

When invoked directly, resolve whatever was not passed, in Phase 1.

---

## On Activation

### Load Config

1. `{project-root}` is the nearest folder containing `_bmad/`, from the working directory upward. In a linked git
   worktree that has no `_bmad/`, use the main checkout: the parent of
   `git rev-parse --path-format=absolute --git-common-dir`.
2. Run:
   ```
   uv run "{project-root}/_bmad/scripts/resolve_config.py" --project-root "{project-root}" --key core.output_folder
   ```
   `{output_folder}` is `core.output_folder` with `{project-root}` replaced, default `{project-root}/_bmad-output`.
3. `{tickets}` stands for `uv run "{project-root}/_bmad/method/scripts/tickets.py" --project-root "{project-root}"`.
4. Read `{project-root}/_bmad/custom/ticketing-store-config.toml`: `[tickets] repo`, when set, is `{repo}` (pass
   `-R {repo}` to every `gh issue` and `gh pr` call); `{status-in-progress}`, `{status-review}` and the other status
   labels are the values under `[tickets.status]`, default `backlog`, `in-progress`, `review`.
5. If the command fails, `uv` is missing, or `{project-root}/_bmad/method/scripts/tickets.py` does not exist, report the
   output and HALT:
   ```
   bmad-github 3 needs BMad v7 with the Method module, and uv. Install uv (https://docs.astral.sh/uv/), then run
   `npx bmad-method` and `bmad setup`. For BMad v6.12, use bmad-github 2.x.
   ```

---

## Phase 1: Resolve Missing Inputs

Skip this phase when the calling skill passed every input.

1. Run `git branch --show-current`. If the branch does not start with `story/`, HALT:
   ```
   Story Open PR runs from a story worktree (branch story/<ref>-<slug>). Current branch: <branch>.
   ```
2. `{ticket_key}` = the branch name without `story/`. `{ref}`: its leading `<epic id>.<entry id>`; for a 2.x branch
   `<N>-<M>-<slug>`, `<N>.<M>`; otherwise `<ticket_key>.md`, a backlog ticket's file.
3. Run `{tickets} find {ref}`: `{type}`, `{title}`, `{issue_number}` (`tracker_id`) and `{plan_file}` (`plan`).
   If `{issue_number}` is empty, HALT: the ticket is not on GitHub; ask Sofia (`bmad-agent-po`) to publish it.

If the working tree is not clean (`git status --porcelain`), show the changes and ask the user whether to commit them
first. HALT and wait for the answer.

---

## Phase 2: Push the Branch

```
git push -u origin "story/{ticket_key}"
```

## Phase 3: Check for an Existing PR

```
gh pr view "story/{ticket_key}" --json number,url,state
```

- **An open PR exists** (a re-run on a ticket that already has one): add a PR comment that summarizes the new commits
  (`git log --oneline origin/main..HEAD`), then go to Phase 6.
- **No PR, or only a closed one**: continue with Phase 4.

## Phase 4: Build the Label Set

The PR and the issue get the **same labels**, except status labels, which live only on the issue.

1. The issue's labels, without status labels:
   ```
   gh issue view {issue_number} --json labels --jq '.labels[].name'
   ```
2. File-based labels from the branch diff:
   ```
   git diff --name-only origin/main...HEAD
   ```
   - `*.ts`, `*.tsx` → `typescript`
   - `*.js`, `*.mjs`, `*.cjs` → `javascript`
   - `*.css`, `*.scss` → `css`
   - `*.html` → `html`
   - `.github/**` → `github_actions`
   - `*.md` outside `{output_folder}` → `documentation`
   - `package.json`, `pnpm-lock.yaml` → `dependencies`
   - `*.test.ts`, `*.test.js`, `__tests__/**` → `qa`
3. Merge both into one unique set: the **shared label set**.
4. Create any file-based label the repository lacks (`gh label list --limit 1000 --json name`, compared ignoring case):
   `gh label create <name>`. Never `--force`: it recolours a label the repository already has.

## Phase 5: Create the PR

Read `{plan_file}` for the body: its `## Intent`, `## Tasks & Acceptance`, `## Review Triage Log` and `## Verification`
sections. Title the PR after the ticket type, e.g. `Story 1.2: Remove from cart` or `Bug 3.1: …`.

```
gh pr create \
  --head "story/{ticket_key}" \
  --title "<Type> {ref}: {title}" \
  --label "<comma-separated shared label set>" \
  --body "Closes #{issue_number}

## Intent
<the plan's Intent>

## Changes
<the plan's completed tasks, plus git diff --stat>

## Verification
<the plan's Verification, and review findings that were fixed, from its Review Triage Log>

---
_Built with BMad via bmad-github_"
```

`Closes #{issue_number}` makes the merge close the issue, which lets Story Sync (SY), or the `bmad-story-sync` CI
workflow if installed, mark the ticket `done`.

Add the shared label set to the issue:
```
gh issue edit {issue_number} --add-label "<comma-separated shared label set>"
```

## Phase 6: Move the Issue to Review

```
gh issue edit {issue_number} --remove-label "{status-in-progress}" --add-label "{status-review}"
```

## Phase 7: Report

Return to the calling skill, or when invoked directly print:

```
=== Story PR Ready ===

Ticket:  {ref} - {title}
Branch:  story/{ticket_key}
PR:      <pr_url>
Issue:   #{issue_number} — {status-review}
Labels:  <shared label set>
```
