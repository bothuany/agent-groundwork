# agent-groundwork: the details

The [README](../README.md) is the short version. This page keeps the numbers, the evidence and the fine print. Not every piece was measured before it shipped: what was, and what was not, is stated below.

## The numbers

Measured with the Harbor benchmark harness on Claude Code 2.1.312, headless (`claude -p`), with hidden tests. Samples are small; costs are Claude Code's API-equivalent `cost_usd`, not what a subscription bills. All of these runs are from before 0.10. The rules had their earlier wording then; 0.10 rewrote them and has not rerun these measurements.

| What we measured | Without | With the starter |
|---|---|---|
| Sonnet 5.5 runs `code-review` in SWE-bench Pro sessions | 4/8, then 0/4 (rule only) | **3/3, then 3/3** of sessions over the threshold (rule + review gate) |
| Opus 5.5 follows the scoped review rule (review when over the threshold, skip when under) | — | **12/12** decisions correct |

### Fan-out: measurements of a feature removed in 0.10

Fan-out handed an approved plan to a workflow outside the main session. 0.10 removed it, with its skill and its workflow; its numbers stay here as history.

| What we measured | Without | With fan-out |
|---|---|---|
| Bugs the post-fan-out review confirmed and fixed, each reproduced and given a regression test | — | **16** across 3 runs (5, 5, 6) |
| Plan conflict found independently by all 3 runs and handed to the user | — | **3/3** |
| Fan-out with Sonnet workers on a 4-part plan of small parts (about 100–150 lines each) | one Opus session: $1.19, 271 s | **$1.89** (Opus main $1.23–1.33 + Sonnet workers $0.61–0.64), 311 s |
| The same plan in one Sonnet session | one Opus session: $1.19 | **$0.46**, 176 s, same 3/3 |
| A large plan (4 parts of 230–300 lines, 77 hidden tests): Opus main session's share of the cost | earlier fan-out: $1.02–1.50 | **$0.11–0.24** with the 0.7 workflow, 3/3 at 77/77 |
| The same large plan, whole run | plain Opus $2.00–3.15 · plain Sonnet **$0.89–1.29** | 0.7 workflow $2.61–3.05 (0.6: $3.02–4.12) |

All three solved the plan 3/3 (44/44 hidden tests). Fan-out with cheap Sonnet workers still cost about **1.6× one Opus session**. The workers wrote most of the code for about $0.62, but the Opus main session's coordination (contract, briefs, reading diffs, merging one part at a time, re-testing, review) read 1.26–1.41M tokens. That is more than the whole single Opus session cost. So from 0.3 to 0.7, fan-out only ran when at least two parts were large, and on this plan it stayed in one session 3/3 times. Since 0.8, parallel workers run only for plans too big for one session, and only with your OK. The cheapest arm was a plain Sonnet session, at about 40% of Opus's cost.

Since 0.6, the coordination itself runs in a workflow of Sonnet agents, so the Opus main session stops paying for it. 0.7 cut the workflow to as few agents as the job allows (a builder and a reviewer; workers and an integrator only for large plans), which took about 20% off 0.6's cost on the large plan. The whole run still costs a little more than a plain Opus session ($2.80 vs $2.41 on average) and about 2.5× a plain Sonnet session. So the workflow buys a nearly empty Opus main context and a fresh review, not lower total spend. **If cost is all you care about, run the plan in a plain Sonnet session.** See [the evidence](#the-evidence).

> **Correction:** the first published fan-out numbers ($2.28–2.50) had **Opus workers by mistake**. The benchmark harness pinned every subagent to the main model, which overrode the workers' `model: sonnet`. The numbers above come from a rerun with Sonnet workers, verified in each worker's transcript.

## What's inside

| Piece | Kind | What it does |
|---|---|---|
| **Working rules** | `SessionStart` hook, 590 words per session | Short rules: ask before assuming, check the docs, think along, research from sources, delegate wide reading, verify before saying done ([read them](plugins/starter/rules.md)) |
| **Review gate** | `Stop` hook, on by default | If the session changed enough code and `code-review` hasn't run, it asks Claude once to run it before stopping; a change that is not risky gets a one-line answer. It waits while a background subagent or workflow runs, and a `reviewer` inside a workflow counts as the review of what that workflow built |
| **`cycle`** | Skill (you run it) | Runs one piece of work through gather, plan, plan review, build, code review and probe, handing off through a plan file; off unless you start it |
| **`research`** | Skill (you run it) | Answers one question through `researcher` subagents and leaves linked notes in `docs/research/` |
| **Role agents** | `reader` (Sonnet, medium), `researcher` (Sonnet, high), `writer` (Sonnet, high), `reviewer` (Opus, medium) | Model and effort come from the `profile` setting (default `max`: these values) and the role fields; they are started by name and start clean |
| **`/phase`** | Mod command and pane | Shows the main session (model, effort, session age, context, rate limits, current tool) and, during a cycle, its phase, the running agent and the plan's finished items, or, during a research, its step and running researchers. It opens by itself when a cycle's plan file or a research note is first written, and in a later session if it was open and a cycle still is, `/phase` opens and closes it, and a pane you closed stays closed for that plan |
| **`visual-plan`** | Skill | Writes a plan in the plan-file format first; an optional visual page of it |
| **`grill`**, **`review-setup`**, **`probe-setup`**, **`architecture-setup`** | Skills (you run them) | Interview you about a loose idea; draft a short `REVIEW.md` for your repo; draft a short `PROBE.md` saying how the probe runs a change for real here; write architecture tests and project-specific Semgrep rules, each seen failing once, or start an empty repo with a chosen structure, a first feature and its import rules |
| **`clean-worktrees`** | Skill (you run it) | Removes clean, merged worktrees and branches, and never deletes through links into your main checkout |
| **`setup`** | Skill (you run it) | Sets what a plugin can't ship (optional add-ons) and turns the rules or the gate off, showing every change first |
| **`monthly-review`** | Skill plus a reminder when a review is due (at most once a day) | Runs `/insights`, checks its suggestions against your setup, applies at most two, prunes auto memory |

