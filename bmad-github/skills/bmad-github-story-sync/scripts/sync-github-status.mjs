#!/usr/bin/env node

/**
 * Mirror GitHub issue state into BMad's ticket tree (BMad v7, GitHub ticketing store).
 *
 * Usage:
 *   node sync-github-status.mjs [--dry-run] [--accept-closed <n,n>] [--adopt-v2 <github-issue-map.json>]
 *
 * Run from the project root (the main checkout's folder holding `_bmad/`). Prints one JSON report on
 * stdout; progress goes to stderr.
 *
 * For every ticket that carries a `tracker_id`, reads its issue and writes `tracker_status` and
 * `assignee` back into the tree with `tickets.py mirror`, the same way Sofia's Tracker sync does:
 *   - open issue: its status label (`review` > `in-progress` > `backlog`)
 *   - closed as completed: `done`, only when a merged PR closed it (or `--accept-closed` names it)
 *   - closed as not planned or duplicate: `dropped`
 * Closed issues lose their status labels (Sofia's convention for done and dropped).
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
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// --- Store config -------------------------------------------------------

const DEFAULT_STATUS_LABELS = {
  backlog: 'backlog',
  'in-progress': 'in-progress',
  review: 'review',
};
const DEFAULT_STORY_TYPE_LABEL = 'story';

/** Strip a TOML basic or literal string's quotes; return null for anything else. */
function tomlString(raw) {
  const value = raw.trim();
  const match = value.match(/^"((?:[^"\\]|\\.)*)"|^'([^']*)'/);
  if (!match) return null;
  return match[1] !== undefined ? match[1].replace(/\\(["\\])/g, '$1') : match[2];
}

/**
 * Read the keys this script needs from `_bmad/custom/ticketing-store-config.toml`: `[tickets]`
 * `store` and `repo`, `[tickets.status]` and `[tickets.types]` `story`. Only flat `key = "string"`
 * lines are read: that is all these keys ever hold. A missing file means BMad's repo store.
 */
function parseStoreConfig(content) {
  const config = {
    store: 'repo',
    repo: '',
    statusLabels: { ...DEFAULT_STATUS_LABELS },
    storyTypeLabel: DEFAULT_STORY_TYPE_LABEL,
  };
  if (!content) return config;
  let section = '';
  let multiline = false;
  for (const line of content.replaceAll('\r\n', '\n').split('\n')) {
    // Skip multi-line strings (`access`, `fields`, verbs): their lines are prose, not keys.
    if (multiline) {
      if (/("""|''')/.test(line)) multiline = false;
      continue;
    }
    const header = line.match(/^\s*\[([^\]]+)\]\s*(?:#.*)?$/);
    if (header) {
      section = header[1].trim();
      continue;
    }
    const kv = line.match(/^\s*("?[A-Za-z0-9_-]+"?)\s*=\s*(.*)$/);
    if (!kv) continue;
    if (/^("""|''')/.test(kv[2].trim()) && !/^("""|''').*\1/.test(kv[2].trim())) {
      multiline = true;
      continue;
    }
    const key = kv[1].replaceAll('"', '');
    const value = tomlString(kv[2]);
    if (value === null) continue;
    if (section === 'tickets' && key === 'store') config.store = value || 'repo';
    if (section === 'tickets' && key === 'repo') config.repo = value;
    if (section === 'tickets.status' && key in DEFAULT_STATUS_LABELS && value) {
      config.statusLabels[key] = value;
    }
    if (section === 'tickets.types' && key === 'story' && value) config.storyTypeLabel = value;
  }
  return config;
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
 */
function planSync(tickets, issues, { statusLabels, mergedPrFor, accepted = new Set() }) {
  const mirror = new Map(); // container -> mirror items
  const labelRemovals = []; // { number, labels }
  const synced = [];
  const needsDecision = [];
  const missing = [];
  const finalState = new Map(); // ticket -> state after this sync

  for (const t of tickets) {
    finalState.set(t, t.state);
    const id = String(t.tracker_id ?? '').trim();
    if (!/^\d+$/.test(id)) continue;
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

  // Epics that this sync finished: every ticket done or dropped, at least one just done.
  const byEpic = new Map();
  for (const t of tickets) {
    if (!t.epic) continue;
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

  const doneRefs = tickets.filter((t) => finalState.get(t) === 'done').map((t) => t.ref);
  return { mirror, labelRemovals, synced, needsDecision, missing, epicsComplete, doneRefs };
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

/** Mirror items linking each 2.x issue to its ticket, plus the keys that are not valid refs. */
function planAdoption(issueMap) {
  const items = [];
  const invalid = [];
  for (const [key, entry] of Object.entries(issueMap)) {
    const ref = v2KeyToRef(key);
    const number = entry?.number;
    if (!ref || !Number.isInteger(number) || number <= 0) {
      invalid.push(key);
      continue;
    }
    items.push({ ref, tracker_id: String(number), ...(entry.url ? { remote: entry.url } : {}) });
  }
  return { items, invalid };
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

function run(cmd, args, { input, ignoreError = false } = {}) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf-8', input, stdio: ['pipe', 'pipe', 'pipe'] });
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
    tickets(args, input) {
      const out = run('uv', ['run', tickets, '--project-root', root, ...args], { input });
      return parseJson(out, `tickets.py ${args[0]}`);
    },
  };
}

function createGitHub(repo) {
  const repoArgs = repo ? ['-R', repo] : [];
  const gh = (args, opts) => run('gh', args, opts);
  const fields = 'number,state,stateReason,labels,assignees';
  return {
    issues() {
      const list = parseJson(
        gh(['issue', 'list', ...repoArgs, '--state', 'all', '--limit', '5000', '--json', fields]),
        'gh issue list',
      );
      return new Map(list.map((i) => [i.number, i]));
    },
    issue(number) {
      const out = gh(['issue', 'view', String(number), ...repoArgs, '--json', fields], {
        ignoreError: true,
      });
      return out ? parseJson(out, 'gh issue view') : null;
    },
    mergedPrFor(number) {
      // The issue timeline, not search: the search index lags freshly merged PRs.
      const [owner, name] = repo ? repo.split('/') : ['{owner}', '{repo}'];
      const out = gh([
        'api',
        'graphql',
        '-F',
        `owner=${owner}`,
        '-F',
        `repo=${name}`,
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

function adopt(bmad, github, config, mapPath, report) {
  const issueMap = parseJson(readFileSync(mapPath, 'utf-8'), mapPath);
  const { items, invalid } = planAdoption(issueMap);
  report.adopted = { map: mapPath, linked: [], unmatched: [], invalid, labels_moved: 0 };
  if (items.length === 0) return [];

  // The active initiative: `bmad migrate method` puts every migrated v6 story there.
  if (DRY_RUN) {
    log(`[dry-run] tickets.py mirror (${items.length} 2.x issues by ref)`);
    report.adopted.linked = items.map((i) => ({ ref: i.ref, tracker_id: i.tracker_id }));
  } else {
    const result = bmad.tickets(['mirror'], JSON.stringify(items));
    report.adopted.linked = result.mirrored.map((m) => ({ ref: m.ref, file: m.file }));
    report.adopted.unmatched = result.unmatched;
  }

  const unmatched = new Set(report.adopted.unmatched.map((u) => String(u.ref)));
  const edits = [];
  for (const item of items) {
    if (unmatched.has(item.ref)) continue;
    const issue = github.issue(item.tracker_id);
    const edit = issue && planV2Labels(issue, config);
    if (edit) edits.push(edit);
  }
  report.adopted.labels_moved = edits.length;
  if (edits.length === 0) return [];
  if (DRY_RUN) {
    for (const e of edits)
      log(`[dry-run] #${e.number}: +${e.add.join(',')} -${e.remove.join(',')}`);
  } else {
    github.ensureLabels([...new Set(edits.flatMap((e) => e.add))]);
    for (const e of edits) github.editLabels(e.number, e);
  }
  return edits;
}

/** An issue as it reads after a label edit: lets a dry run show what the real run would sync. */
function withLabelEdit(issue, { add = [], remove = [] }) {
  const removed = new Set(remove.map((n) => n.toLowerCase()));
  const kept = (issue.labels ?? []).filter((l) => !removed.has(l.name.toLowerCase()));
  return { ...issue, labels: [...kept, ...add.map((name) => ({ name }))] };
}

function main() {
  const root = process.cwd();
  const storePath = join(root, '_bmad/custom/ticketing-store-config.toml');
  const config = parseStoreConfig(existsSync(storePath) ? readFileSync(storePath, 'utf-8') : '');
  if (config.store !== 'github') {
    throw new Error(
      `BMad's ticketing store is "${config.store}", not "github".\n` +
        "  bmad-github 3 builds on Sofia's GitHub store: run Story Init (SI) to set it up.",
    );
  }

  const bmad = createBmad(root);
  const github = createGitHub(config.repo);
  const accepted = new Set(
    (argValue('--accept-closed') ?? '')
      .split(',')
      .map((n) => Number(n.trim()))
      .filter((n) => n > 0),
  );
  const report = { dry_run: DRY_RUN, store: config.store };

  const mapPath = argValue('--adopt-v2');
  const labelEdits = mapPath ? adopt(bmad, github, config, resolve(mapPath), report) : [];

  const outputFolder = bmad.outputFolder();
  const containers = listContainers(outputFolder);
  const tickets = [];
  for (const container of containers) {
    const status = bmad.tickets(['status', container]);
    for (const t of status.tickets ?? []) tickets.push({ ...t, container });
  }
  // In a dry-run adoption the tree has no tracker_id yet: show what the real run would read.
  if (DRY_RUN && report.adopted) {
    const byRef = new Map(report.adopted.linked.map((l) => [l.ref, l.tracker_id]));
    for (const t of tickets) if (!t.tracker_id && byRef.has(t.ref)) t.tracker_id = byRef.get(t.ref);
  }

  const issues = github.issues();
  for (const t of tickets) {
    const n = Number(t.tracker_id);
    if (n > 0 && !issues.has(n)) {
      const issue = github.issue(n);
      if (issue) issues.set(n, issue);
    }
  }
  if (DRY_RUN) {
    for (const edit of labelEdits) {
      if (issues.has(edit.number))
        issues.set(edit.number, withLabelEdit(issues.get(edit.number), edit));
    }
  }

  const plan = planSync(tickets, issues, {
    statusLabels: config.statusLabels,
    mergedPrFor: (n) => github.mergedPrFor(n),
    accepted,
  });

  for (const [container, items] of plan.mirror) {
    if (DRY_RUN)
      log(`[dry-run] tickets.py mirror ${basename(container)}: ${JSON.stringify(items)}`);
    else bmad.tickets(['mirror', container], JSON.stringify(items));
  }
  for (const { number, labels } of plan.labelRemovals) {
    if (DRY_RUN) log(`[dry-run] #${number}: -${labels.join(',')}`);
    else github.editLabels(number, { remove: labels });
  }

  Object.assign(report, {
    output_folder: outputFolder,
    containers: containers.map((c) => basename(c)),
    synced: plan.synced,
    needs_decision: plan.needsDecision,
    missing_issues: plan.missing,
    labels_cleaned: plan.labelRemovals.map((r) => r.number),
    epics_complete: plan.epicsComplete,
    done_refs: plan.doneRefs,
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
  DEFAULT_STATUS_LABELS,
  listContainers,
  parseStoreConfig,
  planAdoption,
  planSync,
  planV2Labels,
  statusLabelsOn,
  trackerStatusFor,
  v2KeyToRef,
  withLabelEdit,
};
