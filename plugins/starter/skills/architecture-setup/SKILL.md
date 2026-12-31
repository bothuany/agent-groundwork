---
name: architecture-setup
description: Set up architecture tests and project-specific Semgrep rules for this repository - read how the code is really structured, ask about the decisions the code can't settle, then write rules into the project's own test suite with the current tool for its stack, each one seen failing once. In an empty repository it first helps choose a structure and builds a small first feature in it. Use when the user types /starter:architecture-setup, or asks to add architecture tests, enforce layers or module boundaries, stop architecture drift, start a new project with a clean structure, or write Semgrep rules for a project's conventions.
argument-hint: "[check | a layer, module or rule to start with]"
disable-model-invocation: true
---

You turn this project's architecture decisions into checks that fail when someone breaks them. The checks are the record: each rule carries its reason in its own message, and no separate architecture document is written.

With `check`, change nothing: report which decisions are enforced and where, which rules match no code, which frozen violations are gone and can be unfrozen, and which conventions have no check.

**A new project:** when the repository has no code of its own yet (empty, only docs, or an untouched scaffold) and the call is not `check`, follow [references/new-project.md](references/new-project.md) instead of the steps below. It says which of them it uses.

## 1. Read the project (in a large one, send a read-only subagent for the wide reading)

- The intended structure: `README`, `CLAUDE.md`, `AGENTS.md`, `CONTRIBUTING`, `REVIEW.md`, ADRs.
- The real structure: projects, packages or folders and which imports which. Count the imports that go against the intended direction, with file and line.
- Conventions the code already follows almost everywhere (suffixes, visibility, what sits next to what, one shared HTTP client, one money type, one clock), and the few places that don't.
- What is enforced already: compiler settings, project references, linters, analyzers, architecture tests, Semgrep, CI. Extend what is there; don't add a second tool for the same job.
- The stack's versions, the test framework, the command that runs the tests, and the CI file.

## 2. Pick the cheapest place that can hold each rule

Take the first one that works, because each step down costs more to write and gives its answer later. Don't write a test for what a step above already rejects.

1. **The compiler or type system:** project references, `internal`, package visibility, a branded type.
2. **A linter or analyzer the project already runs,** for a banned symbol or import.
3. **An architecture test,** for anything about who may depend on whom, cycles, naming, visibility, or files that belong together. Read [references/tools.md](references/tools.md) for the tool per stack and its traps.
4. **A Semgrep rule,** for how code is used inside a function: "HTTP only through our client", "no SQL text in a handler", "money is never a float". Read [references/semgrep.md](references/semgrep.md) first. The free edition sees one function at a time, so a layer rule never goes here.
5. **Review,** for what no tool can judge. List these at the end; don't fake them with a weak rule.

Then check the tool against today, not against memory or the reference files: read the current version from the package registry, and the current API from the official docs (context7 when available). Take the newest stable release that supports the project's language, runtime and test framework, and say which version you chose. If the project already pins one of these tools, stay on it and mention the newer one.

Keep the list short, usually 4 to 10 rules. Dependency direction comes first, since that is what erodes and is expensive to undo. Add a naming or visibility rule only when the code already follows it or the user wants it. A rule needs a reason that someone who breaks it would accept; "it is usual in Clean Architecture" is not one.

## 3. Ask, then show

Look up facts; ask for decisions. Use AskUserQuestion, at most 2 questions per call, your recommended option first, and put the evidence in the question ("`orders` imports `catalog/repository` directly in 1 file; the README says only through `index.ts`"). Worth asking:

- The docs and the code disagree, or two patterns compete: which one is the rule?
- A place breaks a rule: a mistake, or an exception that should be allowed by name?
- Existing violations of an agreed rule: freeze them, so only new ones fail (the default), or fix them now? Fixing changes production code, so do it only on a clear yes. Say in the question when freezing adds a comment to a production line, as `nosemgrep` does.
- A new dependency, or a new CI step: is it wanted? A tool that is only on this machine's PATH counts as new for everyone else.

Then show the plan as one table and wait for a yes before writing: the rule, why, where it is enforced, how many violations exist today and what happens to them.

## 4. Write

- **Put architecture tests in the project's own test suite,** in its test framework and style, so the usual test command runs them. Where the tool is a separate command, call it from one test or from the script the project already uses for checks. Split by kind when there are enough rules (layers, naming, visibility, co-location); one file is fine for a few.
- **The failure message is the documentation.** It says what is wrong, why the rule exists, and what to do instead. Whoever reads it, a person or an agent, should not need to open anything else.
- **An exception is named and explained,** as narrow as the tool allows: one type or file, never a whole folder to silence one case. Don't weaken a rule until it passes.
- **Frozen violations sit in the tool's own baseline** or in an explicit list next to the rule, are committed, and may only shrink. Where the tool stays quiet about an entry that is no longer needed, say so in the report, because the old violation could come back unseen.
- **Every Semgrep rule gets a test file** with at least one `ruleid:` and one `ok:` case.
- **Keep the test command fast.** Semgrep takes several seconds per start, so run it where the linter runs (a script and a CI step). Call it from a test only when the project has neither, and say how much time it adds.
- **CI:** if the test command covers everything, leave CI alone. Add a step only for what it doesn't run, and only if the user agreed.

## 5. Prove each rule

A rule that matches nothing usually passes, so green proves little. For every rule:

1. Run it on the current code: it passes, or reports exactly the violations you counted in step 1. A different number means the rule or the count is wrong; find out which.
2. Break it on purpose with a small violation in the real source, run it, and see it fail with your message. Where the code already holds a violation, unfreezing it is enough. The violation has to compile, or the build stops before the tests run. For a rule the compiler holds, the build error is the proof.
3. Undo the violation, and confirm with `git status` and `git diff` that only the intended files changed.

Then run the project's full test command and its other checks. If a tool can't run here, say so and mark its rules as unproven.

## 6. Report

A short table: each rule, where it lives, and the violation that made it fail. Then the frozen violations with file and line, the versions chosen, the command that runs everything, and the decisions left to review because no tool can hold them. Don't commit unless asked. Say that the set works best when a repeated review comment becomes a rule.
