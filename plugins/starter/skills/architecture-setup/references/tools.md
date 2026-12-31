# Architecture test tools per stack

Checked 2026-12 against official docs and release notes. Versions move: read the current one from the registry before you install, and use this file for which tool and which trap.

Contents: [.NET](#net) · [Java and Kotlin](#java-and-kotlin) · [TypeScript and JavaScript](#typescript-and-javascript) · [Python](#python) · [Go](#go) · [PHP, Rust, Swift](#php-rust-swift) · [Anything else](#anything-else)

## .NET

**ArchUnitNET** (`TngTech.ArchUnitNET.<xUnit|xUnitV3|NUnit|MSTestV2|MSTestV4|TUnit>`, 0.13.5 or later). Not NetArchTest: its last release is from 2021.

First let the compiler do it: a missing `ProjectReference` is a compile error, but references flow transitively unless `<DisableTransitiveProjectReferences>true</DisableTransitiveProjectReferences>` is set. What it can't stop is an endpoint in Api using an Infrastructure class directly, because Api references Infrastructure for registration: that one needs a test.

For a banned API use `Microsoft.CodeAnalysis.BannedApiAnalyzers`, wired once in `src/Directory.Build.props`:

```xml
<PropertyGroup><WarningsAsErrors>$(WarningsAsErrors);RS0030</WarningsAsErrors></PropertyGroup>
<ItemGroup>
  <PackageReference Include="Microsoft.CodeAnalysis.BannedApiAnalyzers" Version="..." PrivateAssets="all" />
  <AdditionalFiles Include="$(MSBuildThisFileDirectory)BannedSymbols.txt" />
</ItemGroup>
```

Each line of `BannedSymbols.txt` is `P:System.DateTime.UtcNow;what to use instead, and why`. List every way in: for the clock also `DateTime.Now`, `DateTime.Today`, `DateTimeOffset.Now`, `DateTimeOffset.UtcNow` and `TimeProvider.System`. Freeze a hit, or exempt the one class that wraps the API, with `SuppressMessage` in `GlobalSuppressions.cs`: it covers the whole member, and a stale entry doesn't fail. `dotnet test` on a solution builds only the test projects and what they reference, so a project no test references needs `dotnet build` in CI for this rule to run.

Usual kinds: `LayerTests` (direction), `NamingTests` (handlers, validators), `VisibilityTests` (handlers internal and sealed), `ColocationTests` (a command and its handler in one namespace; plain reflection in a theory). In a modular monolith, forbid each module's internal namespaces to the others and leave the contract or public API namespaces out of the forbidden set. Exempting "any type that uses an integration event" would also exempt its illegal uses.

```csharp
using ArchUnitNET.Domain;
using ArchUnitNET.Fluent;
using ArchUnitNET.Loader;
using ArchUnitNET.xUnit;
using static ArchUnitNET.Fluent.ArchRuleDefinition;

static readonly Architecture Architecture = new ArchLoader().LoadAssemblies(DomainAssembly, InfrastructureAssembly).Build();
static readonly IObjectProvider<IType> Domain = Types().That().ResideInAssembly(DomainAssembly).As("Domain");
static readonly IObjectProvider<IType> Infrastructure = Types().That().ResideInAssembly(InfrastructureAssembly).As("Infrastructure");

Types().That().Are(Domain).Should().NotDependOnAny(Infrastructure).Because("...").Check(Architecture);
Classes().That().ImplementInterface(typeof(ICommandHandler<>)).Should().BeInternal().AndShould().BeSealed().Check(Architecture);
```

Traps:
- Next to plain reflection, `Type` and `Assembly` are ambiguous (`CS0104`): add `using Type = System.Type;` and `using Assembly = System.Reflection.Assembly;`.
- A subject that matches nothing fails, but an empty target (an assembly you didn't load, a mistyped namespace) and an empty slice pattern pass. Add one test that every layer contains types.
- `ResideInNamespace("X")` is exact; use `ResideInNamespaceOrBelow` or `ResideInAssembly(assembly)`.
- Generic types carry an arity suffix in their name (`Handler`1`), so `HaveNameEndingWith` fails on generic decorators: exclude their namespace by name.
- `const` and `nameof` leave no dependency, and Release builds drop some: run in Debug.
- `FreezingArchRule` freezes everything and passes when its store file is missing, in CI too. Pass an explicit path, commit the file, and assert in a test that it exists. Changing a rule's description may freeze it again.

## Java and Kotlin

**ArchUnit** (`archunit-junit5`). For a Spring Boot modular monolith with a package per module, **Spring Modulith** (`ApplicationModules.of(App.class).verify()`) covers module cycles and access to internals; keep ArchUnit for layers and naming. For Kotlin use ArchUnit for dependencies; Konsist (still beta) only for rules about Kotlin source.

`layeredArchitecture().consideringAllDependencies()`, `onionArchitecture()`, `slices().matching("com.shop.(*)..").should().beFreeOfCycles()`, with `@AnalyzeClasses(importOptions = ImportOption.DoNotIncludeTests.class)`.

Freeze with `FreezingArchRule.freeze(rule)`: create the store once locally with `-Darchunit.freeze.store.default.allowStoreCreation=true`, commit it, and set `freeze.store.default.allowStoreUpdate=false` in CI. Keep `archRule.failOnEmptyShould` on.

## TypeScript and JavaScript

| Repository | Tool |
|---|---|
| Nx workspace | `@nx/enforce-module-boundaries` (tags) |
| Angular without Nx | `@softarc/sheriff-core` |
| Feature-Sliced Design | `steiger` with `@feature-sliced/steiger-plugin` |
| Anything else | `dependency-cruiser`: layers, feature isolation, cycles, a built-in baseline |
| Rules wanted as test code | `archunit` (ArchUnitTS): empty matches fail, no baseline; barrels need `extendedDependencies: true` |

```js
// .dependency-cruiser.cjs
module.exports = {
  forbidden: [
    { name: 'no-circular', severity: 'error', comment: 'why', from: {}, to: { circular: true } },
    { name: 'feature-through-index', severity: 'error', comment: 'why, and what to do instead',
      from: { path: '^src/features/([^/]+)/' },
      to: { path: '^src/features/', pathNot: ['^src/features/$1/', '^src/features/[^/]+/index\\.ts$'] } },
  ],
  options: { tsConfig: { fileName: 'tsconfig.json' }, tsPreCompilationDeps: true, doNotFollow: { path: 'node_modules' } },
}
```

Traps:
- Without `tsConfig`, path aliases are not resolved, and a violation through one passes. Name the file that holds `paths`: in a Vite app that is `tsconfig.app.json`, because `tsconfig.json` only lists references; without `tsPreCompilationDeps`, type-only imports are invisible.
- A path that matches nothing passes silently, so a renamed folder switches its rule off. Next to the test that runs it, assert that each folder the rules name exists.
- It needs a supported TypeScript version: 18.9 reads 7.1 but not 7.0. `depcruise --info` shows what it accepts and what it found.
- A Node built-in resolves to its bare name (`node:fs` is `fs`), except one that only exists with the prefix (`node:sqlite`). A package resolves to its path (`(^|/)node_modules/hono/`).
- The `err` reporter prints the rule name; `err-long` prints the `comment` too, which is where the reason lives.
- Freeze: `depcruise src --baseline`, then run with `--ignore-known`; shrink with `--baseline --baseline-mode shrink-only`, because plain `--baseline` also freezes new violations. A stale entry only warns. ESLint-based tools use `eslint --suppress-all` and `--prune-suppressions`.
- To run it with the tests, spawn it from one test: `spawnSync(process.execPath, ['node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', 'src', '--ignore-known', '--output-type', 'err-long'])`, and expect status 0 with the output as the message. Leave `--ignore-known` out while nothing is frozen: without a baseline file it exits 1.

## Python

**import-linter**, configured in `pyproject.toml`. Contract types: `layers`, `independence`, `forbidden`, `protected`, `acyclic_siblings`, `private_modules`. (`tach` has seen little work since 2026-10; `pytest-archon` moves slowly.)

```toml
[tool.importlinter]
root_package = "myapp"

[[tool.importlinter.contracts]]
name = "Layers: api -> service -> domain"
type = "layers"
containers = ["myapp"]
layers = ["api", "service", "domain"]
exhaustive = true
broken_contract_guidance = "Why, and what to do instead."
ignored_imports = ["myapp.api.old -> myapp.domain.thing"]
```

```python
from importlinter.cli import lint_imports

def test_import_contracts():
    assert lint_imports(no_cache=True) == 0
```

Traps:
- 2.18 renamed `ignore_imports` to `ignored_imports`; use the name the installed version documents.
- `layers` lets a layer skip the one below it. "Handlers never touch repositories directly" needs a `forbidden` contract, with `allow_indirect_imports = true` so the legal path through services stays legal.
- `ignored_imports` is the frozen list; a stale entry fails by default, so it can only shrink. `allowed_imports` is for intended exceptions.
- `forbidden` holds only the packages it names, so `fastapi` alone lets `starlette` through. `independence` follows import chains: an upward import in a shared layer can break it too.
- `exhaustive` needs `containers`. `exclude_type_checking_imports` is opt-in. External packages need `include_external_packages = true`.
- `broken_contract_guidance` (2.18) is printed under a broken contract; on an older version put the reason in the contract name.
- Without `no_cache=True` it writes `.import_linter_cache/` into the repository. It finds its config in the working directory, so change to the repository root in the test (`monkeypatch.chdir`).

## Go

The compiler already rejects import cycles and guards `internal/`; move packages there first. Then `depguard` when the project runs golangci-lint (entries are string prefixes: `os` also matches `osext`, `os$` doesn't), or `go-arch-lint` (a component graph in YAML) or `arch-go` (also naming and content rules, runs from `go test`).

## PHP, Rust, Swift

- **PHP:** Pest `arch()` when the project uses Pest; otherwise `deptrac`, which has a baseline (`--formatter=baseline`).
- **Rust:** split into crates and use `pub(crate)`; Cargo rejects cycles between crates. `cargo-deny` covers external crates.
- **Swift:** `Harmonize`, with a `baseline:` that fails on stale entries.

## Anything else

Search for a maintained tool (a release in the last year) first. Without one, a small test in the project's own framework that reads the import lines and compares them to an allowed list is better than an abandoned dependency.
