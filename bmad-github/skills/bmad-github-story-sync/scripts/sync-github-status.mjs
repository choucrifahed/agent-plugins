#!/usr/bin/env node

/**
 * Mirror GitHub issue state into BMad's ticket tree (BMad v7, GitHub ticketing store).
 *
 * Usage:
 *   node sync-github-status.mjs [--dry-run] [--accept-closed <n,n>] [--adopt-v2 <github-issue-map.json>]
 *   node sync-github-status.mjs --issue <n> [--event-repo <owner/repo>]
 *
 * Run from the project root (the main checkout's folder holding `_bmad/`). Prints one JSON report on
 * stdout; progress goes to stderr. `changed_files` lists the ticket files it wrote: commit those and
 * nothing else.
 *
 * For every ticket that carries a `tracker_id`, reads its issue and writes `tracker_status` and
 * `assignee` back into the tree with `tickets.py mirror`, the same way Sofia's Tracker sync does:
 *   - open issue: its status label (`review` > `in-progress` > `backlog`)
 *   - closed as completed: `done`, only when a merged PR closed it (or `--accept-closed` names it)
 *   - closed as not planned or duplicate: `dropped`
 * Closed issues lose their status labels (Sofia's convention for done and dropped), and so does any
 * other closed issue: agents label issues that are not tickets too.
 *
 * `--issue` syncs one issue and nothing else: the `bmad-story-sync` GitHub Actions workflow runs it
 * when an issue closes. `--event-repo` names the repository the event came from; when the store keeps
 * its issues in another repository, the issue is not a ticket's and the run is skipped.
 *
 * `--adopt-v2` first links the issues bmad-github 2.x created to the migrated tickets: map key
 * `N-M` is ticket ref `N.M` (`bmad migrate method` keeps v6 epic and story numbers as ids). It
 * mirrors `tracker_id` and `remote`, then swaps 2.x labels (`status:*`) for Sofia's.
 *
 * Never writes a plan's `status` (the build's) and never runs `tickets.py mark` (it refuses tracker
 * stores).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// --- Store config -------------------------------------------------------

const DEFAULT_STATUS_LABELS = {
  backlog: 'backlog',
  'in-progress': 'in-progress',
  review: 'review',
};
const DEFAULT_STORY_TYPE_LABEL = 'story';

/**
 * The keys this script needs from BMad's store config (`_bmad/custom/ticketing-store-config.toml`),
 * already parsed: `[tickets]` `store` and `repo`, `[tickets.status]` and `[tickets.types]` `story`.
 * No file means BMad's repo store.
 */
function storeConfigFrom(toml) {
  const tickets = toml?.tickets ?? {};
  const text = (value) => (typeof value === 'string' ? value.trim() : '');
  const statusLabels = { ...DEFAULT_STATUS_LABELS };
  for (const state of Object.keys(statusLabels)) {
    statusLabels[state] = text(tickets.status?.[state]) || statusLabels[state];
  }
  return {
    store: text(tickets.store) || 'repo',
    repo: text(tickets.repo),
    statusLabels,
    storyTypeLabel: text(tickets.types?.story) || DEFAULT_STORY_TYPE_LABEL,
  };
}

/** `[HOST/]OWNER/REPO` as its parts, or null. */
function parseRepo(repo) {
  const parts = String(repo ?? '')
    .trim()
    .split('/');
  if (parts.length < 2 || parts.length > 3 || parts.some((part) => !part)) return null;
  const [name, owner, host = ''] = parts.reverse();
  return { host, owner, name };
}

/** Whether two `[HOST/]OWNER/REPO` values name the same repository. */
function sameRepo(a, b) {
  const [x, y] = [parseRepo(a), parseRepo(b)];
  const key = (r) => `${r.owner}/${r.name}`.toLowerCase();
  return Boolean(x && y) && key(x) === key(y);
}

// --- Ticket tree --------------------------------------------------------

const CONTAINER_RE = /^(program|initiative|epic)-[^/]+$/;

function isContainer(dir) {
  const name = basename(dir);
  return CONTAINER_RE.test(name) && existsSync(join(dir, `${name}.md`));
}

