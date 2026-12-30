#!/usr/bin/env node
// Review gate: makes the rules' "call code-review for larger changes" reliable on models that skip it.
//
//   SessionStart:  node review-gate.mjs start    snapshot the working tree as the session's review base
//   Stop:          node review-gate.mjs stop     if the change since the base crosses the threshold and code-review
//                                                wasn't called since, ask Claude once to run it before stopping
//   node review-gate.mjs on|off --data <dir>     turn the gate on or off (setup passes the plugin data dir)
//
// Codex (agent-groundwork's installer wires it): add `--host codex --data <dir>` to start and stop. Codex has no readable
// transcript, so a review is a SubagentStart hook calling `mark`: a subagent whose agent_type is the reviewer sets
// `reviewed` in the session's state, and the next stop treats it like a transcript review.
//
// The block reason lets Claude answer in one line when the change is not risky (no network, permissions or stored data).
// Off also with CLAUDE_STARTER_REVIEW_GATE=off in the environment (settings.json "env").
//
// Threshold, as in the rules: 2 or more non-test files with at least 15 changed lines in total, or more than 50
// non-test lines (docs, lockfiles, generated files and pure renames not counted; whitespace-only changes neither).
// Each change set is gated once: after a review, or after Claude answered the gate
// without one, the base moves to the current state. Changes that came from outside the session (pull, merge,
// checkout, reset, rebase in the reflog) also move the base. Any failure lets Claude stop.
//
// While a background subagent or workflow runs, its half-written files are not asked about: the gate waits and asks once
// when nothing runs any more. A reviewer inside a workflow counts as the review of what the workflow built, unless an agent
// that can edit was still at work after it started; what the lead or another subagent wrote is still asked about.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const MIN_FILES = 2
export const MIN_FILES_LINES = 15
export const MIN_LINES = 50
const STATE_DAYS = 30
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|testdata|fixtures|e2e)\/|\.(test|spec)\.[^/]+$|_(test|spec)\.[^/]+$|(^|\/)(test_[^/]*|conftest)\.py$/i
// FooTest.java, BarTests.cs: case-sensitive, so Contest.java or Latest.kt stay code.
const CLASS_TEST_PATH = /(^|\/)[A-Z][A-Za-z0-9]*Tests?\.(java|kt|cs)$/
const DOC_PATH = /(^|\/)docs?\/|\.(md|mdx|markdown|rst|txt|adoc)$/i
const IGNORED_PATH = /(^|\/)\.claude\//
// Lockfiles and build output: changed by tools, not written by hand.
const GENERATED_PATH = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|bun\.lockb|go\.sum|[^/]+\.lock)$|(^|\/)(dist|build|out|coverage|__snapshots__)\/|\.(min\.[^/]+|snap|map)$/i
// Untracked files larger than this are left out of snapshots: hashing them can outlast the hook's timeout.
const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024
const REVIEW_CALL = /code-review/
const REVIEWER_AGENT = /(^|:)reviewer$/
const READING_AGENT = /(^|:)(reader|Explore|Plan)$|^starter:researcher$/
// Agent, Workflow: the lead delegates its edits, so these calls can change files too.
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Agent', 'Workflow'])
// Entries of the Stop input's background_tasks that can change files and end by themselves (a dev server may never end).
const BACKGROUND_WORK = new Set(['subagent', 'workflow'])
const FOREIGN_REFLOG = /^(pull|merge|checkout|reset|rebase|cherry-pick|am)\b/

function git(cwd, args, env, input) {
  return execFileSync('git', ['-c', 'core.longpaths=true', ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, ...env }, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
  }).trim()
}

// The environment for git commands that read or write snapshot objects: the session's own index, and its own object
// dir with the repository's objects as an alternate, so snapshots never write into the user's .git.
export function snapshotEnv(cwd, files) {
  const objects = git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'])
  mkdirSync(files.objects, { recursive: true })
  return { GIT_INDEX_FILE: files.index, GIT_OBJECT_DIRECTORY: files.objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects }
}

// A tree object for the working tree as it is now: tracked changes, staged or not, plus untracked files that
// .gitignore doesn't exclude (except large ones). Built in the session's own index file (seeded from the real one),
// so the user's index is untouched and later snapshots reuse its stat cache.
export function snapshot(cwd, files) {
  const env = snapshotEnv(cwd, files)
  if (!existsSync(files.index)) {
    const gitDir = git(cwd, ['rev-parse', '--absolute-git-dir'])
    if (existsSync(join(gitDir, 'index'))) {
      copyFileSync(join(gitDir, 'index'), files.index)
    }
  }
  const top = git(cwd, ['rev-parse', '--show-toplevel'])
  // --full-name: paths from the top, whatever folder the session runs in.
  const large = git(cwd, ['ls-files', '-o', '--exclude-standard', '-z', '--full-name', '--', ':/']).split('\0').filter(Boolean)
    .filter(path => {
      try {
        return statSync(join(top, path)).size > MAX_UNTRACKED_BYTES
      } catch {
        return false
      }
    })
  // Pathspecs on stdin: one argument per large file could pass the command-line length limit.
  const pathspecs = [':/', ...large.map(path => `:(top,exclude,literal)${path}`)].join('\0')
  git(cwd, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], env, pathspecs)
  return git(cwd, ['write-tree'], env)
}

