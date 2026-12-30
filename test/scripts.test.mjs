// Regression tests for the starter's scripts, run in throwaway repositories and config dirs: `node --test test/scripts.test.mjs`.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const scripts = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'starter', 'scripts')
const isWin = process.platform === 'win32'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const run = (script, args, cwd, env = {}) => {
  const result = spawnSync(process.execPath, [join(scripts, script), ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
  return { out: result.stdout.trim(), err: result.stderr.trim(), status: result.status }
}
const worktrees = (cwd, ...args) => run('worktrees.mjs', args, cwd)

// A repository on main with one commit, plus a linked worktree on branch w.
function repoWithWorktree() {
  const root = mkdtempSync(join(tmpdir(), 'starter-test-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  writeFileSync(join(repo, 'a.txt'), 'a')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'init')
  const wt = join(root, 'wt')
  git(repo, 'worktree', 'add', '-q', wt, '-b', 'w')
  return { root, repo, wt }
}

function link(target, path) {
  if (isWin) {
    execFileSync('cmd', ['/c', 'mklink', '/J', path, target], { stdio: 'ignore' })
  } else {
    symlinkSync(target, path)
  }
}

test('remove keeps a worktree whose git status fails', () => {
  const { repo, wt } = repoWithWorktree()
  writeFileSync(join(wt, 'work.txt'), 'precious')
  // Replaced, not overwritten: Windows refuses to open the hidden .git file for writing.
  rmSync(join(wt, '.git'))
  writeFileSync(join(wt, '.git'), 'gitdir: /nonexistent\n')
  assert.match(worktrees(repo, 'remove', wt).out, /skipped .*git could not read its status/)
  assert.ok(existsSync(join(wt, 'work.txt')))
})

test('remove sees untracked files even with status.showUntrackedFiles=no', () => {
  const { repo, wt } = repoWithWorktree()
  git(repo, 'config', 'status.showUntrackedFiles', 'no')
  writeFileSync(join(wt, 'work.txt'), 'precious')
  assert.match(worktrees(repo, 'remove', wt).out, /skipped .*uncommitted changes/)
  assert.ok(existsSync(join(wt, 'work.txt')))
})

test('remove unlinks links first and leaves their targets alone', () => {
  const { repo, wt } = repoWithWorktree()
  mkdirSync(join(repo, 'shared'))
  writeFileSync(join(repo, 'shared', 'canary.txt'), 'keep')
  link(join(repo, 'shared'), join(wt, 'shared'))
  mkdirSync(join(wt, 'untracked-dir'))
  link(join(repo, 'shared'), join(wt, 'untracked-dir', 'nested'))
  // untracked-dir holds only a link, so it is not work of its own; the worktree counts as clean.
  assert.match(worktrees(repo, 'remove', wt).out, /removed .*\(2 link\(s\) unlinked first\)/)
  assert.ok(!existsSync(wt))
  assert.equal(readFileSync(join(repo, 'shared', 'canary.txt'), 'utf8'), 'keep')
})

test('a link named .git below the worktree root is unlinked, not followed', () => {
  const { repo, wt } = repoWithWorktree()
  mkdirSync(join(repo, 'shared'))
  writeFileSync(join(repo, 'shared', 'canary.txt'), 'keep')
  mkdirSync(join(wt, 'vendor'))
  link(join(repo, 'shared'), join(wt, 'vendor', '.git'))
  worktrees(repo, 'remove', '--include-ignored', wt)
  assert.equal(readFileSync(join(repo, 'shared', 'canary.txt'), 'utf8'), 'keep')
})

test('remove keeps a detached worktree whose commits are on no branch', () => {
  const { repo, root } = repoWithWorktree()
  const wt = join(root, 'detached')
  git(repo, 'worktree', 'add', '-q', '--detach', wt)
  writeFileSync(join(wt, 'b.txt'), 'b')
  git(wt, 'add', '.')
  git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'orphan')
  assert.match(worktrees(repo, 'remove', wt).out, /skipped .*detached/)
  assert.ok(existsSync(wt))
})

test('a detached worktree whose folder is gone is not pruned while its commits are on no branch', () => {
  const { repo, root } = repoWithWorktree()
  const wt = join(root, 'detached')
  git(repo, 'worktree', 'add', '-q', '--detach', wt)
  writeFileSync(join(wt, 'b.txt'), 'b')
  git(wt, 'add', '.')
  git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'orphan')
  rmSync(wt, { recursive: true, force: true })
  const listed = JSON.parse(worktrees(repo, 'list').out).worktrees.find(w => w.missing)
  assert.equal(listed.unreachableCommits, true)
  assert.match(worktrees(repo, 'remove', wt).out, /skipped .*detached/)
  assert.match(git(repo, 'worktree', 'list'), /detached/)
})

test('a worktree in use is left whole (Windows)', { skip: !isWin }, async () => {
  const { repo, wt } = repoWithWorktree()
  const busy = (await import('node:child_process')).spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { cwd: wt, stdio: 'ignore' })
  try {
    await new Promise(done => setTimeout(done, 500))
    assert.match(worktrees(repo, 'remove', wt).out, /skipped .*using/)
    assert.ok(existsSync(join(wt, 'a.txt')))
  } finally {
    busy.kill()
  }
})

test('the merge target is never listed as merged or deleted, however it is spelled', () => {
  const { repo, wt } = repoWithWorktree()
  git(wt, 'checkout', '-q', '--detach')
  git(repo, 'checkout', '-q', '-b', 'other')
  for (const into of ['heads/main', 'refs/heads/main']) {
    assert.ok(!JSON.parse(worktrees(repo, 'list', '--into', into).out).mergedBranches.includes('main'))
    assert.match(worktrees(repo, 'delete-branches', '--into', into, 'main').out, /skipped main: it is the merge target/)
  }
})

test('an unstaged rename is parsed without swallowing the next entry', () => {
  const { repo, wt } = repoWithWorktree()
  writeFileSync(join(wt, 'z.txt'), 'z')
  git(wt, 'add', 'z.txt')
  git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'z')
  git(wt, 'mv', 'a.txt', 'Rnew.txt')
  git(wt, 'reset', '-q')
  git(wt, 'add', '-N', 'Rnew.txt')
  writeFileSync(join(wt, 'z.txt'), 'changed')
  // " R Rnew.txt\0a.txt\0 M z.txt\0": the rename and z.txt.
  assert.equal(JSON.parse(worktrees(repo, 'list').out).worktrees[0].dirtyFiles, 2)
})

test('a skipped locked worktree keeps its lock', () => {
  const { repo, wt } = repoWithWorktree()
  git(repo, 'worktree', 'lock', wt)
  writeFileSync(join(wt, 'dirty.txt'), 'x')
  assert.match(worktrees(repo, 'remove', '--force-locked', wt).out, /skipped/)
  assert.match(git(repo, 'worktree', 'list', '--porcelain'), /^locked/m)
})

test('a renamed file counts once', () => {
  const { repo, wt } = repoWithWorktree()
  git(wt, 'mv', 'a.txt', 'b.txt')
  const listed = JSON.parse(worktrees(repo, 'list').out).worktrees[0]
  assert.equal(listed.dirtyFiles, 1)
})

test('branches merged locally but not pushed count as merged', () => {
  const { root, repo, wt } = repoWithWorktree()
  // A remote whose main lags behind: origin/HEAD -> origin/main.
  const remote = join(root, 'remote.git')
  git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(repo, 'remote', 'add', 'origin', remote)
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  git(repo, 'remote', 'set-head', 'origin', 'main')
  writeFileSync(join(wt, 'w.txt'), 'w')
  git(wt, 'add', '.')
  git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'worker')
  git(repo, 'checkout', '-q', '-b', 'feature')
  git(repo, 'merge', '-q', '--no-ff', 'w', '-m', 'merge')
  assert.match(worktrees(repo, 'remove', wt).out, /removed/)
  // Not merged into main, so the default target refuses it; --into the branch it was merged into deletes it.
  assert.match(worktrees(repo, 'delete-branches', 'w').out, /skipped w: not merged into main/)
  assert.match(worktrees(repo, 'delete-branches', '--into', 'feature', 'w').out, /deleted w/)
})

test('the default target is the local main, not origin/main', () => {
  const { root, repo, wt } = repoWithWorktree()
  const remote = join(root, 'remote.git')
  git(root, 'init', '-q', '--bare', '-b', 'main', remote)
  git(repo, 'remote', 'add', 'origin', remote)
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  git(repo, 'remote', 'set-head', 'origin', 'main')
  writeFileSync(join(wt, 'w.txt'), 'w')
  git(wt, 'add', '.')
  git(wt, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'worker')
  git(repo, 'merge', '-q', '--no-ff', 'w', '-m', 'merge')
  const listed = JSON.parse(worktrees(repo, 'list').out)
  assert.equal(listed.mergeTarget, 'main')
  assert.equal(listed.worktrees[0].merged, true)
})

