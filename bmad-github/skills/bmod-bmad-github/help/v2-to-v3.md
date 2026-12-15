---
title: "Upgrading bmad-github 2.x (BMad v6) to 3.x (BMad v7)"
when: "Moving a bmad-github 2.x project to BMad v7, or issues still carry status:* labels"
tags: [bmad-github, migration, v6-to-v7, github-issues, sofia, labels]
---

# Upgrading bmad-github 2.x to 3.x

bmad-github 3 needs BMad v7. Projects that stay on BMad v6.12 keep bmad-github 2.x.

**What changes.** bmad-github no longer publishes issues: Sofia (`bmad-agent-po`) does, through her GitHub Issues store. Each
ticket keeps its issue number in its own frontmatter (`tracker_id`), so `github-issue-map.json` goes away. Status uses
Sofia's labels (`backlog`, `in-progress`, `review`); done and dropped are closed issues. Epics become parent issues with
their stories as sub-issues, and the initiative becomes the milestone.

**Order.**

1. Upgrade BMad: `npx bmad-method`, then `bmad setup`, then `bmad migrate method`. Story `1-2` becomes ticket `1.2`.
2. Install bmad-github 3 and run `bmad setup bmad-github`.
3. Run `bmad migrate bmad-github`, or invoke Story Init (`bmad-github-story-init`) directly. It sets up Sofia's GitHub store,
   adopts the 2.x issues without creating new ones (dry run first), then has Sofia publish the missing epics and links.
4. If the Story Sync workflow is installed, run Story Setup CI (`bmad-github-story-setup-ci`) to replace it.
5. With your approval, delete the 2.x issue map and `status:*` labels, and close the old `Epic <N>:` milestones.

Story worktrees on 2.x branches (`story/1-2-<slug>`) keep working once you merge the migrated main branch into them.

Full guide: the "Upgrading to 3.0.0" section of the bmad-github README.
