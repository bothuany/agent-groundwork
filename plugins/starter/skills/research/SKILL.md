---
name: research
description: Answer one question through subagents that read the sources and write linked notes under docs/research, so this session keeps only the answer. With a question it starts, with no argument it picks up unfinished notes. Use only when the user types /starter:research.
argument-hint: "[question]"
disable-model-invocation: true
---

A cycle ends in a change; research ends in an answer. The question can be about the outside world (a tool, a practice, a market) or about this project (why something fails, what a table really holds, how two services behave together): the sources are then the code, the logs and the data. Work that ends in a code change is a cycle, not this.

`$ARGUMENTS` decides what to do:

- **A question:** go through the steps below.
- **Nothing:** read the front matter of the notes directly in `docs/research/`, list the unfinished ones (`status: draft` or `read`), and ask which to finish. When its `## Question` lists parts, look at the part files: do step 2 for each one that is missing or still `draft`, and go to step 3 when all are `read`. Without parts, `draft` goes to step 2 and `read` to step 3. When nothing is unfinished, say so and ask for a question.

This session is the lead. It settles the question, reads the finished note and talks to the user. It does not open the sources itself: that is what fills a session. A question that one or two lookups settle needs no research: answer it directly and write no note.

## Steps

1. **Scope** (lead). Read `docs/research/index.md` if it exists, and list the notes in the folder: an unfinished one is not in the index. When an unfinished note has this question, finish it as above. When a note already answers it, give that answer with its date and ask whether to refresh it; when one covers part of it, build on that note and don't start a second one. A checked note that gets new findings goes back to `status: draft` before any researcher starts, and so does each of its parts that needs more reading; steps 2 and 3 then run again for what is new. Then settle what the user has to decide with the answer, what is out of scope, and which sources matter, with AskUserQuestion, at most 2 questions per call, and only what changes the research. Write the note `docs/research/<topic>.md` as "The notes" below says, down to its `## Question`: it is the brief, and a new session can continue from it.
2. **Read the sources** (`researcher`). Start one `researcher` on the note, with the path of its file in the brief. Use two or three, side by side, only when the question splits into parts that don't need each other's findings; then list the parts under `## Question`, each with a link to its file, and give every researcher its own part. Each one costs a full context of its own, so say in one line how many you start and why. When they run in the background, tell the user and end the turn; go on when all of them have returned. If one failed or left its file at `draft`, continue that agent or start a new one for that part.
3. **Check** (a new `researcher`, never one that wrote the findings). Give it the note and ask for a check. It opens the source of every claim the answer rests on and corrects what the source does not say; when there are parts it then writes the answer from them. One check, no rounds: what it could not confirm stays in the note as open.
4. **Answer** (lead). Read only `## Answer` and `## Open` of `docs/research/<topic>.md`; its findings and parts are for whoever needs the detail. When the check left it unfinished, say so in the answer and leave it out of the index. Otherwise add or update its line in `docs/research/index.md`, run `node "${CLAUDE_PLUGIN_ROOT}/scripts/research-check.mjs"` and fix what it reports. Then tell the user the answer first, then how sure it is and what stays open, and link the note. Give your own recommendation when there is a decision to make, marked as yours. When the user wants to act on it, suggest a cycle (`/starter:cycle`) for it; its plan links the note.

Start every `researcher` as a named role, never as a fork: a fork inherits this session's context, and one that inherited the findings can't check them.

Follow-up questions in the same session go to the researcher that read those sources while it can still be continued, and what it finds goes into the same note, set back to `draft` first (with a part, the part and its topic). When the new claims carry a decision, run step 3 on them; otherwise leave the note at `read` and say it is unchecked. Commit nothing unless asked.

## The notes

Plain markdown in the repository, in the language of the project's docs. They open in Obsidian as they are, and nothing needs it.

```
docs/research/
  index.md            one line per topic
  <topic>.md          the question and its answer
  <topic>/<part>.md   findings of one part, only when the question was split
```

- **Names** are short kebab-case slugs that say the subject, never `README` or `notes`: the name is what a reader sees in a list or a graph.
- **Links** between notes, and to files in the repository, are relative markdown links with the extension: `[caching](./caching.md)`, `[limiter](../../src/limiter.ts)`. No `[[wikilinks]]`: GitHub shows them as plain text.
- **`index.md`:** `- [<title>](./<topic>.md): <the answer in one sentence> (<date>)`, one line per topic. Only the lead edits it.
- **`<topic>.md`:** front matter with `status` and `date` (YYYY-MM-DD, the day the sources were last opened), then:
  - `# <title>`
  - `## Question`: the question, the decision it serves, what is out of scope, and the parts when there are any.
  - `## Answer`: at most about 200 words, and how sure it is.
  - `## Findings`: one claim per bullet, each followed by its source: a URL, a `file:line`, or a command or query and what it returned. With parts: one line and a link per part instead.
  - `## Open`: what was not found, sources that disagree, claims resting on a weak source, what was not read.
- **`<topic>/<part>.md`:** the same front matter, a title, a link back to the topic, `## Findings` and `## Open`. Its `status` stops at `read`.
- **`status`** is `draft` while the sources are being read, `read` when the findings are complete, and `checked` after the check. The researcher sets `read`, the one that checks sets `checked`. A note that a later one replaces becomes `superseded`, with a link to the new one under its title, and leaves the index.
- **One home per fact:** a claim another note already holds is linked, not copied.
- **Nothing private:** the notes are committed with the repository, so they hold no secrets, personal data or raw log and customer records; describe what was seen instead.
