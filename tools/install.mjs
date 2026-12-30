#!/usr/bin/env node
// Installs agent-groundwork's rules, skills and role agents into Codex CLI or OpenCode (the Claude plugin needs no installer).
//
//   node tools/install.mjs codex|opencode [--uninstall] [--home <dir>]
//
// Writes only to the documented user locations, and records every file and entry it wrote in
// ~/.agent-groundwork/install.json, so --uninstall removes exactly those. Files that are the user's (AGENTS.md,
// hooks.json, opencode.json) only gain a block, hook entries or one `instructions` entry; one that can't be read safely
// is never written. CODEX_HOME and XDG_CONFIG_HOME are honoured; OPENCODE_CONFIG is not.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = join(dirname(fileURLToPath(import.meta.url)), '..', 'plugins', 'starter')
const SKILLS = ['cycle', 'research', 'grill', 'probe-setup', 'review-setup', 'architecture-setup', 'clean-worktrees']
const AGENTS = ['reader', 'researcher', 'writer', 'reviewer']
const SCRIPTS = ['plan-check', 'research-check', 'worktrees', 'review-gate']
const BEGIN = '<!-- agent-groundwork:begin -->'
const END = '<!-- agent-groundwork:end -->'
const HOOK_MARK = '/.agent-groundwork/scripts/'
const AGENTS_MD_CAP = 32 * 1024
// `code-review` is allowed only as the phase name (`**code-review**` heading, the phase list), never as the skill.
const NOT_PORTED = /AskUserQuestion|CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA|\/starter:|\$ARGUMENTS|code-review|\/phase|subagent_type/

class Failure extends Error {}

const fwd = path => path.replace(/\\/g, '/')
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const read = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')

// ---- host-neutral text ------------------------------------------------------------------------------------------------
// The sources are written for Claude Code; this table turns them into text any harness can follow.
const ASK = 'your harness\'s ask-the-user tool if it has one (`question` in OpenCode), otherwise ask in your reply and wait'
const TABLE = [
  // The /phase pane and the visual-plan skill are not ported: their sentences go.
  [/ The pane shows the first six as stations and `n\/6`, where n is the position of the current phase; `done` shows 6\/6, all filled\./, ''],
  [/; the `\/phase` pane shows a card as covered when this line has a value/, ''],
  [/The pane and the writer read it by these rules\./, 'The writer reads it by these rules.'],
  [/Neither the pane nor `plan-check\.mjs` reads it\./, '`plan-check.mjs` does not read it.'],
  [/ The `visual-plan` skill can render it as a page; the file stays the source of truth\./, ''],
  // The code-review skill is Claude's: the reviewer reads the diff itself. The phase name `code-review` stays: plan files
  // are read by the Claude pane and plan-check whichever host wrote them.
  [/Call the `code-review` skill on the given range[\s\S]*?connects to\./, 'Review the given range by reading the diff and the code it touches.'],
  [/ and do not call the `code-review` skill\./, '.'],
  [/, with the `code-review` skill\./, ', by reading the diff and the code it touches.'],
  [/AskUserQuestion cards/g, 'questions'],
  [/AskUserQuestion/g, ASK],
  [/`?\/starter:([a-z-]+)`?/g, 'the `groundwork-$1` skill'],
  [/\. `\$ARGUMENTS` decides/, '. The text the user gave with the skill decides'],
  [/`\$ARGUMENTS`|\$ARGUMENTS/g, 'the text the user gave with the skill'],
]

export function neutral(text, root) {
  let out = text.replace(/\r\n/g, '\n').replaceAll('${CLAUDE_PLUGIN_ROOT}', root)
  for (const [from, to] of TABLE) {
    out = out.replace(from, to)
  }
  const left = NOT_PORTED.exec(out.replace(/\*\*code-review\*\*|`code-review`, `probe`/g, ''))
  if (left) {
    throw new Failure(`ported text still contains "${left[0]}"`)
  }
  return out
}

// `---` front matter with single-line `key: value` pairs, and the body after it.
function split(text) {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)
  if (!match) {
    throw new Failure('a source file has no front matter')
  }
  const front = {}
  for (const line of match[1].split('\n')) {
    const i = line.indexOf(':')
    front[line.slice(0, i)] = line.slice(i + 1).trim()
  }
  return { front, body: match[2] }
}