function childInitiatives(dir) {
  const tickets = join(dir, 'tickets');
  if (!existsSync(tickets)) return [];
  return readdirSync(tickets)
    .filter((name) => name.startsWith('initiative-'))
    .map((name) => join(tickets, name))
    .filter((child) => statSync(child).isDirectory() && isContainer(child))
    .sort();
}

/**
 * Every folder `tickets.py` reads leaf tickets from: top-level initiatives and standalone epics,
 * the initiatives under a program or parent initiative, and `backlog/`.
 */
function listContainers(outputFolder) {
  if (!existsSync(outputFolder)) return [];
  const out = [];
  const visit = (dir) => {
    const children = childInitiatives(dir);
    if (children.length > 0) {
      for (const child of children) visit(child);
    } else if (!basename(dir).startsWith('program-')) {
      out.push(dir);
    }
  };
  for (const name of readdirSync(outputFolder).sort()) {
    const dir = join(outputFolder, name);
    if (statSync(dir).isDirectory() && isContainer(dir)) visit(dir);
  }
  const backlog = join(outputFolder, 'backlog');
  if (existsSync(backlog) && statSync(backlog).isDirectory()) out.push(backlog);
  return out;
}

/** Where `tickets.py` keeps a folder's leaf files: `tickets/` in a container, the folder itself in the backlog. */
function ticketsDir(dir) {
  const isContainerDir =
    existsSync(join(dir, `${basename(dir)}.md`)) || existsSync(join(dir, 'tickets'));
  return isContainerDir ? join(dir, 'tickets') : dir;
}

/**
 * A ticket's leaf file. `epic` is the folder name `tickets.py status` reports for the ticket: an epic
 * of `container`, or `container` itself.
 */
function ticketFilePath(container, epic, file) {
  const home = epic && epic !== basename(container) ? join(ticketsDir(container), epic) : container;
  return join(ticketsDir(home), file);
}

/**
 * Glob patterns for a ticket's story branch: `story/<ref>-<slug>` (and bmad-github 2.x's
 * `story/<N>-<M>-<slug>`), or `story/<file stem>` for a ticket that is named by its file. A ref can
 * repeat across initiatives, so a match is a candidate, not proof: check the branch's PR merged.
 */
function branchPatterns(ticket) {
  const stem = ticket.file ? ticket.file.replace(/\.md$/, '') : null;
  const namedByFile =
    basename(ticket.container) === 'backlog' || !ticket.ref || ticket.ref === ticket.file;
  if (namedByFile) return stem ? [`story/${stem}`] : [];
  const v2 = String(ticket.ref).match(/^(\d+)\.(\d+[a-z]?)$/i);
  return [`story/${ticket.ref}-*`, ...(v2 ? [`story/${v2[1]}-${v2[2]}-*`] : [])];
}

// --- GitHub state -> tracker_status --------------------------------------

/** The ticket state an issue shows, per Sofia's GitHub store: status labels, closed states. */
function trackerStatusFor(issue, statusLabels = DEFAULT_STATUS_LABELS) {
  if (issue.state === 'CLOSED') {
    return ['NOT_PLANNED', 'DUPLICATE'].includes(issue.stateReason) ? 'dropped' : 'done';
  }
  const names = new Set((issue.labels ?? []).map((l) => l.name.toLowerCase()));
  for (const state of ['review', 'in-progress']) {
    if (names.has(statusLabels[state].toLowerCase())) return state;
  }
  return 'backlog';
}

/** Status labels still on an issue, as the issue spells them. */
function statusLabelsOn(issue, statusLabels = DEFAULT_STATUS_LABELS) {
  const wanted = new Set(Object.values(statusLabels).map((n) => n.toLowerCase()));
  return (issue.labels ?? []).map((l) => l.name).filter((n) => wanted.has(n.toLowerCase()));
}

/**
 * Decide every write for one sync, without doing any.
 *
 * @param tickets rows from `tickets.py status`, each with its `container` folder added
 * @param issues Map of issue number -> `gh issue` JSON (number, state, stateReason, labels, assignees)
 * @param options.mergedPrFor (issueNumber) => PR number or null; called only for new closes
 * @param options.accepted issue numbers the user accepted as done without a merged PR
 * @param options.only when set, the only issue numbers to sync; every ticket still counts for epics
 */
