import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register, RenderChildren, Timer } from 'claude-code'

import type { Agent, Cycle, Lead, Plan, Research } from '../types'

const PANE = 'phase'
const cycleAtom = atom({ plugin: 'starter', key: 'cycle' } as const, null, { shape: 'cycle-2' })
const researchAtom = atom({ plugin: 'starter', key: 'research' } as const, null, { shape: 'research-1' })
const agentsAtom = atom({ plugin: 'starter', key: 'agents' } as const, [], { shape: 'agents-1' })
const leadAtom = atom({ plugin: 'starter', key: 'lead' } as const, { busy: false }, { shape: 'lead-1' })

const PHASES = ['gather', 'plan', 'plan-review', 'build', 'code-review', 'probe'] as const
const SHORT = ['gather', 'plan', 'review', 'build', 'review', 'probe']
const STEPS = ['scope', 'read', 'check', 'answer']
const EDITS = new Set(['Edit', 'Write', 'MultiEdit'])
const SPIN = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'
const NONE = 'No cycle running. Start one with /starter:cycle <work>'
const SOLID = 2
const BAR = 16
const MAX_AGENTS = 20
const CTX = 8
const WINDOWS: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }
// The roles that do each phase's work: the card shows only a running agent of one of them.
const ROLES: Record<string, string[]> = {
  gather: ['reader'],
  plan: ['reader'],
  'plan-review': ['reviewer'],
  build: ['writer'],
  // The writer that fixes the findings runs in this phase too.
  'code-review': ['reviewer', 'writer'],
  probe: ['reviewer'],
}