// ---- the files each part writes: [path, content] ---------------------------------------------------------------------
function skillFiles(home, root) {
  const files = []
  for (const name of SKILLS) {
    const { front, body } = split(neutral(read(join(source, 'skills', name, 'SKILL.md')), root))
    const dir = join(home, '.agents', 'skills', `groundwork-${name}`)
    files.push([join(dir, 'SKILL.md'), `---\nname: groundwork-${name}\ndescription: ${JSON.stringify(front.description)}\nmetadata:\n  opencode/autoinvoke: false\n---\n${body}`])
    // The source skills are user-invoked only: openai.yaml turns implicit invocation off in Codex, and metadata
    // opencode/autoinvoke does the same in OpenCode (the Agent Skills spec has no top-level field for it).
    files.push([join(dir, 'agents', 'openai.yaml'), 'policy:\n  allow_implicit_invocation: false\n'])
    const references = join(source, 'skills', name, 'references')
    for (const file of existsSync(references) ? readdirSync(references) : []) {
      files.push([join(dir, 'references', file), neutral(read(join(references, file)), root)])
    }
  }
  return files
}

function agentParts(name, root) {
  const { front, body } = split(neutral(read(join(source, 'agents', `${name}.md`)), root))
  return { name, description: front.description, effort: front.effort, readOnly: /^Edit,/.test(front.disallowedTools ?? ''), body: body.trim() }
}

function codexAgent(agent) {
  if (agent.body.includes("'''")) {
    throw new Failure(`${agent.name}: text holds a TOML literal string terminator`)
  }
  return `name = ${JSON.stringify(agent.name)}\ndescription = ${JSON.stringify(agent.description)}\n` +
    `model_reasoning_effort = ${JSON.stringify(agent.effort)}\ndeveloper_instructions = '''\n${agent.body}\n'''\n`
}

function opencodeAgent(agent) {
  const permissions = agent.readOnly ? 'permissions:\n  - action: edit\n    resource: "*"\n    effect: deny\n' : ''
  return `---\ndescription: ${JSON.stringify(agent.description)}\nmode: subagent\n${permissions}---\n${agent.body}\n`
}

function hookEntries(root) {
  const command = sub => `node "${root}/scripts/review-gate.mjs" ${sub} --host codex --data "${root}/data"`
  const group = (sub, matcher) => ({ ...(matcher && { matcher }), hooks: [{ type: 'command', command: command(sub), timeout: 10 }] })
  return { SessionStart: group('start', 'startup|clear'), SubagentStart: group('mark'), Stop: group('stop') }
}

// ---- the user's files ---------------------------------------------------------------------------------------------------
// Where the block sits in text: { start, end } (end is past the end marker), null for none, 'broken' unless there is exactly
// one begin followed by one end (a broken block is never rewritten: guessing where it ends could delete the user's text).
function findBlock(text) {
  const begins = text.split(BEGIN).length - 1
  const ends = text.split(END).length - 1
  if (!begins && !ends) {
    return null
  }
  const start = text.indexOf(BEGIN)
  const end = text.indexOf(END)
  return begins !== 1 || ends !== 1 || end < start ? 'broken' : { start, end: end + END.length }
}

function readJson(path, what) {
  if (!existsSync(path)) {
    return { exists: false, data: {} }
  }
  try {
    const data = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
    if (!isObject(data)) {
      throw new Error('not a JSON object')
    }
    return { exists: true, data }
  } catch (e) {
    throw new Failure(`${path}: ${what} is not plain JSON (${e.message}); left unchanged`)
  }
}

