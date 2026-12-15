import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const PLUGIN_ROOT = join(REPO_ROOT, 'bmad-github');
const SKILLS_ROOT = join(PLUGIN_ROOT, 'skills');

// The module record (BMad v7): `bmod-<code>/` holds `[bmod]`; every other skill is a member.
const RECORD = 'bmod-bmad-github';
// validate_skills.py SKILL-06: the fixed description of a module record.
const RECORD_DESCRIPTION = 'Required bmod metadata. Never invoke this skill.';

const skillDirs = readdirSync(SKILLS_ROOT)
  .filter((name) => statSync(join(SKILLS_ROOT, name)).isDirectory())
  .filter((name) => existsSync(join(SKILLS_ROOT, name, 'SKILL.md')));
const memberDirs = skillDirs.filter((name) => name !== RECORD);

function frontmatter(skill) {
  const content = readFileSync(join(SKILLS_ROOT, skill, 'SKILL.md'), 'utf-8');
  const match = content.match(/^---\n([\s\S]*?)\n---\n/);
  return match ? match[1] : '';
}

function description(skill) {
  const raw = frontmatter(skill).match(/^description:\s*(.*)$/m)?.[1] ?? '';
  return raw.startsWith("'") ? raw.slice(1, -1).replaceAll("''", "'") : raw;
}

function filesUnder(dir) {
  return readdirSync(dir, { recursive: true })
    .map((rel) => join(dir, rel))
    .filter((path) => statSync(path).isFile());
}

function readToml(...parts) {
  return readFileSync(join(SKILLS_ROOT, ...parts), 'utf-8');
}