// Model and effort per role for each profile; the userConfig fields `<role>_model` and `<role>_effort` win over it.
const PROFILES: Record<string, Record<string, [string, string]>> = {
  max: { reader: ['sonnet', 'medium'], researcher: ['sonnet', 'high'], writer: ['sonnet', 'high'], reviewer: ['opus', 'medium'] },
  balanced: { reader: ['sonnet', 'low'], researcher: ['sonnet', 'medium'], writer: ['sonnet', 'medium'], reviewer: ['sonnet', 'high'] },
  light: { reader: ['haiku', 'low'], researcher: ['sonnet', 'low'], writer: ['sonnet', 'medium'], reviewer: ['sonnet', 'medium'] },
}
const MODELS = ['opus', 'sonnet', 'haiku']
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
// Throws on a value outside the tables: the caller then leaves the call as the lead made it.
const resolveRole = (options: PluginOptions, role: string) => {
  const base = PROFILES[String(options.profile)]?.[role]
  const pick = (kind: string, i: number, allowed: string[]) => {
    const set = options[`${role}_${kind}`]
    const value = set === 'profile' ? base?.[i] : set
    if (typeof value !== 'string' || !allowed.includes(value)) throw new Error(`no ${kind} for ${role}`)
    return value
  }
  return { model: pick('model', 0, MODELS) as 'opus' | 'sonnet' | 'haiku', effort: pick('effort', 1, EFFORTS) as 'low' | 'medium' | 'high' | 'xhigh' | 'max' }
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
const words = (phase: string) => phase.replace('-', ' ')
const span = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`
}
const remember = <V,>(map: Map<string, V>, key: string, value: V) => {
  map.set(key, value)
  if (map.size > 50) map.delete(map.keys().next().value!)
}
// Display state only: a failure here must never reach the tool call, spawn, turn or command it watches.
const quiet = async (fn: () => Promise<unknown>) => {
  try {
    await fn()
  } catch {
    // keep the last good state
  }
}
const bg = (p: Promise<unknown>) => void p.catch(() => undefined)
const maybe = async <T,>(fn: () => Promise<T>) => {
  try {
    return await fn()
  } catch {
    return undefined
  }
}

// Forward slashes, `.` and `..` resolved, no trailing slash, the leading `//` of a network path kept; a drive-letter path is lower-cased whole, as Windows compares it.
const normal = (path: string) => {
  const slashed = path.replace(/\\/g, '/')
  const out: string[] = []
  for (const [i, seg] of slashed.split('/').entries()) {
    if (seg === '..') {
      if (out.length > 1) out.pop()
    } else if (seg !== '.' && (seg !== '' || i === 0)) out.push(seg)
  }
  const joined = out.join('/') || '/'
  if (/^\/\/[^/]/.test(slashed)) return `/${joined}`
  return /^[a-z]:/i.test(joined) ? joined.toLowerCase() : joined
}
const fileUnder = (root: string, folder: string, path: string) => {
  const file = normal(/^([A-Za-z]:)?[\\/]/.test(path) ? path : `${root}/${path}`)
  return file.startsWith(`${root}/${folder}/`) && file.endsWith('.md') ? file : undefined
}
const planFile = (root: string, path: string) => fileUnder(root, 'docs/plans', path)
// The topic note a file under docs/research belongs to: cache/ttl.md is a part of cache.md.
const topicFile = (root: string, path: string) => {
  const dir = `${root}/docs/research`
  const file = fileUnder(root, 'docs/research', path)
  return file && `${dir}/${file.slice(dir.length + 1).split('/')[0]!.replace(/\.md$/, '')}.md`
}

// The plan file's contract (docs/plans): front matter, the `## Rules` cards, the `## Items` lines and the `## Log` lines. Undefined: not a cycle plan.
const parsePlan = (text: string): Plan | undefined => {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
  if (lines[0]?.trim() !== '---' || end < 0) return undefined
  const front: Record<string, string> = {}
  let twice = false
  for (const line of lines.slice(1, end)) {
    const m = /^(\w+):\s*(.*?)\s*$/.exec(line)
    if (!m) continue
    twice ||= m[1] === 'author' && 'author' in front
    front[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2')
  }
  // Two `author` lines are not one author: the plan is nobody's.
  if (twice) delete front.author
  const phase = front.phase
  if (!front.cycle || !(phase === 'done' || PHASES.some(p => p === phase))) return undefined
  const plan: Plan = { cycle: front.cycle, author: front.author?.toLowerCase(), phase: phase as Plan['phase'], waiting: front.waiting === 'user', items: 0, ticked: 0, log: [] }
  let section = ''
  let fence: string | undefined
  const cards: { id: string; p2: boolean; tested: boolean }[] = []
  for (const line of lines.slice(end + 1)) {
    // A fenced block holds examples: its headings, items and log lines are not the plan's. A fence opens with three or
    // more backticks or tildes and closes on a line that starts with at least as many of the same character.
    const run = /^(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence ? run && run[0] === fence[0] && run.length >= fence.length : run) {
      fence = fence ? undefined : run
      continue
    }
    if (fence) continue
    const head = /^## (.*?)\s*$/.exec(line)
    if (head) section = head[1]!.toLowerCase()
    else if (section === 'rules') {
      const card = /^###\s+(RC\d+)\b/.exec(line)
      const last = cards.at(-1)
      if (card) cards.push({ id: card[1]!, p2: false, tested: false })
      else if (last && /^\s*-\s*\*\*Priority:\*\*\s*P2\b/i.test(line)) last.p2 = true
      else if (last && /^\s*-\s*\*\*Test:\*\*\s*\S/.test(line)) last.tested = true
    } else if (section === 'items') {
      const item = /^- \[([ xX])\] \d+\./.exec(line)
      if (item) {
        plan.items++
        if (item[1] !== ' ') plan.ticked++
      }
    } else if (section === 'log') {
      const entry = /^- ([^:]+): (.*?)\s*$/.exec(line)
      if (entry) plan.log.push({ key: entry[1]!.trim(), text: entry[2]! })
    }
  }
  const rules = cards.filter(c => !c.p2).map(({ id, tested }) => ({ id, tested }))
  if (rules.length) plan.rules = rules
  return plan
}

const family = (model: string) => {
  const m = /(opus|sonnet|haiku|fable|mythos)(?:-(\d+)(?:-(\d{1,2})(?!\d))?)?/i.exec(model)
  if (!m) return model
  const name = m[1]![0]!.toUpperCase() + m[1]!.slice(1).toLowerCase()
  return m[2] ? `${name} ${m[2]}${m[3] ? `.${m[3]}` : ''}` : name
}
const field = (e: object, key: string) => {
  const value = (e as Record<string, unknown>)[key]
  return typeof value === 'string' && value ? value : undefined
}
const targetOf = (e: object) => {
  const path = field(e, 'file_path') ?? field(e, 'notebook_path')
  if (path) return path.split(/[\\/]/).pop()
  const command = field(e, 'command')
  return command !== undefined ? program(command) : (field(e, 'pattern') ?? field(e, 'skill'))
}
// The program and a plain subcommand-like word only: the rest of a command can hold a secret, and agents live in $.state.
const program = (command: string) => {
  const parts = command.trim().split(/\s+/).filter((w, i, all) => !all.slice(0, i + 1).every(v => /^\w+=/.test(v)))
  const name = parts[0]?.split('/').pop()
  if (!name || !/^[\w.+-]+$/.test(name)) return undefined
  const sub = parts[1]
  return sub && /^[a-z][a-z-]{0,19}$/.test(sub) ? `${name} ${sub}` : name
}

// `complete` is false when a read failed, so the caller does not keep a partial result.
async function readPins($: EngineInterface) {
  const dir = `${$.plugin.root}/agents`
  const pins: Record<string, string | undefined> = {}
  let names: string[]
  try {
    names = (await $.fs.list(dir)).map(f => f.name).filter(name => name.endsWith('.md'))
  } catch {
    return { pins, complete: false }
  }
  let complete = true
  for (const name of names) {
    try {
      const head = (await $.fs.read(`${dir}/${name}`)).split('---')[1] ?? ''
      pins[name.slice(0, -3)] = /^effort:\s*(\S+)/m.exec(head)?.[1]
    } catch {
      complete = false
    }
  }
  return { pins, complete }
}

const efforts = new Map<string, string>()
const ended = new Map<string, true>()
let pins: Record<string, string | undefined> | undefined
let tick: Timer | undefined
let syncs = 0
let spawns = 0

async function pinOf($: EngineInterface, type: string) {
  if (!type.startsWith('starter:')) return undefined
  let found = pins
  if (!found) {
    const result = await readPins($)
    found = result.pins
    if (result.complete) pins = found
  }
  return found[type.slice(8)]
}

async function note($: EngineInterface, agentId: string, tool: string, target?: string) {
  const mine = (a: Agent) => a.agentId === agentId
  if (!(await read($, agentsAtom)).some(mine)) return
  await update($, agentsAtom, list => list.map(a => (mine(a) ? { ...a, tool, target } : a)))
}

async function lead($: EngineInterface, change: (l: Lead) => Lead) {
  await quiet(async () => {
    const before = (await read($, leadAtom)).busy
    await update($, leadAtom, change)
    if ((await read($, leadAtom)).busy !== before) await sync($)
  })
}

const rootOf = async ($: EngineInterface) => normal(await $.session.root())
const isOpen = async ($: EngineInterface) => (await $.ui.panes()).some(p => p.id === PANE)

// Only the latest call decides, so a slower stale one cannot cancel or restart the timer.
async function sync($: EngineInterface) {
  const call = ++syncs
  const live = ((await read($, agentsAtom)).length > 0 || (await read($, leadAtom)).busy) && (await isOpen($))
  if (call !== syncs) return
  if (live && !tick) {
    tick = $.clock.every(250, () => {
      try {
        $.ui.invalidate('ui.render')
      } catch {
        // the next tick draws again
      }
      bg(sync($))
    })
  } else if (!live && tick) {
    tick.cancel()
    tick = undefined
  }
}

// The git email of whoever works in a root, lower-case; '' when git has none. Kept per root until the session starts again,
// a failed lookup too, so a missing email costs one git call and not one per plan file.
const emails = new Map<string, string>()
async function me($: EngineInterface) {
  const root = await rootOf($)
  const kept = emails.get(root)
  if (kept !== undefined) return kept
  const out = await maybe(() => $.process.run(['git', 'config', 'user.email'], { cwd: root, timeoutMs: 5000 }))
  const found = out?.exitCode === 0 ? out.stdout.trim().toLowerCase() : ''
  emails.set(root, found)
  return found
}

// A cycle plan, `null` when it is not this user's (its `author` is another's, repeated or missing: a teammate's or an unmarked
// file), `undefined` when it cannot be read or is no cycle plan. A `null` plan is never found or adopted, and one on screen goes.
async function load($: EngineInterface, path: string): Promise<Plan | null | undefined> {
  try {
    const plan = parsePlan(await $.fs.read(path))
    if (!plan) return undefined
    return plan.author && plan.author === (await me($)) ? plan : null
  } catch {
    return undefined
  }
}

// The plan stored for this root, if its file parses and is not done. Only a plan that parses as done is forgotten:
// an unreadable file may be on another branch or locked.
async function stored($: EngineInterface, root: string): Promise<Cycle | undefined> {
  const key = `plan:${root}`
  const path = await $.store.get(key)
  if (typeof path !== 'string') return undefined
  const plan = await load($, path)
  if (plan?.phase === 'done') await $.store.delete(key)
  else if (plan) return { path, plan }
  return undefined
}

// The plan to show: the stored one, else the first open cycle plan in docs/plans.
async function find($: EngineInterface, root: string): Promise<Cycle | undefined> {
  const kept = await stored($, root)
  if (kept) return kept
  const dir = `${root}/docs/plans`
  let names: string[]
  try {
    // shortcut: the listing reads the first 50 files by name, so a cycle plan sorting after the 50th is not found, upgrade when plan folders grow past 50 files.
    names = (await $.fs.list(dir)).filter(f => f.kind === 'file' && f.name.endsWith('.md')).map(f => f.name).sort().slice(0, 50)
  } catch {
    return undefined
  }
  for (const name of names) {
    const plan = await load($, `${dir}/${name}`)
    if (plan && plan.phase !== 'done') return { path: `${dir}/${name}`, plan }
  }
  return undefined
}

// Re-reads the open plan; a failed read or a file that no longer parses leaves the last good state.
async function refresh($: EngineInterface) {
  await quiet(async () => {
    const open = await read($, cycleAtom)
    const plan = open && (await load($, open.path))
    if (open && plan) await update($, cycleAtom, (): Cycle => ({ path: open.path, plan }))
    else if (open && plan === null) await update($, cycleAtom, (): Cycle | null => null)
  })
}

// With a cycle loaded, read it again; with none, look for one: in the store alone, or (`full`) in docs/plans too.
async function reload($: EngineInterface, full: boolean) {
  await quiet(async () => {
    if (await read($, cycleAtom)) return refresh($)
    const root = await rootOf($)
    const found = await (full ? find($, root) : stored($, root))
    if (found) await update($, cycleAtom, () => found)
  })
}

// The Insilode IDE marks the sessions it starts and draws their plan itself, so there a cycle does not open the pane.
const planShown = async ($: EngineInterface) => Boolean(await maybe(() => $.env.get('INSILODE_SESSION')))

async function openPane($: EngineInterface, root: string) {
  await $.store.set(`open:${root}`, true)
  await $.ui.open({ id: PANE, title: 'Phase' })
  await sync($)
}

// A plan file was just edited: show it and remember it for this root, unless it is a finished cycle that is not the open one.
// Only a plan that becomes the open cycle opens the pane by itself: later edits never reopen a pane the person closed.
async function adopt($: EngineInterface, root: string, path: string) {
  const plan = await load($, path)
  const open = await read($, cycleAtom)
  if (plan === null && open?.path === path) await update($, cycleAtom, (): Cycle | null => null)
  if (!plan) return
  if (plan.phase === 'done' && open?.path !== path) return
  await update($, cycleAtom, (): Cycle => ({ path, plan }))
  // The pane shows what was worked on last.
  plans++
  await update($, researchAtom, (): Research | null => null)
  if (plan.phase === 'done') return
  await $.store.set(`plan:${root}`, path)
  if (open?.path === path || (await isOpen($))) return
  // The flag is kept either way: a later session elsewhere opens the pane as ever.
  if (await planShown($)) await $.store.set(`open:${root}`, true)
  else await openPane($, root)
}

const statusOf = (text: string) => /^\uFEFF?---\r?\n(?:(?!---).*\r?\n)*?status:[ \t]*(\w+)/.exec(text)?.[1]
const section = (text: string, name: string) => text.split(/^## /m).find(s => s.split(/\r?\n/)[0]!.trim() === name)?.split(/\r?\n/).slice(1).join('\n').trim() ?? ''

// A research note with its parts, `null` when a newer note replaced it, `undefined` when it cannot be read or is no such note.
async function loadResearch($: EngineInterface, path: string): Promise<Research | null | undefined> {
  const text = await maybe(() => $.fs.read(path))
  const status = text === undefined ? undefined : statusOf(text)
  if (text === undefined || !status) return undefined
  if (status === 'superseded') return null
  if (status !== 'draft' && status !== 'read' && status !== 'checked') return undefined
  const folder = path.slice(0, -3)
  const dir = path.slice(0, path.lastIndexOf('/'))
  const links = [...section(text, 'Question').matchAll(/\]\(([^)#?\s]+\.md)\)/g)].map(m => normal(`${dir}/${m[1]}`))
  const parts = [...new Set(links)].filter(p => p.startsWith(`${folder}/`))
  const states = await Promise.all(parts.map(async p => {
    const part = await maybe(() => $.fs.read(p))
    return part === undefined ? undefined : (statusOf(part) ?? 'draft')
  }))
  return {
    path, topic: folder.slice(dir.length + 1), status, parts: parts.length, partsRead: states.filter(s => s === 'read' || s === 'checked').length,
    begun: section(text, 'Findings') !== '' || states.some(s => s !== undefined),
  }
}

// The notes the pane opened itself for: once per note, so a pane the person closed stays closed.
const opened = new Set<string>()
// Reads overlap: one that a newer edit of the same note, or a plan edit, has overtaken is dropped.
const looks = new Map<string, number>()
let plans = 0

// A note was edited, or a researcher started on it: it is the research to show. A finished note is only followed when it is
// on screen already, so a correction in an old one shows nothing. Notes have no author, so none is looked for at start:
// an unfinished one may be a teammate's. True when the note is on screen now.
async function adoptResearch($: EngineInterface, root: string, path: string) {
  const look = (looks.get(path) ?? 0) + 1
  const plan = plans
  remember(looks, path, look)
  const found = await loadResearch($, path)
  if (looks.get(path) !== look || plans !== plan) return false
  const open = await read($, researchAtom)
  if (found === null && open?.path === path) await update($, researchAtom, (): Research | null => null)
  if (!found || (found.status === 'checked' && open?.path !== path)) return false
  await update($, researchAtom, (): Research => found)
  if (!opened.has(path)) {
    opened.add(path)
    if (!(await isOpen($))) await openPane($, root)
  }
  return true
}

// Re-reads the note on screen. A checked note is finished when the turn that answers ends: the one that wrote the index, or
// one that began with the note checked, and not any turn that happens to end meanwhile. The next turn takes it away. A turn
// also takes away a note that is gone, and one nobody works on while a cycle is open; its next edit brings it back.
async function refreshResearch($: EngineInterface, turn?: 'start' | 'end') {
  await quiet(async () => {
    const open = await read($, researchAtom)
    if (!open) return
    const look = looks.get(open.path)
    const plan = plans
    const cycle = await read($, cycleAtom)
    const idle = !(await read($, agentsAtom)).some(a => a.role === 'researcher')
    const leaves = turn === 'start' && (open.done || (open.status !== 'checked' && idle && cycle && cycle.plan.phase !== 'done'))
    const found = leaves ? null : ((await loadResearch($, open.path)) ?? (turn === 'start' ? null : undefined))
    if (found === undefined || looks.get(open.path) !== look || plans !== plan) return
    await update($, researchAtom, (now): Research | null => {
      if (now?.path !== open.path) return now
      if (found?.status !== 'checked') return found
      const answered = now.answered || turn === 'start'
      return { ...found, answered, done: now.done || (answered && turn === 'end') }
    })
  })
}

// The main session in three lines: model and effort with the session's age, the context and rate-limit windows, and its tool.
// Undefined when the model is not known yet, so a pane without it draws as before.
async function leadBlock($: EngineInterface, now: number, width: number, Box: any, Text: any) {
  const l = await read($, leadAtom)
  const usage = await maybe(() => $.session.usage())
  const model = l.model ?? (await maybe(() => $.session.model()))
  if (!model) return undefined
  const keep = (child: RenderChildren) => <Box flexShrink={0}>{child}</Box>
  const rows: RenderChildren[] = [
    <Box justifyContent="space-between" gap={2}>
      <Box flexShrink={1} minWidth={0}>
        <Text weight="bold" wrap="truncate-end">{[family(model), l.effort].filter(Boolean).join(' · ')}</Text>
      </Box>
      {usage ? keep(<Text dimColor tabular>{span(now - usage.startedAt)}</Text>) : undefined}
    </Box>,
  ]
  if (usage) {
    const pct = usage.context.percent
    const full = pct === undefined ? 0 : Math.round((Math.min(100, pct) / 100) * CTX)
    const limits = usage.rateLimits.map(r => `${WINDOWS[r.kind] ?? r.kind} ${Math.round(r.percentUsed)}%`).join(' · ')
    const hot = (n: number) => (n >= 80 ? 'warning' : undefined)
    rows.push(
      <Box gap={2}>
        <Box gap={1} flexShrink={0}>
          <Text dimColor>ctx</Text>
          <Box>
            {full > 0 ? <Text mono color={hot(pct ?? 0) ?? 'claude'}>{'█'.repeat(full)}</Text> : undefined}
            {full < CTX ? <Text mono dimColor>{'░'.repeat(CTX - full)}</Text> : undefined}
          </Box>
          <Text dimColor tabular>{pct === undefined ? '–' : `${Math.round(pct)}%`}</Text>
        </Box>
        {limits ? (
          <Box flexShrink={1} flexGrow={1} minWidth={0}>
            <Text color={hot(Math.max(...usage.rateLimits.map(r => r.percentUsed)))} dimColor={!usage.rateLimits.some(r => r.percentUsed >= 80)} wrap="truncate-end">
              {limits}
            </Text>
          </Box>
        ) : undefined}
      </Box>,
    )
  }
  rows.push(
    l.busy ? (
      <Box gap={1}>
        {keep(<Text color="claude" mono>{SPIN[Math.floor(now / 250) % SPIN.length]}</Text>)}
        {keep(<Text>{l.tool ?? 'thinking'}</Text>)}
        {l.tool && l.target ? (
          <Box flexShrink={1} flexGrow={1} minWidth={0}>
            <Text dimColor wrap="truncate-end">{l.target}</Text>
          </Box>
        ) : undefined}
      </Box>
    ) : (
      <Text dimColor>idle</Text>
    ),
  )
  return (
    <Box flexDirection="column" rowGap="sm" paddingLeft={1}>
      {rows}
    </Box>
  )
}

export const register: Register = (on, options) => {

  on('session.start', async ($, e, next) => {
    await quiet(async () => void emails.delete(await rootOf($)))
    await $.command.register({ name: 'phase', description: 'Show the main session and the open cycle or research: phase, running agents and finished phases' })
    await quiet(async () => {
      const root = await rootOf($)
      const found = await find($, root)
      await update($, cycleAtom, (): Cycle | null => found ?? null)
      // The pane's old global flag opened it in every project: it is read once, handed to this root and removed.
      const legacy = await $.store.get('open')
      if (legacy !== undefined) {
        await $.store.delete('open')
        if (legacy && found) await $.store.set(`open:${root}`, true)
      }
      if (found && (await $.store.get(`open:${root}`)) && !(await planShown($))) void $.ui.open({ id: PANE, title: 'Phase' }).then(() => sync($)).catch(() => undefined)
    })

    return next(e)
  })

  on('command.run', { command: 'phase' }, async $ => {
    let text = 'Phase pane opened.'
    await quiet(async () => {
      const root = await rootOf($)
      if (await isOpen($)) {
        text = 'Phase pane closed.'
        await $.store.delete(`open:${root}`)
        await $.ui.close({ id: PANE })
        await sync($)
      } else {
        await reload($, true)
        await openPane($, root)
      }
    })

    return { text }
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    if (e.origin.kind === 'person') await quiet(async () => $.store.delete(`open:${await rootOf($)}`))
    const closed = await next(e)
    await quiet(() => sync($))

    return closed
  })

  on('tool.call', async ($, e, next) => {
    // Only the plugin's own roles are rewritten; a resolver failure leaves the call as the lead made it.
    const role = e.tool === 'Agent' ? /^starter:(reader|researcher|writer|reviewer)$/.exec(e.subagent_type ?? '')?.[1] : undefined
    if (e.tool === 'Agent' && role) {
      try {
        e = { ...e, ...resolveRole(options, role) }
      } catch {
        // pass e through
      }
    }
    if (e.tool === 'Agent' && e.effort) remember(efforts, e.tool_use_id, e.effort)
    if (e.agentId) bg(note($, e.agentId, String(e.tool), targetOf(e)))
    else bg(lead($, l => ({ ...l, busy: true, tool: String(e.tool), target: targetOf(e) })))
    const ran = await next(e)
    const edited = EDITS.has(String(e.tool)) ? field(e, 'file_path') : undefined
    if (edited) {
      await quiet(async () => {
        const root = await rootOf($)
        const file = planFile(root, edited)
        if (file) await adopt($, root, file)
        const topic = topicFile(root, edited)
        if (topic) await adoptResearch($, root, topic)
        // The lead writes the index when it answers.
        if (!e.agentId && fileUnder(root, 'docs/research', edited) === `${root}/docs/research/index.md`) {
          await update($, researchAtom, (r): Research | null => (r?.status === 'checked' ? { ...r, answered: true } : r))
        }
      })
    }

    return ran
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      await reload($, false)
      await refreshResearch($, 'start')
    }

    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId) {
      const effort = typeof e.effort === 'string' ? e.effort : undefined
      bg(lead($, l => ({ ...l, busy: true, model: e.model, effort })))
    }

    return yield* next(e)
  })

  on('session.measure', async ($, e, next) => {
    await quiet(async () => {
      if (await isOpen($)) $.ui.invalidate('ui.render')
    })

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const effort = efforts.get(e.tool_use_id) ?? (await pinOf($, e.subagentType).catch(() => undefined))
    efforts.delete(e.tool_use_id)
    const startedAt = await $.clock.now()
    const resumed = e.resume?.agentId
    // A new spawn has no agent id yet, so it gets a key of its own.
    const id = resumed ?? `${startedAt}-${++spawns}`
    const without = (list: Agent[]) => list.filter(a => a.id !== id)
    const row: Agent = { id, agentId: resumed, role: e.subagentType.replace(/^starter:/, ''), model: e.model ?? '…', effort, startedAt }
    await quiet(() => update($, agentsAtom, list => [...without(list), row].slice(-MAX_AGENTS)))

    // The lead names the note in the brief: a research that is resumed shows before its first edit.
    if (e.subagentType === 'starter:researcher') {
      await quiet(async () => {
        const root = await rootOf($)
        const named = [...e.prompt.matchAll(/docs[\\/]+research[\\/]+[^\s`"'()<>]{1,200}?\.md/gi)].map(m => topicFile(root, m[0]))
        for (const topic of [...new Set(named)].slice(0, 5)) {
          if (topic && (await adoptResearch($, root, topic))) break
        }
      })
    }

    try {
      await quiet(() => sync($))
      const started = await next(e)
      const agentId = started.deny === undefined ? started.agentId : undefined
      if (!agentId || (!resumed && ended.delete(agentId))) {
        await quiet(() => update($, agentsAtom, without))
        await quiet(() => sync($))
        return started
      }
      await quiet(() => update($, agentsAtom, list => list.map(a => (a.id === id ? { ...a, agentId, model: started.model ?? a.model } : a))))

      return started
    } catch (error) {
      await quiet(() => update($, agentsAtom, without))
      throw error
    }
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id) {
      await quiet(async () => {
        let known = false
        let pending = false
        await update($, agentsAtom, list => {
          known = list.some(a => a.agentId === id)
          pending = list.some(a => a.agentId === undefined)
          return list.filter(a => a.agentId !== id)
        })
        if (known) ended.delete(id)
        else if (pending) remember(ended, id, true)
        await sync($)
      })
      await refreshResearch($)
    }
    const out = await next(e)
    if (!id) {
      await refresh($)
      await refreshResearch($, 'end')
      await lead($, l => ({ ...l, busy: false, tool: undefined, target: undefined }))
    }

    return out
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const none = <Text dimColor>{NONE}</Text>
    try {
      const open = await read($, cycleAtom)
      const research = await read($, researchAtom)
      const now = await $.clock.now()
      const width = e.props.bodyColumns ?? 40
      const main = await leadBlock($, now, width, Box, Text)
      if (!open && !research) {
        return main ? (
          <Box flexDirection="column" gap={1}>
            {main}
            <Box paddingLeft={1}>
              <Text dimColor>no open cycle · /starter:cycle</Text>
            </Box>
          </Box>
        ) : (
          none
        )
      }
      const agents = await read($, agentsAtom)
      const researchers = agents.filter(a => a.role === 'researcher')
      const plan = research ? undefined : open?.plan

      // What the two flows differ in; everything below draws either.
      const short = research ? STEPS : SHORT
      const long = research ? STEPS : PHASES.map(words)
      const count = short.length
      const done = research ? research.done === true : plan!.phase === 'done'
      const step = () => {
        if (!research) return PHASES.findIndex(p => p === plan!.phase)
        if (research.status !== 'draft') return research.status === 'read' ? 2 : 3
        if (research.parts > 0 && research.partsRead === research.parts) return 2
        return research.begun || researchers.length > 0 ? 1 : 0
      }
      const at = done ? count - 1 : step()
      const filled = done ? count : at
      const state = (i: number) => (i < filled ? 'done' : i === at && !done ? 'run' : 'next')
      const color = { done: 'success', run: 'claude', next: undefined } as const

      // All horizontal spacing is `gap` or padding. A row has one shrinkable child at most; every other child keeps its size.
      const keep = (child: RenderChildren) => <Box flexShrink={0}>{child}</Box>
      const grow = (child: RenderChildren) => (
        <Box flexShrink={1} flexGrow={1} minWidth={0}>
          {child}
        </Box>
      )
      const piece = (text: string, s: 'done' | 'run' | 'next') =>
        s === 'next' ? <Text dimColor mono>{text}</Text> : <Text color={color[s]} mono>{text}</Text>

      const head = (
        <Box gap={2}>
          {grow(<Text weight="bold" wrap="truncate-end">{research ? research.topic : plan!.cycle}</Text>)}
          {keep(<Text dimColor tabular>{`${at + 1}/${count}`}</Text>)}
        </Box>
      )

      // The stations on one line; the rule between them is sized from the pane's width, 1 column of which is padding.
      const seg = Math.max(0, Math.min(8, Math.floor((width - SOLID - 1 - count) / (count - 1))))
      const cols = short.map((_, i) => SOLID + i * (seg + 1))
      const lens = short.map(s => s.length)
      const labelAt = (() => {
        const s = cols.map((c, i) => c - Math.floor(lens[i]! / 2))
        s[0] = Math.max(0, s[0]!)
        for (let i = 1; i < count; i++) s[i] = Math.max(s[i]!, s[i - 1]! + lens[i - 1]! + 1)
        s[count - 1] = Math.min(s[count - 1]!, width - 1 - lens[count - 1]!)
        for (let i = count - 2; i >= 0; i--) s[i] = Math.min(s[i]!, s[i + 1]! - 1 - lens[i]!)
        return s[0]! >= 0 ? s : undefined
      })()
      const line = [piece('━'.repeat(SOLID), state(0))]
      for (let i = 0; i < count; i++) {
        if (i > 0) line.push(state(i) === 'next' ? piece('╌'.repeat(seg), 'next') : piece('━'.repeat(seg), 'done'))
        line.push(piece(state(i) === 'done' ? '●' : state(i) === 'run' ? '◉' : '○', state(i)))
      }
      let labels: RenderChildren
      if (labelAt) {
        let end = 0
        labels = (
          <Box>
            {short.map((name, i) => {
              const pad = labelAt[i]! - end
              end = labelAt[i]! + lens[i]!
              const text = state(i) === 'run' ? <Text weight="bold">{name}</Text> : <Text dimColor>{name}</Text>
              return <Box paddingLeft={pad}>{text}</Box>
            })}
          </Box>
        )
      } else {
        // Too narrow for the labels: the running phase's name alone, under its station.
        const name = done ? 'done' : long[at]!
        const start = Math.max(0, Math.min(cols[at]! - Math.floor(name.length / 2), width - 1 - name.length))
        labels = (
          <Box paddingLeft={start}>
            <Text weight="bold">{name}</Text>
          </Box>
        )
      }
      const stations = (
        <Box flexDirection="column" paddingLeft={1}>
          <Box>{line}</Box>
          {labels}
        </Box>
      )

      // The rail has one `▍` per body line, so every body line stays one row high.
      const card = (...lines: RenderChildren[]) => (
        <Box gap={1} paddingLeft={1}>
          <Box flexDirection="column" rowGap="sm" flexShrink={0}>
            {lines.map(() => (
              <Text mono color="claude">▍</Text>
            ))}
          </Box>
          <Box flexDirection="column" rowGap="sm" flexGrow={1} flexShrink={1} minWidth={0}>
            {lines}
          </Box>
        </Box>
      )
      // A cycle shows the newest agent of the phase's roles; a research every researcher, they work side by side.
      const newest = plan && [...agents].reverse().find(a => ROLES[plan.phase]?.includes(a.role))
      const crew = done || plan?.waiting ? [] : research ? researchers : newest ? [newest] : []
      const title = (done ? 'Done' : long[at]!).replace(/^./, c => c.toUpperCase())
      const { ticked, items } = plan ?? { ticked: 0, items: 0 }
      const counts = `${ticked}/${items}`
      // The bar takes what the rail, the word `checks`, the count and the gaps leave, up to BAR cells.
      const cells = Math.max(4, Math.min(BAR, width - 11 - counts.length))
      const filledBar = items > 0 ? Math.round((ticked / items) * cells) : 0
      const checks = (
        <Box gap={1}>
          {keep(<Text dimColor>checks</Text>)}
          <Box flexShrink={0}>
            {filledBar > 0 ? <Text mono color="claude">{'█'.repeat(filledBar)}</Text> : undefined}
            {filledBar < cells ? <Text mono dimColor>{'░'.repeat(cells - filledBar)}</Text> : undefined}
          </Box>
          {keep(<Text dimColor tabular>{counts}</Text>)}
        </Box>
      )
      const body: RenderChildren[] = [
        <Box justifyContent="space-between" gap={2}>
          {keep(<Text weight="bold">{title}</Text>)}
          {crew.length ? keep(<Text dimColor tabular>{clock(now - Math.min(...crew.map(a => a.startedAt)))}</Text>) : undefined}
        </Box>,
      ]
      if (done) body.push(<Text dimColor wrap="truncate-end">{research ? `docs/research/${research.topic}.md` : 'the cycle is done'}</Text>)
      else if (plan?.waiting) body.push(<Text color="warning">waiting for you</Text>)
      else if (crew.length) {
        const agent = crew.at(-1)!
        body.push(<Text dimColor wrap="truncate-end">{[agent.role, family(agent.model), agent.effort].filter(Boolean).join(' · ')}</Text>)
        for (const { tool, target } of crew) {
          body.push(
            <Box gap={1}>
              {keep(<Text color="claude" mono>{SPIN[Math.floor(now / 250) % SPIN.length]}</Text>)}
              {keep(<Text>{tool ?? 'starting'}</Text>)}
              {tool && target ? grow(<Text dimColor wrap="truncate-end">{target}</Text>) : undefined}
            </Box>,
          )
        }
      }
      if (plan) body.push(checks)
      else if (research?.parts) body.push(<Text dimColor tabular>{`parts ${research.partsRead}/${research.parts}`}</Text>)
      const rules = plan?.rules ?? []
      if (rules.length) {
        const open = rules.filter(r => !r.tested).map(r => r.id)
        body.push(
          <Box gap={1}>
            <Box width={6} flexShrink={0}>
              <Text dimColor>rules</Text>
            </Box>
            <Box flexShrink={0}>
              {rules.map(r => (r.tested ? <Text mono color="success">●</Text> : <Text mono dimColor>○</Text>))}
            </Box>
            {open.length ? grow(<Text dimColor wrap="truncate-end">{open.join(' ')}</Text>) : undefined}
          </Box>,
        )
      }

      // Finished phases, newest first, with the evidence the lead logged for them; any other log line as it is.
      const isPhase = (key: string) => PHASES.some(p => p === key)
      const log = plan?.log ?? []
      const label = Math.max(0, ...log.filter(l => isPhase(l.key)).map(l => words(l.key).length))
      const finished = [...log].reverse().map(l =>
        isPhase(l.key) ? (
          <Box paddingLeft={1} gap={1}>
            {keep(<Text color="success">✓</Text>)}
            <Box width={label + 1} flexShrink={0}>
              <Text dimColor>{words(l.key)}</Text>
            </Box>
            {grow(<Text dimColor wrap="truncate-end">{l.text}</Text>)}
          </Box>
        ) : (
          <Box paddingLeft={1}>
            <Text dimColor wrap="truncate-end">{`${l.key}: ${l.text}`}</Text>
          </Box>
        ),
      )
      const next = done ? [] : long.slice(at + 1)

      return (
        <Box flexDirection="column" gap={1}>
          {main ? (
            <Box flexDirection="column" rowGap="sm">
              {head}
              {main}
            </Box>
          ) : (
            head
          )}
          {stations}
          {card(...body)}
          {finished.length > 0 ? <Box flexDirection="column" rowGap="sm">{finished}</Box> : undefined}
          {next.length > 0 ? (
            <Box paddingLeft={1}>
              <Text dimColor>{`next: ${next.join(' · ')}`}</Text>
            </Box>
          ) : undefined}
        </Box>
      )
    } catch {
      return none
    }
  })
}