// Hand-written code files changed between two trees, with their changed line counts. Renames are followed and
// whitespace is ignored, so a pure rename or a reformat counts as no change.
export function changedCode(cwd, fromTree, toTree, env) {
  if (fromTree === toTree) {
    return []
  }
  // -z: raw paths (no quoting of non-ASCII names). A record is "added<TAB>deleted<TAB>path", or for a rename
  // "added<TAB>deleted<TAB>" followed by the old and the new path as two more records; the new path is the one judged.
  // A moved submodule pointer is the submodule's change, not code written here.
  const records = git(cwd, ['diff', '--numstat', '-z', '-M', '-w', '--ignore-submodules=all', fromTree, toTree], env).split('\0')
  const files = []
  for (let i = 0; i < records.length; i++) {
    const [added, deleted, path] = records[i].split('\t')
    if (path === undefined) {
      continue
    }
    files.push({ path: path === '' ? records[(i += 2)] : path, lines: (Number(added) || 0) + (Number(deleted) || 0) })
  }
  return files.filter(f => f.path && f.lines > 0 &&
    ![TEST_PATH, CLASS_TEST_PATH, DOC_PATH, IGNORED_PATH, GENERATED_PATH].some(re => re.test(f.path)))
}

export function crosses(files) {
  const lines = files.reduce((sum, f) => sum + f.lines, 0)
  return { files: files.length, lines, over: (files.length >= MIN_FILES && lines >= MIN_FILES_LINES) || lines > MIN_LINES }
}

// What the transcript holds from line `from` on: a review (the Skill tool calling code-review, the reviewer subagent,
// or the user typing /code-review), whether the workflows since `at` were reviewed, anything that can change files (a tool
// call, or background work reporting its end), the files this session's own calls wrote, and whether it started a subagent
// that can edit. Complete lines only: a line still being written is read on the next check.
export function scanTranscript(transcriptPath, from, at = Infinity) {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return { reviewed: false, workflowReviewed: false, edited: true, written: [], delegated: false, lines: from }
  }
  const lines = readFileSync(transcriptPath, 'utf8').split('\n').slice(0, -1)
  let reviewed = false
  let edited = false
  let delegated = false
  const written = []
  for (const line of lines.slice(from)) {
    edited ||= line.includes('<task-notification>')
    if (!line.includes('tool_use') && !line.includes('code-review')) {
      continue
    }
    try {
      const entry = JSON.parse(line)
      const content = entry.message?.content
      if (entry.type === 'assistant' && Array.isArray(content)) {
        for (const block of content) {
          if (block?.type !== 'tool_use') {
            continue
          }
          reviewed ||= (block.name === 'Skill' && REVIEW_CALL.test(String(block.input?.skill ?? ''))) ||
            (block.name === 'Agent' && REVIEWER_AGENT.test(String(block.input?.subagent_type ?? '')))
          edited ||= EDIT_TOOLS.has(block.name)
          delegated ||= block.name === 'Agent' && !READING_AGENT.test(String(block.input?.subagent_type ?? ''))
          const path = block.input?.file_path ?? block.input?.notebook_path
          if (EDIT_TOOLS.has(block.name) && path) {
            written.push(String(path).replaceAll('\\', '/').toLowerCase())
          }
        }
      } else if (entry.type === 'user') {
        reviewed ||= /<command-name>\/code-review<\/command-name>/.test(typeof content === 'string' ? content : JSON.stringify(content))
      }
    } catch {
      // Not JSON: skip it.
    }
  }
  return { reviewed, workflowReviewed: workflowsReviewed(lines, at), edited, written, delegated, lines: lines.length }
}

