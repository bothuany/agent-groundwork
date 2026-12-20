---
cycle: multi-harness
author: rbdikmen@gmail.com
phase: done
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
- Lead's defaults from plan review (the user approves them with the plan): `CODEX_HOME` and `XDG_CONFIG_HOME` are
  honoured (`OPENCODE_CONFIG` is not: a custom config file is the user's to edit; the installer prints the line);
  install warns, but still installs, when `~/.codex/AGENTS.md` would pass 32 KiB; the README gives the command
  that turns the Codex gate off.

## Documented facts this builds on (checked 2026-12-20; Codex 0.179.0, OpenCode 2.6.6)

- Codex: user skills in `~/.agents/skills/<name>/SKILL.md` (`name`, `description`); `agents/openai.yaml`
  `policy.allow_implicit_invocation`; custom agents as TOML in `$CODEX_HOME/agents/` (`name`, `description`,
  `developer_instructions`, optional `model_reasoning_effort`; no read-only sandbox per agent); global
  `$CODEX_HOME/AGENTS.md` (32 KiB cap); user hooks in `$CODEX_HOME/hooks.json`, same shape as Claude's, must be
  trusted in `/hooks`; every hook gets `session_id`, `cwd`; `SubagentStart` adds `agent_type`; `Stop` adds
  `stop_hook_active`; Stop `{"decision":"block","reason"}` makes Codex continue with the reason.
  learn.chatgpt.com/docs/{build-skills, agent-configuration/subagents, agent-configuration/agents-md, hooks}.
- OpenCode: skills also read from `~/.agents/skills` (ID = folder name; `disable-model-invocation` or `metadata` `opencode/autoinvoke: false` hides it from
  the model); agents in `~/.config/opencode/agents/<name>.md` with `mode: subagent` and `permissions` rules
  (`action: edit|shell|...`, `effect: allow|ask|deny`; writer: re-read opencode.ai/docs/agents before item 3);
  `instructions` array in `~/.config/opencode/opencode.json(c)` accepting absolute and `~/` paths; the question
  tool is `question`. opencode.ai/docs/{skills,agents,rules,config,tools}.
- Unconfirmed, written in the README: whether Codex's `agent_type` equals the custom agent's `name`; whether
  SubagentStart's `session_id` is the parent session's (if not, the gate asks once per change set even after a
  review); the shell Codex runs hook commands in on Windows; a Codex question tool outside plan mode; OpenCode's
  global config path on Windows.

## Layout written by the installer

- `~/.agent-groundwork/` (shared by both hosts): `scripts/` (plan-check, worktrees, review-gate: they import only
  `node:` modules, nothing else to copy), `rules.md`, `data/` (gate state, `--data` of every gate command), and
  `install.json`: for each host, the files and entries it wrote. Uninstall of one host removes what only that host
  listed; the shared root and skills go when no host is left.
- `~/.agents/skills/groundwork-<name>/SKILL.md`, the same host-neutral text for both hosts, plus
  `agents/openai.yaml` (implicit invocation off, as `disable-model-invocation: true` asks; OpenCode ignores it).
- Codex: `$CODEX_HOME/agents/{reader,writer,reviewer}.toml`; a block between `<!-- agent-groundwork:begin -->`
  and `<!-- agent-groundwork:end -->` in `$CODEX_HOME/AGENTS.md`, in the file's own line ends; three entries in
  `$CODEX_HOME/hooks.json`: SessionStart `startup|clear` -> `start`, SubagentStart (no matcher) -> `mark`, Stop ->
  `stop`. Each command is `node "<root>/scripts/review-gate.mjs" <sub> --host codex --data "<root>/data"`, `<root>`
  with forward slashes. Our entries are the ones whose command contains `/.agent-groundwork/scripts/`.
- OpenCode: `$XDG_CONFIG_HOME/opencode/agents/{reader,writer,reviewer}.md` (`mode: subagent`; reader and reviewer
  `edit` deny); `<root>/rules.md` added to `instructions` in `opencode.json`. An `opencode.jsonc`, or a file that
  is not plain JSON, is left untouched and the installer prints the line to add.

Host-neutral text, one table in the installer, applied to skills, agents and rules:
- `${CLAUDE_PLUGIN_ROOT}` -> `<root>`; `$ARGUMENTS` -> "the text the user gave with the skill".
- `AskUserQuestion` (and "cards") -> "your harness's ask-the-user tool if it has one (`question` in OpenCode),
  otherwise ask in your reply and wait".
- `/starter:<skill>` -> "the `groundwork-<skill>` skill"; `/phase` pane sentences dropped.
- reviewer.md's "with the code-review skill" -> "by reading the diff and the code it touches"; the cycle's
  `code-review` mentions -> the `reviewer` agent. The Codex gate's block reason names only the `reviewer` agent.
- After the table no ported file contains: `AskUserQuestion`, `CLAUDE_PLUGIN_ROOT`, `CLAUDE_PLUGIN_DATA`,
  `/starter:`, `$ARGUMENTS`, `code-review`, `/phase`, `subagent_type`. (`CLAUDE.md` stays: it names a project file.)

## Rules

### RC01 User files survive install and uninstall
- **Priority:** P0
- **Rule:** Install only adds its own block, hook entries or `instructions` entry to an existing `AGENTS.md`,
  `hooks.json` or `opencode.json`; uninstall removes exactly those. `AGENTS.md` comes back byte-identical; the JSON
  files come back with equal content (formatting may change). A file install created is deleted on uninstall
  when nothing else is left in it. A file it can't read safely is never written.
- **Source:** user decision (gather); `plugins/starter/scripts/rules-block.mjs:28-41` (unbalanced markers are
  never rewritten).
- **Examples:**

  | before | action | after |
  |---|---|---|
  | AGENTS.md "mine\n" | install, uninstall | "mine\n" (bytes) |
  | AGENTS.md "mine\r\n" | install | block written with CRLF; uninstall gives "mine\r\n" |
  | no AGENTS.md | install, uninstall | no AGENTS.md |
  | AGENTS.md with a begin marker and no end | install | file unchanged, error printed, exit 1 |
  | hooks.json with a user Stop hook | install, uninstall | only the user hook |
  | no hooks.json | install, uninstall | no hooks.json |
  | hooks.json not JSON, or `hooks` not an object | install | file unchanged, error printed, exit 1 |
  | opencode.json with comments | install | file unchanged, line to add printed |
- **Test:** multi-harness/RC01 AGENTS.md comes back byte for byte, and a file install created is deleted; multi-harness/RC01 hooks.json keeps the user's hooks; one it can't read is never written; multi-harness/RC01 opencode.json gets one instructions entry and comes back equal; comments are left alone; multi-harness/RC01 text the user adds after the block keeps its own line on uninstall; multi-harness/RC01 uninstall removes only the folders install made, and never another tool's empty ones; multi-harness/RC01 an error midway still records what was written, so uninstall restores everything; multi-harness/RC01 a file of the user's at one of our paths survives install (an error) and uninstall; multi-harness/RC01 a home whose drive or parent does not exist fails fast instead of hanging

### RC02 Install is idempotent
- **Priority:** P1
- **Rule:** Running install twice gives the same files as once: one block, one copy of each hook entry, one
  `instructions` entry; installing the second host leaves the first host's files working.
- **Source:** user decision (gather).
- **Examples:**

  | runs | AGENTS.md blocks | our Stop entries | instructions entries |
  |---|---|---|---|
  | codex once | 1 | 1 | - |
  | codex twice | 1 | 1 | - |
  | opencode twice | - | - | 1 |
  | codex, opencode, uninstall opencode | 1 | 1 | 0; skills and scripts still there |
- **Test:** multi-harness/RC02 installing twice gives the same files as once; multi-harness/RC02 the second host leaves the first host working, and uninstall takes only its own; multi-harness/RC02 a failed install of one host leaves no empty record that keeps the shared files alive

### RC03 Codex review gate counts a reviewer subagent as a review
- **Priority:** P1
- **Rule:** With `--host codex` the gate reads no transcript. `mark` sets `reviewed: true` in the session's state
  (creating the state if `start` never ran); a `mark` whose `agent_type` does not match `(^|:)reviewer$` changes
  nothing. `stop` treats `reviewed` like Claude's transcript review: the base moves and `reviewed` is cleared.
  Size threshold and `stop_hook_active` handling stay Claude's.
- **Source:** `plugins/starter/scripts/review-gate.mjs:8-12,100-110,231-275`; learn.chatgpt.com/docs/hooks.
- **Examples:** (code files, counted as review-gate.mjs counts them)

  | change since base | reviewer marked | stop_hook_active | Stop output |
  |---|---|---|---|
  | 1 file, 50 lines | no | false | nothing |
  | 1 file, 51 lines | no | false | block |
  | 2 files, 14 lines | no | false | nothing |
  | 2 files, 15 lines | no | false | block |
  | 2 files, 15 lines + 100 lines in docs/ and a test | no | false | block (docs, tests not counted) |
  | 3 files, 60 lines | yes | false | nothing |
  | 3 files, 60 lines | no | true | nothing (base moves) |
  | reviewed + stop, then 60 more lines | no new mark | false | block |
  | `mark` with agent_type `worker` | - | false | block |
- **Test:** multi-harness/RC03 the codex gate counts a reviewer subagent as a review and reads no transcript

## Items

Every check fails when a test fails or when no test of that name ran (node counts the file itself as a passing test, so the checks look for the named `ok` line).

- [x] 1. `tools/install.mjs`: arguments, `CODEX_HOME`/`XDG_CONFIG_HOME`, the shared root, `install.json`,
  host-neutral text table, `--uninstall`; `test/install.test.mjs` against temp homes, tests named
  `multi-harness/RC01 ...` and `multi-harness/RC02 ...`.
  check: `out=$(node --test --test-reporter=tap --test-name-pattern="RC0[12]" test/install.test.mjs) && echo "$out" | grep -Eq "^ok [0-9]+ - multi-harness/RC0[12]"`
- [x] 2. Codex output: skills + openai.yaml, three agent TOMLs (parse: `name`, `description`,
  `developer_instructions`), AGENTS.md block (32 KiB warning), hooks.json entries with the command format above.
  Tests named `codex ...`.
  check: `out=$(node --test --test-reporter=tap --test-name-pattern="^codex" test/install.test.mjs) && echo "$out" | grep -Eq "^ok [0-9]+ - codex"`
- [x] 3. OpenCode output: three agent markdowns (`mode: subagent`, reader/reviewer edit deny), `instructions`
  entry, the `.jsonc`/comments case. Tests named `opencode ...`.
  check: `out=$(node --test --test-reporter=tap --test-name-pattern="^opencode" test/install.test.mjs) && echo "$out" | grep -Eq "^ok [0-9]+ - opencode"`
- [x] 4. `review-gate.mjs`: `--host codex` (`mark`, transcript-free `stop`, Codex reason text), `--data` for
  start/stop/mark; Claude behaviour unchanged. Test named `multi-harness/RC03 ...` in `test/scripts.test.mjs`.
  check: `node --test test/scripts.test.mjs && out=$(node --test --test-reporter=tap --test-name-pattern=RC03 test/scripts.test.mjs) && echo "$out" | grep -Eq "^ok [0-9]+ - multi-harness/RC03"`
- [x] 5. A `leftover ...` test installs both hosts and greps every written file for the list above.
  check: `out=$(node --test --test-reporter=tap --test-name-pattern="^leftover" test/install.test.mjs) && echo "$out" | grep -Eq "^ok [0-9]+ - leftover"`
- [x] 6. README section "Codex and OpenCode" (install, what works, what is missing, the unconfirmed points, the
  `/hooks` trust step, turning the gate off) and a DETAILS.md section; version 0.13.0 in plugin.json and the badge.
  check: `grep -q "Codex and OpenCode" README.md && grep -q "version-0.13.0" README.md && grep -q "Codex and OpenCode" docs/DETAILS.md && grep -q '"version": "0.13.0"' plugins/starter/.claude-plugin/plugin.json`

## Probe

Neither Codex nor OpenCode is installed here, so the change cannot run in its real host. The probe runs the
installer for real against a throwaway home `<tmp>` (`--home <tmp>`, `CODEX_HOME` and `XDG_CONFIG_HOME` unset):
install codex, then opencode; list the files; print the AGENTS.md block, hooks.json, one agent per host, one skill.
Then, in a temp git repo, run each installed hook command from hooks.json as written: `start` with a SessionStart
payload, a 60-line change, `stop` with a Stop payload (expect the block JSON); `mark` with agent_type `reviewer`,
`stop` again (expect nothing). Then uninstall both and expect `<tmp>` empty. Nothing outside `<tmp>` and the temp
repo is touched. The log says "not run live in Codex/OpenCode".

## Log

- gather: research of Codex 0.179.0 and OpenCode 2.6.6 docs (two passes on Codex); user decided installer,
  groundwork- prefix, Codex review gate, OpenCode via instructions, name stays agent-groundwork.
- plan: docs/plans/multi-harness.md, 3 rule cards, 6 items
- plan-review: 14 findings, all settled in the plan (shared host-neutral skills and root, checks fail on zero
  tests, mark lifecycle, gate boundaries, JSON equality, command format, leftover list, probe start payload);
  3 lead defaults listed under Decisions for the user.
- plan-review: user approved the plan and rule cards RC01-RC03 (2026-12-21)
- build: writer, items 1-6, plan-check PASS 6/6 · rules 3/3; install tests 15/15, scripts tests green
- code-review: 3 rounds (5, 2, 1 findings); rounds 1-2 fixed with tests; round 3: one minor finding (empty host record after a failed install keeps shared files); asked the user
- code-review: user chose to fix the round-3 finding and go on to the probe (2026-12-21)
- code-review: round-3 finding fixed with test multi-harness/RC02; repro rerun: only <tmp>/.codex left; install tests 21/21
- probe: not run live in Codex/OpenCode (neither installed). Ran for real against a temp home: `install.mjs codex|opencode --home <tmp>` wrote 24 files (root, 5 skills + openai.yaml, 3+3 agents, AGENTS.md block, hooks.json, opencode.json instructions); the three hooks.json commands run as written in a temp git repo: start exit 0; stop after 3 files/60 lines -> {"decision":"block",...reviewer...}; mark agent_type reviewer; stop -> no output; uninstall both -> <tmp> empty. plan-check PASS 6/6 · rules 3/3.
- review (user-approved round 4, removeShared): no findings; 5 break attempts in temp homes (user files under the root, user data/, failed install beside another host, refused install, junction in place of data/) deleted nothing of the user's