test('with no default branch the script stops instead of using HEAD', () => {
  const { repo } = repoWithWorktree()
  git(repo, 'branch', '-m', 'main', 'develop')
  git(repo, 'branch', 'sub')
  const result = worktrees(repo, 'delete-branches', 'sub')
  assert.equal(result.status, 1)
  assert.match(result.err, /pass --into/)
  assert.match(git(repo, 'branch'), /sub/)
})

// setup.mjs and session-check.mjs, against a throwaway config dir.
function configDir() {
  const dir = mkdtempSync(join(tmpdir(), 'starter-config-'))
  return { dir, env: { CLAUDE_CONFIG_DIR: dir, CLAUDE_PLUGIN_DATA: join(dir, 'data') } }
}

const rulesHook = (dir, env) => {
  const out = run('rules-hook.mjs', [], dir, env).out
  return out ? JSON.parse(out).hookSpecificOutput : null
}

test('the rules hook injects rules.md into the session, and nothing when the rules are off', () => {
  const { dir, env } = configDir()
  const injected = rulesHook(dir, env)
  assert.equal(injected.hookEventName, 'SessionStart')
  assert.match(injected.additionalContext, /^## Working rules \(agent-groundwork\)/)
  run('setup.mjs', ['apply', '--rules', 'off', '--data', env.CLAUDE_PLUGIN_DATA], dir, env)
  assert.equal(rulesHook(dir, env), null)
  run('setup.mjs', ['apply', '--rules', 'on', '--data', env.CLAUDE_PLUGIN_DATA], dir, env)
  assert.ok(rulesHook(dir, env))
  // Declining the rules in an older version counts as off.
  writeFileSync(join(env.CLAUDE_PLUGIN_DATA, 'rules-skipped'), '')
  assert.equal(rulesHook(dir, env), null)
})

test('an old rules block in CLAUDE.md holds the hook back until setup removes it, with a backup', () => {
  const { dir, env } = configDir()
  const old = 'mine\r\n\r\n<!-- claude-starter:begin deadbeef -->\r\nold rules\r\n<!-- claude-starter:end -->\r\n\r\nafter\r\n'
  writeFileSync(join(dir, 'CLAUDE.md'), old)
  assert.equal(rulesHook(dir, env), null)
  assert.match(run('session-check.mjs', [], dir, env).out, /remove the old copy/)
  assert.match(run('setup.mjs', ['apply', '--rules', 'off', '--data', env.CLAUDE_PLUGIN_DATA], dir, env).out, /old copy of the rules .* still loads/)
  run('setup.mjs', ['apply', '--rules', 'on', '--data', env.CLAUDE_PLUGIN_DATA], dir, env)
  assert.match(run('setup.mjs', ['apply', '--remove-old-rules'], dir, env).out, /old rules block removed/)
  assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), 'mine\r\n\r\nafter\r\n')
  assert.equal(readdirSync(dir).filter(name => name.endsWith('.starter-backup')).length, 1)
  assert.ok(rulesHook(dir, env))
  assert.equal(run('setup.mjs', ['apply', '--remove-old-rules'], dir, env).out, 'nothing to change')
})

test('setup leaves unbalanced old markers alone and says so', () => {
  const { dir, env } = configDir()
  for (const text of ['mine\n<!-- claude-starter:begin deadbeef -->\nold\nUSER NOTE\n', '<!-- claude-starter:end -->\nmine\n']) {
    writeFileSync(join(dir, 'CLAUDE.md'), text)
    assert.match(run('setup.mjs', ['apply', '--remove-old-rules'], dir, env).out, /old rules not removed/)
    assert.equal(readFileSync(join(dir, 'CLAUDE.md'), 'utf8'), text)
    assert.match(run('session-check.mjs', [], dir, env).out, /unbalanced claude-starter markers/)
    assert.equal(rulesHook(dir, env), null)
  }
})

test('review counts memory lines as Claude Code loads them and decodes the report', () => {
  const { dir, env } = configDir()
  mkdirSync(join(dir, 'projects', 'p', 'memory'), { recursive: true })
  // 80 entries with a blank line after each: 160 lines as loaded, though only 80 have text.
  writeFileSync(join(dir, 'projects', 'p', 'memory', 'MEMORY.md'), Array.from({ length: 80 }, (_, i) => `- ${i}\n\n`).join(''))
  const status = JSON.parse(run('review.mjs', ['status'], dir, env).out)
  assert.equal(status.largeMemoryIndexes[0].lines, 160)
  mkdirSync(join(dir, 'usage-data'))
  writeFileSync(join(dir, 'usage-data', 'report-1.html'), '<script>x()</script><p>Use &#x27;git&#x27; &amp; ok&nbsp;now &#99999999;</p>')
  assert.equal(run('review.mjs', ['report', '--data', env.CLAUDE_PLUGIN_DATA], dir, env).out, "Use 'git' & ok now &#99999999;")
})

test('remove keeps a worktree with gitignored files unless --include-ignored', () => {
  const { repo, wt } = repoWithWorktree()
  writeFileSync(join(repo, '.gitignore'), '.env.local\nnode_modules/\n')
  git(repo, 'add', '.gitignore')
  git(repo, 'commit', '-qm', 'ignore')
  git(wt, 'merge', '-q', 'main')
  writeFileSync(join(wt, '.env.local'), 'SECRET=1')
  // A linked node_modules is not the worktree's own data and must not hold the removal back.
  mkdirSync(join(repo, 'node_modules'))
  link(join(repo, 'node_modules'), join(wt, 'node_modules'))
  const listed = JSON.parse(worktrees(repo, 'list').out).worktrees[0]
  assert.deepEqual(listed.ignoredFiles, ['.env.local'])
  assert.match(worktrees(repo, 'remove', wt).out, /skipped .*gitignored files .*\.env\.local.*--include-ignored/)
  assert.ok(existsSync(join(wt, '.env.local')))
  assert.match(worktrees(repo, 'remove', '--include-ignored', wt).out, /removed /)
  assert.ok(!existsSync(wt))
  assert.ok(existsSync(join(repo, 'node_modules')))
})

// Review gate: a repository, a plugin data dir and a transcript file, with helpers that run one hook event and
// append a tool call to the transcript.
function gateRepo() {
  const root = mkdtempSync(join(tmpdir(), 'starter-gate-'))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  writeFileSync(join(repo, 'src', 'a.js'), 'a\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'init')
  const transcript = join(root, 'transcript.jsonl')
  writeFileSync(transcript, '')
  const env = { CLAUDE_PLUGIN_DATA: join(root, 'data') }
  const hook = (event, extra = {}, more = {}) => {
    const input = JSON.stringify({ session_id: 's1', cwd: repo, transcript_path: transcript, ...extra })
    const result = spawnSync(process.execPath, [join(scripts, 'review-gate.mjs'), event], { cwd: repo, input, encoding: 'utf8', env: { ...process.env, ...env, ...more } })
    return result.stdout.trim() ? JSON.parse(result.stdout) : null
  }
  const line = entry => writeFileSync(transcript, readFileSync(transcript, 'utf8') + JSON.stringify(entry) + '\n')
  const call = (name, input) => line({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } })
  const edit = (file, text) => {
    writeFileSync(join(repo, file), text)
    call('Write', { file_path: file })
  }
  const review = () => call('Skill', { skill: 'code-review', args: 'medium' })
  return { root, repo, env, hook, edit, review, call, line }
}

test('the review gate lets small changes, tests, docs and one-line wiring through', () => {
  const { repo, hook, edit } = gateRepo()
  hook('start')
  edit('src/a.js', 'a\nb\n')
  edit('src/b.js', 'export * from "./a.js"\n')
  mkdirSync(join(repo, 'test'))
  edit('test/a.test.js', 'x\n'.repeat(200))
  edit('README.md', 'x\n'.repeat(200))
  assert.equal(hook('stop'), null)
})

test('the review gate asks once per change set; a review or an answer moves the base', () => {
  const { hook, edit, review } = gateRepo()
  hook('start')
  edit('src/a.js', 'a\n'.repeat(10))
  edit('src/b.js', 'b\n'.repeat(10))
  const blocked = hook('stop')
  assert.equal(blocked.decision, 'block')
  assert.match(blocked.reason, /2 non-test file/)
  assert.ok(blocked.reason.includes('not risky (no network, permissions or stored data)'))
  // Claude answered the gate without a review: it can stop, and the next turn doesn't ask again for the same change.
  assert.equal(hook('stop', { stop_hook_active: true }), null)
  assert.equal(hook('stop'), null)
  // A new change set past the threshold asks again; after a review it doesn't, and small fixes stay under the base.
  edit('src/c.js', 'c\n'.repeat(60))
  assert.equal(hook('stop').decision, 'block')
  review()
  assert.equal(hook('stop'), null)
  edit('src/c.js', 'c\n'.repeat(61))
  assert.equal(hook('stop'), null)
})