// Whether the workflow runs that started agents since `at` were all reviewed: in each, a reviewer started after the last agent
// that can edit was done. Claude Code writes an agent's meta.json into the run's folder when the agent starts, and its
// transcript, agent-<id>.jsonl, until it ends. The launch may be long before `from`, so every line is looked at.
function workflowsReviewed(lines, at) {
  const dirs = new Set()
  for (const line of lines) {
    if (line.includes('"transcriptDir"')) {
      try {
        dirs.add(JSON.parse(line).toolUseResult?.transcriptDir)
      } catch {
        // Not JSON: skip it.
      }
    }
  }
  // Per run, the last agent that reviewed or could edit; a run that only read has none.
  const last = [...dirs].filter(dir => dir && existsSync(dir)).map(dir => readdirSync(dir)
    .filter(name => name.endsWith('.meta.json'))
    .map(name => ({ path: join(dir, name), started: statSync(join(dir, name)).mtimeMs }))
    .filter(agent => agent.started > at)
    .map(({ path, started }) => {
      const type = agentType(path)
      const log = path.replace(/\.meta\.json$/, '.jsonl')
      return { type, time: REVIEWER_AGENT.test(type) || !existsSync(log) ? started : Math.max(started, statSync(log).mtimeMs) }
    })
    .sort((a, b) => b.time - a.time)
    .find(agent => !READING_AGENT.test(agent.type))?.type).filter(Boolean)
  return last.length > 0 && last.every(type => REVIEWER_AGENT.test(type))
}

// A record cut short by a crash is an agent that may have edited.
function agentType(path) {
  try {
    return String(JSON.parse(readFileSync(path, 'utf8')).agentType)
  } catch {
    return 'unknown'
  }
}

// Whether HEAD moved since `head` through something other than this session's own commits: a pull, merge,
// checkout, reset or rebase in HEAD's reflog. An entry that left HEAD on the same commit (`checkout -b`, `switch -c`)
// brought nothing in, so Claude branching before it commits its own work doesn't hide that work from the gate.
// Claude's own merge, pull or rebase still count as foreign.
export function foreignMove(cwd, head) {
  if (!head) {
    return false
  }
  const current = git(cwd, ['rev-parse', 'HEAD'])
  if (current === head) {
    return false
  }
  const entries = git(cwd, ['reflog', '-n', '100', '--format=%H %gs', 'HEAD']).split('\n').map(line => {
    const [sha, ...subject] = line.split(' ')
    return { sha, subject: subject.join(' ') }
  })
  // The entry that reached `head` is what put HEAD there before the session, so stop before judging it.
  for (const [i, { sha, subject }] of entries.entries()) {
    if (sha === head) {
      return false
    }
    const moved = !entries[i + 1] || entries[i + 1].sha !== sha
    if (moved && FOREIGN_REFLOG.test(subject)) {
      return true
    }
  }
  return true
}

function headOf(cwd) {
  try {
    return git(cwd, ['rev-parse', 'HEAD'])
  } catch {
    return null
  }
}

const args = process.argv.slice(2)
const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
const codex = option('--host') === 'codex'

function dataDir() {
  return option('--data') || process.env.CLAUDE_PLUGIN_DATA || join(tmpdir(), 'agent-groundwork')
}

function sessionFiles(sessionId) {
  const dir = join(dataDir(), 'review-gate')
  const id = String(sessionId).replace(/[^\w-]/g, '_')
  return { dir, state: join(dir, `${id}.json`), index: join(dir, `${id}.index`), objects: join(dir, `${id}.objects`) }
}

export function gateOff(dir = dataDir()) {
  return /^(off|0|false|no)$/i.test(process.env.CLAUDE_STARTER_REVIEW_GATE ?? '') || existsSync(join(dir, 'review-gate-off'))
}

function readInput() {
  try {
    return JSON.parse(readFileSync(0, 'utf8') || '{}')
  } catch {
    return {}
  }
}

function save(file, state) {
  writeFileSync(file, JSON.stringify(state))
}

// State, index and object dirs of sessions not seen for 30 days.
function prune(dir) {
  const cutoff = Date.now() - STATE_DAYS * 24 * 60 * 60 * 1000
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).mtimeMs < cutoff) {
      rmSync(path, { force: true, recursive: true })
    }
  }
}

function start(input, files = sessionFiles(input.session_id), transcriptLines = 0) {
  const cwd = input.cwd || process.cwd()
  mkdirSync(files.dir, { recursive: true })
  prune(files.dir)
  rmSync(files.index, { force: true })
  rmSync(files.objects, { force: true, recursive: true })
  save(files.state, { base: snapshot(cwd, files), head: headOf(cwd), transcriptLines, at: Date.now() })
}

// SubagentStart (Codex): a reviewer subagent is a review. Anything else changes nothing.
function mark(input) {
  if (!REVIEWER_AGENT.test(String(input.agent_type ?? ''))) {
    return
  }
  const files = sessionFiles(input.session_id)
  mkdirSync(files.dir, { recursive: true })
  const state = existsSync(files.state) ? JSON.parse(readFileSync(files.state, 'utf8')) : {}
  save(files.state, { ...state, reviewed: true })
}