const writeJson = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`)

// Every hook of ours taken out of a list of matcher groups; a group left empty goes, the user's own stay as they were.
function strip(groups) {
  let removed = 0
  const kept = []
  for (const group of groups) {
    if (!isObject(group) || !Array.isArray(group.hooks)) {
      kept.push(group)
      continue
    }
    const hooks = group.hooks.filter(h => !(typeof h?.command === 'string' && fwd(h.command).includes(HOOK_MARK)))
    removed += group.hooks.length - hooks.length
    if (hooks.length) {
      kept.push(hooks.length === group.hooks.length ? group : { ...group, hooks })
    }
  }
  return { kept, removed }
}

function checkHooks(data, path) {
  if (data.hooks !== undefined && !isObject(data.hooks)) {
    throw new Failure(`${path}: "hooks" is not an object; left unchanged`)
  }
  for (const [event, groups] of Object.entries(data.hooks ?? {})) {
    if (!Array.isArray(groups)) {
      throw new Failure(`${path}: hooks.${event} is not an array; left unchanged`)
    }
  }
}

// ---- directories we made, so uninstall can take them away again ---------------------------------------------------
// Every directory install itself creates is recorded one by one (the missing ancestors too), and only those are removed.
function makeDir(dir, made) {
  const missing = []
  // Up to the root: a root that does not exist (an unused drive) ends the walk, and mkdirSync below throws.
  for (let d = dir; !lstatSync(d, { throwIfNoEntry: false }); d = dirname(d)) {
    missing.push(d)
    if (dirname(d) === d) {
      break
    }
  }
  mkdirSync(dir, { recursive: true })
  for (const d of missing) {
    if (!made.includes(d)) {
      made.push(d)
    }
  }
}

// A path is recorded only after its write succeeded; a file this call began and could not finish is removed again.
// (Preflight has already refused any path that exists and is not ours, so the file here is new or ours.)
function write(path, content, made, files) {
  makeDir(dirname(path), made)
  const ours = files.includes(path)
  try {
    writeFileSync(path, content)
  } catch (e) {
    if (!ours) {
      rmSync(path, { force: true })
    }
    throw e
  }
  if (!ours) {
    files.push(path)
  }
}

// Install never overwrites a file of the user's: a target that exists and that no host or the shared root lists as written
// by us stops the install before anything is written.
function refuseForeign(state, targets) {
  const known = new Set([...state.shared.files, ...Object.values(state.hosts).flatMap(h => h.files)].map(f => resolve(f)))
  const foreign = targets.filter(f => lstatSync(f, { throwIfNoEntry: false }) && !known.has(resolve(f)))
  if (foreign.length) {
    throw new Failure(`${foreign[0]} already exists and is not from agent-groundwork${foreign.length > 1 ? ` (and ${foreign.length - 1} more)` : ''}; nothing was written`)
  }
}

const sharedTargets = p => [...SCRIPTS.map(n => join(p.root, 'scripts', `${n}.mjs`)), join(p.root, 'rules.md'), ...skillFiles(p.home, p.root).map(([path]) => path)]

// Deepest first, each only if it is a real directory (a link is never followed) and empty: no recursion into other
// people's folders.
function removeDirs(dirs) {
  for (const dir of [...dirs].sort((x, y) => y.length - x.length)) {
    try {
      if (lstatSync(dir).isDirectory() && !readdirSync(dir).length) {
        rmdirSync(dir)
      }
    } catch {
      // already gone, or not ours to remove
    }
  }
}

function removeFiles(files, made) {
  for (const file of files) {
    rmSync(file, { force: true })
  }
  removeDirs(made)
}

// ---- main ---------------------------------------------------------------------------------------------------------------
function paths(home) {
  const root = fwd(join(home, '.agent-groundwork'))
  return {
    home, root,
    state: join(home, '.agent-groundwork', 'install.json'),
    codex: process.env.CODEX_HOME || join(home, '.codex'),
    opencode: join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode'),
  }
}

function loadState(p) {
  return existsSync(p.state) ? JSON.parse(readFileSync(p.state, 'utf8')) : { shared: { files: [], dirs: [] }, hosts: {} }
}

function installShared(p, state) {
  const { files, dirs } = state.shared
  for (const name of SCRIPTS) {
    const to = join(p.root, 'scripts', `${name}.mjs`)
    write(to, readFileSync(join(source, 'scripts', `${name}.mjs`)), dirs, files)
  }
  write(join(p.root, 'rules.md'), `${neutral(read(join(source, 'rules.md')), p.root).trim()}\n`, dirs, files)
  makeDir(join(p.root, 'data'), dirs)
  for (const [path, content] of skillFiles(p.home, p.root)) {
    write(path, content, dirs, files)
  }
}

function installCodex(p, state) {
  const record = state.hosts.codex ?? { files: [], dirs: [] }
  const agentsMd = join(p.codex, 'AGENTS.md')
  const hooksJson = join(p.codex, 'hooks.json')

  // Read and check both user files before anything is written.
  const hadMd = existsSync(agentsMd)
  const old = hadMd ? readFileSync(agentsMd, 'utf8') : ''
  const found = findBlock(old)
  if (found === 'broken') {
    throw new Failure(`${agentsMd}: the ${BEGIN} / ${END} markers are not exactly one begin followed by one end; left unchanged`)
  }
  const hooks = readJson(hooksJson, 'hooks.json')
  checkHooks(hooks.data, hooksJson)

  refuseForeign(state, [...sharedTargets(p), ...AGENTS.map(n => join(p.codex, 'agents', `${n}.toml`))])
  state.hosts.codex = record
  installShared(p, state)
  for (const name of AGENTS) {
    write(join(p.codex, 'agents', `${name}.toml`), codexAgent(agentParts(name, p.root)), record.dirs, record.files)
  }

  const nl = old.includes('\r\n') ? '\r\n' : '\n'
  const block = `${BEGIN}\n${neutral(read(join(source, 'rules.md')), p.root).trim()}\n${END}`.replace(/\n/g, nl)
  let text
  let sep = record.agentsMd?.sep ?? ''
  if (found) {
    text = old.slice(0, found.start) + block + old.slice(found.end)
  } else {
    sep = old === '' ? '' : old.endsWith('\n') ? nl : nl + nl
    text = `${old}${sep}${block}${nl}`
  }
  makeDir(p.codex, record.dirs)
  writeFileSync(agentsMd, text)
  record.agentsMd = { path: agentsMd, created: record.agentsMd?.created || !hadMd, sep }
  if (Buffer.byteLength(text) > AGENTS_MD_CAP) {
    console.warn(`warning: ${agentsMd} is now ${Buffer.byteLength(text)} bytes; Codex reads at most ${AGENTS_MD_CAP} bytes of it`)
  }

  const old2 = record.hooks ?? { created: false, newEvents: [], hooksKey: false }
  const data = hooks.data
  const hooksKey = old2.hooksKey || data.hooks === undefined
  data.hooks ??= {}
  const newEvents = new Set(old2.newEvents)
  for (const [event, group] of Object.entries(hookEntries(p.root))) {
    if (data.hooks[event] === undefined) {
      newEvents.add(event)
    }
    data.hooks[event] = [...strip(data.hooks[event] ?? []).kept, group]
  }
  makeDir(p.codex, record.dirs)
  writeJson(hooksJson, data)
  record.hooks = { path: hooksJson, created: old2.created || !hooks.exists, newEvents: [...newEvents], hooksKey }

  console.log(`codex: installed (agents in ${join(p.codex, 'agents')}, rules block in ${agentsMd}, hooks in ${hooksJson})`)
  console.log('codex: open /hooks in Codex once and trust the three agent-groundwork hooks, or they will not run.')
}

function installOpencode(p, state) {
  const record = state.hosts.opencode ?? { files: [], dirs: [] }
  const entry = `${p.root}/rules.md`
  const json = join(p.opencode, 'opencode.json')
  const jsonc = join(p.opencode, 'opencode.jsonc')

  // The config file: plain JSON is edited, anything else (comments, .jsonc, a different shape) is left alone.
  let config = null
  let manual = null
  if (!existsSync(json) && existsSync(jsonc)) {
    manual = jsonc
  } else if (existsSync(json)) {
    try {
      config = readJson(json, 'opencode.json')
      if (config.data.instructions !== undefined && !Array.isArray(config.data.instructions)) {
        throw new Failure('"instructions" is not an array')
      }
    } catch {
      config = null
      manual = json
    }
  } else {
    config = { exists: false, data: { $schema: 'https://opencode.ai/config.json' } }
  }

  refuseForeign(state, [...sharedTargets(p), ...AGENTS.map(n => join(p.opencode, 'agents', `${n}.md`))])
  state.hosts.opencode = record
  installShared(p, state)
  for (const name of AGENTS) {
    write(join(p.opencode, 'agents', `${name}.md`), opencodeAgent(agentParts(name, p.root)), record.dirs, record.files)
  }

  if (config) {
    const old = record.config ?? { created: false, instructionsKey: false }
    const instructionsKey = old.instructionsKey || config.data.instructions === undefined
    const list = config.data.instructions ?? []
    if (!list.includes(entry)) {
      list.push(entry)
    }
    config.data.instructions = list
    makeDir(p.opencode, record.dirs)
    writeJson(json, config.data)
    record.config = { path: json, created: old.created || !config.exists, instructionsKey, entry }
  } else {
    console.log(`opencode: ${manual} is not plain JSON, so it was left untouched. Add this line to its "instructions" array yourself:`)
    console.log(`  "${entry}"`)
    record.manual = { path: manual, entry }
  }
  console.log(`opencode: installed (agents in ${join(p.opencode, 'agents')})`)
}

function uninstallCodex(p, record, failures) {
  removeFiles(record.files, record.dirs)
  const md = record.agentsMd
  if (md && existsSync(md.path)) {
    const text = readFileSync(md.path, 'utf8')
    const found = findBlock(text)
    if (found === 'broken') {
      failures.push(`${md.path}: the markers are not exactly one begin followed by one end; left unchanged`)
    } else if (found) {
      let before = text.slice(0, found.start)
      let after = text.slice(found.end)
      after = after.startsWith('\r\n') ? after.slice(2) : after.startsWith('\n') ? after.slice(1) : after
      // The blank line install added goes with the block; when the user's text follows it, that text keeps its own line.
      if (md.sep && before.endsWith(md.sep)) {
        before = before.slice(0, after === '' ? -md.sep.length : -(md.sep.startsWith('\r\n') ? 2 : 1))
      }
      if (before + after === '' && md.created) {
        rmSync(md.path)
      } else {
        writeFileSync(md.path, before + after)
      }
    }
  }
  const h = record.hooks
  if (h && existsSync(h.path)) {
    try {
      const { data } = readJson(h.path, 'hooks.json')
      checkHooks(data, h.path)
      let removed = 0
      for (const event of Object.keys(data.hooks ?? {})) {
        const result = strip(data.hooks[event])
        removed += result.removed
        data.hooks[event] = result.kept
        if (!result.kept.length && h.newEvents.includes(event)) {
          delete data.hooks[event]
        }
      }
      if (data.hooks && !Object.keys(data.hooks).length && h.hooksKey) {
        delete data.hooks
      }
      if (h.created && !Object.keys(data).length) {
        rmSync(h.path)
      } else if (removed) {
        writeJson(h.path, data)
      }
    } catch (e) {
      failures.push(e.message)
    }
  }
  removeDirs(record.dirs)
}

function uninstallOpencode(p, record, failures) {
  removeFiles(record.files, record.dirs)
  const c = record.config
  if (c && existsSync(c.path)) {
    try {
      const { data } = readJson(c.path, 'opencode.json')
      const list = Array.isArray(data.instructions) ? data.instructions.filter(e => e !== c.entry) : null
      if (list && list.length !== data.instructions.length) {
        data.instructions = list
        if (!list.length && c.instructionsKey) {
          delete data.instructions
        }
        if (c.created && Object.keys(data).every(k => k === '$schema')) {
          rmSync(c.path)
        } else {
          writeJson(c.path, data)
        }
      }
    } catch (e) {
      failures.push(e.message)
    }
  }
  if (record.manual) {
    console.log(`opencode: remove "${record.manual.entry}" from "instructions" in ${record.manual.path} yourself.`)
  }
  removeDirs(record.dirs)
}

// The shared root, the skills and install.json: what the last host leaving takes with it.
function removeShared(p, state) {
  removeFiles([...state.shared.files, p.state], [])
  // The gate's state lives in data/; it is ours to delete only when install made that folder.
  const data = resolve(p.root, 'data')
  if (state.shared.dirs.some(d => resolve(d) === data)) {
    rmSync(data, { recursive: true, force: true })
  }
  removeDirs(state.shared.dirs)
}

function main(argv) {
  const [host, ...rest] = argv
  const homeAt = rest.indexOf('--home')
  const home = resolve(homeAt >= 0 ? rest[homeAt + 1] ?? '' : homedir())
  const unknown = rest.filter((a, i) => a !== '--uninstall' && a !== '--home' && !(homeAt >= 0 && i === homeAt + 1))
  if (!['codex', 'opencode'].includes(host) || unknown.length || (homeAt >= 0 && !rest[homeAt + 1])) {
    console.error('usage: node tools/install.mjs codex|opencode [--uninstall] [--home <dir>]')
    return 2
  }
  const p = paths(home)
  const state = loadState(p)
  const failures = []
  if (rest.includes('--uninstall')) {
    const record = state.hosts[host]
    if (!record) {
      console.log(`${host}: nothing installed under ${p.root}`)
      return 0
    }
    ;(host === 'codex' ? uninstallCodex : uninstallOpencode)(p, record, failures)
    delete state.hosts[host]
    if (Object.keys(state.hosts).length) {
      writeJson(p.state, state)
    } else {
      removeShared(p, state)
    }
    console.log(`${host}: uninstalled`)
  } else {
    try {
      ;(host === 'codex' ? installCodex : installOpencode)(p, state)
    } finally {
      // Whatever was written is recorded, even when a later step fails, so uninstall can undo it.
      // A host whose install wrote nothing leaves no record; with no host left, the shared files it wrote go too.
      const mine = state.hosts[host]
      if (mine && !mine.files.length && !mine.dirs.length && !mine.agentsMd && !mine.hooks && !mine.config && !mine.manual) {
        delete state.hosts[host]
      }
      if (!Object.keys(state.hosts).length) {
        removeShared(p, state)
      } else {
        writeJson(p.state, state)
      }
    }
  }
  for (const failure of failures) {
    console.error(failure)
  }
  return failures.length ? 1 : 0
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (e) {
  console.error(e instanceof Failure ? e.message : `error: ${e.message}`)
  process.exitCode = 1
}
