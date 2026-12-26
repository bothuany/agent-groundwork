# Project-specific Semgrep rules

Checked 2026-12 by running 1.181.0 on Windows and against the docs for 1.190.0. Look up the current version on PyPI before you pin it; the npm package called `semgrep` is something else.

## What to write, and what not

A rule fits when a decision is visible inside one function: a call that must go through a wrapper, a type that must not hold money, text that must not appear in a folder. The Community Edition doesn't follow calls or files, so "a handler reaches the database" is an import rule for the architecture test, and "a handler contains SQL text" is a Semgrep rule. Leave out general security packs unless the user asks: they are a separate choice, with false positives and rules fetched from the internet.

First check that no analyzer the project already runs can do it. In .NET a banned symbol belongs in `BannedApiAnalyzers`, which knows types exactly.

## Layout

```
semgrep/
├── rules/<rule-id>.yaml
└── tests/<rule-id>.<ext>
```

Don't use `.semgrep/`: the older test command finds no tests in a hidden folder and still exits 0. The default ignore list skips `tests/`, so rule tests don't show up when the repository is scanned; it also means test code is not checked. A `.semgrepignore` of your own replaces those defaults.

```yaml
rules:
  - id: http-via-client
    languages: [python]
    severity: HIGH
    message: >-
      Direct `requests.$M` call. Use `app.client.http`, which sets the timeout and the trace header.
      For a real exception add `# nosemgrep: http-via-client -- reason`.
    patterns:
      - pattern: requests.$M(...)
      - metavariable-regex:
          metavariable: $M
          regex: (get|post|put|patch|delete|request)$
    paths:
      include: ["/src/**"]
      exclude: ["/src/client/**"]
```

```python
# ruleid: http-via-client
requests.get("https://x")

# ok: http-via-client
http.get("https://x")
```

- Write path patterns with a leading slash: 1.188 changed how `src/**` is anchored, `/src/**` means the same in both.
- To ban a type, use its bare name: `pattern: float` finds every annotation (also `float | None` and one with a default value) and every `float()` call, and skips strings and comments. Spelling out the forms one by one missed `rate: float = 1` in our run.
- Prefer a syntax pattern to `pattern-regex`: a regex also hits comments and strings.
- Test the near misses, not just the obvious pair: an alias, a keyword argument, the allowed wrapper itself, a similar name.
- A typed metavariable narrows a match to a type: C# and Java `(HttpClient $C).Send(...)`, Go `($C : *http.Client).Get(...)`, TypeScript `($C: HttpClient).get(...)`. TypeScript misses constructor-injected fields (`constructor(private http: HttpClient)`), so match `this.http.$M(...)` as well.
- C# in the Community Edition is documented only up to C# 7. Primary constructors and file-scoped namespaces parsed in our run, but a file with list patterns, raw strings and the `field` keyword was dropped with its violations, and the scan still said it completed successfully. In a C# project use an analyzer or an architecture test where either can hold the rule.

## Commands

```bash
semgrep scan --test --config semgrep/rules semgrep/tests --metrics=off
semgrep scan --config semgrep/rules --metrics=off --disable-version-check --error
```

On Windows set `PYTHONUTF8=1`. Without it non-ASCII text in messages is garbled, and the `--test` command crashes with exit 2 (`UnicodeEncodeError`) when its output is thrown away (`> /dev/null`); a pipe or a file is fine. If Semgrep isn't installed, `uvx semgrep@<version>` or `pipx run semgrep==<version>` needs no global install. `semgrep test` doesn't support separate rule and test folders, and `semgrep validate` needs the network.

## What passes silently

- **A rule without a test file** only warns, and the run still says "All tests passed". Compare the number of rules with the number of tests in the output.
- **`paths:` is ignored in test mode.** Prove the folders with a planted violation in the real source, and one in an excluded folder that must stay quiet.
- **Findings exit 0** without `--error`.
- **Parse errors and skipped files** are only in the scan summary. `Parsed lines` below 100% means code that wasn't checked (`--verbose` names it), and the number of files scanned has to match what the rule covers. Untracked files are scanned, ignored ones are not.
- **`--baseline-commit`** skips unstaged edits without saying so.

## Existing violations

One or two: `nosemgrep: <rule-id> -- reason` on the line, when the user agreed to keep it. Semgrep doesn't report a `nosemgrep` that is no longer needed. Many: run CI with `--baseline-commit <merge base>`, so only new findings fail (the checkout needs the full history).

## CI

Pin the version. No login or token is needed for local rules.

```yaml
  semgrep:
    runs-on: ubuntu-latest
    container: { image: "semgrep/semgrep:<version>" }
    steps:
      - uses: actions/checkout@<current major>
      - run: semgrep scan --test --config semgrep/rules semgrep/tests --metrics=off
      - run: semgrep scan --config semgrep/rules --metrics=off --disable-version-check --error
```

To call it from a test instead, spawn both commands with the repository root as the working directory, `PYTHONUTF8=1` and `--emacs --quiet` on the scan (one plain line per finding), use the project's own pinned Semgrep rather than the one on PATH, and compare the file names in `rules/` and `tests/` so that a rule without a test fails.

For another CI system, run the same two commands with a pinned install.