function planSync(tickets, issues, { statusLabels, mergedPrFor, accepted = new Set(), only }) {
  const mirror = new Map(); // container -> mirror items
  const labelRemovals = []; // { number, labels }
  const synced = [];
  const needsDecision = [];
  const missing = [];
  const finalState = new Map(); // ticket -> state after this sync

  for (const t of tickets) {
    finalState.set(t, t.state);
    const id = String(t.tracker_id ?? '').trim();
    if (!/^\d+$/.test(id) || (only && !only.has(Number(id)))) continue;
    const issue = issues.get(Number(id));
    if (!issue) {
      missing.push({ ref: t.ref, title: t.title, tracker_id: id });
      continue;
    }

    let next = trackerStatusFor(issue, statusLabels);
    let pr = null;
    if (next === 'done' && t.tracker_status !== 'done') {
      pr = accepted.has(Number(id)) ? 'manual-close' : mergedPrFor(Number(id));
      if (!pr) {
        needsDecision.push({ ref: t.ref, title: t.title, tracker_id: id });
        next = t.tracker_status || null; // leave it until the user decides
      }
    }

    const item = { tracker_id: id };
    if (next && next !== t.tracker_status) item.tracker_status = next;
    const assignee = issue.assignees?.[0]?.login ?? '';
    if (assignee !== (t.assignee ?? '')) item.assignee = assignee;
    if (Object.keys(item).length > 1) {
      if (!mirror.has(t.container)) mirror.set(t.container, []);
      mirror.get(t.container).push(item);
    }
    if (item.tracker_status) {
      synced.push({
        ref: t.ref,
        title: t.title,
        tracker_id: id,
        from: t.tracker_status || '',
        to: item.tracker_status,
        ...(pr ? { pr: String(pr) } : {}),
      });
      finalState.set(t, item.tracker_status);
    }

    if (issue.state === 'CLOSED' && next && ['done', 'dropped'].includes(next)) {
      const stale = statusLabelsOn(issue, statusLabels);
      if (stale.length > 0) labelRemovals.push({ number: Number(id), labels: stale });
    }
  }

  // Closed issues that are not tickets: agents label those too, and nothing else clears the label.
  const owned = new Set(tickets.map((t) => Number(t.tracker_id)).filter((n) => n > 0));
  for (const issue of issues.values()) {
    if (issue.state !== 'CLOSED' || owned.has(issue.number)) continue;
    const stale = statusLabelsOn(issue, statusLabels);
    if (stale.length > 0) labelRemovals.push({ number: issue.number, labels: stale });
  }

  // Epics that this sync finished: every ticket done or dropped, at least one just done.
  // `epic` is the ticket's folder: the backlog and an initiative's own tickets are not an epic.
  const byEpic = new Map();
  for (const t of tickets) {
    if (!/^epic-/.test(t.epic ?? '')) continue;
    const key = `${t.container}\u0000${t.epic}`;
    if (!byEpic.has(key)) byEpic.set(key, []);
    byEpic.get(key).push(t);
  }
  const justDone = new Set(synced.filter((s) => s.to === 'done').map((s) => s.tracker_id));
  const epicsComplete = [];
  for (const [key, members] of byEpic) {
    const finished = members.every((t) => ['done', 'dropped'].includes(finalState.get(t)));
    const touched = members.some((t) => justDone.has(String(t.tracker_id ?? '')));
    if (finished && touched) {
      const [container, epic] = key.split('\u0000');
      epicsComplete.push({ container: basename(container), epic });
    }
  }

  const doneTickets = tickets
    .filter((t) => finalState.get(t) === 'done')
    .map((t) => ({
      container: basename(t.container),
      ref: t.ref,
      title: t.title,
      branches: branchPatterns(t),
    }));
  return { mirror, labelRemovals, synced, needsDecision, missing, epicsComplete, doneTickets };
}

// --- Adopting bmad-github 2.x issues ------------------------------------

/** A 2.x issue-map key (`1-2`, `2-6a`) as the ticket ref `bmad migrate method` gives it. */
function v2KeyToRef(key) {
  const match = String(key).match(/^(\d+)-(\d+[a-z]?)$/i);
  return match ? `${match[1]}.${match[2]}` : null;
}

const V2_STATUS_TO_STATE = {
  'status:backlog': 'backlog',
  'status:ready': 'backlog',
  'status:in-progress': 'in-progress',
  'status:review': 'review',
  'status:done': null,
};

