# Agent Plugins

A Claude Code plugin marketplace for agent-driven development workflows.

## bmad-github

BMAD + GitHub story workflow orchestration with git worktrees for parallel agent development.

This plugin bridges the [BMAD Method](https://docs.bmad-method.org/) with GitHub. In BMad v7, Sofia (`bmad-agent-po`)
plans the backlog as a ticket tree and publishes it to GitHub Issues, and `bmad-build` plans, implements and reviews one
ticket at a time. Neither claims a ticket on GitHub, isolates the work in a git worktree, opens a PR, or marks a ticket
done when its PR merges. This plugin adds exactly that: one git worktree per ticket, a PR that closes the ticket's issue,
and a ticket marked `done` only after you merge that PR.

Tested with **BMad v7.2.1**. On BMad v6.12, use [bmad-github 2.x](#staying-on-bmad-v612).

### Why a Claude Code plugin?

BMAD modules are conversational guides — they tell the AI *what to do* step by step. This plugin operates at the
**runtime/DevOps layer**, orchestrating those same BMAD workflows while managing `gh`, `git worktree`, branches, labels
and PRs. These are concerns that BMAD's module system isn't designed to handle.

### Prerequisites

- [Claude Code](https://claude.com/claude-code) installed
- [`gh` CLI](https://cli.github.com/) **2.94+**, authenticated (`gh auth login`). Sofia's GitHub store needs sub-issues and
  blocked-by relations.
- [Node.js](https://nodejs.org/) v22+ (BMad's installer and Story Sync's script)
- [`uv`](https://docs.astral.sh/uv/) — BMad runs its Python scripts (`resolve_config.py`, `tickets.py`) through `uv run`.
  `uv` provisions Python itself.
- A project with **BMad v7** and the BMad Method module, using Sofia's **GitHub Issues** ticketing store. Story Init sets
  the store up for you. The plugin reads every path from BMad's config resolver, so it honours `_bmad/custom/` overrides.

### Installation

This package is **both** a Claude Code plugin *and* a BMad module — the same skill folders serve both ecosystems.

**As a BMad module (recommended):**

```bash
npx skills add choucrifahed/agent-plugins/bmad-github/skills --skill '*'
```

Then ask the `bmad` agent to run `bmad setup bmad-github`. It checks that BMad's Method module is installed and asks
where to put story worktrees (`worktree_root`). `--skill '*'` matters: it installs the module record
(`bmod-bmad-github`) beside the skills, which is how `bmad` finds the module.

**As a Claude Code plugin:**

```bash
/plugin marketplace add choucrifahed/agent-plugins
/plugin install bmad-github@cfahed
```

Install one, not both. Both register the same skills, so with both installed Claude lists every skill twice (once with
the `bmad-github:` prefix) and loads both copies into its context. Prefer the BMad module: `bmad` can recommend its
skills and check its updates, `bmad setup` asks for `worktree_root`, and the skills are committed with your project, so
every clone gets the same version.

### Skills

The plugin's skills invoke BMad's own skills (`bmad-build`, `bmad-code-review`, `bmad-agent-po`) under the hood, so
**updating BMad updates the behaviour the plugin relies on**. Each skill folder is self-contained, following BMad's skill
layout.

| Invoke | Short name | Branch | Description |
|--------|------------|--------|-------------|
| `/story-init` | SI | `main` | Connect the ticket tree to GitHub: set up Sofia's GitHub store, adopt bmad-github 2.x issues, have Sofia publish the rest |
| `/story-build` | SB | `main` *or* a `story/<ref>-<slug>` worktree | Sync, pick the next ready ticket (or use the current worktree's), claim its issue, create or reuse a worktree, invoke `bmad-build`, then push and open a PR that closes the issue |
| `/story-open-pr` | SPR | `story/<ref>-<slug>` worktree | Push the branch and open (or update) its PR with `Closes #N`, shared labels, and the `review` label. `/story-build` runs it for you |
| `/story-review` | SR | `story/<ref>-<slug>` worktree | **Optional** extra review of the open PR with `bmad-code-review`; pushes fixes |
| `/story-sync` | SY | `main` | Mirror GitHub into the ticket tree: tickets whose issue a merged PR closed become `done`; report finished epics; clean up the worktrees and branches of merged PRs |
| `/story-setup-ci` | SCI | `main` | Install the BMAD Story Sync GitHub Actions workflow and the script it runs, which mark a ticket `done` when a merged PR closes its issue |

A seventh skill, `bmad-github-story-context`, is internal: the others invoke it to resolve BMad's paths, the store's
settings, and the ticket a story branch belongs to. You never call it yourself.

In Claude Code, type the slash form (e.g. `/story-build`). Through BMad, ask for the skill by name or by what you want
("build the next story on GitHub"): `bmad` routes to it from the module's help.

### Workflow

```
Sofia (bmad-agent-po): plan, slice, publish ──► /story-init (once)
                                                      │
          ┌───────────────────────────────────────────┘
          ▼
     /story-build ──► (optional) /story-review ──► you merge the PR ──► /story-sync (or CI)
          ▲                                                                   │
          └──────────────────────────── next ticket ◄─────────────────────────┘
```

Who does what:

| | Sofia (`bmad-agent-po`) | `bmad-build` | bmad-github |
|---|---|---|---|
| Plan and slice tickets | ✓ | | |
| Publish tickets as issues, milestones, sub-issues | ✓ | | Story Init asks her |
| Pick the next ready ticket | | ✓ (`tickets.py next`) | Story Build, after a sync |
| Claim the issue (`in-progress`, assignee) | | | ✓ |
| Worktree and branch per ticket | | | ✓ |
| Plan, implement, review, commit | | ✓ | |
| Push, PR with `Closes #N`, `review` label | | | ✓ |
| `done` after the PR merges | | | ✓ (Story Sync, CI) |
| Close an epic (after its retrospective) | ✓ | | Story Sync reports it |

- `/story-build` already reviews the change: `bmad-build` runs independent reviewers and fixes what belongs to the ticket
  before the PR opens. `/story-review` is the optional extra pass BMad describes for `bmad-code-review` — for example
  after you address PR comments, or with a different model.
- BMad recommends a fresh chat for each `bmad-build` run, so start `/story-build` in a new session when you can.
- `bmad-build` may stop before implementing: when you approve its plan and stop, or when it needs an answer only you can
  give. Re-run `/story-build` in the ticket's worktree to resume.
- Re-run `/story-init`, or ask Sofia to publish, whenever you add tickets. `/story-setup-ci` is optional but recommended.

The user is always the quality gate — no ticket is marked `done` without a human-merged PR. If an issue is closed without
a merged PR, `/story-sync` asks what to do rather than marking it done.

### Upgrading to 3.0.0

bmad-github 3 is a port to **BMad v7**, which rebuilt BMad on the Agent Skills format. BMad v7 replaced `epics.md` and
`sprint-status.yaml` with a ticket tree, and Sofia now publishes that tree to GitHub Issues herself. So bmad-github no
longer creates issues or keeps its own issue map: it builds on Sofia's GitHub store.

**Breaking changes:**
- **BMad v7.2.1+ is required** (previously v6.12). On BMad v6.12, stay on [bmad-github 2.x](#staying-on-bmad-v612).
- **Sofia's GitHub Issues store is required.** Issues, milestones and status labels follow her layout (below), not 2.x's.
- **`github-issue-map.json` is gone.** Each ticket records its issue in its own frontmatter: `tracker_id`, `remote`.
- **Status labels changed:** `status:backlog`/`status:ready` → `backlog`, `status:in-progress` → `in-progress`,
  `status:review` → `review`. `status:done` is gone: done and dropped are closed issues with no status label.
- **Milestones changed:** one per initiative instead of one per epic. Each epic is a parent issue, its stories sub-issues.
- **Branches changed:** `story/<N>.<M>-<slug>` (ticket ref) instead of `story/<N>-<M>-<slug>`. 2.x branches keep working.
- **`/story-init` no longer parses `epics.md`** and the type-by-title labels (`enhancement`, `qa`, ...) are no longer
  added. Sofia labels issues by ticket type: `story`, `spike`, `bug`, `epic`.
- **`/story-create` and `/story-dev` are removed**: BMad v7 removed `bmad-create-story` and `bmad-dev-story`. Use
  `/story-build`.
- **BMad install changed:** `npx skills add ... --skill '*'` and `bmad setup bmad-github` replace
  `npx bmad-method install --custom-source`. The module ships `bmod.toml` and `help/routing.toml` instead of `module.yaml`
  and `module-help.csv`, and BMad's two-letter menu codes are gone.
- **Story Sync CI workflow:** re-run `/story-setup-ci`. The 2.x workflow edits `sprint-status.yaml` and fails on BMad v7.
  The new one runs a copy of Story Sync's script, installed as `.github/scripts/bmad-story-sync.mjs`.

**What maps to what:**

| bmad-github 2.x on BMad v6 | bmad-github 3 on BMad v7 |
|---|---|
| `epics.md` story `### Story 1.2: …` | ticket `1.2` in `initiative-<slug>/tickets/epic-<slug>/tickets/tickets.toml` |
| `sprint-status.yaml` | plan `status` (the build's) + `tracker_status` (GitHub's) in each ticket |
| `github-issue-map.json` `"1-2": {number, url}` | ticket frontmatter `tracker_id`, `remote` |
| `bmad-build` spec `spec-1-2-*.md`, `status: done` | plan `story-<slug>-plan.md`, `status: built` |
| milestone `Epic 1: <title>` | epic parent issue; milestone per initiative |
| `status:*` labels | Sofia's `backlog`, `in-progress`, `review`; closed for done and dropped |
| `planning_artifacts`, `implementation_artifacts` | `core.output_folder` + `core.active_initiative` |
| `modules.bmad-github.worktree_root` | unchanged |

**Step by step** — on the main checkout, with a clean working tree:

1. **Finish or park open work.** Merge the story PRs you can. Branches still open keep working after the upgrade (step 8).
2. **Upgrade BMad to v7:** run `npx bmad-method` (it warns that the project is on v6 and asks before upgrading), then ask
   the `bmad` agent to run `bmad setup`. It backs up the v6 files to `.v6-v7-migration-backup-<datetime>/`.
3. **Migrate BMad's planning files:** `bmad migrate method`. It turns `epics.md` and `sprint-status.yaml` into the ticket
   tree, keeps v6 numbers as ticket ids (story `1-2` becomes ticket `1.2`, which is how step 5 finds each issue), turns
   your `bmad-build` specs into plans, and moves the v6 files to `archive-v6/`. Commit the result.
4. **Install bmad-github 3** ([Installation](#installation)) and run `bmad setup bmad-github`. If you installed 2.x as a
   BMad module, `bmad setup` also offers to remove the retired `bmad-github-story-create` and `bmad-github-story-dev`.
5. **Adopt your 2.x issues:** run `bmad migrate bmad-github`, or `/story-init` directly. It:
   - sets up Sofia's GitHub store (`_bmad/custom/ticketing-store-config.toml`) and its labels, if needed;
   - finds `github-issue-map.json` and shows a **dry run**: which issue links to which ticket, the label moves, and the
     status each ticket gets;
   - after you approve, links every 2.x issue to its ticket (`tracker_id`, `remote`), mirrors its status and assignee, swaps
     its `status:*` label for Sofia's, adds the `story` label, and commits the ticket files. It never creates an issue;
   - hands over to Sofia to publish what is missing: the initiative milestone, epic parent issues, unpublished tickets,
     and the sub-issue and blocked-by links;
   - offers to retire the 2.x leftovers, each only with your approval: delete `github-issue-map.json`, delete the
     `status:*` labels, and close the `Epic <N>:` milestones.

   A 2.x story that `bmad migrate method` renumbered or dropped is reported as unmatched; link it by hand with Sofia.
6. **Replace the CI workflow:** if you use it, run `/story-setup-ci` and commit the new
   `.github/workflows/bmad-story-sync.yml` and `.github/scripts/bmad-story-sync.mjs`. Make sure `_bmad/` is committed,
   including `_bmad/custom/ticketing-store-config.toml`.
7. **Check `worktree_root`:** a value in `_bmad/custom/config.toml` or `config.user.toml` carries over. A `{repo-name}`
   placeholder still works.
8. **Resume open branches:** in each 2.x story worktree, merge the migrated main branch (`git merge main`) to get the v7
   `_bmad/` and ticket tree, then run `/story-build` there. It reads ticket `1.2` from branch `story/1-2-<slug>`.

The same steps ship with the module as `bmad migrate bmad-github` (`migration-1.toml`) and as a `bmad` help topic.

#### Staying on BMad v6.12

BMad maintains v6.12 for bug fixes (`npx bmad-method@6 install`). bmad-github 2.0.1 is the last release for it:

```bash
npx bmad-method@6 install --custom-source https://github.com/choucrifahed/agent-plugins/tree/v2.0.1/bmad-github/skills
```

Its documentation is the [v2.0.1 README](https://github.com/choucrifahed/agent-plugins/blob/v2.0.1/README.md).

### Configuration

#### Worktree root

`worktree_root` is a BMad module setting, asked by `bmad setup bmad-github` and stored in `_bmad/config.toml` under
`[modules.bmad-github]`. Override it the way BMad documents for any setting — never by editing the setup-owned
`_bmad/config.toml`:

```toml
# _bmad/custom/config.toml       (team, committed)
# _bmad/custom/config.user.toml  (personal, gitignored)
[modules.bmad-github]
worktree_root = "../my-project-worktrees"
```

| Key | Default | Description |
|-----|---------|-------------|
| `worktree_root` | `{project-root}/../{directory_name}-worktrees` | Directory where git worktrees are created. A relative path is resolved against the main checkout |

If you only installed the Claude Code plugin, the key is absent and the default applies.

#### Ticketing store

The plugin reads Sofia's store config, `_bmad/custom/ticketing-store-config.toml`. When several repositories share one
BMad workspace, it reads the workspace's file first and the project's over it, as BMad does:

| Key | Used for |
|---|---|
| `[tickets] store` | Must be `github` |
| `[tickets] repo` | The repository that holds the issues, when it is not the checkout's `origin` (passed to `gh issue` as `-R`) |
| `[tickets.status]` `backlog`, `in-progress`, `review` | The status label names, when you renamed them |
| `[tickets.types]` `story` | The story type label added when adopting 2.x issues |

The CI workflow reads the same file, so renamed labels need no change there.

When `repo` names another repository, branches and PRs stay in the checkout's repository and each PR closes its issue
with `Closes OWNER/REPO#N`. The CI workflow cannot run in that setup, because a workflow only sees issues close in its
own repository: `/story-setup-ci` says so, and you run `/story-sync` after merging instead.

#### BMad paths

The plugin reads `core.output_folder` from BMad's merged config, by running `uv run _bmad/scripts/resolve_config.py`,
and reads and writes tickets only through BMad's `_bmad/method/scripts/tickets.py`. It writes a ticket's
`tracker_status` and `assignee` (and `tracker_id` and `remote` when adopting 2.x issues), never a plan's `status`, which
belongs to `bmad-build`.

The Story Sync CI workflow runs a copy of Story Sync's own script for the one issue that closed, which runs the same
BMad scripts. So the repository must commit BMad's `_bmad/` folder. It sees only the committed layers, so it searches
every initiative rather than your personal `active_initiative`. Re-run `/story-setup-ci` after updating the plugin to
refresh that copy.

`/story-sync` commits only the ticket files it wrote. Other files in BMad's output folder, such as a PRD you are
drafting, are never staged.

### GitHub Layout

Sofia's GitHub store decides the layout; the plugin follows it:

| BMad | GitHub |
|---|---|
| Initiative | Milestone |
| Epic | Issue labelled `epic`, parent of its tickets |
| Story, spike, bug | Sub-issue labelled `story`, `spike` or `bug` |
| `after` (prerequisites) | Blocked-by relations |
| Ticket state | Status label while open; closed when done (completed) or dropped (not planned) |

#### File-Based Labels (at PR time)

When `/story-build` creates a PR, it inspects the diff and adds labels for detected file types, creating any the
repository lacks:

| File pattern | Label |
|---|---|
| `*.ts`, `*.tsx` | `typescript` |
| `*.js`, `*.mjs`, `*.cjs` | `javascript` |
| `*.css`, `*.scss` | `css` |
| `*.html` | `html` |
| `.github/**` | `github_actions` |
| `*.md` (outside BMad's output folder) | `documentation` |
| `package.json`, `pnpm-lock.yaml` | `dependencies` |
| `*.test.ts`, `*.test.js`, `__tests__/**` | `qa` |

These are merged with the issue's labels (without its status label) and applied to both the PR and the issue.

### Status Lifecycle

Exactly one status label is on an open issue at a time. As a ticket progresses, the previous label is removed and the
new one is added:

| Ticket state | GitHub | Set by | Notes |
|---|---|---|---|
| backlog | `backlog` label | Sofia, when she publishes | Ready to refine or start |
| in-progress | `in-progress` label, assignee | `/story-build` | Issue claimed; worktree created or reused. The label is the cross-agent lock |
| review | `review` label | `/story-build` (via `/story-open-pr`) | PR open; `/story-review` keeps it |
| done | closed (completed), no status label | merging the PR; `/story-sync` or CI mirror it | Only with a merged PR as the closer |
| dropped | closed (not planned) | Sofia | |

`/story-sync` and the CI workflow also remove a status label left on any other closed issue: agents sometimes label
issues that are not tickets.

The ticket tree learns GitHub's state when it is mirrored: `/story-sync` (which `/story-build` runs first), the CI
workflow, or Sofia's own board sync. `bmad-build` separately marks its plan `built` when it finishes; the plugin leaves
the plan's `status` to `bmad-build`.

### Parallel Development

Each ticket runs in its own git worktree on its own branch, so multiple agents can work in parallel without colliding.
`/story-build` creates a worktree from `main`, or reuses one if you're already inside a `story/<ref>-<slug>` branch — so
it composes cleanly with orchestrators like [Conductor](https://conductor.build/) that spawn each agent in a
pre-created worktree. BMad v7 reads `_bmad/` from the main checkout when a worktree has none.

### Upgrading to 2.0.0

**Breaking changes:**
- **BMad v6.12+ and `uv` are required** (previously BMad v6.6+). Every path now comes from BMad's config resolver,
  which runs through `uv run`.
- **`.claude/bmad-github.local.md` is no longer read.** If you set `worktree-root` there, move it to
  `_bmad/custom/config.toml` (or `config.user.toml`) as `worktree_root` under `[modules.bmad-github]`. Until you do,
  new worktrees go to the default `../{repo-name}-worktrees`.
- **Story Sync's `bmad help` code is now `SY`** (was `SS`, which is BMad's own Sprint Status code).
- **BMAD install source moved:** use `--custom-source https://github.com/choucrifahed/agent-plugins/tree/main/bmad-github/skills`.
- **Story Sync CI workflow:** re-run `/story-setup-ci` to get the new template. It installs `uv` and needs BMad's
  `_bmad/` folder committed.

## License

MIT