## Quick start

Needs **Node.js 18+** on PATH: the hooks and scripts run with `node`, and Claude Code's native installer doesn't include it. Without Node, the session-start hook shows an error each time.

```bash
claude plugin marketplace add bothuany/agent-groundwork
claude plugin install starter@agent-groundwork
```

The rules and the review gate work from the next session; nothing is written to your CLAUDE.md. Optionally, run `/starter:setup` in a session. It shows each change and asks before making it:

- **Old rules block:** versions before 0.8 copied the rules into `~/.claude/CLAUDE.md`. Setup removes that copy (with a timestamped backup); until then the plugin holds its own copy back, so the rules never load twice.
- **Optional add-ons** (all off unless you say yes): context7, i-have-adhd and ponytail. See [below](#optional-add-ons).
- **The rules and the review gate:** both on by default; turn either off here if you prefer.

New MCP servers show up after a restart.

## Commands

| Command | What it does |
|---|---|
| `/starter:setup` | Show and apply the setup above. `/starter:setup check` only reports the current state |
| `/starter:cycle <work>` | Start a cycle for one piece of work and write its plan file. With no argument it resumes the open cycle; `off` stops it |
| `/starter:research <question>` | Answer a question from its sources and keep the findings as notes in `docs/research/`. With no argument it finishes a note that was cut short |
| `/phase` | Open or close the pane: the cycle's phase, the running agent and the plan's finished items, or the research's step. It also opens by itself when a cycle's plan file or a research note is first written, and in a later session if it was open and a cycle still is, and stays closed for that plan once you close it |
| `/starter:clean-worktrees` | List worktrees and branches, propose what's safe to remove, ask, then remove it. Add `all-merged` to skip the question, or `--into <branch>` to measure "merged" against another branch |
| `/starter:monthly-review` | Run the monthly review. `off` stops the reminder; `on` brings it back |
| `CLAUDE_STARTER_REVIEW_GATE=off` | Turn the review gate off from settings (`off`, `0`, `false` or `no`) |

To turn the gate off for every session, add this to `~/.claude/settings.json`:

```json
{ "env": { "CLAUDE_STARTER_REVIEW_GATE": "off" } }
```

## How it works

### The rules, in one breath

- **Ask before assuming.** If a request is ambiguous in a way that changes the result, ask, at most 4 questions with a recommended option first. Don't ask what you can look up.
- **Check the docs, not memory.** Look up a third-party API before writing against it (context7, or the official docs), and say which version you checked.
- **Think along before you build.** When you explore an idea, it gives its own view, the strongest case against it and a different option, instead of jumping to a plan or code.
- **Research from sources.** Look in `docs/research/` first, open the primary source for what a decision rests on, keep the source apart from the conclusion, and say what was not found.
- **Delegate wide reading.** Reading across about 10 or more files goes to `reader`, which returns conclusions, not file dumps. Work that must start clean goes to a named role, never to a fork.
- **Verify before you say done.** Run the project's tests, type check and lint, and report failures word for word. Get a failing test or command before you fix a bug. Send risky changes (network, permissions, stored data) to the `reviewer`; a change that is not risky needs the project's checks and one line saying so. Every finding needs evidence, a finding that is one of a class is fixed in every instance, and findings carry a weight that decides [what is repaired and when the review ends](#what-gets-repaired-and-when-a-review-ends). Say plainly what wasn't verified.

### The cycle

![The cycle: six phases on one line, three of them in a clean context, all reading one plan file](../assets/cycle.svg)

`/starter:cycle <work>` starts a cycle for one piece of work; with no argument it resumes the plan whose phase is not `done`, and `off` stops it. It creates the work branch `cycle/<slug>` and commits there after each phase that changed files; it pushes or merges only when asked.

| Phase | Who | What happens |
|---|---|---|
| gather | lead | Settle what the work is for and its decisions with you, a few questions at a time, and find the source of each business rule; wide reading goes to `reader` |
| plan | lead | Write the plan file: why, decisions, the business rules as cards under `## Rules`, items, each with a check, and a `## Probe` section saying how the change will be run for real and what it should return, taken from `PROBE.md` when the project has one |
| plan-review | `reviewer` | One pass: every rule card has a source that exists and examples on both sides of each boundary, every item has a check that can run and tests the item, `## Probe` runs the change itself rather than a stand-in, the plan agrees with the code it names, nothing the goal needs is missing. The lead settles the findings, then waits for your approval |
| build | `writer` | Writes each P0/P1 rule's test first and sees it fail, then builds the items in order from the plan file, ticking each after its check passes; then the lead reruns every check with `scripts/plan-check.mjs` and sends a failure back to the writer |
| code-review | `reviewer` | Reviews the diff against the plan and `REVIEW.md`; musts and shoulds go back to the writer that built the change, after the first round only musts ([the rounds](#what-gets-repaired-and-when-a-review-ends)) |
| probe | lead | Runs the change for real as `## Probe` says and logs the command and its result (or logs `not run live` with the reason and tells you), then reruns every check; for a high-risk change the reviewer also tries to break it |

**Slow checks and large plans.** In measured runs of one large piece of work, 85 to 90% of the writer's time went to waiting for builds and tests, so the cycle shortens the wait first and changes its shape only for large plans:

- **Every cycle:** the lead times the checks while planning and makes a slow one item 1 to fix. The writer writes a batch before it builds, and reruns only what failed. `plan-check.mjs` runs a command that several items share once.
- **Groups:** with about 10 or more items, or fewer with slow checks, the lead writes the items in groups of 3 or 4. You see them when you approve the plan. Each group is built in one go, committed, and reviewed once in the background while the next is written; the findings are fixed in the next group's build. After the first group the lead tells you how long the rest should take.
- **Two lanes, only sometimes:** two writers work at the same time, the second in its own worktree, when their files don't overlap, neither needs the other, their checks can run side by side and preparing the worktree costs less than it saves. Never more than two: lanes compete for the same processor, so a build-bound job gains little from a third. The lead merges the second lane into the work branch before the whole suite runs, and a last review covers everything the group reviews did not see. How much time lanes save has not been measured.

The plan file is `docs/plans/<slug>.md`, at most about 150 lines. The skill, the writer and the `/phase` pane read it by one contract:

- **Front matter:** `cycle` (the slug; a file without it is not a cycle plan), `author` (the git email of whoever started it), `phase`, `branch`, and `waiting: user`. Only the lead edits it.
- **Whose plan it is:** a plan is your cycle only when its `author` equals your `git config user.email` (letter case ignored). A teammate's plan, or one with no `author`, is not resumed, not shown in `/phase`, and its `check:` commands are never run by the writer. Two `author` lines count as none, and with no git email configured no plan is yours. This guards against running the wrong plan by mistake; it is not a security boundary, since `author` is plain text a pull request can set to your email.
- **`phase`** is one of `gather`, `plan`, `plan-review`, `build`, `code-review`, `probe`, `done`. `waiting: user` sits on the current phase while it cannot finish without your answer.
- **`## Items`:** one line `- [ ] N. <text>` per item. The check is the first indented line starting with `check:`; its command (one pair of backticks removed) runs in bash from the repository root and passes when it exits 0. A large plan has `### Group <n>: <name>` headings between its items.
- **`## Rules`:** one `### RC<nn> <name>` card per business rule (a calculation, a validation, a state change, a quota, a date boundary, a permission), or `none: <why>`. A card has a Priority (P0, P1 by default, or P2), the Rule in one sentence, a Source you can open (`file:line`, a document section, or a query and its result) and Examples with both sides of every boundary. Your approval of the plan approves its cards. Every P0/P1 card needs a test whose name or tag contains `<cycle>/RC<nn>`, in any language; `plan-check.mjs` fails while no file outside the plan names it.
- **`## Log`:** the lead adds one line `- <phase>: <evidence>` each time it moves the phase on. In a large plan it also logs each group's commit range, review and open findings, and where lane 2 is, so a new session can pick them up.

`/phase` opens a side pane that shows the cycle's phase, the running agent, the plan's finished items and, under the checks, one dot per P0/P1 rule card (filled once its `Test` line names a test). It opens by itself when a cycle's plan file is first written, and in a later session if it was open and a cycle still is, `/phase` opens and closes it, and a pane you closed stays closed for that plan. In a session of the Insilode IDE, which shows the plan over the terminal, a cycle does not open it: `/phase` does.

### Research

`/starter:research <question>` is the cycle's sibling: a cycle ends in a change, research ends in an answer. The question can be about the outside world or about the project itself (why something fails, what the data holds).

| Step | Who | What happens |
|---|---|---|
| scope | lead | Look in `docs/research/index.md` for an earlier answer, settle the question with you, write it into the note |
| read | `researcher` | One by default, two or three only for parts that don't need each other. Findings go into the note, each with its source |
| check | a new `researcher` | Opens the source of every claim the answer rests on and corrects what it does not say; with several parts it writes the answer from them |
| answer | lead | Reads only the main note's answer and open points, updates the index, runs `scripts/research-check.mjs` (broken links, unlisted notes) and answers you |

- **Why files.** The researchers return at most 200 words and leave the rest in the note, so your session does not fill up. [Anthropic's research system](https://www.anthropic.com/engineering/multi-agent-research-system) recommends the same; no measurement we found compares it with returning text.
- **It does not save tokens overall.** Every researcher pays for its own context. Anthropic reports about 15 times the tokens of a chat for its multi-agent system, which is why one researcher is the default.
- **Why a separate check.** A citation that opens does not prove the claim. The check lowers that risk; how much is not measured.
- **Why relative links.** GitHub does not render `[[wikilinks]]` in repository files, and [Obsidian reads markdown links too](https://help.obsidian.md/links).
- **In `/phase`.** The pane reads the step from the note: `draft` is scope or read, `read` is check, `checked` is answer. It shows only a research this session works on, because notes have no author and an unfinished one may be a teammate's. When a cycle is open too, the pane shows the one whose file was written last; an unfinished research nobody works on gives way to the cycle, and a finished one leaves with your next message.
- **For a one-off web report** that needs no note, Claude Code's own `/deep-research` is enough.

### Agent model and effort

The plugin declares nine string settings in `userConfig`, asked at install and shown as rows in `/config` (or `/plugin configure`), stored in settings.json under `pluginConfigs`:

- `profile`: `max` (default), `balanced` or `light`.
- `reader_model`, `researcher_model`, `writer_model`, `reviewer_model`: `profile` (default), `opus`, `sonnet` or `haiku`.
- `reader_effort`, `researcher_effort`, `writer_effort`, `reviewer_effort`: `profile` (default), `low`, `medium`, `high`, `xhigh` or `max`.

| profile | reader | researcher | writer | reviewer |
|---|---|---|---|---|
| max | sonnet · medium | sonnet · high | sonnet · high | opus · medium |
| balanced | sonnet · low | sonnet · medium | sonnet · medium | sonnet · high |
| light | haiku · low | sonnet · low | sonnet · medium | sonnet · medium |

**Precedence:** a role field set to anything but `profile` wins over the profile and stays when the profile changes; the setting wins over a `model` or `effort` the lead passes in the Agent call. Only `starter:reader`, `starter:researcher`, `starter:writer` and `starter:reviewer` are rewritten (a bare `reviewer` may be your own agent), in the `tool.call` hook, so the `/phase` card shows what really runs. If the settings can't be resolved the call goes through unchanged. The agent files keep the `max` values, so the roles behave the same when the hook doesn't run. `inherit` is not offered: the Agent tool's `model` parameter doesn't take it.

**Fallback:** the environment variables `CLAUDE_CODE_SUBAGENT_MODEL` (with `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`) and `CLAUDE_CODE_EFFORT_LEVEL` apply to every subagent, not per role, so they are only a fallback for setups where the plugin's hook does not run.

### Where 0.10 came from

0.9 kept one long lead session alive and routed work around it: a role policy, a lead edit budget, `/solo`. 0.10's direction, a cycle that hands off through a plan file so the build and the reviews start small, came from reading the author's own Claude Code session logs, not from a benchmark. The method is in `tools/measure/`; both scripts read the transcripts under the Claude config dir (`projects/*/*.jsonl` and their `subagents/` folders) and print aggregates only, no content:

```bash
node tools/measure/ctx.mjs --since 2026-11-01 [--cut 2026-11-12]
node tools/measure/sub.mjs --since 2026-11-01 [--cut 2026-11-12]
```

`ctx.mjs` reports the peak main context per session and what fills it, by tool, weighted by how often each part is re-read. `sub.mjs` reports what subagent steps re-read in their own contexts against what the same steps would have re-read in the main context at the moment of the spawn. `--since` is required; `--cut` adds a before/after split at a date of your choice. The numbers from the author's logs are not published here: they are one person's sessions, and they show where the context goes, not that the cycle is better. Run the scripts on your own logs to see yours.

### Review that runs when it matters, and findings that need evidence

The rules ask for an independent `code-review` of risky code (until 0.9.5: of any change over a size threshold). Opus follows that. Sonnet, in long sessions, often doesn't: once it named "credential handling" as the reason the rule applied, then skipped the review anyway. So a hook also asks, once, when a change crosses a size threshold; when the change isn't risky, Claude says so in one line and stops:

```mermaid
flowchart LR
    A[Session start] -->|snapshot the tree| B[Claude works]
    B --> C{Stop}
    C -->|a subagent or workflow still runs| W[Wait, let it stop]
    C -->|code-review ran| D[Move the base, let it stop]
    C -->|under threshold| D
    C -->|over threshold, no review| E[Ask once: run code-review]
    E --> B
```

- **When it fires:** 2+ code files with 15+ changed lines in total, or more than 50 changed code lines, since the last review. Committed changes count too.
- **What doesn't count:**
  - tests (`test/`, `tests/`, `__tests__/`, `spec/`, `testdata/`, `fixtures/`, `e2e/`, `*.test.*`, `*.spec.*`, `*_test.*`, `test_*.py`, `conftest.py`, `*Test.java` and similar);
  - docs (`docs/`, `.md`, `.rst`, `.txt` and similar);
  - lockfiles and build output (`package-lock.json`, `*.lock`, `go.sum`, `dist/`, `build/`, `*.min.*`, snapshots);
  - pure renames and whitespace-only changes;
  - anything under `.claude/`.
- **It waits for background work.** While a background subagent or workflow runs, its files are half-written, so the gate says nothing and asks once when nothing runs any more. It reads `background_tasks` from the Stop hook's input; a Claude Code version that doesn't send it is asked as before. In one two-day session with background workflows, 46 of 48 asks had come while such work was running.
- **What counts as a review:** Claude calling `code-review`, a `reviewer` subagent, or you typing `/code-review`. A `reviewer` inside a workflow counts too, for what that workflow built: not when an agent that can edit was still at work after it started, and not when the lead or another subagent also changed code. Other review commands, such as `/ponytail-review`, don't.
- **It asks once per change set.** After a review, or a one-line answer such as "docs only" or "not my change", the base moves forward, so follow-up fixes don't trigger another round.
- **It ignores what isn't the session's work:** pulls, merges, resets, checkouts to another commit, turns with no file-changing tool call, and whatever was already in the tree when it first saw the session. Creating a branch doesn't count, so Claude's own work is still asked about after it branches.
- **It costs little and fails silent.** It adds no context unless it blocks, it keeps its own git index and object store and never writes into your `.git`, it skips untracked files over 2MB, and any error lets Claude stop.

Finding a bug isn't enough; acting on it matters. On one SWE-bench Pro task (vuls), all 8 earlier failures broke on the same filename-parsing edge case. Replayed offline, `code-review` named that exact case in **4 of 8** diffs. Under the gate, one run fixed it and passed, the first pass in 9 trials. In the next run, the review named the bug word for word, and the agent dismissed it because "the cases in the task ... parse correctly". Since 0.5.0, every finding gets one of three outcomes (a wording change; its effect isn't measured yet):

- **Confirmed:** reproduce it with a command or a throwaway test, then fix it.
- **Dismissed:** only with evidence, meaning the line you read or a command you ran and its output.
- **Unverified:** only when checking takes more than a few minutes or needs your decision.

"The examples pass" and "it was like that before" don't count as evidence.

### What gets repaired, and when a review ends

Reviews are cheap and repairs are not. In one two-day session whose workflows repaired every finding, the reviews took about 4% of the agents' time and the repairs about 41%. The first round found 107 musts in 36 changes, the second 13 in 12, the third 3 in 12. (One person's session, not a controlled comparison.) So since 0.13.1 every finding the change caused has a weight; a pre-existing one, or one that needs your decision, is listed for you and starts no round:

| Weight | Meaning | Repaired |
|---|---|---|
| must | In a case that will really happen: a wrong result, lost or exposed data, a crash, a broken caller or build, something asked for that is missing | In every round |
| should | A real defect with a small reach or an easy way around it, or risky code without a test | After the first round only |
| note | Anything else worth a line | Never; it is only listed |

The second round looks at the repairs only. A third runs only when the second found a must, and when the third still finds one, the lead stops and asks you whether the approach is right. What stays open is listed for you. The effect of this on quality and cost isn't measured yet.

### Fan-out, as a workflow (removed in 0.10)

Fan-out and its workflow were removed in 0.10. This section and the measurements above describe what it did while it existed. For an approved plan with 3 or more parts, Claude could suggest `/starter:fan-out`; it started only when you agreed, or when you typed it. It handed the plan to the plugin's `fan-out-run` [workflow](https://code.claude.com/docs/en/workflows). The main session checked that the tree was clean, created a `fan-out/<slug>` work branch, started the workflow, and read the result. Everything else ran in workflow agents whose models were fixed by design:

| Step | Who | Model |
|---|---|---|
| Build the whole plan with tests; or, with parallel approved, commit the shared contract and write one brief per part | builder | Sonnet (high effort) |
| Parallel only: one worker per part in its own git worktree | workers | Sonnet (effort by part: low, medium, high) |
| Parallel only: merge the branches one at a time with fast checks after each merge (an out-of-list file is a warning it judges; a small failure it fixes; otherwise only that merge is rolled back), run the full checks once, remove merged worktrees with the safe script | integrator | Sonnet |
| `code-review` at high effort on the whole change, then reproduce and fix, dismiss with evidence, or mark needs-decision or not-checked each finding (parts that did not land go to missing, not findings); build the plan table (item, `file:line`, test) | reviewer | Sonnet |

Every workflow agent pays its own start-up (about $0.10–0.25; about 70k tokens of context on a machine with many skills and MCP servers), so most plans run with two agents. Parallel workers are for plans too big for one session: above about 1500 non-test lines, or when the plan clearly won't fit one context. Then Claude asks once, with a cost estimate, before using them. A real 10-part run took about 2.9M tokens and 1 h 50 min, and four of its workers each reached 480–650k tokens of context for one part. Before a parallel run, Claude checks that workers will branch from your HEAD (`worktree.baseRef: "head"`) and offers to fix that for this project. A build whose checks failed, or that committed nothing, isn't reviewed.

Why a workflow: the measured cost of the earlier fan-out was the Opus main session coordinating every brief, diff, merge and re-test, not the workers. In a workflow that coordination runs in Sonnet agents and the main context only holds the final result.

**Headless use:** `claude -p` stops background work after 10 minutes of idle waiting, which kills a long workflow. Set `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` (for example `3000000`, or `0` for no cap).

### Cleanup that never deletes through a link

Worktrees often hold symlinks, or NTFS junctions on Windows, into the main checkout's `node_modules`. Git for Windows deletes through a junction on `git worktree remove --force`. `clean-worktrees` unlinks every link first (the link, never its target), and refuses a worktree that:

- has uncommitted or untracked files;
- has a git status it can't read;
- is detached with commits that no branch holds;
- is locked by a running session, unless you force it;
- holds gitignored files, unless you allow it after seeing the list;
- is in use by another program (checked on Windows);
- is your main checkout.

"Merged" means merged into your local default branch (from `origin/HEAD`, then `main`, then `master`), so unpushed merges count. If none is found, it asks instead of guessing.

## Codex and OpenCode

`tools/install.mjs codex|opencode [--uninstall] [--home <dir>]` ports the rules, seven skills and the four role agents; the Claude plugin is unchanged. The README has the commands and the list of what is unconfirmed; this is how it is built.

- **One shared root.** `~/.agent-groundwork/` holds `scripts/` (plan-check, research-check, worktrees and review-gate, copied as they are: they import only `node:` modules), `rules.md`, `data/` (gate state) and `install.json`, which lists, per host, each file written and each entry added to a user file. The skills sit in `~/.agents/skills/groundwork-<name>/`, which both tools read. Uninstalling one host removes what only that host listed; the root and the skills go with the last host.
- **Host-neutral text.** One table in the installer rewrites the Claude-specific words in the skills, agents and rules: `${CLAUDE_PLUGIN_ROOT}` becomes the installed root, `$ARGUMENTS` "the text the user gave with the skill", `AskUserQuestion` "your harness's ask-the-user tool if it has one (`question` in OpenCode), otherwise ask in your reply and wait", `/starter:<skill>` "the `groundwork-<skill>` skill", and the `code-review` skill mentions "read the diff and the code it touches". The phase name `code-review` stays (plan files are read by the Claude pane and `plan-check` whichever host wrote them); it is the only place the word survives. The installer stops if any other of those words is left after the table; a test greps every installed text file for them. Installed skills carry `metadata: opencode/autoinvoke: false` (OpenCode hides them from the model) next to the `openai.yaml` Codex reads.
- **User files survive.** `AGENTS.md` gets one block between `<!-- agent-groundwork:begin -->` and `<!-- agent-groundwork:end -->`, in the file's own line ends, and comes back byte for byte on uninstall; `hooks.json` and `opencode.json` are parsed, our entries added (the ones whose command contains `/.agent-groundwork/scripts/`, or the `rules.md` path in `instructions`) and removed again; a file that exists only because of the install is deleted. Unbalanced markers, JSON that does not parse or a `hooks` that is not an object stop the install before anything is written.
- **The Codex gate has no transcript.** `review-gate.mjs --host codex --data <dir>` runs the same snapshot and size threshold as Claude's. A SubagentStart hook calls `mark`: a subagent whose `agent_type` matches `(^|:)reviewer$` sets `reviewed` in the session's state, and the next Stop treats it as a review, moves the base and clears it. The block reason names only the `reviewer` agent.

## What you'll see at session start

At session start the starter adds only its rules to the context. When something needs you, it shows one line that only you see:

| Notice | Why | What to do |
|---|---|---|
| `the working rules now come from the plugin itself` | An old copy of the rules (before 0.8) is still in your CLAUDE.md | Run `/starter:setup` to remove it |
| `unbalanced claude-starter markers` | An old block's begin or end marker was edited away | Delete the old block by hand; setup won't guess where it ends |
| `monthly review due` | Your newest `/insights` report is 30+ days old, or a memory index passed 150 lines or 20KB | Run `/starter:monthly-review`, or `off` to stop it. It shows at most once a day |

## Optional add-ons

All three are offered by `/starter:setup`, and none is installed without a yes.

| Add-on | What it brings | What it costs |
|---|---|---|
| [**context7**](https://github.com/upstash/context7) | Current library documentation as an MCP server, no key needed | Tool schemas, loaded on demand. Sends library names and topics to context7.com, so check that's allowed on a work machine |
| [**i-have-adhd**](https://github.com/ayghri/i-have-adhd) | A separate third-party plugin (MIT, pinned to v0.4.1) that shapes answers: next action first, numbered steps, no tangents | A SessionStart hook adds its instructions to every session |
| [**ponytail**](https://github.com/DietrichGebert/ponytail) | A separate third-party plugin (MIT, pinned to v5.3.3), "the laziest senior dev in the room": reuse what the repo has, standard library first, the smallest code that works, never cutting validation, security or tests. Adds `/ponytail-review`, `/ponytail-audit` and a cost band above the prompt | Its instructions load into every session through its own hooks. After each turn it writes a row (cost, tokens, tests) to `~/.config/ponytail/band/` on your machine; nothing leaves unless you set its webhook |

You can install the two third-party plugins directly, too: `claude plugin install i-have-adhd@agent-groundwork` or `claude plugin install ponytail@agent-groundwork`. Their claims and numbers are their authors', not measured here.

## The evidence

<details>
<summary><b>Rules vs no rules</b>: Opus 5.5, 4 small Node tasks × 3</summary>

| | No rules | Rules (0.2.0) |
|---|---|---|
| Success | 9/12 | 9/12 |
| `code-review` called | 0/12 | 12/12 |
| Edits made after the review | — | 0/12 |
| Cost per task | $0.13 | $0.25 |
| Agent time | 29 s | 52 s |

All misses came from one task, where both arms fixed the asked bug but missed a second, unasked contract bug. These were ceiling tasks: "no edits after review" doesn't show the review is useless, only that it was costly on small changes. That is why 0.4 scoped the rule. With the scoped rule on the same tasks, Opus made 12/12 correct decisions: 9 reviews and 3 skips.
</details>

<details>
<summary><b>Fan-out vs one session</b> (removed in 0.10): a 4-part plan of small parts, 44 hidden tests, × 3</summary>

**With Sonnet workers (0.5.1, the intended design):**

| Arm | Success | Cost per trial | Of which | Main-session input | Agent time |
|---|---|---|---|---|---|
| One session, Opus | 3/3 | $1.19 (1.16–1.23) | all Opus | 0.54–0.85M | 271 s |
| Fan-out, Opus main + Sonnet workers | 3/3 | $1.89 (1.84–1.97) | Opus $1.23–1.33, Sonnet $0.61–0.64 | 1.26–1.41M | 311 s |
| One session, Sonnet | 3/3 | $0.46 (0.36–0.58) | all Sonnet | — | 176 s |

The Sonnet session was run as `opusplan`, but headless runs never enter plan mode, so it ran entirely on Sonnet. Interactive `opusplan`, with Opus planning, isn't measured.

**Earlier runs (0.2.0 and 0.4), whose workers ran on Opus by mistake:**

| Arm (0.2.0) | Success | Cost | Agent time | Peak main context | Main-session input |
|---|---|---|---|---|---|
| One session | 3/3 (44/44 tests) | $1.21 | 289 s | 52k | 374k |
| Auto fan-out | 3/3 | $2.50 | 283 s | 62k | 1,207k |
| `/starter:fan-out` | 3/3 | $2.28 | 252 s | 58k | 976k |

Under 0.4, on the same plan:

- **Plain instruction:** it stayed in one session 3/3, at $1.14–1.16.
- **Forced with `/starter:fan-out`:** it fanned out 3/3 with 4 Opus workers, at $2.14–2.66.

The review after that 0.4 merge found 5, 5 and 6 bugs, each reproduced and given a regression test:

- a stack overflow at 200,000 rows;
- semver prerelease numbers above 2^53 comparing equal;
- float rounding at exact halves;
- inherited object properties read as columns.

It dismissed 1–2 per run with evidence, and handed the same spec conflict to the user in all 3 runs. The hidden-test score didn't move, because the hidden tests don't cover those edges.
</details>

<details>
<summary><b>Fan-out as a workflow (0.6, 0.7)</b> (removed in 0.10): a large plan, 4 parts of 230–300 non-test lines, 77 hidden tests, k = 3</summary>

| Arm | Success | Cost per trial (mean) | Opus main session | Agent time |
|---|---|---|---|---|
| Plain Sonnet session, no plugin | 3/3 at 77/77 | $0.89–1.29 (**$1.11**) | — | 2–5 min |
| Plain Opus session, no plugin | 3/3 at 77/77 | $2.00–3.15 ($2.41) | — | 3–7 min |
| **0.7 workflow** (builder chose fan-out 3/3, Sonnet review) | 3/3 at 77/77 | $2.61–3.05 (**$2.80**) | $0.11–0.24 | 10–12 min |
| 0.6 workflow (planner, workers, integrator, Opus review, Sonnet verifier, Haiku cleanup) | 3/3 at 77/77 | $3.02–4.12 ($3.49) | $0.09–0.26 | 11–16 min |
| Earlier fan-out (Agent tool, merges in the main session) | 3/3 at 77/77 | $3.39–4.03 | $1.02–1.50 | 7–14 min |
| Opus with the rules, no plugin | 3/3 at 77/77 | $2.77–3.26 | $0.83–0.97 | 6–10 min |

- "Plain Opus" isn't always a single session: in some runs Opus spawned subagents of its own, so its main-session share varies.
- Every arm solved the plan, so these runs compare cost, not quality. The hidden tests don't cover the edge cases the review fixes.
- 0.6.0 had a parse error in the workflow script (fixed in 0.6.1). A first round was cut off by `claude -p`'s 10-minute background wait. Several rounds hit the subscription usage limit. None of those runs are counted.

On the small plan (4 parts of about 100–150 lines, 44 hidden tests), the builder chose one session 3/3: 3/3 correct at $0.88–1.58 (mean $1.32), against $1.76 for 0.6, $1.19 for plain Opus and $0.46 for plain Sonnet.
</details>

<details>
<summary><b>Review gate</b>: Sonnet 5.5 on SWE-bench Pro (vuls, teleport, element-web, openlibrary), k = 1</summary>

| Run | Review ran when over the threshold | Solved | Cost (4 tasks) |
|---|---|---|---|
| Baseline, no starter | — | 1/4, 2/4 | $0.72, $0.82 |
| Rules (± plugin), no gate | 4/8, 0/4 | 1/4 per arm | $0.87–0.96 (first round) |
| Gate, first run | 3/3 | 3/4 | $1.12 |
| Gate, after fixes | 3/3 | 2/4 | $1.13 |

The gate reliably gets the review to run, at about +29% cost ($1.12 vs $0.87). With k = 1, the solved column is noise: the baseline alone moved from 1/4 to 2/4. Don't read it as a success-rate gain. openlibrary stayed under the threshold, so the gate never blocked there. On Opus small tasks the gate never had to fire, and no review ran twice.
</details>

<details>
<summary><b>Try-to-break: reviewer vs a Haiku swarm</b>: 5 seeded defects + 1 clean tree, k = 3 (k = 5 where split)</summary>

Each arm got a tree with a known defect it was not told about (four from this repo's history, one from vuls on SWE-bench Pro) or a tree with none (`bb7f221`), and had to report findings as runnable repros. The scorer ran every repro on the seeded, fixed and current trees. Opus led every arm.

| Arm | Seeded defect found | False positives per run | Cost per trial |
|---|---|---|---|
| A: the plugin's `reviewer` (one Opus pass) | **18/21** | ≤ 0.2 | $0.31–0.42 ($1.02 on the clean tree) |
| B: 4 Haiku breakers by surface + Sonnet triage | 10/21 | 0 | $0.33–0.59 |
| C: one Sonnet breaker | 4/21 | 0 | $0.10–0.16 |

- All three tie on the easiest entry (3/3). On the rest, B found the seeded defect in 1/5, 1/3, 4/5 and 1/5 runs, against 3/5, 3/3, 5/5 and 4/5 for A.
- B reported defects that A never did, in 2 or more runs. All of them are repros that also fail on today's code. The largest cluster (7 runs) doesn't reproduce: the gate stays silent in that repro even with no review call at all. The others need unusual setups (running a script through a symlink, `core.logAllRefUpdates=false`) and weren't verified.
- The pre-set bar for adopting B was: one more defect than A, at most 1 false positive per run, at most 2× A's cost. The false-positive and cost parts pass; the extra defect isn't shown. So the swarm stays out.
- k is 3–5, from one Opus build. A repro that fails on all three trees isn't proof of a defect unless it is run against a control.
</details>

### Not measured yet

- **Ask-first behaviour interactively.** Headless runs can't ask. In one manual check, with the rules Claude asked 2 questions before coding; without them it coded at once.
- **Interactive `opusplan`** (Opus plans, Sonnet executes). Headless runs only measured plain Sonnet.
- **The 0.5.0 evidence rule's effect** on acting on findings.
- **The review's catch rate** on seeded defects.

The fan-out items that stood here (Sonnet review against Opus review, a plan too big for one context) and the lead edit budget (3 files / 60 lines, a judgement call whose effect on delegation was never measured) went with those pieces in 0.10.

### Not measured in 0.10

0.10 was shipped on a reading of the author's own session logs (see [where 0.10 came from](#where-010-came-from)), not on a benchmark. These pieces have no measurement yet:

- **The cycle's effect on cost and quality.** No run compared a cycle with the same work done in one session.
- **Plan review by a model.** Whether a `reviewer` pass over the plan file finds the problems that would have cost a build is not measured.
- **The try-to-break probe without the reviewer.** The reviewer's probe beat a Haiku swarm and a single Sonnet breaker on seeded defects ([the evidence](#the-evidence)), but it has not been compared with a review that skips the probe.
- **The reviewer at medium effort.** 0.9 ran it at high; the drop to medium is for cost, and what it misses is not measured.
- **The reader on Sonnet.** 0.9 ran it on Opus; whether Sonnet's reports are as reliable is not measured.

The rules were rewritten in 0.10 too; the review-gate and rule-following numbers above are from the earlier wording.

## Context cost

| | In every session |
|---|---|
| Rules, injected at session start | 590 words (`wc -w` of `rules.md`); roughly 780 tokens, an estimate, not counted with a tokenizer |
| The role agents' descriptions and `visual-plan`'s description | not measured |
| Other hooks (session check, review gate) | 0, until the gate blocks |
| `setup`, `cycle`, `research`, `clean-worktrees`, `monthly-review` | 0 (user-only skills) |

`claude plugin details starter` doesn't count the hook-injected rules, and it does count the user-only skills, whose descriptions don't load. Add-ons bring their own: context7's tool schemas load on demand, and i-have-adhd and ponytail add their instructions to every session. Any token figure on this page that is not a transcript's own usage count is an estimate.

## Design choices

- **Few pieces, each one earning its place.** There are four role agents (`reader`, `researcher`, `writer`, `reviewer`), because a role has its own model and effort (set by the `profile` setting) and the type of a task is readable from its brief. There are still no generic "senior engineer" personas: they add context at every session and little behaviour.
- **Rules from the plugin, hooks only where rules fail.** The rules arrive with the plugin and leave with it, and their cost is fixed. The review gate exists because one model skipped the rule; nothing else is forced.
- **Questions come from the main session.** Subagents can't ask you, so open questions are settled before delegating.
- **Off by default.** The cycle starts only when you type `/starter:cycle <work>`, a research only with `/starter:research <question>`. Questions and small fixes are answered directly; a cycle is for a piece of work big enough to need a plan.
- **Small contexts, a durable plan.** The cycle hands off through a plan file instead of keeping one long lead session alive: the build and the reviews start in a clean context and read the file. The lead re-reads the file at every phase, so a compaction or a new session loses nothing.
- **Named roles, never forks.** A fork inherits the lead's whole context, which is the cost the cycle avoids. `writer`, `reviewer`, `reader` and `researcher` are started by name and start clean.
- **A check for every item.** An item is done when its command exits 0, not when someone says so. The writer ticks it after the check passes; `scripts/plan-check.mjs <plan>` reruns them all after the build and in the probe, prints `PASS n/n` or `FAIL k/n: <items>` (plus `· rules n/m: <cards>` for P0/P1 rule cards no test names), exits 0 only when all pass, and runs nothing in a plan that is not yours.

## Limits to know

- **Rules are probabilistic.** That's why the review has a hook. For any other rule you need guaranteed, use a hook in that project.
- **Claude's own merges count as outside changes.** A merge, pull, reset or rebase moves the gate's base even when Claude ran it.
- **Gate cost on big repos.** Each check runs `git add -A` into a private index and object store, skipping untracked files over 2MB, so many untracked files or Git LFS clean filters still slow it down. Turn it off with `/starter:setup` or the env setting above.
- **A plan is only as good as its checks.** The plan review looks at whether each check can run and tests its item; it cannot know that a passing check means the work is right. Likewise `plan-check.mjs` only finds that a file names each rule card; that the test fails without the rule is the writer's red-first run and the code review's to see.
- **A user-only skill's text and a compaction.** Whether `/starter:cycle`'s text survives a context compaction is unverified. Resuming with `/starter:cycle` and re-reading the plan file at every phase are the guard.
- **The gate cannot tell what a shell command wrote.** When a workflow with a `reviewer` ran and the lead changed code beside it through Bash only, the gate takes that change as reviewed. The same goes for a subagent that was already running or was continued, for the lead's edits from before an ask you interrupted, and for a builder that finished before the workflow stopped short of its own review.
- **The gate does not see a review that continues.** It counts a review when the `reviewer` is started or `code-review` is called. A second review round sent to the same reviewer (continuing that agent, as the cycle does) is not seen, so the gate may ask once more; Claude answers in one line that the review is running.
- **Removed skills.** `/starter:fan-out` and `/starter:diff-walkthrough` are gone in 0.10 for anyone who used them.

## Keep it sharp: the monthly review

The starter never writes skills or memories on its own: tools that do tend to pile up near-duplicates. Instead, `/starter:monthly-review`:

1. **Gets an `/insights` report.** It reuses one from the last 7 days. Otherwise it runs a new one, which took about a minute and about $1.50 for 130 sessions in our runs. If that fails, it asks you to run `/insights` yourself.
2. **Checks every suggestion** against the skills, hooks and CLAUDE.md files you already have. Each one is already covered, wrong for your setup, or worth doing.
3. **Applies at most two,** after you choose, so you can tell whether each one helped. A CLAUDE.md line goes where it's needed, a skill goes through `skill-creator` with a before-and-after eval, and a hook goes into the project.
4. **Prunes auto memory.** It proposes removing what's stale, duplicated or derivable from the code, and asks before deleting anything.

Claude Code deletes `/insights` reports after `cleanupPeriodDays` (30 by default), so "no recent report" is normal. Raise that setting if you want reviews to reach further back.

## FAQ

**Will it slow me down?**
Small changes: no. Below the threshold the review isn't asked for, and apart from the rules the hooks add no context. Larger changes get one review, which cost about +29% on our SWE runs.

**Can I use only part of it?**
Yes. Turn the rules or the gate off in setup, or never type the commands. Each piece works on its own.

**Does it work with Sonnet?**
Yes. That's why the gate exists: Opus followed the review rule on its own, while Sonnet needed the nudge.

**What happened to fan-out?**
Removed in 0.10, with its skill and its workflow. On the small plan, fan-out with Sonnet workers cost $1.89 against $1.19 for one Opus session, and on the large plan the whole workflow run averaged $2.80 against $1.11 for a plain Sonnet session; the numbers are kept [above](#fan-out-measurements-of-a-feature-removed-in-010). The cycle replaces it as the way to run a larger piece of work. Its effect on cost and quality is [not measured](#not-measured-in-010).

## Privacy

- The starter itself collects nothing and sends nothing.
- context7, if you add it, sends library names and topics to [context7.com](https://context7.com).
- ponytail, if you add it, keeps its task log on your machine unless you set its webhook.

## Uninstall

```bash
claude plugin uninstall starter@agent-groundwork
```

Then undo what setup wrote, if you want it gone. If you use `CLAUDE_CONFIG_DIR`, read that folder for `~/.claude` below.

- If you used a version before 0.8 and never ran setup since, delete the block between `claude-starter:begin` and `claude-starter:end` in `~/.claude/CLAUDE.md`.
- If an older version of setup set `worktree.baseRef` (before 0.10), remove it from the project's `.claude/settings.local.json` or from `~/.claude/settings.json`.
- If setup added them, run `claude mcp remove --scope user context7`.
- If you added them, run `claude plugin uninstall i-have-adhd@agent-groundwork` and `claude plugin uninstall ponytail@agent-groundwork`.
- Delete the `*.starter-backup` files.

## Tests

```bash
node --test test/scripts.test.mjs
node --test test/install.test.mjs
claude plugin test plugins/starter
```

The first runs every script against throwaway repositories and config directories; it never touches your own `~/.claude`. The second runs the plugin's hooks module (the `/phase` pane) in the mod test harness.

## Pairs well with

- [`feature-dev`](https://github.com/anthropics/claude-plugins-official): a guided explore → clarify → architect → build → review flow for larger features.
- [superpowers](https://github.com/obra/superpowers): a much more prescriptive workflow. "Verify before claiming done" comes from it.

## License

MIT