/**
 * Mirror items linking each 2.x issue to its ticket. A ref no ticket has is `unmatched` and is never
 * sent: `tickets.py mirror` would fall back to a ticket whose title holds the ref ("Upgrade to TLS
 * 1.2"). Keys that are not valid refs are `invalid`.
 *
 * @param knownRefs the refs `tickets.py status` lists for the initiative the stories migrated into
 */
function planAdoption(issueMap, knownRefs) {
  const items = [];
  const unmatched = [];
  const invalid = [];
  for (const [key, entry] of Object.entries(issueMap)) {
    const ref = v2KeyToRef(key);
    const number = entry?.number;
    if (!ref || !Number.isInteger(number) || number <= 0) {
      invalid.push(key);
      continue;
    }
    if (!knownRefs.has(ref)) {
      unmatched.push({ ref, tracker_id: String(number) });
      continue;
    }
    items.push({ ref, tracker_id: String(number), ...(entry.url ? { remote: entry.url } : {}) });
  }
  return { items, unmatched, invalid };
}

/** The label edit that moves one 2.x issue onto Sofia's labels, or null when there is nothing to do. */
function planV2Labels(issue, { statusLabels = DEFAULT_STATUS_LABELS, storyTypeLabel } = {}) {
  const names = (issue.labels ?? []).map((l) => l.name);
  const lower = new Set(names.map((n) => n.toLowerCase()));
  const remove = names.filter((n) => n.toLowerCase() in V2_STATUS_TO_STATE);
  const add = [];
  const type = storyTypeLabel ?? DEFAULT_STORY_TYPE_LABEL;
  if (!lower.has(type.toLowerCase())) add.push(type);
  const hasSofiaStatus = Object.values(statusLabels).some((n) => lower.has(n.toLowerCase()));
  if (issue.state !== 'CLOSED' && (remove.length > 0 || !hasSofiaStatus)) {
    const state = remove.map((n) => V2_STATUS_TO_STATE[n.toLowerCase()]).find(Boolean) ?? 'backlog';
    const target = statusLabels[state];
    if (!lower.has(target.toLowerCase())) add.push(target);
  }
  return add.length || remove.length ? { number: issue.number, add, remove } : null;
}

// --- Processes ------------------------------------------------------------

const DRY_RUN = process.argv.includes('--dry-run');

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function log(message) {
  process.stderr.write(`${message}\n`);
}

function intArg(flag) {
  const raw = argValue(flag);
  if (raw === undefined) return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0)
    throw new Error(`${flag} takes an issue number, not "${raw}"`);
  return n;
}

function run(cmd, args, { input, ignoreError = false } = {}) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf-8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      // The default (1 MiB) is less than `gh issue list` prints for a few thousand issues.
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (err) {
    if (err.code === 'ENOENT') {
      const hint = cmd === 'uv' ? 'https://docs.astral.sh/uv/' : 'https://cli.github.com/';
      throw new Error(`\`${cmd}\` is not installed. Install it from ${hint}`);
    }
    if (ignoreError) return null;
    throw new Error(`${cmd} ${args.join(' ')} failed:\n${err.stderr || err.message}`);
  }
}

function parseJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${what} returned invalid JSON: ${err.message}`);
  }
}

/**
 * Prints the `[tickets]` table the way BMad reads it. A project can sit in a workspace: a parent
 * folder with its own `_bmad/` that several repositories share. BMad then reads the workspace's
 * `ticketing-store-config.toml` first and the project's over it, key by key. BMad's own
 * `find_bmad_roots` names the folders, so this never guesses where a workspace is.
 */
const STORE_CONFIG_PY = `
import json, sys, tomllib
from pathlib import Path

sys.dont_write_bytecode = True
root = Path(sys.argv[1])
sys.path.insert(0, str(root / "_bmad" / "scripts"))
from config_utils import find_bmad_roots


def merge(base, over):
    out = dict(base)
    for key, value in over.items():
        both = isinstance(value, dict) and isinstance(out.get(key), dict)
        out[key] = merge(out[key], value) if both else value
    return out


