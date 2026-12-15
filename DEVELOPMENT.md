# Development Guide

## Prerequisites

- [Node.js](https://nodejs.org/) v22.12+ (for scripts and tests; Vitest 5 requires it, CI runs Node 26)
- [`uv`](https://docs.astral.sh/uv/) (to run BMad's validators and to try the module in a BMad project)
## Setup

```bash
npm install
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm test` | Run tests once (vitest) |
| `npm run test:watch` | Run tests in watch mode |
| `npm run check` | Run linter and formatter (biome) |

## Testing

Tests live in `tests/` mirroring the plugin structure:

```
tests/
  bmad-github/
    sync-github-status.test.mjs   # Story Sync's script: store config, GitHub state -> tickets, 2.x adoption
    skills.test.mjs               # Skill layout, no duplicated files or shared steps, bmod.toml records, versions
```

Run a specific test file:
```bash
npx vitest run tests/bmad-github/sync-github-status.test.mjs
```

### BMad validators

BMad v7 ships two deterministic validators: `validate_manifests.py` checks the module's `bmod.toml` files, help and
`retired.toml`; `validate_skills.py` lints each skill. CI runs both against the BMad release in the README ("Tested
with"). To run them locally:

```bash
git clone --depth 1 --branch v7.2.1 https://github.com/bmad-code-org/BMAD-METHOD.git /tmp/bmad-method
uv run /tmp/bmad-method/skills/core-tools/bmad/scripts/validate_manifests.py --project-root bmad-github
for d in bmad-github/skills/*/; do uv run /tmp/bmad-method/tools/validate_skills.py --strict "$d"; done
```

Workflows pin everything that is not GitHub's own to a full commit SHA, with the tag as a trailing comment: the
`astral-sh/setup-uv` action (in `.github/workflows/ci.yml` and in the template Story Setup CI installs,
`bmad-github-story-sync/assets/bmad-story-sync.yml`) and the BMad checkout in `ci.yml`. A tag can be moved; a commit
cannot. `skills.test.mjs` fails on a tag, and when the two files pin different `setup-uv` commits. To get a tag's
commit: `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`.

When you move to a newer BMad release, update the tag here, the commit and its tag comment in
`.github/workflows/ci.yml`, the README's "Tested with", and the `required_skills` versions in
`bmod-bmad-github/bmod.toml`.

### Try the module in a BMad project

```bash
mkdir /tmp/demo && cd /tmp/demo && git init
npx bmad-method install -d . -m core-tools,method -t claude-code -y
npx skills add "$OLDPWD/bmad-github/skills" --skill '*'
```

Then, in Claude Code inside `/tmp/demo`, ask the `bmad` agent to run `bmad setup bmad-github`. Story Init needs a GitHub
repository for Sofia's GitHub store; without one, you can still check that `bmad` lists the module and routes to its
skills.

`sync-github-status.mjs` can be exercised without GitHub: put a fake `gh` first on `PATH` that serves issues from a JSON
file, and run the script with `--dry-run` from a BMad v7 project. `--issue <n>` is the mode the CI workflow uses: it
syncs that one issue. The workflow (`assets/bmad-story-sync.yml`) holds no sync logic of its own, so its two shell steps
can be run locally the same way, with `RUNNER_TEMP`, `ISSUE_NUMBER` and `GITHUB_REPOSITORY` set.

## Linting & Formatting

This project uses [Biome](https://biomejs.dev/) for linting and formatting. It only checks
JavaScript/ESM files under `bmad-github/skills/` and `tests/`.

Configuration: `biome.json`
- Indent: 2 spaces
- Line width: 100
- Single quotes, trailing commas, semicolons

To auto-fix:
```bash
npx biome check --write .
```

## Version Numbers

The version must be consistent across all three files:

| File | Field |
|------|-------|
| `.claude-plugin/marketplace.json` | `plugins[0].version` |
| `bmad-github/.claude-plugin/plugin.json` | `version` |
| `bmad-github/skills/bmod-bmad-github/bmod.toml` | `[bmod]` `version` |

When releasing a new version, update all three files to the same semver value. `skills.test.mjs` checks that they match.
BMad's update checks read `bmod.toml` from `main`, so users are offered the new version as soon as it is merged.

## Project Structure

```
agent-plugins/
├── .claude-plugin/
│   └── marketplace.json          # Marketplace manifest (plugin registry)
├── bmad-github/                  # The bmad-github plugin (also a BMAD module)
│   ├── .claude-plugin/
│   │   └── plugin.json           # Claude Code plugin manifest
│   └── skills/                   # Claude Code skills dir AND the BMad module (`npx skills add .../bmad-github/skills`)
│       ├── bmod-bmad-github/     # BMad module record: never invoked
│       │   ├── SKILL.md          # fixed stub pointing to `bmad setup bmad-github`
│       │   ├── bmod.toml         # [bmod]: code, version, members, required skills, worktree_root question
│       │   ├── retired.toml      # removed skills (story-create, story-dev)
│       │   ├── migration-1.toml  # `bmad migrate bmad-github`: 2.x (BMad v6) -> 3.x (BMad v7)
│       │   └── help/             # routing.toml (bmad's routing) + v2-to-v3.md topic
│       ├── bmad-github-story-init/       # SKILL.md + bmod.toml ([skill] + [skill.help]), like every member
│       ├── bmad-github-story-build/
│       ├── bmad-github-story-open-pr/    # push + PR, invoked by Story Build
│       ├── bmad-github-story-review/
│       ├── bmad-github-story-sync/
│       │   ├── scripts/sync-github-status.mjs       # GitHub -> ticket tree via tickets.py mirror (Node.js)
│       │   └── assets/bmad-story-sync.yml           # GitHub Actions template: runs a copy of the script
│       ├── bmad-github-story-setup-ci/   # asks Story Sync to install the workflow and the script
│       └── bmad-github-story-context/    # shared steps: config, store, ticket of a story branch (no [skill.help])
├── tests/
│   └── bmad-github/
├── package.json
├── biome.json
├── README.md                     # User-facing documentation
└── DEVELOPMENT.md                # This file
```

## Adding a New Plugin

1. Create a new directory at the repo root (e.g., `my-plugin/`)
2. Add `.claude-plugin/plugin.json` with at least a `name` field
3. Add commands, agents, skills, or hooks as needed
4. Register it in `.claude-plugin/marketplace.json` under `plugins`
5. Add tests in `tests/my-plugin/`
6. Update `biome.json` `files.includes` if the plugin has JavaScript files
