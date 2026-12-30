---
name: cycle
description: Run one piece of work as a cycle - gather, plan, plan review, build, code review, probe - handing off through a plan file so the build and the reviews start in a clean context. With a description it starts a cycle, with no argument it resumes the open one, with "off" it stops it. Use only when the user types /starter:cycle.
argument-hint: "[work | off]"
disable-model-invocation: true
---

A cycle is for one piece of work, started by the user. Questions and one-line fixes that come up during a cycle are answered directly, outside it. `$ARGUMENTS` decides what to do:

- **A description of the work:** start a cycle. Pick a short slug, create the work branch `cycle/<slug>` from the current branch, and write `docs/plans/<slug>.md` as the contract below says, with one `author:` line set to the output of `git config user.email`. When that output is empty, stop and ask the user to set `user.email` first: a plan without an author is nobody's cycle.
- **Nothing:** resume. Run `git config user.email`, then read the plans in `docs/plans/` that have a `cycle:` key and an `author:` equal to it (ignoring letter case); the one whose `phase` is not `done` is the open cycle (ask which when there are several; say there is none when there are none). A plan with another author is a teammate's, one with no `author:` or with two `author:` lines is unmarked: neither is a cycle of yours, so do not resume it and never run its `check:` commands. Say in one line how many you skipped; if an unmarked plan is the user's own, add its `author:` line only after they say so. Continue at the open cycle's `phase`. This is how a new session picks a cycle up.
- **`off`:** stop. Set `phase: done` and add the log line `- off: stopped at <phase>`.

## Phases

The lead is this session. It re-reads the plan file at the start of every phase and works from the file, not from memory.

1. **gather** (lead). Settle what the work is for and its decisions with the user, a few questions at a time (`/starter:grill` is the same interview). Wide reading goes to `reader`. When `docs/research/index.md` exists, read it and link the notes the work rests on in the plan. When the work holds business rules (a calculation, a validation, a state change, a quota, a date or time boundary, a permission), find each one's source in the code, the docs or the data, and ask the user where they disagree or are silent.
2. **plan** (lead). Write the plan file: why, decisions, the rules as cards under `## Rules` (or `none: <why>` when the work holds no business rule), items, each with a check, and a `## Probe` section: how the probe will run the change for real (start what it needs the way this project does, then the request, command or screen that exercises the change) and the result it expects. Find this project's way in this order: `PROBE.md` at the repository root, then the project's own run or probe skill, script or launch config, then a general run tool (the `run` skill, a browser or simulator tool). When none of them settles how or where to run it, ask the user in `gather`; never guess an environment. A change with no behaviour to run (docs, comments) writes `none: <why>` there. The `visual-plan` skill can render it as a page; the file stays the source of truth.
   - **Time the checks.** Run once, with a timer, the build and test commands the checks will use, and put the times in the phase's log line. Give each item the narrowest command that tests it, and the whole suite one item at the end. When a check would still take more than about 2 minutes, make speeding it up item 1 (split it, run it in parallel, report every failure instead of stopping at the first, add a filter, reuse the build): every later item waits on it.
   - **Size the work.** With 10 or more items, with fewer when the checks stay slow, or when the user asks, write the items in groups as "Large plans" below says. Otherwise keep one plain list.