/** The text of one TOML table (`''` for the root table), enough for these flat manifests. */
function tomlTable(content, table) {
  const parts = content.split(/^\[/m);
  return table === '' ? parts[0] : (parts.find((part) => part.startsWith(`${table}]`)) ?? '');
}

/** A `key = "value"` string in one TOML table. */
function tomlString(content, table, key) {
  return tomlTable(content, table).match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm'))?.[1];
}

/** A `key = [ "a", "b" ]` list of strings in one TOML table. */
function tomlStringList(content, table, key) {
  const body = tomlTable(content, table);
  const list = body.match(new RegExp(`^${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`, 'm'))?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe('skills are self-contained (BMad skill layout)', () => {
  it('finds the skills', () => {
    expect(skillDirs).toContain('bmad-github-story-build');
  });

  it.each(skillDirs)('%s: frontmatter name matches its directory', (skill) => {
    expect(frontmatter(skill)).toMatch(new RegExp(`^name: ${skill}$`, 'm'));
  });

  it.each(skillDirs)('%s: no Claude Code plugin-root paths', (skill) => {
    for (const file of filesUnder(join(SKILLS_ROOT, skill))) {
      expect(readFileSync(file, 'utf-8'), relative(REPO_ROOT, file)).not.toContain(
        'CLAUDE_PLUGIN_ROOT',
      );
    }
  });

  it.each(skillDirs)('%s: every ./ reference resolves inside the skill', (skill) => {
    const skillDir = join(SKILLS_ROOT, skill);
    for (const file of filesUnder(skillDir).filter((f) => f.endsWith('.md'))) {
      const content = readFileSync(file, 'utf-8');
      for (const [, ref] of content.matchAll(/`(\.\/[^`\s]+)`/g)) {
        const target = join(dirname(file), ref);
        expect(existsSync(target), `${relative(REPO_ROOT, file)} -> ${ref}`).toBe(true);
        expect(target.startsWith(skillDir), `${ref} leaves ${skill}`).toBe(true);
      }
    }
  });
});

describe('no file is duplicated across skills', () => {
  it('every file content is unique to one skill', () => {
    const owners = new Map();
    for (const skill of skillDirs) {
      for (const file of filesUnder(join(SKILLS_ROOT, skill))) {
        const content = readFileSync(file, 'utf-8');
        const other = owners.get(content);
        expect(
          other === undefined || other.skill === skill,
          `${relative(REPO_ROOT, file)} duplicates ${other && relative(REPO_ROOT, other.file)}; ` +
            'move the shared steps into their own skill and invoke it',
        ).toBe(true);
        owners.set(content, { skill, file });
      }
    }
  });
});

describe('shared steps live in one skill', () => {
  const CONTEXT = 'bmad-github-story-context';
  const skillText = (skill) => readFileSync(join(SKILLS_ROOT, skill, 'SKILL.md'), 'utf-8');

  it('only the context skill resolves BMad config and reads the store config', () => {
    for (const skill of memberDirs.filter((name) => name !== CONTEXT)) {
      expect(skillText(skill), skill).not.toMatch(/uv run .*resolve_config\.py/);
      expect(skillText(skill), skill).not.toContain('needs BMad v7 with the Method module');
      expect(skillText(skill), skill).not.toContain('[tickets] store');
    }
  });

  it('only the context skill reads a ticket from a story branch name', () => {
    for (const skill of memberDirs.filter((name) => name !== CONTEXT)) {
      expect(skillText(skill), skill).not.toContain('<N>.<M>`, then');
      expect(skillText(skill), skill).not.toMatch(/2\.x branch\s+`<N>-<M>-<slug>`/);
    }
  });

  it('the CI workflow only runs the script Story Sync installs beside it', () => {
    const sync = join(SKILLS_ROOT, 'bmad-github-story-sync');
    const workflow = readFileSync(join(sync, 'assets/bmad-story-sync.yml'), 'utf-8');
    const installed = '.github/scripts/bmad-story-sync.mjs';
    expect(workflow).toContain(`node ${installed}`);
    expect(skillText('bmad-github-story-sync')).toContain(
      `cp "{skill-root}/scripts/sync-github-status.mjs" ${installed}`,
    );
    // The sync logic stays in the script: the workflow never calls BMad or the GitHub API itself.
    expect(workflow).not.toMatch(/tickets\.py|resolve_config\.py|gh (api|issue|pr) /);
  });
});

describe('workflows pin third-party code to a commit', () => {
  const SHA = /^[0-9a-f]{40}$/;
  const workflows = {
    ci: readFileSync(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf-8'),
    template: readFileSync(
      join(SKILLS_ROOT, 'bmad-github-story-sync/assets/bmad-story-sync.yml'),
      'utf-8',
    ),
  };
  /** `uses: owner/repo@ref` entries that are not GitHub's own actions, as `[action, ref]`. */
  const thirdParty = (text) =>
    [...text.matchAll(/^\s*-?\s*uses:\s*([^@\s]+)@(\S+)/gm)]
      .map(([, action, ref]) => [action, ref])
      .filter(([action]) => !/^(actions|github)\//.test(action));

  it.each(Object.keys(workflows))(
    '%s: every third-party action is pinned to a full SHA',
    (name) => {
      const actions = thirdParty(workflows[name]);
      expect(actions.length).toBeGreaterThan(0);
      for (const [action, ref] of actions) expect(ref, action).toMatch(SHA);
    },
  );

  it('ci: the BMad checkout is pinned to a full SHA', () => {
    const ref = workflows.ci.match(
      /repository: bmad-code-org\/BMAD-METHOD\n(?:\s*#.*\n)*\s*ref: (\S+)/,
    );
    expect(ref?.[1]).toMatch(SHA);
  });

  it('the template and this repository pin the same setup-uv commit', () => {
    const pin = (text) => thirdParty(text).find(([action]) => action === 'astral-sh/setup-uv')?.[1];
    expect(pin(workflows.template)).toBe(pin(workflows.ci));
  });
});

describe('BMad v7 module record (bmod.toml)', () => {
  const record = readToml(RECORD, 'bmod.toml');
  const source = tomlString(record, 'bmod', 'update_source');

  it('has no v6 manifests left', () => {
    expect(existsSync(join(SKILLS_ROOT, 'module.yaml'))).toBe(false);
    expect(existsSync(join(SKILLS_ROOT, 'module-help.csv'))).toBe(false);
  });

  it('is the bmad-github module, updated from this repository', () => {
    expect(tomlString(record, 'bmod', 'code')).toBe('bmad-github');
    expect(source).toBe('github:choucrifahed/agent-plugins/bmad-github/skills');
  });

  it('lists every member skill, and nothing else', () => {
    expect(tomlStringList(record, 'bmod', 'skills').sort()).toEqual([...memberDirs].sort());
  });

  it('has the fixed record description', () => {
    expect(description(RECORD)).toBe(RECORD_DESCRIPTION);
  });

  it.each(memberDirs)('%s: names the record and its source', (skill) => {
    const member = readToml(skill, 'bmod.toml');
    expect(tomlString(member, 'skill', 'bmod')).toBe(RECORD);
    expect(tomlString(member, 'skill', 'source')).toBe(source);
  });

  it('never ships a retired skill', () => {
    const removed = tomlStringList(readToml(RECORD, 'retired.toml'), '', 'removed');
    expect(removed).toEqual(['bmad-github-story-create', 'bmad-github-story-dev']);
    for (const name of removed) expect(skillDirs).not.toContain(name);
  });
});

describe('skill descriptions (BMad v7 SKILL-06)', () => {
  it.each(memberDirs)('%s: says when to use it, within 1024 characters', (skill) => {
    expect(description(skill)).toMatch(/Use (when|if)/);
    expect(description(skill).length).toBeLessThanOrEqual(1024);
  });
});

describe('version numbers', () => {
  it('match across marketplace.json, plugin.json and bmod.toml', () => {
    const marketplace = JSON.parse(
      readFileSync(join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf-8'),
    );
    const plugin = JSON.parse(
      readFileSync(join(PLUGIN_ROOT, '.claude-plugin/plugin.json'), 'utf-8'),
    );
    const bmodVersion = tomlString(readToml(RECORD, 'bmod.toml'), 'bmod', 'version');
    expect(plugin.version).toBe(marketplace.plugins[0].version);
    expect(bmodVersion).toBe(plugin.version);
  });
});
