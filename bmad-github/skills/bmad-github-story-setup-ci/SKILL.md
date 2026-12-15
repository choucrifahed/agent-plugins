---
name: bmad-github-story-setup-ci
description: 'Install the BMAD Story Sync GitHub Actions workflow into the current project: when a merged PR closes a ticket''s issue, it marks the ticket done in BMad''s ticket tree. Use when the user asks to set up CI for BMad story sync, or to install the BMAD story-sync GitHub Action.'
---

# Story Setup CI: Install the BMAD Story Sync Workflow

The workflow marks a ticket `done` in BMad's ticket tree as soon as a merged PR closes its issue. It runs the script
Story Sync (SY) runs, for the one issue that closed, so the two never disagree. Story Sync owns both the script and the
workflow, and installs them.

## What the Workflow Does

- **Trigger:** a GitHub issue is closed as completed. Issues closed as not planned are skipped: dropping a ticket is
  Sofia's call.
- **Behavior:** finds the ticket that carries the issue as its `tracker_id`, checks that a merged PR closed the issue,
  mirrors `tracker_status: done` into the ticket with BMad's `tickets.py mirror`, removes the issue's status label, and
  commits that ticket file to `main`. A closed issue that is not a ticket only loses its status label. An issue closed
  without a merged PR gets a warning and waits for Story Sync.
- **Config:** read from the committed BMad files: `core.output_folder` through BMad's resolver, and the store's
  repository and label names from `_bmad/custom/ticketing-store-config.toml`. Personal `*.user.toml` layers are
  gitignored and not visible to CI, so the workflow searches every initiative rather than the active one.
- **Requirements:** BMad v7 with the Method module and Sofia's GitHub store, BMad's `_bmad/` folder committed, and the
  issues in this repository. When `[tickets] repo` names another repository, the workflow cannot see its issues close.

## Steps

**IMPORTANT:** Run this skill from the main checkout.

Invoke the `bmad-github-story-sync` skill and ask it to **install the CI workflow**. It checks the requirements, asks
before overwriting an existing workflow, installs `.github/workflows/bmad-story-sync.yml` and
`.github/scripts/bmad-story-sync.mjs`, and reports. Relay its questions to the user; never answer them on the user's
behalf.