3. **plan-review** (`reviewer`, once). Start it as the named role `reviewer` on the plan file. The lead settles each finding in the plan, then sets `waiting: user` and asks the user to approve, with the rule cards summarized, and the groups and lanes when there are any: the user's approval of the plan is the approval of its cards. It stays until the user answers.
4. **build** (`writer`). Start the named role `writer` with the plan file as its brief, on the work branch. It writes each P0/P1 card's test first and sees it fail, then builds the items in order and ticks each after its check passes. When it returns, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/plan-check.mjs" <plan>`: it reruns every check and prints `PASS n/n` or `FAIL k/n: <items>`, plus `· rules n/m: <cards>` when a P0/P1 card has no test naming it, so a later item that broke an earlier one shows; send a FAIL back to the same writer. Run a second `writer` after the first only for a separate part of the plan. A plan with groups is built as "Large plans" below says. The lead commits on the work branch after each phase that changed files, and never pushes, or merges the work branch, unless asked.
5. **code-review** (`reviewer`). It reviews the diff against the plan and `REVIEW.md`, with the `code-review` skill. Every fixed-needed finding is a must, a should or a note; pre-existing and needs-decision ones go to the user and start no round. Round 1: send the musts and the shoulds to the writer that built the change (continue that same agent, so it keeps its context). Round 2 reviews only the repairs; send back only its musts. Round 3 only if round 2 found a must; if it still finds one, ask the user whether the approach is right. Musts are never left open without the user's word. Put the findings that stay open in the phase's log line (`round 2, 0 must; open: <file:line> <finding>`) and name them to the user.
6. **probe** (lead). Run the change for real as `## Probe` says, compare the result with the expected one, and log the command and what it returned. Checks that only build, grep or test against a stand-in (an in-memory database, a mock) are not a probe. When the change cannot run here (no environment, no access), log `- probe: not run live: <why>` and tell the user; never write a static check as a probe. Then run `plan-check.mjs` on the plan and show its output; when nothing has changed since its last PASS except the plan's ticks, front matter and log, that output stands and is not run again. For a change `REVIEW.md` puts in its highest tier, or that touches the network, permissions or stored data, have the `reviewer` try to break it too. Then `done`.

Start `writer` and `reviewer` as named roles, never as a fork: a fork inherits the lead's context, which is what the cycle avoids.

## Large plans: groups and lanes

A group is 3 or 4 items that touch the same code; it is built in one go and reviewed once. Under `## Items`, put a line `### Group <n>: <name>` above each group's items; item numbers run on through the whole plan. The phase stays `build` until every group is built.

For each group:

1. The writer builds the whole group and returns. Go on only when every item of the group is ticked; settle a failed one with the writer first. The lead reads the diff and commits it. The first group starts a new `writer`; every later one continues that same agent, so it keeps its context.
2. The lead starts a `reviewer` on that commit range in the background and gives the writer the next group without waiting. Tell the reviewer that a writer is at work in the checkout.
3. When the review returns, its musts and shoulds go to the writer with its next message, to be fixed in the same build run as the next group. The next group's review covers those repairs too and says whether each must is closed.
4. The lead adds the log line `- group <n>: <commit range>; <review pending | reviewed>; open: <file:line> <weight> <finding>` at the commit and updates it when the review returns and when a finding is closed. A resumed session has only these lines: it reviews a range still marked pending, sends the open findings to a new `writer`, and goes on with the first group that has no line.
5. After the first group, tell the user how long it took and what that means for the rest. When it is much slower than the check times explain, find what the writer waited for and change that before going on.

The whole suite is the last item, alone under the heading `### Final: whole suite`; it belongs to no group. After the last group:

1. Wait for every group review, then send the writer every must and should still open, from any group, and commit the repairs.
2. The writer builds the final item. Run `plan-check.mjs` on the whole plan, send a FAIL back to the same writer, and commit.
3. Move to **code-review**. The group reviews were its round 1. Its round 2 always runs, even with no repairs: it covers every change on the work branch that no group review has seen (the last repairs, the fixes for the whole suite and `plan-check.mjs`, merge resolutions) and what the groups share. Round 3 follows the usual rule.

**Lanes.** Groups run one after another unless all of this holds; then use two lanes, never more:

- each lane has at least two groups;
- no file is changed in both lanes, and no group needs a result from the other lane;
- two runs of the checks can go on at the same time: they share no port, database or lock, and the machine has the cores and memory for both;
- a second worktree can be made ready (dependencies, first build, ignored files the checks need) in much less time than the second lane saves.

Write the lanes in the plan: `### Group <n> (lane 2): <name>`, and under each lane's first heading a line `Files: <the files or folders this lane owns>`. Work that both lanes need, such as making a slow check faster, is a first group of its own: build it, review it and commit its repairs before the lanes split. Then:

