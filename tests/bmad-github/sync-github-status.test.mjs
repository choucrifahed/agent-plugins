import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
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
} from '../../bmad-github/skills/bmad-github-story-sync/scripts/sync-github-status.mjs';

const labels = (...names) => names.map((name) => ({ name }));
const openIssue = (number, ...names) => ({ number, state: 'OPEN', labels: labels(...names) });
const closedIssue = (number, stateReason = 'COMPLETED', ...names) => ({
  number,
  state: 'CLOSED',
  stateReason,
  labels: labels(...names),
});

// ---------------------------------------------------------------------------
// parseStoreConfig
// ---------------------------------------------------------------------------

describe('parseStoreConfig', () => {
  it('defaults to the repo store and Sofia status labels when there is no file', () => {
    expect(parseStoreConfig('')).toEqual({
      store: 'repo',
      repo: '',
      statusLabels: DEFAULT_STATUS_LABELS,
      storyTypeLabel: 'story',
    });
  });

  it('reads store and repo from [tickets]', () => {
    const config = parseStoreConfig('[tickets]\nstore = "github"\nrepo = "acme/shop"\n');
    expect(config.store).toBe('github');
    expect(config.repo).toBe('acme/shop');
  });

  it('reads literal strings and ignores trailing comments', () => {
    const config = parseStoreConfig("[tickets]\nstore = 'github' # the tracker\n");
    expect(config.store).toBe('github');
  });

  it('overrides status labels from [tickets.status], keeping the rest', () => {
    const config = parseStoreConfig(
      '[tickets]\nstore = "github"\n\n[tickets.status]\nreview = "status: review"\n',
    );
    expect(config.statusLabels).toEqual({ ...DEFAULT_STATUS_LABELS, review: 'status: review' });
  });

  it('reads a quoted key such as "in-progress"', () => {
    const config = parseStoreConfig('[tickets.status]\n"in-progress" = "doing"\n');
    expect(config.statusLabels['in-progress']).toBe('doing');
  });

  it('ignores done and dropped, which are closed states rather than labels', () => {
    const config = parseStoreConfig('[tickets.status]\ndone = "closed"\ndropped = "closed: x"\n');
    expect(config.statusLabels).toEqual(DEFAULT_STATUS_LABELS);
  });

  it('reads the story type label from [tickets.types]', () => {
    expect(parseStoreConfig('[tickets.types]\nstory = "type: story"\n').storyTypeLabel).toBe(
      'type: story',
    );
  });

  it('skips multi-line strings so their prose is never read as keys', () => {
    const config = parseStoreConfig(
      ['[tickets]', 'access = """', 'store = "jira"', '"""', 'store = "github"'].join('\n'),
    );
    expect(config.store).toBe('github');
  });

  it('does not read keys from other tables', () => {
    expect(parseStoreConfig('[verbs]\nstore = "github"\n').store).toBe('repo');
  });
});

// ---------------------------------------------------------------------------
// trackerStatusFor / statusLabelsOn
// ---------------------------------------------------------------------------

describe('trackerStatusFor', () => {
  it('maps an open issue with no status label to backlog', () => {
    expect(trackerStatusFor(openIssue(1, 'story'))).toBe('backlog');
  });

  it('maps status labels on open issues', () => {
    expect(trackerStatusFor(openIssue(1, 'in-progress'))).toBe('in-progress');
    expect(trackerStatusFor(openIssue(1, 'review'))).toBe('review');
  });

  it('prefers the most advanced status when several labels remain', () => {
    expect(trackerStatusFor(openIssue(1, 'backlog', 'review', 'in-progress'))).toBe('review');
  });

  it('matches labels case-insensitively', () => {
    expect(trackerStatusFor(openIssue(1, 'In-Progress'))).toBe('in-progress');
  });

  it('honours custom status label names', () => {
    const custom = { ...DEFAULT_STATUS_LABELS, review: 'needs review' };
    expect(trackerStatusFor(openIssue(1, 'needs review'), custom)).toBe('review');
    expect(trackerStatusFor(openIssue(1, 'review'), custom)).toBe('backlog');
  });

  it('maps closed issues: completed is done, not planned and duplicate are dropped', () => {
    expect(trackerStatusFor(closedIssue(1, 'COMPLETED'))).toBe('done');
    expect(trackerStatusFor(closedIssue(1, null))).toBe('done');
    expect(trackerStatusFor(closedIssue(1, 'NOT_PLANNED'))).toBe('dropped');
    expect(trackerStatusFor(closedIssue(1, 'DUPLICATE'))).toBe('dropped');
  });
});

