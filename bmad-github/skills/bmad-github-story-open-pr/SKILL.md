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

When invoked directly, the ticket comes from the branch name.

---

## On Activation

Invoke the `bmad-github-story-context` skill. It resolves `{project-root}`, `{output_folder}`, the store's `{repo}`,
`{repo-flag}`, `{issue-prefix}` and status labels, and `{context}`. If a calling skill passed the ticket (see Inputs),
tell the context skill the ticket is already known; otherwise it resolves the ticket from the branch name.

---

## Phase 1: Check the Inputs

1. When no calling skill passed the ticket: if `{context}` is not `worktree`, HALT:
   ```
   Story Open PR runs from a story worktree (branch story/<ref>-<slug>). Current branch: <branch>.
   ```
   Otherwise use the context skill's `{ticket_key}`, `{ref}`, `{type}`, `{title}`, `{issue_number}` and `{plan_file}`.
2. If `{issue_number}` is empty, HALT: the ticket is not on GitHub; ask Sofia (`bmad-agent-po`) to publish it.
3. If the working tree is not clean (`git status --porcelain`), show the changes and ask the user whether to commit them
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
   gh issue view {issue_number} {repo-flag} --json labels --jq '.labels[].name'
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
4. Create any label of the set the repository lacks (`gh label list --limit 1000 --json name`, compared ignoring case):
   `gh label create <name>`. Never `--force`: it recolours a label the repository already has. When `{repo}` is set,
   the PR and the issue are in two repositories: do this once for the checkout's repository and once with
   `{repo-flag}`.

## Phase 5: Create the PR

Read `{plan_file}` for the body: its `## Intent`, `## Tasks & Acceptance`, `## Review Triage Log` and `## Verification`
sections. Title the PR after the ticket type, e.g. `Story 1.2: Remove from cart` or `Bug 3.1: …`.

```
gh pr create \
  --head "story/{ticket_key}" \
  --title "<Type> {ref}: {title}" \
  --label "<comma-separated shared label set>" \
  --body "Closes {issue-prefix}#{issue_number}

## Intent
<the plan's Intent>

## Changes
<the plan's completed tasks, plus git diff --stat>

## Verification
<the plan's Verification, and review findings that were fixed, from its Review Triage Log>

---
_Built with BMad via bmad-github_"
```

`Closes {issue-prefix}#{issue_number}` (`Closes #12`, or `Closes acme/planning#12` when the issues are in another
repository) makes the merge close the issue, which lets Story Sync (SY), or the `bmad-story-sync` CI workflow if
installed, mark the ticket `done`.

Add the shared label set to the issue:
```
gh issue edit {issue_number} {repo-flag} --add-label "<comma-separated shared label set>"
```

## Phase 6: Move the Issue to Review

```
gh issue edit {issue_number} {repo-flag} --remove-label "{status-backlog}" --remove-label "{status-in-progress}" --add-label "{status-review}"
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