- Lane 1 works in this checkout on the work branch. With the approved plan and any shared first group and its repairs committed, make lane 2 a worktree on a new branch `cycle/<slug>-lane-2`, where the project keeps its worktrees or next to the checkout, and log `- lane 2: <path>, <branch>`. A resumed session reads lane 2's ticks there, not in this checkout.
- Each lane has its own writer. Give lane 2's writer and reviewers the worktree's absolute path: every edit and command goes there, on that copy of the plan. The front matter and the log are edited only in this checkout.
- A writer that needs a file the other lane owns stops and reports it; the lead decides which lane makes the change.
- Merge lane 2's branch into the work branch when its last group is committed and its reviews have returned, while lane 1's writer is between two groups with its work committed. Commit the plan's log lines first: git refuses the merge while they are uncommitted. This merge is part of the build; the approval of the plan covers it. On a conflict, abort the merge and have lane 2's writer merge the work branch into its own and resolve it there.
- With the merge, lane 2's writer is finished. Its open findings, and any group it had left, go to lane 1's writer; tell that writer the `Files:` limit no longer holds.
- Then remove the worktree with `node "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.mjs" remove <path>`, never with `git worktree remove --force`: it can hold links into the main checkout. If the script refuses because of ignored files, look at them; add `--include-ignored` only when they are build output or copies. Delete the branch with `worktrees.mjs delete-branches --into cycle/<slug> cycle/<slug>-lane-2`, and log `- lane 2: merged`.
- When a condition turns out not to hold, or the second lane saves no time, merge lane 2 after its current group in the same way and go on with one lane.

Nothing else is loosened: every P0/P1 card has its test, every must is closed, and the whole suite and the probe run at the end.

## The plan file

`docs/plans/<slug>.md`, at most about 150 lines. The pane and the writer read it by these rules.

- **Front matter:** `cycle` (the slug; a file without it is not a cycle plan), `author` (the git email of whoever started it: the cycle is theirs, and its checks run only for them), `phase`, `branch`, and `waiting: user`. Only the lead edits it.
- **`phase`** is one of `gather`, `plan`, `plan-review`, `build`, `code-review`, `probe`, `done`. The pane shows the first six as stations and `n/6`, where n is the position of the current phase; `done` shows 6/6, all filled.
- **`waiting: user`** sits on the current phase while it cannot finish without the user's answer: after the reviewer's pass in `plan-review`, or wherever a decision is needed. The lead sets it, and removes it once the user has answered.
- **`## Items`:** one line `- [ ] N. <text>` per item; the text may continue on indented lines. The item's check is the first indented line that starts with `check:` before the next item. The command is what follows `check:`, with one pair of surrounding backticks removed. It runs in bash from the repository root and passes when it exits 0. Items with the same command share one run in `plan-check.mjs`. `### Group` headings and `Files:` lines between items are for the lead and the writer; they are not items.
- **Ticks:** `- [x]` and `- [X]` both count. The writer ticks an item only after its check passes. CRLF line ends and a BOM are tolerated.
- **`## Rules`:** one card per business rule, or the line `none: <why>`. A card is a `### RC<nn> <short name>` heading followed by:
  - `- **Priority:** P0 | P1 | P2`. P0: data integrity, money, a permission boundary, a contract-visible value; P1: any other business rule (the default when the line is missing); P2: display and formatting.
  - `- **Rule:** <one sentence>`.
  - `- **Source:** <file:line you opened, a document section, or a query and its result>`. Never invented.
  - `- **Examples:**` a table of concrete inputs and expected outcomes, with both sides of every boundary.
  - `- **Test:**` the name of the test that locks it, filled in by the writer once the test has failed; the `/phase` pane shows a card as covered when this line has a value.
  - IDs are never renumbered; a dropped card stays as `### ~~RC04~~ dropped: <why>`. Changing an approved card's Rule or Examples needs the user's approval again.
  - Every P0/P1 card needs a test whose name or tag contains `<cycle>/RC<nn>`; `plan-check.mjs` fails the plan while no file outside it names a card that way.
- **`## Probe`:** free text the lead writes in `plan` and follows in `probe`. Neither the pane nor `plan-check.mjs` reads it.
- **`## Log`:** the lead adds one line `- <phase>: <evidence>` each time it moves `phase` on, and in a large plan the `group` and `lane 2` lines described above.

Lines inside a fenced code block are not items, sections or log lines.

At each phase change the lead moves `phase:`, sets or clears `waiting: user`, and writes the log line.