describe('statusLabelsOn', () => {
  it('returns only status labels, spelled as on the issue', () => {
    expect(statusLabelsOn(openIssue(1, 'story', 'Review', 'P1'))).toEqual(['Review']);
  });
});

// ---------------------------------------------------------------------------
// listContainers
// ---------------------------------------------------------------------------

describe('listContainers', () => {
  let out;
  const container = (...parts) => {
    const dir = join(out, ...parts);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${parts.at(-1)}.md`), '---\ntype: x\n---\n');
    return dir;
  };

  beforeEach(() => {
    out = mkdtempSync(join(tmpdir(), 'bmad-out-'));
  });
  afterEach(() => {
    rmSync(out, { recursive: true, force: true });
  });

  it('returns nothing for a missing output folder', () => {
    expect(listContainers(join(out, 'nope'))).toEqual([]);
  });

  it('lists top-level initiatives and standalone epics, then backlog', () => {
    const shop = container('initiative-shop');
    const fix = container('epic-quick-fix');
    mkdirSync(join(out, 'backlog'));
    expect(listContainers(out)).toEqual([fix, shop, join(out, 'backlog')]);
  });

  it('skips folders without their own <name>.md and non-container folders', () => {
    mkdirSync(join(out, 'initiative-half'));
    mkdirSync(join(out, 'archive-v6'));
    container('initiative-real');
    expect(listContainers(out)).toEqual([join(out, 'initiative-real')]);
  });

  it('descends into the initiatives of a program and skips the program itself', () => {
    container('program-retail');
    const a = container('program-retail', 'tickets', 'initiative-a');
    const b = container('program-retail', 'tickets', 'initiative-b');
    expect(listContainers(out)).toEqual([a, b]);
  });

  it('skips a program with no initiatives yet', () => {
    container('program-empty');
    expect(listContainers(out)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// planSync
// ---------------------------------------------------------------------------

describe('planSync', () => {
  const ticket = (over) => ({
    container: '/out/initiative-shop',
    epic: 'epic-cart',
    ref: '1.1',
    title: 'Add to cart',
    tracker_id: '11',
    tracker_status: 'backlog',
    state: 'backlog',
    assignee: '',
    ...over,
  });
  const issuesOf = (...list) => new Map(list.map((i) => [i.number, i]));
  const options = (over = {}) => ({
    statusLabels: DEFAULT_STATUS_LABELS,
    mergedPrFor: vi.fn(() => '42'),
    ...over,
  });

  it('does nothing when the tree already matches GitHub', () => {
    const plan = planSync([ticket()], issuesOf(openIssue(11, 'backlog')), options());
    expect(plan.mirror.size).toBe(0);
    expect(plan.synced).toEqual([]);
  });

  it('mirrors a status label change', () => {
    const plan = planSync([ticket()], issuesOf(openIssue(11, 'in-progress')), options());
    expect(plan.mirror.get('/out/initiative-shop')).toEqual([
      { tracker_id: '11', tracker_status: 'in-progress' },
    ]);
    expect(plan.synced).toEqual([
      { ref: '1.1', title: 'Add to cart', tracker_id: '11', from: 'backlog', to: 'in-progress' },
    ]);
  });

  it('mirrors the first assignee, and clears one that GitHub no longer shows', () => {
    const assigned = { ...openIssue(11, 'backlog'), assignees: [{ login: 'ada' }] };
    expect(
      planSync([ticket()], issuesOf(assigned), options()).mirror.get('/out/initiative-shop'),
    ).toEqual([{ tracker_id: '11', assignee: 'ada' }]);
    const cleared = planSync(
      [ticket({ assignee: 'ada' })],
      issuesOf(openIssue(11, 'backlog')),
      options(),
    );
    expect(cleared.mirror.get('/out/initiative-shop')).toEqual([
      { tracker_id: '11', assignee: '' },
    ]);
  });

  it('marks a ticket done only when a merged PR closed its issue', () => {
    const opts = options();
    const plan = planSync(
      [ticket({ tracker_status: 'review' })],
      issuesOf(closedIssue(11, 'COMPLETED', 'review')),
      opts,
    );
    expect(opts.mergedPrFor).toHaveBeenCalledWith(11);
    expect(plan.synced).toEqual([
      { ref: '1.1', title: 'Add to cart', tracker_id: '11', from: 'review', to: 'done', pr: '42' },
    ]);
    expect(plan.labelRemovals).toEqual([{ number: 11, labels: ['review'] }]);
  });

  it('asks the user about an issue closed without a merged PR, and writes nothing for it', () => {
    const plan = planSync(
      [ticket({ tracker_status: 'review' })],
      issuesOf(closedIssue(11, 'COMPLETED', 'review')),
      options({ mergedPrFor: () => null }),
    );
    expect(plan.needsDecision).toEqual([{ ref: '1.1', title: 'Add to cart', tracker_id: '11' }]);
    expect(plan.synced).toEqual([]);
    expect(plan.mirror.size).toBe(0);
    expect(plan.labelRemovals).toEqual([]);
  });

  it('marks a close the user accepted as done without looking for a PR', () => {
    const opts = options({ mergedPrFor: vi.fn(() => null), accepted: new Set([11]) });
    const plan = planSync([ticket()], issuesOf(closedIssue(11)), opts);
    expect(opts.mergedPrFor).not.toHaveBeenCalled();
    expect(plan.synced[0]).toMatchObject({ to: 'done', pr: 'manual-close' });
  });

  it('does not look for a PR again once the ticket is done, but still cleans its labels', () => {
    const opts = options();
    const plan = planSync(
      [ticket({ tracker_status: 'done', state: 'done' })],
      issuesOf(closedIssue(11, 'COMPLETED', 'review')),
      opts,
    );
    expect(opts.mergedPrFor).not.toHaveBeenCalled();
    expect(plan.synced).toEqual([]);
    expect(plan.labelRemovals).toEqual([{ number: 11, labels: ['review'] }]);
  });

  it('mirrors dropped for an issue closed as not planned, without a PR check', () => {
    const opts = options();
    const plan = planSync([ticket()], issuesOf(closedIssue(11, 'NOT_PLANNED')), opts);
    expect(opts.mergedPrFor).not.toHaveBeenCalled();
    expect(plan.synced[0]).toMatchObject({ to: 'dropped' });
  });

  it('reopens: a done ticket whose issue is open again goes back to its label', () => {
    const plan = planSync(
      [ticket({ tracker_status: 'done', state: 'done' })],
      issuesOf(openIssue(11, 'in-progress')),
      options(),
    );
    expect(plan.synced[0]).toMatchObject({ from: 'done', to: 'in-progress' });
  });

  it('skips unpublished tickets and reports issues that no longer exist', () => {
    const plan = planSync(
      [ticket({ tracker_id: '' }), ticket({ ref: '1.2', tracker_id: '99' })],
      issuesOf(),
      options(),
    );
    expect(plan.missing).toEqual([{ ref: '1.2', title: 'Add to cart', tracker_id: '99' }]);
    expect(plan.mirror.size).toBe(0);
  });

  it('groups mirror items by container', () => {
    const plan = planSync(
      [
        ticket(),
        ticket({ container: '/out/backlog', epic: null, ref: 'bug-x.md', tracker_id: '12' }),
      ],
      issuesOf(openIssue(11, 'review'), openIssue(12, 'review')),
      options(),
    );
    expect([...plan.mirror.keys()]).toEqual(['/out/initiative-shop', '/out/backlog']);
  });

  it('reports an epic this sync finished, counting dropped tickets as finished', () => {
    const plan = planSync(
      [
        ticket({ tracker_status: 'review' }),
        ticket({ ref: '1.2', tracker_id: '12', tracker_status: 'dropped', state: 'dropped' }),
      ],
      issuesOf(closedIssue(11), closedIssue(12, 'NOT_PLANNED')),
      options(),
    );
    expect(plan.epicsComplete).toEqual([{ container: 'initiative-shop', epic: 'epic-cart' }]);
  });

  it('does not report an epic again once it was already finished', () => {
    const plan = planSync(
      [ticket({ tracker_status: 'done', state: 'done' })],
      issuesOf(closedIssue(11)),
      options(),
    );
    expect(plan.epicsComplete).toEqual([]);
  });

  it('does not report an epic with a ticket still open', () => {
    const plan = planSync(
      [ticket({ tracker_status: 'review' }), ticket({ ref: '1.2', tracker_id: '12' })],
      issuesOf(closedIssue(11), openIssue(12, 'backlog')),
      options(),
    );
    expect(plan.epicsComplete).toEqual([]);
  });

  it('lists every done ticket for worktree cleanup', () => {
    const plan = planSync(
      [
        ticket({ tracker_status: 'review' }),
        ticket({ ref: '1.2', tracker_id: '12', tracker_status: 'done', state: 'done' }),
        ticket({ ref: '1.3', tracker_id: '13' }),
      ],
      issuesOf(closedIssue(11), closedIssue(12), openIssue(13)),
      options(),
    );
    expect(plan.doneRefs).toEqual(['1.1', '1.2']);
  });
});

// ---------------------------------------------------------------------------
// Adopting bmad-github 2.x issues
// ---------------------------------------------------------------------------

describe('v2KeyToRef', () => {
  it('turns a 2.x story id into the migrated ticket ref', () => {
    expect(v2KeyToRef('1-2')).toBe('1.2');
    expect(v2KeyToRef('12-10')).toBe('12.10');
    expect(v2KeyToRef('2-6a')).toBe('2.6a');
  });

  it('rejects anything else', () => {
    expect(v2KeyToRef('1-2-slug')).toBeNull();
    expect(v2KeyToRef('epic-1')).toBeNull();
    expect(v2KeyToRef('12')).toBeNull();
  });
});

describe('planAdoption', () => {
  it('links each issue to its ticket by ref, with its url as remote', () => {
    const { items, invalid } = planAdoption({
      '1-1': { number: 4, url: 'https://github.com/a/b/issues/4' },
      '1-2': { number: 5 },
    });
    expect(items).toEqual([
      { ref: '1.1', tracker_id: '4', remote: 'https://github.com/a/b/issues/4' },
      { ref: '1.2', tracker_id: '5' },
    ]);
    expect(invalid).toEqual([]);
  });

  it('reports keys it cannot adopt, including dry-run and failed entries', () => {
    const { items, invalid } = planAdoption({
      'bad-key-x': { number: 4 },
      '1-3': { number: 0, url: 'dry-run' },
      '1-4': { number: null, url: 'x', error: 'unparseable-url' },
    });
    expect(items).toEqual([]);
    expect(invalid).toEqual(['bad-key-x', '1-3', '1-4']);
  });
});

describe('planV2Labels', () => {
  it('swaps a 2.x status label for Sofia’s and adds the story type', () => {
    expect(planV2Labels(openIssue(4, 'enhancement', 'status:in-progress'))).toEqual({
      number: 4,
      add: ['story', 'in-progress'],
      remove: ['status:in-progress'],
    });
  });

  it('puts status:ready stories in backlog, as BMad v7 has no ready label', () => {
    expect(planV2Labels(openIssue(4, 'status:ready')).add).toEqual(['story', 'backlog']);
  });

  it('gives an open issue with no status label the backlog label', () => {
    expect(planV2Labels(openIssue(4, 'story'))).toEqual({
      number: 4,
      add: ['backlog'],
      remove: [],
    });
  });

  it('removes status labels from closed issues without adding one', () => {
    expect(planV2Labels(closedIssue(4, 'COMPLETED', 'status:done'))).toEqual({
      number: 4,
      add: ['story'],
      remove: ['status:done'],
    });
  });

  it('uses the store’s label names', () => {
    const edit = planV2Labels(openIssue(4, 'status:review'), {
      statusLabels: { ...DEFAULT_STATUS_LABELS, review: 'needs review' },
      storyTypeLabel: 'type: story',
    });
    expect(edit.add).toEqual(['type: story', 'needs review']);
  });

  it('returns null when the issue already carries Sofia’s labels', () => {
    expect(planV2Labels(openIssue(4, 'story', 'review'))).toBeNull();
  });
});

describe('withLabelEdit', () => {
  it('shows an issue as it reads after a label edit, matching removals case-insensitively', () => {
    const issue = openIssue(4, 'enhancement', 'Status:In-Progress');
    const edited = withLabelEdit(issue, {
      add: ['story', 'in-progress'],
      remove: ['status:in-progress'],
    });
    expect(edited.labels.map((l) => l.name)).toEqual(['enhancement', 'story', 'in-progress']);
    expect(trackerStatusFor(edited)).toBe('in-progress');
    expect(issue.labels).toHaveLength(2);
  });
});