test('the review gate counts files a subagent changed, and a review by the reviewer subagent', () => {
  const delegated = () => {
    const gate = gateRepo()
    gate.hook('start')
    // The lead's only tool call is the Agent call; the writer's own edits are not in the lead's transcript.
    writeFileSync(join(gate.repo, 'src', 'a.js'), 'a\n'.repeat(10))
    writeFileSync(join(gate.repo, 'src', 'b.js'), 'b\n'.repeat(10))
    gate.call('Agent', { subagent_type: 'starter:writer', description: 'build', prompt: 'p' })
    return gate
  }
  const blocked = delegated().hook('stop')
  assert.equal(blocked.decision, 'block')
  assert.match(blocked.reason, /`reviewer` subagent/)
  for (const subagent_type of ['starter:reviewer', 'reviewer']) {
    const reviewed = delegated()
    reviewed.call('Agent', { subagent_type, description: 'review', prompt: 'p' })
    assert.equal(reviewed.hook('stop'), null)
  }
  // Not a reviewer: a name that only contains the word doesn't count as a review.
  const other = delegated()
  other.call('Agent', { subagent_type: 'pre-reviewer-notes', description: 'x', prompt: 'p' })
  assert.equal(other.hook('stop').decision, 'block')
  const unchanged = gateRepo()
  unchanged.hook('start')
  unchanged.call('Agent', { subagent_type: 'starter:reader', description: 'read', prompt: 'p' })
  assert.equal(unchanged.hook('stop'), null)
})

test('the review gate does not ask again after a one-line answer with no tool call', () => {
  const { hook, edit } = gateRepo()
  hook('start')
  edit('src/a.js', 'a\n'.repeat(20))
  edit('src/b.js', 'b\n'.repeat(20))
  assert.equal(hook('stop').decision, 'block')
  // Claude declined in one line: no new transcript lines before the stop that follows the gate.
  assert.equal(hook('stop', { stop_hook_active: true }), null)
  // The next turn touches a file but changes nothing new: the same change set must not be asked about again.
  edit('src/a.js', 'a\n'.repeat(20))
  assert.equal(hook('stop'), null)
})

// A Workflow run as Claude Code records it: the launch in the transcript, one meta.json per agent written when it starts.
function workflow(gate, name) {
  const dir = join(gate.root, name)
  mkdirSync(dir)
  gate.call('Workflow', { script: 'x' })
  gate.line({ type: 'user', message: { content: [] }, toolUseResult: { status: 'async_launched', taskType: 'local_workflow', transcriptDir: dir } })
  let n = 0
  return agentType => {
    const file = join(dir, `agent-${++n}.meta.json`)
    writeFileSync(file, JSON.stringify({ agentType }))
    const at = new Date(Date.now() + n * 1000)
    utimesSync(file, at, at)
  }
}
const running = type => ({ background_tasks: [{ id: 't1', type, status: 'running', description: 'x' }] })

test('the review gate waits for background agents and workflows, then asks once', () => {
  for (const type of ['subagent', 'workflow']) {
    const { hook, edit } = gateRepo()
    hook('start')
    edit('src/a.js', 'a\n'.repeat(60))
    assert.equal(hook('stop', running(type)), null, type)
    // Another plugin's Stop hook blocked: that is no answer to this gate, so the base must not move.
    assert.equal(hook('stop', { stop_hook_active: true, ...running(type) }), null, type)
    // The turn that reports the end makes no tool call.
    assert.equal(hook('stop', { background_tasks: [] }).decision, 'block', type)
    assert.equal(hook('stop', { stop_hook_active: true }), null, type)
    assert.equal(hook('stop'), null, type)
  }
  // A dev server or a monitor changes no files and may never end.
  for (const type of ['shell', 'monitor']) {
    const { hook, edit } = gateRepo()
    hook('start')
    edit('src/a.js', 'a\n'.repeat(60))
    assert.equal(hook('stop', running(type)).decision, 'block', type)
  }
})

test('the review gate asks about background work that ends after a review of something else', () => {
  const gate = gateRepo()
  const { repo, hook, edit, review } = gate
  hook('start')
  workflow(gate, 'wf')('starter:writer')
  edit('src/a.js', 'a\n'.repeat(60))
  review()
  assert.equal(hook('stop', running('workflow')), null)
  writeFileSync(join(repo, 'src', 'b.js'), 'b\n'.repeat(60))
  gate.line({ type: 'user', message: { content: '<task-notification>\n<task-id>t1</task-id>\n<status>completed</status>' } })
  const blocked = hook('stop')
  assert.equal(blocked?.decision, 'block')
  assert.match(blocked.reason, /1 non-test file/)
})

test('the review gate counts a reviewer inside a workflow, unless something was built after it', () => {
  const ended = (...agents) => {
    const gate = gateRepo()
    gate.hook('start')
    const start = workflow(gate, 'wf')
    agents.forEach(start)
    // Written by the run's agents: the lead's transcript holds no call for it.
    writeFileSync(join(gate.repo, 'src', 'a.js'), 'a\n'.repeat(60))
    return { ...gate, start }
  }
  const reviewed = ended('starter:writer', 'starter:reviewer', 'starter:writer', 'starter:reviewer', 'starter:reader')
  assert.equal(reviewed.hook('stop'), null)
  // The same run is no review of what changes next.
  const old = new Date(Date.now() - 60_000)
  for (let n = 1; n <= 5; n++) {
    utimesSync(join(reviewed.root, 'wf', `agent-${n}.meta.json`), old, old)
  }
  reviewed.edit('src/b.js', 'b\n'.repeat(60))
  assert.equal(reviewed.hook('stop').decision, 'block')
  assert.equal(ended('starter:writer').hook('stop').decision, 'block')
  assert.equal(ended('starter:reviewer', 'starter:writer').hook('stop').decision, 'block')
  // Two runs: the second was not reviewed.
  const two = ended('starter:writer', 'starter:reviewer')
  workflow(two, 'wf2')('workflow-subagent')
  assert.equal(two.hook('stop').decision, 'block')
  // A run still going is not reviewed yet, even while its reviewer is the last agent it started.
  const going = ended('starter:writer', 'starter:reviewer')
  assert.equal(going.hook('stop', running('workflow')), null)
  going.start('starter:writer')
  assert.equal(going.hook('stop')?.decision, 'block')
  // Our researcher writes only notes, so it needs no review after it; somebody's own `researcher` may write code.
  assert.equal(ended('starter:writer', 'starter:reviewer', 'starter:researcher').hook('stop'), null)
  assert.equal(ended('starter:writer', 'starter:reviewer', 'researcher').hook('stop')?.decision, 'block')
  // A run that only read needs no review.
  const read = ended('starter:writer', 'starter:reviewer')
  workflow(read, 'wf2')('Explore')
  assert.equal(read.hook('stop'), null)
  // What the lead or another agent wrote was not the run's to review; a plan or a file elsewhere asks for nothing.
  const lead = ended('starter:writer', 'starter:reviewer')
  lead.edit('src/b.js', 'b\n'.repeat(60))
  assert.equal(lead.hook('stop')?.decision, 'block')
  const other = ended('starter:writer', 'starter:reviewer')
  other.call('Agent', { subagent_type: 'starter:writer', description: 'build', prompt: 'p' })
  assert.equal(other.hook('stop')?.decision, 'block')
  const plan = ended('starter:writer', 'starter:reviewer')
  plan.edit('README.md', 'x\n'.repeat(60))
  plan.call('Write', { file_path: join(plan.root, 'elsewhere', 'b.js') })
  plan.call('Agent', { subagent_type: 'Explore', description: 'read', prompt: 'p' })
  assert.equal(plan.hook('stop'), null)
  // A builder still writing after the last reviewer started was not reviewed.
  const parallel = ended('starter:writer', 'starter:reviewer')
  const late = new Date(Date.now() + 60_000)
  writeFileSync(join(parallel.root, 'wf', 'agent-1.jsonl'), '')
  utimesSync(join(parallel.root, 'wf', 'agent-1.jsonl'), late, late)
  assert.equal(parallel.hook('stop')?.decision, 'block')
  // An agent record cut short by a crash counts as an agent that can edit, and does not silence the gate.
  for (const text of ['', 'null']) {
    const broken = ended('starter:reviewer', 'starter:writer')
    writeFileSync(join(broken.root, 'wf', 'agent-2.meta.json'), text)
    const at = new Date(Date.now() + 60_000)
    utimesSync(join(broken.root, 'wf', 'agent-2.meta.json'), at, at)
    assert.equal(broken.hook('stop')?.decision, 'block', `meta.json ${JSON.stringify(text)}`)
  }
  // A run whose folder is gone is no review, and does not break the gate.
  const gone = ended('starter:reviewer')
  rmSync(join(gone.root, 'wf'), { recursive: true })
  assert.equal(gone.hook('stop').decision, 'block')
})