tickets = {}
for folder in find_bmad_roots(root) or (root,):
    path = folder / "_bmad" / "custom" / "ticketing-store-config.toml"
    if path.is_file():
        table = tomllib.loads(path.read_text(encoding="utf-8-sig")).get("tickets", {})
        if isinstance(table, dict):
            tickets = merge(tickets, table)
print(json.dumps({"tickets": tickets}, default=str))
`;

function createBmad(root) {
  const resolver = join(root, '_bmad/scripts/resolve_config.py');
  const tickets = join(root, '_bmad/method/scripts/tickets.py');
  for (const [path, what] of [
    [resolver, 'BMad config resolver'],
    [tickets, 'BMad Method tickets.py'],
  ]) {
    if (!existsSync(path)) {
      throw new Error(
        `${what} not found at ${path}.\n` +
          '  bmad-github 3 needs BMad v7 with the Method module. Run `npx bmad-method`, then `bmad setup`.',
      );
    }
  }
  const call = (args, input) => {
    const out = run('uv', ['run', tickets, '--project-root', root, ...args], { input });
    return parseJson(out, `tickets.py ${args[0]}`);
  };
  return {
    outputFolder() {
      const out = run('uv', [
        'run',
        resolver,
        '--project-root',
        root,
        '--key',
        'core.output_folder',
      ]);
      const value =
        parseJson(out, 'resolve_config.py')['core.output_folder'] || '{project-root}/_bmad-output';
      const path = String(value).replaceAll('{project-root}', root);
      return isAbsolute(path) ? path : join(root, path);
    },
    /** The store config, parsed by Python's `tomllib` (uv provisions Python, as for BMad). */
    storeConfig() {
      const python = ['run', '--no-project', '--python', '>=3.11', 'python'];
      const out = run('uv', [...python, '-c', STORE_CONFIG_PY, root]);
      return storeConfigFrom(parseJson(out, 'ticketing-store-config.toml'));
    },
    /** `tickets.py status`: one folder's tickets, or the active initiative's with no folder. */
    status(container) {
      return call(['status', ...(container ? [container] : [])]);
    },
    /**
     * `tickets.py mirror` on one folder. Returns the leaf files it wrote; `rows` are that folder's
     * `status` tickets, which say where each ticket's file is.
     */
    mirror(container, rows, items) {
      const result = call(['mirror', container], JSON.stringify(items));
      const epicOf = new Map(rows.map((t) => [t.ref, t.epic]));
      const files = [];
      for (const m of result.mirrored ?? []) {
        const path = ticketFilePath(container, epicOf.get(m.ref), m.file);
        if (existsSync(path)) files.push(path);
        else
          log(
            `Warning: ticket ${m.ref} was mirrored, but ${path} does not exist; commit it by hand.`,
          );
      }
      return files;
    },
  };
}

function createGitHub(repo) {
  const repoArgs = repo ? ['-R', repo] : [];
  const gh = (args, opts) => run('gh', args, opts);
  const fields = 'number,state,stateReason,labels,assignees';
  let listed = null;
  let target = null;
  return {
    /** The repository's issues by number (the newest 5000), fetched once. */
    issues() {
      listed ??= new Map(
        parseJson(
          gh(['issue', 'list', ...repoArgs, '--state', 'all', '--limit', '5000', '--json', fields]),
          'gh issue list',
        ).map((i) => [i.number, i]),
      );
      return listed;
    },
    /** One issue, from the list when it was fetched; null when the issue does not exist. */
    issue(number) {
      if (listed?.has(number)) return listed.get(number);
      const out = gh(['issue', 'view', String(number), ...repoArgs, '--json', fields], {
        ignoreError: true,
      });
      return out ? parseJson(out, 'gh issue view') : null;
    },
    mergedPrFor(number) {
      target ??=
        parseRepo(repo) ??
        (({ owner, name }) => ({ host: '', owner: owner.login, name }))(
          parseJson(gh(['repo', 'view', '--json', 'owner,name']), 'gh repo view'),
        );
      // The issue timeline, not search: the search index lags freshly merged PRs.
      // `-f` for the names: `-F` would send an all-digit name ("2048") as a number.
      const out = gh([
        'api',
        'graphql',
        ...(target.host ? ['--hostname', target.host] : []),
        '-f',
        `owner=${target.owner}`,
        '-f',
        `repo=${target.name}`,
        '-F',
        `num=${number}`,
        '-f',
        'query=query($owner: String!, $repo: String!, $num: Int!) { repository(owner: $owner, name: $repo) { issue(number: $num) { timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { closer { __typename ... on PullRequest { number state } } } } } } } }',
        '--jq',
        '.data.repository.issue.timelineItems.nodes[0].closer | select(.__typename == "PullRequest" and .state == "MERGED") | .number // empty',
      ]).trim();
      return out || null;
    },
    ensureLabels(names) {
      const existing = new Set(
        parseJson(
          gh(['label', 'list', ...repoArgs, '--limit', '1000', '--json', 'name']),
          'gh label list',
        ).map((l) => l.name.toLowerCase()),
      );
      for (const name of names) {
        // Never --force: it recolours a label the repo already has.
        if (!existing.has(name.toLowerCase()))
          gh(['label', 'create', name, ...repoArgs], { ignoreError: true });
      }
    },
    editLabels(number, { add = [], remove = [] }) {
      const args = ['issue', 'edit', String(number), ...repoArgs];
      for (const l of add) args.push('--add-label', l);
      for (const l of remove) args.push('--remove-label', l);
      gh(args);
    },
  };
}

/**
 * Link the 2.x issues to the active initiative's tickets (`bmad migrate method` puts every migrated
 * v6 story there) and move their labels. A dry run plans the same links and label moves from the
 * tree and writes nothing.
 *
 * @returns the active initiative's folder, the mirror items, the label edits, and the files written
 */
function adopt(bmad, github, config, mapPath, containers, report) {
  const issueMap = parseJson(readFileSync(mapPath, 'utf-8'), mapPath);
  const active = bmad.status();
  if (!Array.isArray(active.tickets)) {
    throw new Error(
      `The active initiative (${active.folder}) holds initiatives, not tickets.\n` +
        '  Set core.active_initiative to the initiative the 2.x stories were migrated into.',
    );
  }
  const folders = containers.filter((c) => basename(c) === active.folder);
  if (folders.length !== 1) {
    throw new Error(
      `Cannot tell which folder the active initiative "${active.folder}" is: ` +
        `${folders.length} ticket folders have that name.`,
    );
  }
  const [folder] = folders;

  const refs = new Set(active.tickets.map((t) => t.ref));
  const { items, unmatched, invalid } = planAdoption(issueMap, refs);
  report.adopted = {
    map: mapPath,
    initiative: active.folder,
    linked: items.map(({ ref, tracker_id }) => ({ ref, tracker_id })),
    unmatched,
    invalid,
    labels_moved: 0,
  };
  const adoption = { folder, items, edits: [], files: [] };
  if (items.length === 0) return adoption;

  if (DRY_RUN) log(`[dry-run] tickets.py mirror (${items.length} 2.x issues by ref)`);
  else adoption.files = bmad.mirror(folder, active.tickets, items);

  github.issues();
  for (const item of items) {
    const issue = github.issue(Number(item.tracker_id));
    const edit = issue && planV2Labels(issue, config);
    if (edit) adoption.edits.push(edit);
  }
  const { edits } = adoption;
  report.adopted.labels_moved = edits.length;
  if (DRY_RUN) {
    for (const e of edits)
      log(`[dry-run] #${e.number}: +${e.add.join(',')} -${e.remove.join(',')}`);
  } else if (edits.length > 0) {
    github.ensureLabels([...new Set(edits.flatMap((e) => e.add))]);
    for (const e of edits) github.editLabels(e.number, e);
  }
  return adoption;
}

