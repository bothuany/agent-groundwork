---
cycle: multi-harness
author: rbdikmen@gmail.com
phase: plan-review
branch: cycle/multi-harness
---

# agent-groundwork in Codex CLI and OpenCode

## Why

The setup only runs in Claude Code. The user wants the same rules, skills, role agents and (in Codex) the review
gate in Codex CLI and OpenCode, as far as their official docs allow. Nothing can be tried live in either tool yet,
so every file we write follows a documented format, and the README says plainly what is unverified.

## Decisions (settled with the user; do not reopen)

- One installer, `node tools/install.mjs codex|opencode [--uninstall] [--home <dir>]`, writing only to the
  documented user locations below. The Claude plugin is unchanged.
- Skills are installed as `groundwork-<name>`: cycle, grill, probe-setup, review-setup, clean-worktrees. Not
  ported: setup, monthly-review (Claude's `/insights`, `claude mcp`), visual-plan (Artifact tools), the `/phase`
  pane, `userConfig` profiles.
- Codex gets a review gate, built on hooks instead of the transcript (Codex calls its transcript format unstable).
- OpenCode gets its rules through the `instructions` config key, so OpenCode still falls back to
  `~/.claude/CLAUDE.md` (a global `AGENTS.md` would switch that off). OpenCode gets no review gate: it has no
  documented Stop equivalent.
- Agent models are not set (each tool's default is used); efforts as in the `max` profile where the tool has the knob.

## Documented facts this builds on (checked 2026-12-20; Codex 0.179.0, OpenCode 2.6.6)

- Codex: user skills in `~/.agents/skills/<name>/SKILL.md` (`name`, `description`); `agents/openai.yaml`
  `policy.allow_implicit_invocation`; custom agents as TOML in `~/.codex/agents/` (`name`, `description`,
  `developer_instructions`, optional `model_reasoning_effort`; no read-only sandbox per agent); global
  `~/.codex/AGENTS.md` (32 KiB cap); user hooks in `~/.codex/hooks.json`, same shape as Claude's, must be trusted
  in `/hooks`; `SubagentStart` stdin has `agent_type`; `Stop` stdin has `stop_hook_active`; Stop
  `{"decision":"block","reason"}` makes Codex continue with the reason. learn.chatgpt.com/docs/{build-skills,
  agent-configuration/subagents, agent-configuration/agents-md, hooks}.
- OpenCode: skills also read from `~/.agents/skills` (ID = folder name; `disable-model-invocation` hides it from
  the model); agents in `~/.config/opencode/agents/<name>.md` with `mode: subagent` and `permissions` rules
  (`action: edit|shell|...`, `effect: allow|ask|deny`); `instructions` array in `~/.config/opencode/opencode.json(c)`
  accepting absolute and `~/` paths; the question tool is `question`. opencode.ai/docs/{skills,agents,rules,config,tools}.
- Unconfirmed, written in the README: whether Codex's `agent_type` equals the custom agent's `name`; a Codex
  question tool outside plan mode; OpenCode's global config path on Windows.

## Layout written by the installer

- `~/.agent-groundwork/<host>/`: `rules.md` (host text), `scripts/` (plan-check, worktrees, review-gate and what
  they import), `install.json` (the list of everything written, used by `--uninstall`).
- `~/.agents/skills/groundwork-<name>/SKILL.md` (+ `agents/openai.yaml` for Codex: implicit invocation off, as
  `disable-model-invocation: true` asks). Shared by both hosts: install.json tracks which host installed them, and
  uninstall keeps them while the other host still lists them.
- Codex: `~/.codex/agents/{reader,writer,reviewer}.toml`; a marked block in `~/.codex/AGENTS.md`; three entries in
  `~/.codex/hooks.json` (SessionStart `startup|clear` -> `review-gate start`; `SubagentStart` -> `review-gate mark`;
  `Stop` -> `review-gate stop`), each command carrying `--host codex`.
- OpenCode: `~/.config/opencode/agents/{reader,writer,reviewer}.md` (`mode: subagent`; reader and reviewer
  `edit` deny); the rules path added to `instructions`. A config file that is not plain JSON (comments) is left
  untouched and the installer prints the one line to add.

Text changes made when copying (one table in the installer): `${CLAUDE_PLUGIN_ROOT}` -> the installed root;
`AskUserQuestion` -> "the `question` tool" (OpenCode) or "ask in your reply and wait for the answer" (Codex);
`/starter:<skill>` -> `$groundwork-<skill>` (Codex) or `@groundwork-<skill>` (OpenCode); the `code-review` skill ->
the `reviewer` agent; the `/phase` pane sentences dropped.

## Rules

### RC01 User files survive install and uninstall
- **Priority:** P0
- **Rule:** Install only adds its own marked block, hook entries or `instructions` entry to an existing
  `AGENTS.md`, `hooks.json` or `opencode.json`, and uninstall removes exactly those, leaving every other byte.
- **Source:** user decision (gather); the `claude-starter:begin/end` block handling in `scripts/rules-block.mjs:28`.
- **Examples:**

  | before | action | after |
  |---|---|---|
  | AGENTS.md "mine\n" | install, uninstall | "mine\n" |
  | hooks.json with a user Stop hook | install | user hook kept, ours added |
  | hooks.json with a user Stop hook | uninstall | only the user hook |
  | opencode.json with comments | install | file unchanged, line to add printed |
  | no AGENTS.md | install, uninstall | file absent again |
- **Test:**

### RC02 Install is idempotent
- **Priority:** P1
- **Rule:** Running install twice gives the same files as once: one block, one copy of each hook entry, one
  `instructions` entry.
- **Source:** user decision (gather).
- **Examples:**

  | runs | AGENTS.md blocks | our Stop entries | instructions entries |
  |---|---|---|---|
  | 1 | 1 | 1 | 1 |
  | 2 | 1 | 1 | 1 |
- **Test:**

### RC03 Codex review gate counts a reviewer subagent as a review
- **Priority:** P1
- **Rule:** In Codex mode the gate reads no transcript: a `SubagentStart` whose `agent_type` matches
  `(^|:)reviewer$` marks the session reviewed; the size threshold and `stop_hook_active` handling are Claude's.
- **Source:** `plugins/starter/scripts/review-gate.mjs:1-15,133,231-275`; learn.chatgpt.com/docs/hooks (SubagentStart, Stop).
- **Examples:**

  | change since base | reviewer started | stop_hook_active | Stop output |
  |---|---|---|---|
  | 3 files, 60 lines | no | false | block with reason |
  | 3 files, 60 lines | yes | false | nothing |
  | 3 files, 60 lines | no | true | nothing (base moves) |
  | 1 file, 50 lines | no | false | nothing |
  | 1 file, 51 lines | no | false | block |
- **Test:**

## Items

- [ ] 1. `tools/install.mjs` with `codex|opencode`, `--home`, `--uninstall`, the text table, and install.json;
  tests in `test/install.test.mjs` against a temp home, named `multi-harness/RC01` and `multi-harness/RC02`.
  check: `node --test test/install.test.mjs`
- [ ] 2. Codex output: skills (+ openai.yaml), three agent TOMLs (each parses: `name`, `description`,
  `developer_instructions` present), AGENTS.md block, hooks.json entries.
  check: `node --test --test-name-pattern=codex test/install.test.mjs`
- [ ] 3. OpenCode output: skills, three agent markdowns with `mode: subagent` and the permissions above,
  `instructions` entry; the comment-file case prints and writes nothing.
  check: `node --test --test-name-pattern=opencode test/install.test.mjs`
- [ ] 4. `review-gate.mjs --host codex`: `mark` subcommand and transcript-free stop; Claude behaviour unchanged.
  Test named `multi-harness/RC03`.
  check: `node --test test/scripts.test.mjs test/install.test.mjs`
- [ ] 5. No ported skill or rules text keeps a Claude-only name after install.
  check: `node --test --test-name-pattern=leftover test/install.test.mjs`
- [ ] 6. README section "Codex and OpenCode" (install, what works, what is missing, unconfirmed points, the
  `/hooks` trust step) and DETAILS.md; version 0.13.0 in plugin.json and the README badge.
  check: `grep -q "Codex and OpenCode" README.md && grep -q '"version": "0.13.0"' plugins/starter/.claude-plugin/plugin.json`

## Probe

Neither Codex nor OpenCode is installed here, so the change cannot run in its real host. The probe runs the
installer for real against a throwaway home: `node tools/install.mjs codex --home <tmp>` then `opencode`, lists
the files written, prints the generated AGENTS.md block, hooks.json, one agent per host and one skill; then pipes
a Codex Stop payload into the installed `review-gate.mjs` after a 60-line change in a temp git repo and expects
the block JSON; then `--uninstall` for both and expects the temp home empty. Expected: every step as described,
nothing outside `<tmp>` touched. The probe log says "not run live in Codex/OpenCode".

## Log

- gather: research of Codex 0.179.0 and OpenCode 2.6.6 docs (two passes on Codex); user decided installer,
  groundwork- prefix, Codex review gate, OpenCode via instructions, name stays agent-groundwork.
- plan: docs/plans/multi-harness.md, 3 rule cards, 6 items
