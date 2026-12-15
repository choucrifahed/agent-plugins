import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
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
// storeConfigFrom / parseRepo / sameRepo
// ---------------------------------------------------------------------------

describe('storeConfigFrom', () => {
  it('defaults to the repo store and Sofia status labels when there is no file', () => {
    expect(storeConfigFrom({})).toEqual({
      store: 'repo',
      repo: '',
      statusLabels: DEFAULT_STATUS_LABELS,
      storyTypeLabel: 'story',
    });
  });

  it('reads store and repo from [tickets]', () => {
    const config = storeConfigFrom({ tickets: { store: 'github', repo: 'acme/shop' } });
    expect(config.store).toBe('github');
    expect(config.repo).toBe('acme/shop');
  });

  it('overrides status labels from [tickets.status], keeping the rest', () => {
    const config = storeConfigFrom({ tickets: { status: { review: 'status: review' } } });
    expect(config.statusLabels).toEqual({ ...DEFAULT_STATUS_LABELS, review: 'status: review' });
  });

  it('ignores done and dropped, which are closed states rather than labels', () => {
    const config = storeConfigFrom({
      tickets: { status: { done: 'closed', dropped: 'closed: not planned' } },
    });
    expect(config.statusLabels).toEqual(DEFAULT_STATUS_LABELS);
  });

  it('reads the story type label from [tickets.types]', () => {
    expect(storeConfigFrom({ tickets: { types: { story: 'type: story' } } }).storyTypeLabel).toBe(
      'type: story',
    );
  });

  it('keeps the default for an empty or non-string value', () => {
    const config = storeConfigFrom({ tickets: { store: '', repo: 7, status: { review: '' } } });
    expect(config).toMatchObject({ store: 'repo', repo: '' });
    expect(config.statusLabels.review).toBe('review');
  });
});