test('an ask the user interrupted is not answered by another hook in a later turn', () => {
  const { hook, edit, call } = gateRepo()
  hook('start')
  edit('src/a.js', 'a\n'.repeat(60))
  assert.equal(hook('stop').decision, 'block')
  // The user pressed Esc. In the next turn a workflow runs, and another plugin's hook blocks.
  call('Workflow', { script: 'x' })
  assert.equal(hook('stop', running('workflow')), null)
  assert.equal(hook('stop', { stop_hook_active: true, ...running('workflow') }), null)
  assert.equal(hook('stop')?.decision, 'block')
})

test('another hook\'s block is not an answer to the review gate', () => {
  const { hook, edit } = gateRepo()
  hook('start')
  edit('src/a.js', 'a\n'.repeat(60))
  assert.equal(hook('stop', { stop_hook_active: true }).decision, 'block')
  assert.equal(hook('stop', { stop_hook_active: true }), null)
})

test('the review gate counts committed changes and more than 50 lines in one file', () => {
  const { repo, hook, edit } = gateRepo()
  hook('start')
  edit('src/a.js', 'x\n'.repeat(60))
  git(repo, 'commit', '-qam', 'big')
  assert.equal(hook('stop').decision, 'block')
})

test('without a start, the review gate takes the current tree as base instead of HEAD', () => {
  const { repo, hook, edit } = gateRepo()
  // Another session's work, already in the tree when this session's first Stop runs.
  writeFileSync(join(repo, 'src', 'other.js'), 'o\n'.repeat(80))
  edit('src/a.js', 'a\n')
  assert.equal(hook('stop'), null)
  edit('src/a.js', 'a\n'.repeat(60))
  assert.equal(hook('stop').decision, 'block')
})

test('the review gate ignores lockfiles, build output, pure renames and whitespace', () => {
  const { repo, hook, edit } = gateRepo()
  writeFileSync(join(repo, 'src', 'old.js'), 'x\n'.repeat(80))
  writeFileSync(join(repo, 'src', 'fmt.js'), 'y\n'.repeat(80))
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'old')
  hook('start')
  edit('package-lock.json', '{}\n'.repeat(200))
  mkdirSync(join(repo, 'dist'))
  edit('dist/app.js', 'x\n'.repeat(200))
  git(repo, 'mv', 'src/old.js', 'src/new.js')
  edit('src/fmt.js', '  y\n'.repeat(80))
  assert.equal(hook('stop'), null)
})

test('the review gate ignores moved submodule pointers', () => {
  const { root, repo, hook, edit } = gateRepo()
  const lib = join(root, 'lib')
  mkdirSync(lib)
  git(lib, 'init', '-q')
  git(lib, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one')
  git(repo, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', lib, 'lib')
  git(repo, 'commit', '-qm', 'lib')
  hook('start')
  git(join(repo, 'lib'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'two')
  // 14 lines in one file stays under the threshold; the pointer would add a second file and 2 lines.
  edit('src/a.js', 'b\n'.repeat(13))
  assert.equal(hook('stop'), null)
})

test('the review gate leaves large untracked files out and writes nothing into .git', () => {
  const { repo, hook, edit } = gateRepo()
  const objects = () => readdirSync(join(repo, '.git', 'objects')).length
  const before = objects()
  hook('start')
  writeFileSync(join(repo, 'big.bin'), Buffer.alloc(3 * 1024 * 1024, 1))
  edit('src/a.js', 'a\n'.repeat(60))
  assert.equal(hook('stop').decision, 'block')
  assert.equal(objects(), before)
})

test('the review gate skips large untracked files when the session runs in a subfolder', () => {
  const { repo, hook, edit } = gateRepo()
  const cwd = join(repo, 'src')
  hook('start', { cwd })
  writeFileSync(join(repo, 'big.csv'), 'x\n'.repeat(1024 * 1024 + 1))
  edit('src/a.js', 'a\n'.repeat(5))
  assert.equal(hook('stop', { cwd }), null)
})

test('the review gate judges a renamed doc by its new name, reads non-ASCII paths, and keeps Contest.java as code', () => {
  const { repo, hook, edit } = gateRepo()
  writeFileSync(join(repo, 'src', 'notes.md'), 'n\n'.repeat(40))
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'notes')
  hook('start')
  git(repo, 'mv', 'src/notes.md', 'src/guide.md')
  edit('src/guide.md', 'n\n'.repeat(40) + 'more\n'.repeat(60))
  edit('src/notlar-ş.md', 'x\n'.repeat(100))
  mkdirSync(join(repo, 'src', 'test'))
  edit('src/FooTest.java', 'x\n'.repeat(100))
  assert.equal(hook('stop'), null)
  edit('src/Contest.java', 'x\n'.repeat(60))
  assert.equal(hook('stop').decision, 'block')
})

test('the review gate still asks when Claude branches before committing its own work', () => {
  const { repo, hook, edit } = gateRepo()
  hook('start')
  edit('src/a.js', 'a\n'.repeat(20))
  edit('src/b.js', 'b\n'.repeat(20))
  // `checkout -b` leaves HEAD on the same commit, so it brings nothing in from outside.
  git(repo, 'checkout', '-qb', 'feature')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'own work')
  assert.equal(hook('stop').decision, 'block')
})

test('the review gate still asks when the checkout or pull that put HEAD there came before the session', () => {
  const { repo, hook, edit } = gateRepo()
  git(repo, 'checkout', '-qb', 'other')
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'other')
  git(repo, 'checkout', '-q', 'main')
  git(repo, 'checkout', '-q', 'other')
  hook('start')
  edit('src/a.js', 'a\n'.repeat(20))
  edit('src/b.js', 'b\n'.repeat(20))
  git(repo, 'commit', '-qam', 'own work')
  assert.equal(hook('stop').decision, 'block')
})

test('the review gate ignores a merge or pull from outside the session, and turns without tool calls', () => {
  const { repo, hook } = gateRepo()
  hook('start')
  git(repo, 'checkout', '-qb', 'other')
  for (const name of ['x', 'y', 'z']) {
    writeFileSync(join(repo, 'src', `${name}.js`), `${name}\n`.repeat(30))
  }
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'other work')
  git(repo, 'checkout', '-q', 'main')
  git(repo, 'merge', '-q', 'other')
  // No tool call in the transcript and HEAD moved by a merge: the merged files become the base.
  assert.equal(hook('stop'), null)
  writeFileSync(join(repo, 'src', 'x.js'), 'x\n'.repeat(80))
  // A change with no tool call behind it (the user's editor) doesn't count either.
  assert.equal(hook('stop'), null)
})