function stop(input) {
  const cwd = input.cwd || process.cwd()
  const files = sessionFiles(input.session_id)
  mkdirSync(files.dir, { recursive: true })
  if (!existsSync(files.state)) {
    // No base (a session the start hook missed, or pruned state): the tree as it is now becomes the base. Falling back
    // to HEAD would count changes that other sessions or the user made before this one as this session's work.
    start(input, files, codex ? 0 : scanTranscript(input.transcript_path, 0).lines)
    return
  }
  const state = JSON.parse(readFileSync(files.state, 'utf8'))
  if (!state.base) {
    // Only a mark exists (start never ran): the tree as it is now is the base, as above.
    start(input, files)
    return
  }
  if (!input.stop_hook_active) {
    // A new turn: the user may have interrupted before the last ask was answered.
    state.asked = false
  }
  // Its workflows are looked at only when nothing runs any more: until then a run may still build after its last review.
  const busy = !codex && (input.background_tasks?.some(task => BACKGROUND_WORK.has(task.type)) ?? false)
  // Codex: no transcript, so any turn may have edited; a reviewer mark is the review.
  const scan = codex ? { reviewed: state.reviewed === true, edited: true, lines: 0 } : scanTranscript(input.transcript_path, state.transcriptLines, busy ? Infinity : state.at)
  const foreign = foreignMove(cwd, state.head)
  // stop_hook_active is also set when another plugin's Stop hook blocked: only a stop after this gate asked answers it.
  // Codex: any such stop does (multi-harness/RC03).
  const answered = input.stop_hook_active && (codex || state.asked)
  const settled = scan.reviewed || answered || foreign
  if (!settled && busy) {
    // The base and the transcript position stay, so the check after the work ends sees everything from here on.
    save(files.state, state)
    return
  }
  if (!settled && !scan.edited) {
    // Nothing since the last check could have changed files: skip the snapshot.
    save(files.state, { ...state, transcriptLines: scan.lines })
    return
  }
  const now = snapshot(cwd, files)
  const next = { base: now, head: headOf(cwd), transcriptLines: scan.lines, at: Date.now(), ...(codex && { reviewed: false }) }
  // Reviewed, answered the gate already, or the change came from outside the session: this state is the new base.
  if (settled) {
    save(files.state, next)
    return
  }
  const changed = changedCode(cwd, state.base, now, snapshotEnv(cwd, files))
  // The run's reviewer read what the run built. A change the lead or another subagent made beside it is still open.
  const own = changed.some(file => scan.written?.some(path => path.endsWith(`/${file.path.toLowerCase()}`) || path === file.path.toLowerCase()))
  if (scan.workflowReviewed && !scan.delegated && !own) {
    save(files.state, next)
    return
  }
  const size = crosses(changed)
  if (!size.over) {
    save(files.state, { ...state, transcriptLines: scan.lines })
    return
  }
  save(files.state, { ...state, transcriptLines: scan.lines, asked: true })
  const list = changed.slice(0, 8).map(f => f.path).join(', ') + (changed.length > 8 ? ', ...' : '')
  console.log(JSON.stringify({
    decision: 'block',
    reason: `agent-groundwork review gate: since the last review this session changed ${size.files} non-test file(s), ` +
      `${size.lines} line(s) (${list}). Send the change to the \`reviewer\` subagent` +
      (codex ? '. For each finding ' : `, which runs code-review itself, or call the code-review skill with the Skill tool if that agent isn't ` +
        `available (effort: the one the repository's REVIEW.md gives this change's risk tier; \`medium\` when there is no ` +
        'REVIEW.md or the tier is unclear). For each finding ') +
      'that is more than a note (after the first review of a change, only the musts): reproduce it with a command or a throwaway test, then send the fix to the writer; dismiss it only with evidence (the ' +
      'line you read, or a command you ran and its output); report it as unverified only if checking would take ' +
      'more than a few minutes or needs the user\'s decision. "The task\'s examples pass" and "it was like that ' +
      'before" are not evidence. If the change is only docs, a rename or formatting, if it is not risky (no network, ' +
      'permissions or stored data), or if these changes were not made in this session (a pull, a merge, the user\'s ' +
      'own edits), say so in one line and stop.',
  }))
}

const [command] = args
if (command === 'on' || command === 'off') {
  const dir = dataDir()
  mkdirSync(dir, { recursive: true })
  const flag = join(dir, 'review-gate-off')
  if (command === 'off') {
    writeFileSync(flag, '')
  } else {
    rmSync(flag, { force: true })
  }
  console.log(`review gate ${command}`)
} else if (command === 'start' || command === 'stop' || (codex && command === 'mark')) {
  // A hook must never break a session: any error (not a git repo, no git, a bad state file) means "do nothing".
  try {
    if (!gateOff()) {
      const input = readInput()
      if (input.session_id) {
        command === 'start' ? start(input) : command === 'stop' ? stop(input) : mark(input)
      }
    }
  } catch {
    // stay silent
  }
}