/** An issue as it reads after a label edit, without fetching it again. */
function withLabelEdit(issue, { add = [], remove = [] }) {
  const removed = new Set(remove.map((n) => n.toLowerCase()));
  const kept = (issue.labels ?? []).filter((l) => !removed.has(l.name.toLowerCase()));
  return { ...issue, labels: [...kept, ...add.map((name) => ({ name }))] };
}

function main() {
  const root = process.cwd();
  const single = intArg('--issue');
  const mapPath = argValue('--adopt-v2');
  if (single && mapPath) throw new Error('--issue cannot be combined with --adopt-v2');

  const bmad = createBmad(root);
  const config = bmad.storeConfig();
  const report = { dry_run: DRY_RUN, store: config.store };
  const skip = (reason) => {
    process.stdout.write(
      `${JSON.stringify({ ...report, issue: single, skipped: reason }, null, 2)}\n`,
    );
  };
  if (config.store !== 'github') {
    const reason = `BMad's ticketing store is "${config.store}", not "github".`;
    if (single) return skip(`${reason} Nothing to sync.`);
    throw new Error(
      `${reason}\n  bmad-github 3 builds on Sofia's GitHub store: run Story Init (SI) to set it up.`,
    );
  }
  const eventRepo = argValue('--event-repo');
  if (single && eventRepo && config.repo && !sameRepo(config.repo, eventRepo)) {
    return skip(
      `The ticket store's issues are in ${config.repo}, so issue #${single} of ${eventRepo} is not a ticket's.`,
    );
  }

  const github = createGitHub(config.repo);
  const accepted = new Set(
    (argValue('--accept-closed') ?? '')
      .split(',')
      .map((n) => Number(n.trim()))
      .filter((n) => n > 0),
  );

  const outputFolder = bmad.outputFolder();
  const containers = listContainers(outputFolder);
  const adoption = mapPath
    ? adopt(bmad, github, config, resolve(mapPath), containers, report)
    : null;
  const files = new Set(adoption?.files);

  const rows = new Map(containers.map((c) => [c, bmad.status(c).tickets ?? []]));
  const tickets = [...rows].flatMap(([container, list]) => list.map((t) => ({ ...t, container })));
  // In a dry-run adoption the tree has no tracker_id yet: show what the real run would read.
  if (DRY_RUN && adoption) {
    const byRef = new Map(adoption.items.map((i) => [i.ref, i.tracker_id]));
    for (const t of tickets) {
      if (t.container === adoption.folder && byRef.has(t.ref)) t.tracker_id = byRef.get(t.ref);
    }
  }

  // A full sync lists every issue: that also shows the closed ones that are not tickets.
  const issues = single ? new Map() : github.issues();
  const wanted = single ? [single] : tickets.map((t) => Number(t.tracker_id)).filter((n) => n > 0);
  for (const n of wanted) {
    const issue = issues.get(n) ?? github.issue(n);
    if (issue) issues.set(n, issue);
  }
  // The issues were read before the adoption's label moves: read them as they are (or would be) now.
  for (const edit of adoption?.edits ?? []) {
    if (issues.has(edit.number))
      issues.set(edit.number, withLabelEdit(issues.get(edit.number), edit));
  }

  const plan = planSync(tickets, issues, {
    statusLabels: config.statusLabels,
    mergedPrFor: (n) => github.mergedPrFor(n),
    accepted,
    only: single ? new Set([single]) : undefined,
  });

  for (const [container, items] of plan.mirror) {
    if (DRY_RUN)
      log(`[dry-run] tickets.py mirror ${basename(container)}: ${JSON.stringify(items)}`);
    else for (const file of bmad.mirror(container, rows.get(container), items)) files.add(file);
  }
  for (const { number, labels } of plan.labelRemovals) {
    if (DRY_RUN) log(`[dry-run] #${number}: -${labels.join(',')}`);
    else github.editLabels(number, { remove: labels });
  }

  Object.assign(report, {
    ...(single ? { issue: single } : {}),
    output_folder: outputFolder,
    containers: containers.map((c) => basename(c)),
    synced: plan.synced,
    needs_decision: plan.needsDecision,
    missing_issues: plan.missing,
    labels_cleaned: plan.labelRemovals.map((r) => r.number),
    epics_complete: plan.epicsComplete,
    done_tickets: plan.doneTickets,
    // Relative to the project root, so `git add` takes them as they are.
    changed_files: [...files].map((f) =>
      relative(root, f).startsWith('..') ? f : relative(root, f),
    ),
  });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

// Only run when executed directly (not when imported by tests)
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
}

export {
  branchPatterns,
  DEFAULT_STATUS_LABELS,
  listContainers,
  parseRepo,
  planAdoption,
  planSync,
  planV2Labels,
  sameRepo,
  statusLabelsOn,
  storeConfigFrom,
  ticketFilePath,
  trackerStatusFor,
  v2KeyToRef,
  withLabelEdit,
};