test('the review gate stays silent when off, or outside a git repository', () => {
  const { root, repo, env, hook, edit } = gateRepo()
  hook('start')
  edit('src/b.js', 'b\n'.repeat(10))
  edit('src/c.js', 'c\n'.repeat(10))
  assert.equal(hook('stop', {}, { CLAUDE_STARTER_REVIEW_GATE: 'off' }), null)
  run('review-gate.mjs', ['off', '--data', env.CLAUDE_PLUGIN_DATA], repo)
  assert.equal(hook('stop'), null)
  run('review-gate.mjs', ['on', '--data', env.CLAUDE_PLUGIN_DATA], repo)
  assert.equal(hook('stop').decision, 'block')
  const plain = join(root, 'plain')
  mkdirSync(plain)
  const result = spawnSync(process.execPath, [join(scripts, 'review-gate.mjs'), 'stop'], { cwd: plain, input: JSON.stringify({ session_id: 's2', cwd: plain }), encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(result.stdout.trim(), '')
  assert.equal(result.status, 0)
})

// Codex host: no transcript; SubagentStart's `mark` says a reviewer ran. State lives under --data.
function codexGate() {
  const root = mkdtempSync(join(tmpdir(), 'starter-codex-gate-'))
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  mkdirSync(join(repo, 'docs'))
  mkdirSync(join(repo, 'test'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  writeFileSync(join(repo, 'src', 'a.js'), 'a\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'init')
  const data = join(root, 'data')
  // Unset CLAUDE_PLUGIN_DATA: --data alone must decide where the state goes.
  const env = { ...process.env, CLAUDE_PLUGIN_DATA: '', CLAUDE_STARTER_REVIEW_GATE: '' }
  const hook = (event, extra = {}) => {
    const input = JSON.stringify({ session_id: 'c1', cwd: repo, ...extra })
    const result = spawnSync(process.execPath, [join(scripts, 'review-gate.mjs'), event, '--host', 'codex', '--data', data], { cwd: repo, input, encoding: 'utf8', env })
    return result.stdout.trim() ? JSON.parse(result.stdout) : null
  }
  const write = (file, n) => writeFileSync(join(repo, file), 'x\n'.repeat(n))
  return { root, repo, data, hook, write }
}

test('multi-harness/RC03 the codex gate counts a reviewer subagent as a review and reads no transcript', () => {
  // 1 file: 50 lines pass, 51 block.
  let g = codexGate()
  g.hook('start')
  g.write('src/b.js', 50)
  assert.equal(g.hook('stop'), null)
  g = codexGate()
  g.hook('start')
  g.write('src/b.js', 51)
  assert.equal(g.hook('stop').decision, 'block')
  // 2 files: 14 lines pass, 15 block.
  g = codexGate()
  g.hook('start')
  g.write('src/b.js', 7)
  g.write('src/c.js', 7)
  assert.equal(g.hook('stop'), null)
  g = codexGate()
  g.hook('start')
  g.write('src/b.js', 8)
  g.write('src/c.js', 7)
  const blocked = g.hook('stop')
  assert.equal(blocked.decision, 'block')
  assert.match(blocked.reason, /`reviewer` subagent/)
  assert.doesNotMatch(blocked.reason, /code-review|Skill tool/)
  // The wait for background work is Claude's.
  g = codexGate()
  g.hook('start')
  g.write('src/b.js', 51)
  assert.equal(g.hook('stop', running('subagent'))?.decision, 'block')
  // docs and tests are not counted.
  g = codexGate()
  g.hook('start')
  g.write('src/b.js', 8)
  g.write('src/c.js', 7)
  g.write('docs/x.md', 100)
  g.write('test/x.test.js', 100)
  assert.equal(g.hook('stop').decision, 'block')
  // A reviewer mark: 3 files, 60 lines pass; the stop after it clears the mark and moves the base.
  const big = gate => {
    gate.write('src/b.js', 20)
    gate.write('src/c.js', 20)
    gate.write('src/d.js', 20)
  }
  g = codexGate()
  g.hook('start')
  big(g)
  assert.equal(g.hook('mark', { agent_type: 'reviewer' }), null)
  assert.equal(g.hook('stop'), null)
  g.write('src/e.js', 60)
  assert.equal(g.hook('stop').decision, 'block', 'reviewed is cleared by the stop: 60 more lines ask again')
  // stop_hook_active: nothing, and the base moves.
  g = codexGate()
  g.hook('start')
  big(g)
  assert.equal(g.hook('stop', { stop_hook_active: true }), null)
  assert.equal(g.hook('stop'), null)
  // Marks that are not the reviewer change nothing.
  for (const agent_type of ['worker', 'writer', 'subreviewer', 'reviewer2', undefined]) {
    g = codexGate()
    g.hook('start')
    big(g)
    g.hook('mark', { agent_type })
    assert.equal(g.hook('stop').decision, 'block', `agent_type ${agent_type}`)
  }
  // A namespaced reviewer counts.
  g = codexGate()
  g.hook('start')
  big(g)
  g.hook('mark', { agent_type: 'starter:reviewer' })
  assert.equal(g.hook('stop'), null)
  // mark creates the state when start never ran, and stop still works from it.
  g = codexGate()
  g.hook('mark', { agent_type: 'reviewer' })
  const state = JSON.parse(readFileSync(join(g.data, 'review-gate', 'c1.json'), 'utf8'))
  assert.equal(state.reviewed, true)
  assert.equal(g.hook('stop'), null)
  assert.ok(!JSON.parse(readFileSync(join(g.data, 'review-gate', 'c1.json'), 'utf8')).reviewed)
  // Off (--data flag file) silences the codex gate.
  g = codexGate()
  g.hook('start')
  big(g)
  run('review-gate.mjs', ['off', '--data', g.data], g.repo)
  assert.equal(g.hook('stop'), null)
})

test('setup shows and switches the review gate', () => {
  const { dir, env } = configDir()
  const state = () => JSON.parse(run('setup.mjs', ['check', '--data', env.CLAUDE_PLUGIN_DATA], dir, env).out).reviewGate
  assert.equal(state(), 'on')
  run('setup.mjs', ['apply', '--review-gate', 'off', '--data', env.CLAUDE_PLUGIN_DATA], dir, env)
  assert.equal(state(), 'off')
  assert.equal(run('setup.mjs', ['apply', '--review-gate', 'maybe', '--data', env.CLAUDE_PLUGIN_DATA], dir, env).status, 1)
  run('setup.mjs', ['apply', '--review-gate', 'on', '--data', env.CLAUDE_PLUGIN_DATA], dir, env)
  assert.equal(state(), 'on')
})

function agentLog(input, env = {}) {
  const data = mkdtempSync(join(tmpdir(), 'starter-agents-'))
  const result = spawnSync(process.execPath, [join(scripts, 'agent-log.mjs')], { input, encoding: 'utf8', env: { ...process.env, CLAUDE_PLUGIN_DATA: data, ...env } })
  const file = join(data, 'agents.jsonl')
  return { status: result.status, out: result.stdout + result.stderr, lines: existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [] }
}

test('the agent log writes one line per Agent call, nothing when off, and survives garbage input', () => {
  const call = JSON.stringify({ session_id: 's1', tool_name: 'Agent', tool_input: { subagent_type: 'starter:writer', model: 'opus', description: 'fix it', prompt: 'p' } })
  const logged = agentLog(call)
  assert.deepEqual([logged.status, logged.out], [0, ''])
  const [{ ts, ...line }] = logged.lines
  assert.ok(ts)
  assert.deepEqual(line, { session_id: 's1', subagent_type: 'starter:writer', model: 'opus', effort: null, description: 'fix it' })
  assert.deepEqual(agentLog(call, { CLAUDE_STARTER_AGENT_LOG: 'off' }), { status: 0, out: '', lines: [] })
  assert.deepEqual(agentLog('not json'), { status: 0, out: '', lines: [] })
  // A data dir that can't be created (its parent is a file) is a write error: still silent.
  assert.deepEqual(agentLog(call, { CLAUDE_PLUGIN_DATA: join(fileURLToPath(import.meta.url), 'x') }), { status: 0, out: '', lines: [] })
})

test('hooks.json names the hooks module and keeps every command hook', () => {
  const plugin = join(scripts, '..')
  const hooks = JSON.parse(readFileSync(join(plugin, 'hooks', 'hooks.json'), 'utf8'))
  assert.deepEqual(hooks.modules, ['./register.tsx'])
  assert.ok(existsSync(join(plugin, 'hooks', hooks.modules[0])))
  for (const event of ['SessionStart', 'PreToolUse', 'PostToolUse', 'Stop']) assert.ok(event in hooks.hooks, event)
  const manifest = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'))
  assert.ok(existsSync(join(plugin, manifest.types)))
})

// Per-project setup reminders: session-check.mjs reads them, setup-track.mjs and `setup.mjs skip` write them.
function plainRepo(commit = true) {
  const repo = mkdtempSync(join(tmpdir(), 'starter-project-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 't')
  if (commit) {
    writeFileSync(join(repo, 'a.txt'), 'a')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'init')
  }
  return repo
}

const installClaudeCodeSetup = (dir, enabled = true) => {
  mkdirSync(join(dir, 'plugins'), { recursive: true })
  writeFileSync(join(dir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'claude-code-setup@claude-plugins-official': [{ scope: 'user' }] } }))
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ enabledPlugins: enabled ? { 'claude-code-setup@claude-plugins-official': true } : {} }))
}

// The project line of the session notice, or '' when there is none; the monthly review's notice is ignored.
const projectLine = (cwd, env) => {
  const result = spawnSync(process.execPath, [join(scripts, 'session-check.mjs')], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  const message = result.stdout.trim() ? JSON.parse(result.stdout).systemMessage : ''
  return message.replace(/^agent-groundwork: /, '').replace(/\.$/, '').split('. ').find(note => note.startsWith('this project')) ?? ''
}

const skillCall = (cwd, env, skill) => hookCall(env, { hook_event_name: 'PostToolUse', tool_name: 'Skill', cwd, tool_input: { skill } })
const promptSubmit = (cwd, env, prompt) => hookCall(env, { hook_event_name: 'UserPromptSubmit', cwd, prompt })
const hookCall = (env, event) => {
  const input = JSON.stringify(event)
  const result = spawnSync(process.execPath, [join(scripts, 'setup-track.mjs')], { input, encoding: 'utf8', env: { ...process.env, ...env } })
  return { status: result.status, out: result.stdout + result.stderr }
}

const REVIEW_LINE = 'this project has no REVIEW.md: run /starter:review-setup, or /starter:setup skip review-md to stop asking here'
const BOTH_LINE = 'this project has no REVIEW.md and has no PROBE.md: run /starter:review-setup and /starter:probe-setup, or /starter:setup skip review-md / skip probe-md to stop asking here'
const PROBE_LINE = 'this project has no PROBE.md: run /starter:probe-setup, or /starter:setup skip probe-md to stop asking here'
const probed = repo => (writeFileSync(join(repo, 'PROBE.md'), '# probe'), repo)

test('a repo without REVIEW.md and PROBE.md is reminded of both in one line, and each file ends its own reminder', () => {
  const { env } = configDir()
  const repo = plainRepo()
  assert.equal(projectLine(repo, env), BOTH_LINE)
  const reset = () => {
    const file = join(env.CLAUDE_PLUGIN_DATA, 'projects.json')
    const state = JSON.parse(readFileSync(file, 'utf8'))
    for (const key of Object.keys(state)) state[key].reminded = '2000-01-01'
    writeFileSync(file, JSON.stringify(state))
  }
  writeFileSync(join(repo, 'REVIEW.md'), '# review')
  reset()
  assert.equal(projectLine(repo, env), PROBE_LINE)
  probed(repo)
  reset()
  assert.equal(projectLine(repo, env), '')
})

test('setup skip probe-md stops the PROBE.md reminder for this project only, and check shows it', () => {
  const { env } = configDir()
  const repo = plainRepo()
  writeFileSync(join(repo, 'REVIEW.md'), '# review')
  const setup = (...args) => run('setup.mjs', [...args, '--data', env.CLAUDE_PLUGIN_DATA], repo, env)
  assert.equal(JSON.parse(setup('check').out).projectReminders['probe-md'], 'unknown')
  assert.match(setup('skip', 'probe-md').out, /probe-md: declined for /)
  assert.equal(JSON.parse(setup('check').out).projectReminders['probe-md'], 'declined')
  assert.equal(projectLine(repo, env), '')
  assert.equal(projectLine(plainRepo(), env), BOTH_LINE)
})

test('a repo without REVIEW.md is reminded once, then silent for the rest of the day', () => {
  const { env } = configDir()
  const repo = probed(plainRepo())
  assert.equal(projectLine(repo, env), REVIEW_LINE)
  assert.equal(projectLine(repo, env), '')
  // The next day it asks again.
  const file = join(env.CLAUDE_PLUGIN_DATA, 'projects.json')
  const state = JSON.parse(readFileSync(file, 'utf8'))
  state[Object.keys(state)[0]].reminded = '2000-01-01'
  writeFileSync(file, JSON.stringify(state))
  assert.equal(projectLine(repo, env), REVIEW_LINE)
})

test('a REVIEW.md at the repo root ends the REVIEW.md reminder', () => {
  const { env } = configDir()
  const repo = probed(plainRepo())
  writeFileSync(join(repo, 'REVIEW.md'), '# review')
  assert.equal(projectLine(repo, env), '')
})

test('claude-code-setup is mentioned only when installed, and stops after the plugin ran in this project', () => {
  const { dir, env } = configDir()
  const repo = probed(plainRepo())
  writeFileSync(join(repo, 'REVIEW.md'), '# review')
  assert.equal(projectLine(repo, env), '')
  installClaudeCodeSetup(dir)
  const expected = "this project hasn't run claude-code-setup: run /claude-code-setup:claude-automation-recommender, or /starter:setup skip project-setup to stop asking here"
  assert.equal(projectLine(repo, env), expected)
  // A skill from another plugin, or the same skill in another project, changes nothing.
  assert.deepEqual(skillCall(repo, env, 'starter:setup'), { status: 0, out: '' })
  assert.deepEqual(skillCall(probed(plainRepo()), env, 'claude-code-setup:claude-automation-recommender'), { status: 0, out: '' })
  const state = JSON.parse(readFileSync(join(env.CLAUDE_PLUGIN_DATA, 'projects.json'), 'utf8'))
  state[Object.keys(state).find(key => state[key].reminded)].reminded = '2000-01-01'
  writeFileSync(join(env.CLAUDE_PLUGIN_DATA, 'projects.json'), JSON.stringify(state))
  assert.equal(projectLine(repo, env), expected)
  state[Object.keys(state).find(key => state[key].reminded)].reminded = '2000-01-01'
  writeFileSync(join(env.CLAUDE_PLUGIN_DATA, 'projects.json'), JSON.stringify(state))
  assert.deepEqual(skillCall(repo, env, 'claude-code-setup:claude-automation-recommender'), { status: 0, out: '' })
  assert.equal(projectLine(repo, env), '')
})

test('a CLAUDE.md or AGENTS.md at the repo root counts as set up, a bare .claude/ does not', () => {
  for (const make of [repo => writeFileSync(join(repo, 'CLAUDE.md'), 'x'), repo => writeFileSync(join(repo, 'AGENTS.md'), 'x')]) {
    const { dir, env } = configDir()
    installClaudeCodeSetup(dir)
    const repo = probed(plainRepo())
    writeFileSync(join(repo, 'REVIEW.md'), '# review')
    make(repo)
    assert.equal(projectLine(repo, env), '')
  }
  const { dir, env } = configDir()
  installClaudeCodeSetup(dir)
  const repo = probed(plainRepo())
  writeFileSync(join(repo, 'REVIEW.md'), '# review')
  mkdirSync(join(repo, '.claude'))
  writeFileSync(join(repo, '.claude', 'settings.local.json'), '{}')
  assert.match(projectLine(repo, env), /hasn't run claude-code-setup/)
})

test('turning the monthly review reminders off does not silence the project line', () => {
  const { env } = configDir()
  run('review.mjs', ['reminders', 'off', '--data', env.CLAUDE_PLUGIN_DATA], probed(plainRepo()), env)
  assert.equal(projectLine(probed(plainRepo()), env), REVIEW_LINE)
})

test('setup skip stops the reminder for this project, unskip brings it back, check shows both steps', () => {
  const { dir, env } = configDir()
  installClaudeCodeSetup(dir)
  const repo = probed(plainRepo())
  const other = probed(plainRepo())
  const setup = (...args) => run('setup.mjs', [...args, '--data', env.CLAUDE_PLUGIN_DATA], repo, env)
  const steps = () => JSON.parse(setup('check').out).projectReminders
  const before = steps()
  assert.match(before.root, /starter-project-/)
  assert.deepEqual([before['review-md'], before['project-setup'], before.claudeCodeSetupInstalled], ['unknown', 'unknown', true])
  assert.match(setup('skip', 'review-md').out, /review-md: declined for /)
  const afterSkip = steps()
  assert.deepEqual([afterSkip['review-md'], afterSkip['project-setup']], ['declined', 'unknown'])
  assert.equal(projectLine(repo, env), "this project hasn't run claude-code-setup: run /claude-code-setup:claude-automation-recommender, or /starter:setup skip project-setup to stop asking here")
  assert.equal(projectLine(other, env), 'this project has no REVIEW.md and hasn\'t run claude-code-setup: run /starter:review-setup and /claude-code-setup:claude-automation-recommender, or /starter:setup skip review-md / skip project-setup to stop asking here')
  setup('skip', 'project-setup')
  const afterBoth = steps()
  assert.deepEqual([afterBoth['review-md'], afterBoth['project-setup']], ['declined', 'declined'])
  const fresh = probed(plainRepo())
  run('setup.mjs', ['skip', 'review-md', '--data', env.CLAUDE_PLUGIN_DATA], fresh, env)
  run('setup.mjs', ['skip', 'project-setup', '--data', env.CLAUDE_PLUGIN_DATA], fresh, env)
  assert.equal(projectLine(fresh, env), '')
  setup('unskip', 'review-md')
  assert.equal(projectLine(repo, env), REVIEW_LINE)
  assert.equal(setup('skip', 'nonsense').status, 1)
  assert.equal(run('setup.mjs', ['skip', 'review-md'], repo, env).status, 1)
})

test('with every step unknown the notice is a single combined line', () => {
  const { dir, env } = configDir()
  installClaudeCodeSetup(dir)
  const result = spawnSync(process.execPath, [join(scripts, 'session-check.mjs')], { cwd: plainRepo(), encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(result.stdout.trim().split('\n').length, 1)
  assert.equal(result.stdout.match(/this project/g).length, 1)
  assert.match(result.stdout, /has no REVIEW\.md and has no PROBE\.md and hasn't run claude-code-setup: run \/starter:review-setup and \/starter:probe-setup and \/claude-code-setup:claude-automation-recommender, or \/starter:setup skip review-md \/ skip probe-md \/ skip project-setup/)
})

test('outside a git repo, or in a repo without commits, the project reminders stay silent', () => {
  const { dir, env } = configDir()
  installClaudeCodeSetup(dir)
  assert.equal(projectLine(mkdtempSync(join(tmpdir(), 'starter-nogit-')), env), '')
  assert.equal(projectLine(plainRepo(false), env), '')
  assert.equal(run('setup.mjs', ['skip', 'review-md', '--data', env.CLAUDE_PLUGIN_DATA], plainRepo(false), env).status, 1)
})

test('a typed /claude-code-setup: command or the unprefixed skill marks the project as set up, printing nothing', () => {
  const { dir, env } = configDir()
  installClaudeCodeSetup(dir)
  const reset = () => {
    const file = join(env.CLAUDE_PLUGIN_DATA, 'projects.json')
    const state = JSON.parse(readFileSync(file, 'utf8'))
    for (const key of Object.keys(state)) state[key].reminded = '2000-01-01'
    writeFileSync(file, JSON.stringify(state))
  }
  const repo = probed(plainRepo())
  writeFileSync(join(repo, 'REVIEW.md'), '# review')
  assert.match(projectLine(repo, env), /hasn't run claude-code-setup/)
  // Other prompts, other plugins' commands and a prefix in the middle of the text change nothing.
  for (const prompt of ['hello', '/starter:setup', 'run /claude-code-setup:x', '/claude-code-setupx']) {
    assert.deepEqual(promptSubmit(repo, env, prompt), { status: 0, out: '' })
  }
  reset()
  assert.match(projectLine(repo, env), /hasn't run claude-code-setup/)
  assert.deepEqual(promptSubmit(repo, env, '/claude-code-setup:claude-automation-recommender'), { status: 0, out: '' })
  reset()
  assert.equal(projectLine(repo, env), '')

  const second = probed(plainRepo())
  writeFileSync(join(second, 'REVIEW.md'), '# review')
  assert.match(projectLine(second, env), /hasn't run claude-code-setup/)
  reset()
  assert.deepEqual(skillCall(second, env, 'claude-automation-recommender'), { status: 0, out: '' })
  assert.equal(projectLine(second, env), '')
})

test('a project state file that is not a JSON object is never overwritten', () => {
  for (const content of ['{not json', '', '[]', '"x"', 'null']) {
    const { env } = configDir()
    mkdirSync(env.CLAUDE_PLUGIN_DATA, { recursive: true })
    const file = join(env.CLAUDE_PLUGIN_DATA, 'projects.json')
    const repo = plainRepo()
    const untouched = () => assert.equal(readFileSync(file, 'utf8'), content, content)
    const setup = (...args) => run('setup.mjs', [...args, '--data', env.CLAUDE_PLUGIN_DATA], repo, env)
    writeFileSync(file, content)
    // The notice stays silent rather than repeat every session; the monthly notice is unaffected.
    const first = spawnSync(process.execPath, [join(scripts, 'session-check.mjs')], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env } })
    assert.equal(first.status, 0)
    assert.match(first.stdout, /monthly review due/)
    assert.doesNotMatch(first.stdout, /this project/, content)
    assert.equal(projectLine(repo, env), '', content)
    untouched()
    for (const args of [['skip', 'review-md'], ['unskip', 'review-md']]) {
      const result = setup(...args)
      assert.equal(result.status, 1)
      assert.match(result.err, /not a valid JSON object/)
      untouched()
    }
    assert.deepEqual(skillCall(repo, env, 'claude-code-setup:x'), { status: 0, out: '' })
    assert.deepEqual(promptSubmit(repo, env, '/claude-code-setup:x'), { status: 0, out: '' })
    untouched()
    const reminders = JSON.parse(setup('check').out).projectReminders
    assert.equal(reminders['review-md'], 'unknown')
    assert.equal(reminders.stateFile, `unreadable (not a valid JSON object; fix or delete it): ${file}`)
    assert.deepEqual(readdirSync(env.CLAUDE_PLUGIN_DATA).filter(name => name.endsWith('.tmp')), [])
  }
})

test('state writes keep other projects, leave no temp file, and the file stays small', () => {
  const { env } = configDir()
  mkdirSync(env.CLAUDE_PLUGIN_DATA, { recursive: true })
  const file = join(env.CLAUDE_PLUGIN_DATA, 'projects.json')
  const old = Object.fromEntries(Array.from({ length: 250 }, (_, n) => [`/old/${n}`, n < 100 ? { 'review-md': 'declined' } : { reminded: `2020-01-${String(n % 28 + 1).padStart(2, '0')}` }]))
  old['/old/newest'] = { 'review-md': 'declined', reminded: '2026-11-13' }
  writeFileSync(file, JSON.stringify(old))
  const repo = plainRepo()
  run('setup.mjs', ['skip', 'review-md', '--data', env.CLAUDE_PLUGIN_DATA], repo, env)
  const state = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(Object.keys(state).length, 200)
  assert.deepEqual(state[Object.keys(state).find(key => key.endsWith('.git'))], { 'review-md': 'declined' })
  assert.ok(state['/old/newest'], 'the most recently reminded project survives the cap')
  assert.ok(!('/old/0' in state), 'entries never reminded go first')
  assert.deepEqual(readdirSync(env.CLAUDE_PLUGIN_DATA), ['projects.json'])
})

test('a repo and its worktrees share one entry: skip in the main checkout applies in a worktree', () => {
  const { env } = configDir()
  const repo = probed(plainRepo())
  const wt = join(mkdtempSync(join(tmpdir(), 'starter-wt-')), 'wt')
  git(repo, 'worktree', 'add', '-q', wt, '-b', 'w')
  probed(wt)
  assert.equal(run('setup.mjs', ['skip', 'review-md', '--data', env.CLAUDE_PLUGIN_DATA], repo, env).status, 0)
  assert.equal(projectLine(wt, env), '')
  // Files are read from the current checkout: a REVIEW.md only in the worktree is seen there, not in the main one.
  const other = plainRepo()
  const otherWt = join(mkdtempSync(join(tmpdir(), 'starter-wt-')), 'wt')
  git(other, 'worktree', 'add', '-q', otherWt, '-b', 'w')
  writeFileSync(join(otherWt, 'REVIEW.md'), '# review')
  probed(otherWt)
  probed(other)
  assert.equal(projectLine(otherWt, env), '')
  assert.equal(projectLine(other, env), REVIEW_LINE)
})

test('claude-code-setup is not mentioned when installed but not enabled', () => {
  const { dir, env } = configDir()
  installClaudeCodeSetup(dir, false)
  const repo = probed(plainRepo())
  writeFileSync(join(repo, 'REVIEW.md'), '# review')
  assert.equal(projectLine(repo, env), '')
})

test('the monthly stamp and the project stamp are written only after the notice is printed', () => {
  const { env } = configDir()
  // A hook killed before it prints (simulated: stdout closed) must not use up the day's notices.
  const result = spawnSync(process.execPath, ['-e', `console.log = () => { throw new Error('killed') }; await import(${JSON.stringify(pathToFileURL(join(scripts, 'session-check.mjs')).href)})`, '--input-type=module'], { cwd: plainRepo(), env: { ...process.env, ...env }, encoding: 'utf8' })
  assert.equal(result.status, 0)
  assert.ok(!existsSync(join(env.CLAUDE_PLUGIN_DATA, 'last-reminder')))
  assert.ok(!existsSync(join(env.CLAUDE_PLUGIN_DATA, 'projects.json')))
})

// The test kit reads no files, so the tables in register.tsx are read here as text and compared with the agents and the manifest.
test('settings drift: the max profile matches the agents frontmatter, and MODELS and EFFORTS match the manifest options', () => {
  const plugin = join(scripts, '..')
  const source = readFileSync(join(plugin, 'hooks', 'register.tsx'), 'utf8')
  // The literal after `const NAME ... =`, up to the line that closes it.
  const literal = name => {
    const start = source.indexOf('= ', source.indexOf(`const ${name}`)) + 2
    const closer = source[start] === '{' ? '\n}' : ']'
    return new Function(`return ${source.slice(start, source.indexOf(closer, start) + closer.length)}`)()
  }
  const profiles = literal('PROFILES')
  const models = literal('MODELS')
  const efforts = literal('EFFORTS')
  const { userConfig } = JSON.parse(readFileSync(join(plugin, '.claude-plugin', 'plugin.json'), 'utf8'))
  assert.deepEqual(Object.keys(profiles), userConfig.profile.options)
  for (const role of ['reader', 'researcher', 'writer', 'reviewer']) {
    const head = readFileSync(join(plugin, 'agents', `${role}.md`), 'utf8').split('---')[1]
    assert.deepEqual([/^model:\s*(\S+)/m.exec(head)[1], /^effort:\s*(\S+)/m.exec(head)[1]], profiles.max[role])
    assert.deepEqual(userConfig[`${role}_model`].options.slice(1), models)
    assert.deepEqual(userConfig[`${role}_effort`].options.slice(1), efforts)
  }
})

test('research-check reports broken links and unlisted notes, and skips code, web links and superseded notes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'starter-research-'))
  const put = (path, text) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  const check = () => run('research-check.mjs', [], repo)
  assert.equal(check().status, 2)
  put('src/a b (1).ts', '')
  put('docs/research/index.md', '- [Cache](./cache.md): yes\n')
  put('docs/research/cache.md', '# Cache\n[part](./cache/ttl.md#x) [code](../../src/a%20b%20(1).ts) [web](https://x.y/z.md) [here](#q)\n`[no](./no.md)`\n```\n[no](./no.md)\n```\n')
  put('docs/research/cache/ttl.md', '[back](../cache.md)\n')
  put('docs/research/old.md', '---\r\nstatus: superseded\r\ndate: 2026-01-01\r\n---\r\n[new](./cache.md)\r\n')
  assert.deepEqual(check(), { out: 'PASS 4 notes', err: '', status: 0 })
  // Unfinished topics and their parts, a vault's own folders, and code of every shape are not judged.
  put('docs/research/half.md', '---\nstatus: draft\n---\n[part](./half/none.md)\n')
  put('docs/research/half/done.md', '---\nstatus: read\n---\n[no](./no.md)\n')
  put('docs/research/.trash/x.md', '[no](./no.md)\n')
  put('docs/research/cache/ttl.md', '[back](../cache.md)\n````\n```\n[no](./no.md)\n````\n> ```\n> [no](./no.md)\n> ```\n``[no](./no.md)``\n')
  assert.deepEqual(check(), { out: 'PASS 4 notes, 2 unfinished skipped', err: '', status: 0 })
  rmSync(join(repo, 'docs/research/half.md'))
  rmSync(join(repo, 'docs/research/half'), { recursive: true })
  // Links that open on Windows but not on GitHub.
  put('docs/research/cache/ttl.md', '[a](../../../src/A%20b%20(1).ts) [b](C:/x.ts) [c](..\\cache.md)\n')
  assert.deepEqual(check().out.split('\n'), [
    'cache/ttl.md: broken link ../../../src/A%20b%20(1).ts', 'cache/ttl.md: not a relative link C:/x.ts',
    'cache/ttl.md: not a relative link ..\\cache.md', 'FAIL 3 problems',
  ])
  put('docs/research/cache/ttl.md', '[back](../cache.md)\n')
  put('docs/research/loose.md', 'status: superseded\n[gone](./gone.md)\n')
  put('docs/research/cache/orphan.md', '[self](./orphan.md)\n')
  const bad = check()
  assert.equal(bad.status, 1)
  assert.deepEqual(bad.out.split('\n').sort(), [
    'FAIL 3 problems', 'cache/orphan.md: no note links to it', 'loose.md: broken link ./gone.md', 'loose.md: not in index.md',
  ])
})

test('plan-check runs every check, names the failures, and runs nothing in another author\'s plan', () => {
  const repo = mkdtempSync(join(tmpdir(), 'starter-plan-'))
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.email', 'Me@x')
  const plan = author => [
    '﻿---', 'cycle: c', `author: ${author}`, 'phase: build', '---', '## Items',
    '- [x] 1. passes', '  check: `true`',
    '- [ ] 2. fails', '  more text', '  check: `echo boom; exit 3`',
    '- [X] 3. writes a file', '  check: touch ran.txt',
    '- [ ] 4. no check',
    '```', '- [ ] 5. an example in a fence', '  check: `false`', '```',
    '## Log', '- plan: x',
  ].join('\r\n')
  writeFileSync(join(repo, 'p.md'), plan('me@X'))
  const r = run('plan-check.mjs', ['p.md'], repo)
  assert.equal(r.out, 'FAIL 2/4: 2, 4')
  assert.equal(r.status, 1)
  assert.match(r.err, /--- 2: exit 3\nboom/)
  assert.ok(existsSync(join(repo, 'ran.txt')))

  rmSync(join(repo, 'ran.txt'))
  for (const author of ['other@x', 'me@x\r\nauthor: me@x']) {
    writeFileSync(join(repo, 'p.md'), plan(author))
    const foreign = run('plan-check.mjs', ['p.md'], repo)
    assert.equal(foreign.status, 2)
    assert.match(foreign.err, /ran nothing/)
    assert.ok(!existsSync(join(repo, 'ran.txt')))
  }

  writeFileSync(join(repo, 'p.md'), '---\ncycle: c\nauthor: me@x\nphase: build\n---\n## Items\n- [ ] 1. a\n  check: `true`\n')
  assert.deepEqual(run('plan-check.mjs', ['p.md'], repo), { out: 'PASS 1/1', err: '', status: 0 })
})

test('plan-check runs a command shared by several items once, across group headings', () => {
  const repo = mkdtempSync(join(tmpdir(), 'starter-plan-'))
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.email', 'me@x')
  writeFileSync(join(repo, 'p.md'), [
    '---', 'cycle: c', 'author: me@x', 'phase: build', '---', '## Items',
    '### Group 1: a', 'Files: src/a', '- [ ] 1. a', '  check: `echo x >> ran.txt`', '- [ ] 2. b', '  check: echo y >> bad.txt; false',
    '### Group 2 (lane 2): b', 'Files: src/b', '- [ ] 3. c', '  check: echo x >> ran.txt', '- [ ] 4. d', '  check: echo y >> bad.txt; false',
  ].join('\n'))
  const r = run('plan-check.mjs', ['p.md'], repo)
  assert.equal(r.out, 'FAIL 2/4: 2, 4')
  assert.match(r.err, /--- 4: same command as 2, which failed/)
  assert.equal(readFileSync(join(repo, 'ran.txt'), 'utf8'), 'x\n')
  assert.equal(readFileSync(join(repo, 'bad.txt'), 'utf8'), 'y\n')
})

test('plan-check skips indented example fences, keeps long output, and works from outside the repo', () => {
  const root = mkdtempSync(join(tmpdir(), 'starter-plan-'))
  const repo = join(root, 'repo')
  mkdirSync(repo)
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.email', 'me@x')
  const plan = (front, items) => ['---', ...front, '---', '## Items', ...items].join('\n')
  writeFileSync(join(repo, 'p.md'), plan(['cycle: c', 'author: me@x', 'phase: build'], [
    '- [ ] 1. an example inside the item:', '  ```', '  check: touch example.txt', '  ```', '  check: touch real.txt',
    '- [ ] 2. loud', '  check: `yes | head -c 2000000; exit 0`',
  ]))
  const r = run('plan-check.mjs', [join(repo, 'p.md')], root)
  assert.equal(r.out, 'PASS 2/2')
  assert.ok(existsSync(join(repo, 'real.txt')) && !existsSync(join(repo, 'example.txt')))

  writeFileSync(join(repo, 'p.md'), plan(['author: me@x'], ['- [ ] 1. a', '  check: touch nocycle.txt']))
  assert.equal(run('plan-check.mjs', ['p.md'], repo).status, 2)
  assert.ok(!existsSync(join(repo, 'nocycle.txt')))
  // A wrapped line that starts with inline code is not a fence: the items after it still count.
  writeFileSync(join(repo, 'p.md'), plan(['cycle: c', 'author: me@x', 'phase: build'], [
    '- [ ] 1. a', '  ```x``` inline', '  check: true', '- [ ] 2. b', '  check: false',
  ]))
  assert.equal(run('plan-check.mjs', ['p.md'], repo).out, 'FAIL 1/2: 2')
  // A plan outside any repository runs nothing, even when a global user.email matches.
  const loose = join(root, 'loose')
  mkdirSync(loose)
  writeFileSync(join(loose, 'p.md'), plan(['cycle: c', 'author: me@x', 'phase: build'], ['- [ ] 1. a', '  check: true']))
  const outside = run('plan-check.mjs', ['p.md'], loose, { GIT_CONFIG_GLOBAL: join(repo, '.git', 'config'), GIT_CEILING_DIRECTORIES: root })
  assert.equal(outside.status, 2)
  assert.match(outside.err, /not in a git repository/)
  assert.equal(run('plan-check.mjs', ['missing.md'], repo).status, 2)
})

test('plan-check fails a P0/P1 rule card that no file outside the plan names as <cycle>/RC<nn>', () => {
  const repo = mkdtempSync(join(tmpdir(), 'starter-plan-'))
  git(repo, 'init', '-q')
  git(repo, 'config', 'user.email', 'me@x')
  mkdirSync(join(repo, 'docs', 'plans'), { recursive: true })
  writeFileSync(join(repo, 'docs', 'plans', 'quota.md'), [
    '---', 'cycle: quota', 'author: me@x', 'phase: build', '---',
    '## Rules',
    '### RC01 a full class refuses', '- **Priority:** P0', '- **Rule:** names quota/RC02 in passing',
    '### RC02 the last seat is taken', '- **Priority:** P1',
    '### RC03 the count is shown', '- **Priority:** P2',
    '### ~~RC04~~ dropped: not needed',
    '### RC05 no priority means P1',
    '## Items', '- [ ] 1. a', '  check: true',
  ].join('\n'))
  const check = () => run('plan-check.mjs', ['docs/plans/quota.md'], repo)
  let r = check()
  assert.equal(r.out, 'FAIL 1/1 · rules 0/3: RC01, RC02, RC05')
  assert.equal(r.status, 1)
  assert.match(r.err, /--- RC01: no file outside the plan names quota\/RC01/)

  mkdirSync(join(repo, 'test'))
  // Untracked files count; a longer slug or id that only contains the tag does not.
  writeFileSync(join(repo, 'test', 'quota.test.js'), "test('quota/RC01 full', () => {})\ntest('bigquota/RC02', () => {})\ntest('quota/RC050', () => {})\n")
  r = check()
  assert.equal(r.out, 'FAIL 1/1 · rules 1/3: RC02, RC05')
  writeFileSync(join(repo, 'test', 'more.py'), '# quota/RC02\n# quota/RC05\n')
  assert.deepEqual(check(), { out: 'PASS 1/1 · rules 3/3', err: '', status: 0 })
})
