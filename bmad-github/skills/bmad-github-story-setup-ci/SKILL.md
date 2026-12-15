---
name: bmad-github-story-setup-ci
description: 'Install the BMAD Story Sync GitHub Actions workflow into the current project: when a merged PR closes a ticket''s issue, it marks the ticket done in BMad''s ticket tree. Use when the user asks to set up CI for BMad story sync, or to install the BMAD story-sync GitHub Action.'
---

# Story Setup CI: Install the BMAD Story Sync Workflow

You are installing a GitHub Actions workflow that marks a ticket `done` in BMad's ticket tree as soon as a merged PR
closes its issue — the same writes Story Sync (SY) makes for that ticket.

## What the Workflow Does

- **Trigger:** a GitHub issue is closed.
- **Behavior:** skips issues closed as not planned (dropping a ticket is Sofia's call) and issues no merged PR closed.
  Otherwise it finds the ticket that carries the issue as its `tracker_id`, mirrors `tracker_status: done` into it with
  BMad's `tickets.py mirror`, removes the issue's status label, and commits the ticket file to `main`.
- **Config:** installs `uv` and runs BMad's own resolver, `_bmad/scripts/resolve_config.py`, to find
  `core.output_folder` in the committed config (`_bmad/config.toml` plus `_bmad/custom/config.toml`).
- **Requirements:** BMad v7 with the Method module and Sofia's GitHub store, and BMad's `_bmad/` folder committed
  (including `_bmad/custom/ticketing-store-config.toml`). Personal `*.user.toml` layers stay gitignored and are not visible
  to CI, so the workflow searches every initiative rather than the active one.
- **Status labels:** the workflow's `STATUS_LABELS` must match `[tickets.status]` in
  `_bmad/custom/ticketing-store-config.toml` (default `backlog in-progress review`).

## Steps

### 1. Read the workflow template

Read the template file `./assets/bmad-story-sync.yml`.

### 2. Match the status labels

Read `[tickets.status]` in `_bmad/custom/ticketing-store-config.toml`. If it renames `backlog`, `in-progress` or `review`,
set the template's `STATUS_LABELS` to the store's names, space-separated (a name with a space cannot be listed: tell the
user to rename the label). Change nothing else in the template.

### 3. Check if the workflow already exists

Check whether `.github/workflows/bmad-story-sync.yml` already exists in the user's project.

- **It mentions `sprint-status.yaml`:** it is the bmad-github 2.x workflow, which fails on BMad v7. Tell the user it will
  be replaced, and continue.
- **Otherwise:** ask:
  ```
  The file .github/workflows/bmad-story-sync.yml already exists.
  Do you want to overwrite it with the latest template?
  ```
  If the user declines, stop here.

### 4. Install the workflow

1. Ensure the `.github/workflows/` directory exists (create it if needed).
2. Write the template to `.github/workflows/bmad-story-sync.yml`.

### 5. Report

```
Installed .github/workflows/bmad-story-sync.yml

This workflow triggers when a GitHub issue is closed and:
  - Skips issues closed as not planned, or closed without a merged PR
  - Finds the BMad ticket whose tracker_id is the issue
  - Mirrors tracker_status: done into the ticket file, and removes the issue's status label
  - Commits and pushes the ticket file to main

Commit BMad's _bmad/ folder, including _bmad/custom/ticketing-store-config.toml, so the workflow can run BMad's
scripts. Story Sync (SY) still cleans up local worktrees and branches, and handles issues closed without a merged PR.
```