describe('parseRepo / sameRepo', () => {
  it('splits OWNER/REPO, with an optional host', () => {
    expect(parseRepo('acme/shop')).toEqual({ host: '', owner: 'acme', name: 'shop' });
    expect(parseRepo('ghe.acme.com/acme/shop')).toEqual({
      host: 'ghe.acme.com',
      owner: 'acme',
      name: 'shop',
    });
  });

  it('returns null for anything else', () => {
    expect(parseRepo('')).toBeNull();
    expect(parseRepo('shop')).toBeNull();
    expect(parseRepo('acme//shop')).toBeNull();
  });

  it('compares repositories ignoring case and host', () => {
    expect(sameRepo('Acme/Shop', 'acme/shop')).toBe(true);
    expect(sameRepo('github.com/acme/shop', 'acme/shop')).toBe(true);
    expect(sameRepo('acme/planning', 'acme/shop')).toBe(false);
    expect(sameRepo('', 'acme/shop')).toBe(false);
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

  describe('ticketFilePath', () => {
    it('finds a leaf in an epic of an initiative', () => {
      const shop = container('initiative-shop');
      const cart = container('initiative-shop', 'tickets', 'epic-cart');
      expect(ticketFilePath(shop, 'epic-cart', 'story-a.md')).toBe(
        join(cart, 'tickets', 'story-a.md'),
      );
    });

    it('finds a leaf directly under its container', () => {
      const fix = container('epic-quick-fix');
      expect(ticketFilePath(fix, 'epic-quick-fix', 'story-a.md')).toBe(
        join(fix, 'tickets', 'story-a.md'),
      );
      expect(ticketFilePath(fix, undefined, 'story-a.md')).toBe(join(fix, 'tickets', 'story-a.md'));
    });

    it('finds a backlog leaf in the backlog folder itself', () => {
      const backlog = join(out, 'backlog');
      mkdirSync(backlog);
      expect(ticketFilePath(backlog, 'backlog', 'bug-x.md')).toBe(join(backlog, 'bug-x.md'));
    });
  });
});

// ---------------------------------------------------------------------------
// branchPatterns
// ---------------------------------------------------------------------------

describe('branchPatterns', () => {
  const ticket = (over) => ({ container: '/out/initiative-shop', ref: '1.2', file: null, ...over });

  it('matches the 3.x branch of a ticket ref, and its bmad-github 2.x form', () => {
    expect(branchPatterns(ticket())).toEqual(['story/1.2-*', 'story/1-2-*']);
    expect(branchPatterns(ticket({ ref: '2.6a' }))).toEqual(['story/2.6a-*', 'story/2-6a-*']);
  });

  it('matches a bare id, the ref in a standalone epic or an initiative without epics', () => {
    expect(branchPatterns(ticket({ container: '/out/epic-quick-fix', ref: '3' }))).toEqual([
      'story/3-*',
    ]);
  });

  it('names a backlog ticket by its file, whatever id it carries', () => {
    expect(
      branchPatterns(ticket({ container: '/out/backlog', ref: '2', file: 'bug-login-crash.md' })),
    ).toEqual(['story/bug-login-crash']);
  });

  it('names a ticket whose ref is its file by that file', () => {
    expect(branchPatterns(ticket({ ref: 'story-loose.md', file: 'story-loose.md' }))).toEqual([
      'story/story-loose',
    ]);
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
        ticket({ container: '/out/backlog', epic: 'backlog', ref: 'bug-x.md', tracker_id: '12' }),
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

  it('does not report the backlog, or an initiative without epics, as a finished epic', () => {
    const plan = planSync(
      [
        ticket({ container: '/out/backlog', epic: 'backlog', ref: 'bug-x.md' }),
        ticket({ container: '/out/initiative-flat', epic: 'initiative-flat', tracker_id: '12' }),
      ],
      issuesOf(closedIssue(11), closedIssue(12)),
      options(),
    );
    expect(plan.synced.map((s) => s.to)).toEqual(['done', 'done']);
    expect(plan.epicsComplete).toEqual([]);
  });

  it('reports a finished standalone epic', () => {
    const plan = planSync(
      [ticket({ container: '/out/epic-quick-fix', epic: 'epic-quick-fix', ref: '3' })],
      issuesOf(closedIssue(11)),
      options(),
    );
    expect(plan.epicsComplete).toEqual([{ container: 'epic-quick-fix', epic: 'epic-quick-fix' }]);
  });

  it('lists every done ticket with its container and branch patterns, for worktree cleanup', () => {
    const plan = planSync(
      [
        ticket({ tracker_status: 'review' }),
        ticket({ ref: '1.2', tracker_id: '12', tracker_status: 'done', state: 'done' }),
        ticket({ ref: '1.3', tracker_id: '13' }),
        ticket({
          container: '/out/backlog',
          epic: 'backlog',
          ref: '2',
          file: 'bug-x.md',
          tracker_id: '14',
          title: 'X',
        }),
      ],
      issuesOf(closedIssue(11), closedIssue(12), openIssue(13), closedIssue(14)),
      options(),
    );
    expect(plan.doneTickets).toEqual([
      {
        container: 'initiative-shop',
        ref: '1.1',
        title: 'Add to cart',
        branches: ['story/1.1-*', 'story/1-1-*'],
      },
      {
        container: 'initiative-shop',
        ref: '1.2',
        title: 'Add to cart',
        branches: ['story/1.2-*', 'story/1-2-*'],
      },
      { container: 'backlog', ref: '2', title: 'X', branches: ['story/bug-x'] },
    ]);
  });

  it('removes stale status labels from closed issues that are not tickets', () => {
    const plan = planSync(
      [ticket()],
      issuesOf(
        openIssue(11, 'backlog'),
        closedIssue(40, 'COMPLETED', 'in-progress', 'bug'),
        closedIssue(41, 'NOT_PLANNED', 'Review'),
        closedIssue(42, 'COMPLETED', 'bug'),
        openIssue(43, 'in-progress'),
      ),
      options(),
    );
    expect(plan.labelRemovals).toEqual([
      { number: 40, labels: ['in-progress'] },
      { number: 41, labels: ['Review'] },
    ]);
    expect(plan.synced).toEqual([]);
  });

  it('keeps the labels of a ticket issue that waits for the user, even though it is closed', () => {
    const plan = planSync(
      [ticket({ tracker_status: 'review' })],
      issuesOf(closedIssue(11, 'COMPLETED', 'review')),
      options({ mergedPrFor: () => null }),
    );
    expect(plan.labelRemovals).toEqual([]);
  });

  it('syncs only the named issue, without reporting the others as missing', () => {
    const plan = planSync(
      [ticket({ tracker_status: 'review' }), ticket({ ref: '1.2', tracker_id: '12' })],
      issuesOf(closedIssue(11, 'COMPLETED', 'review')),
      options({ only: new Set([11]) }),
    );
    expect(plan.synced.map((s) => s.ref)).toEqual(['1.1']);
    expect(plan.missing).toEqual([]);
    // 1.2 is still open in the tree, so the epic is not finished.
    expect(plan.epicsComplete).toEqual([]);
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
  const refs = new Set(['1.1', '1.2']);

  it('links each issue to its ticket by ref, with its url as remote', () => {
    const { items, unmatched, invalid } = planAdoption(
      {
        '1-1': { number: 4, url: 'https://github.com/a/b/issues/4' },
        '1-2': { number: 5 },
      },
      refs,
    );
    expect(items).toEqual([
      { ref: '1.1', tracker_id: '4', remote: 'https://github.com/a/b/issues/4' },
      { ref: '1.2', tracker_id: '5' },
    ]);
    expect(unmatched).toEqual([]);
    expect(invalid).toEqual([]);
  });

  it('reports a story with no ticket as unmatched, and never sends it to mirror', () => {
    const { items, unmatched } = planAdoption(
      { '1-1': { number: 4 }, '3-4': { number: 9, url: 'u' } },
      refs,
    );
    expect(items).toEqual([{ ref: '1.1', tracker_id: '4' }]);
    expect(unmatched).toEqual([{ ref: '3.4', tracker_id: '9' }]);
  });

  it('reports keys it cannot adopt, including dry-run and failed entries', () => {
    const { items, invalid } = planAdoption(
      {
        'bad-key-x': { number: 4 },
        '1-3': { number: 0, url: 'dry-run' },
        '1-4': { number: null, url: 'x', error: 'unparseable-url' },
      },
      refs,
    );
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
