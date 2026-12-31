# A new project

For a repository with no code of its own yet: empty, only docs, or a scaffold nobody has changed. There is nothing to read a structure from, so the user chooses one, and a first small feature gives the rules real code to hold from day one. Where this file and the skill differ (the number of rules, what you show before writing), this file wins.

## 1. Ask what the code can't tell

Read what is there (README, notes, an existing scaffold), and skip every question that it or the user has already answered. AskUserQuestion, at most 2 questions per call:

- What is being built, for whom, and the first thing it must do.
- Language and framework. Recommend one that fits the answer when the user has no preference.
- Who works on it, and how large it will get: a weekend tool, one team for years, several teams.
- What it depends on outside itself: a database, another API, a queue, files. Which of these may be replaced?

## 2. Offer two styles

Offer the two that fit best, your recommendation first, each with what it gives and what it costs in this project. The folders in the framework's own convention win over the names below.

| Style | Fits | Costs |
|---|---|---|
| Layered (`routes → services → repositories`) | A small API or service, mostly reads and writes of a few things | One change touches every layer; services grow large |
| By feature (`app → features/* → shared`) | A UI, or a product that grows by adding features | Two features that need the same thing: someone must decide where it goes |
| Hexagonal (domain with ports, adapters around it) | Real business rules, and outside systems that will change or must be faked in tests | An interface and a mapping for each outside system, from the first day |
| Modular monolith (modules with a public API, each with its own data) | Several teams, or parts that may be split off later | Boundaries drawn before anyone knows the domain are often wrong and expensive to move |

Don't sell a heavy style to a small job. For a script, a small CLI or a library with a handful of files, say that it needs no architecture tests yet, and stop at the scaffold and the first feature if the user agrees.

## 3. Show, then wait for a yes

One message: the folder tree with a line on what goes where, the first feature, the dependencies to add, the command that makes the scaffold, and the rules (what is forbidden, why, what to do instead). Write nothing before the user agrees.

Choose 3 to 5 rules, all about who may import whom:

- **Layered:** no layer skips the one below it, none imports upwards, the web framework stays out of the services, the database driver stays in the repositories and the file that opens the connection.
- **By feature:** the app imports a feature only through its public file, features don't import each other, a feature doesn't import the app, shared code imports neither.
- **Hexagonal:** the domain imports no adapter and no framework, adapters don't import each other, only the entry point puts them together.
- **Modular monolith:** a module is imported only through its public API, there are no cycles between modules, shared code imports no module.

No naming, visibility or Semgrep rules yet: they come from habits the code doesn't have. Name the place that puts the parts together (the app folder and the entry file, such as `src/main.tsx`) as the exception, since it imports from everywhere. Write the rules so that one violation trips one rule, and its message says one thing to do. A rule that keeps a framework out by name also names the packages it is built on: with only `fastapi` forbidden, `import starlette` passes.

## 4. Write

1. **Scaffold with the framework's own tool,** in its current version and without prompts (read its `--help`). Use the scaffold that is already there, if there is one. The tool may refuse a folder that has files, and its overwrite flag may empty it: then scaffold into a temporary folder outside the repository, named like the project because the tool writes that name into `package.json` and the page title, and copy over what is missing, never over the user's files. If the scaffold has no test framework, add the one its docs recommend.
2. **One small feature, end to end, with its test:** from the request or the screen to the storage, through every folder of the style. It is the example the next feature copies, so write it as you want the tenth one to look. Remove the demo code it replaces, and correct the scaffold's own README or `AGENTS.md` where they no longer match.
3. **No empty folders.** A folder appears with its first file. If a rule names a folder the first feature doesn't need, leave that rule out until the folder exists. A helper that is plainly not about the feature (storage, money) may start in the shared folder.
4. **The rules,** as "Pick the cheapest place" (which tool, which version) and "Write" in the skill say. There is nothing to freeze.
5. **Run the scaffold's own build, type check and linter too,** not only the tests. A test folder beside `src/` can break the build (`rootDir: ./src` in `tsconfig.json` rejects it until it is excluded), or be type-checked by nothing (`include: ["src"]`).

Leave out what nobody asked for: sign-in, Docker, logging, CI. Name them in one line in the report.

## 5. Prove and report

Prove every rule as "Prove each rule" in the skill says. In a new repository `git diff` shows little, so keep a copy of the file you break, or `git add` first if the user agrees, and compare after you restore it. A rule between two features or modules has only one to look at. Break it with a throwaway second one that imports the first, then delete it.

Report as the skill says. Add how to start the project, and when to run this skill again: once there are three or four features, for naming, visibility and Semgrep rules taken from what the code then does.
