---
name: bmad-github-story-context
description: 'Resolve what every bmad-github skill needs before it starts: BMad''s project root and paths, the worktree root, the settings of Sofia''s GitHub store (repository, status labels), and, on a story branch, the ticket the branch belongs to. Use when another bmad-github skill invokes it; on its own it changes nothing.'
---

# Story Context: Config, Store and Ticket

The other bmad-github skills invoke this skill first, so these steps live in one place. Resolve each value below, keep
it for the calling skill, and return to that skill. Print nothing unless a step HALTs.

---

## Step 1: Project and Paths

1. `{main-checkout}` is the parent of `git rev-parse --path-format=absolute --git-common-dir`.
2. `{project-root}` is the nearest folder containing `_bmad/`, from the working directory upward. In a linked git
   worktree that has no `_bmad/`, it is `{main-checkout}`.
3. Run:
   ```
   uv run "{project-root}/_bmad/scripts/resolve_config.py" --project-root "{project-root}" --key core.output_folder --key modules.bmad-github.worktree_root
   ```
4. From the JSON output:
   - `{output_folder}` — `core.output_folder`, default `{project-root}/_bmad-output`, with `{project-root}` replaced.
   - `{worktree_root}` — `modules.bmad-github.worktree_root`, default `{project-root}/../{repo-name}-worktrees`. Replace
     `{project-root}` with `{main-checkout}`, and `{repo-name}` (or `{directory_name}`) with the basename of
     `{main-checkout}`. Resolve a relative value against `{main-checkout}`.
5. `{tickets}` stands for `uv run "{project-root}/_bmad/method/scripts/tickets.py" --project-root "{project-root}"`.
6. If the command fails, `uv` is missing, or `{project-root}/_bmad/method/scripts/tickets.py` does not exist, report the
   output and HALT:
   ```
   bmad-github 3 needs BMad v7 with the Method module, and uv. Install uv (https://docs.astral.sh/uv/), then run
   `npx bmad-method` and `bmad setup`. For BMad v6.12, use bmad-github 2.x.
   ```

---

## Step 2: Sofia's GitHub Store

Read `{project-root}/_bmad/custom/ticketing-store-config.toml`. A missing file means the `repo` store.

Several repositories can share one BMad setup, a workspace: a parent folder of `{project-root}` with its own `_bmad/`,
or the folder `git config bmad.workspace` names. When there is one, read its
`_bmad/custom/ticketing-store-config.toml` first and the project's over it: a key the project sets wins, any other key
comes from the workspace.

- `{store}` — `[tickets] store`, default `repo`. If it is not `github`, HALT, unless the calling skill said the store
  may not be set up yet:
  ```
  bmad-github 3 builds on Sofia's GitHub Issues store. Run Story Init (SI) first.
  ```
- `{repo}` — `[tickets] repo` (`OWNER/REPO`). Empty by default: the issues are in the checkout's own repository.
- `{repo-flag}` — `-R {repo}` when `{repo}` is set, otherwise nothing. Put it on every `gh issue` call, and on a
  `gh label` call that is about an issue's labels. Never put it on `gh pr` or `git`: branches and PRs are always in the
  checkout's repository.
- `{issue-prefix}` — `{repo}` when it is set, otherwise nothing. A ticket's issue is written
  `{issue-prefix}#<number>`: `#12`, or `acme/planning#12` when the issues are in another repository.
- `{status-backlog}`, `{status-in-progress}`, `{status-review}` — the labels under `[tickets.status]` for `backlog`,
  `in-progress` and `review`, default the same words.

---

## Step 3: Branch and Ticket

Run `git branch --show-current`:

| Branch | `{context}` |
|---|---|
| the repository's main branch | `main` |
| `story/<ticket_key>` | `worktree` |
| any other branch | `other` |

Stop here unless `{context}` is `worktree` and the calling skill did not pass the ticket itself.

`{ticket_key}` is the branch name without `story/`. It gives the refs to try, in this order:

| `{ticket_key}` | Refs to try |
|---|---|
| starts with `story-`, `spike-` or `bug-`: a ticket named by its file, such as a backlog ticket | `{ticket_key}.md` |
| `<E>.<I>-<slug>`, such as `1.2-remove-from-cart` | `<E>.<I>` |
| `<N>-<M>-<slug>` where `<N>` is a number and `<M>` a number with an optional letter: a bmad-github 2.x branch, or a ticket `<N>` whose title starts with a number | `<N>.<M>`, then `<N>` |
| `<I>-<slug>`: a ticket in a standalone epic, or in an initiative without epics | `<I>` |

For each ref, run:
```
{tickets} find <ref>
```
Accept the first result whose `ref` (or, for a `.md` ref, whose `file`) is exactly the ref you tried. Reject any other
result, and any error: `find` also matches issue numbers and words of a title, and such a match is not this branch's
ticket. If no ref is accepted, HALT:
```
No ticket matches branch story/{ticket_key}, in the active initiative or the backlog.
Check `core.active_initiative`, or name the ticket: "<skill> <ref>".
```

From the accepted result take:
- `{ref}` — its `ref`; `{type}` — `story`, `spike` or `bug`; `{title}`; `{state}`.
- `{issue_number}` — its `tracker_id`.
- `{plan_file}` — its `plan`.
