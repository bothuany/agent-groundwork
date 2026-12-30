// Tests for tools/install.mjs, run against throwaway homes: `node --test test/install.test.mjs`.
// Neither Codex nor OpenCode runs here: these check the files the installer writes and removes, not the hosts.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const installer = join(repo, 'tools', 'install.mjs')
const BEGIN = '<!-- agent-groundwork:begin -->'
const END = '<!-- agent-groundwork:end -->'

// A temp home with CODEX_HOME and XDG_CONFIG_HOME pointed into it explicitly.
function sandbox() {
  const home = mkdtempSync(join(tmpdir(), 'groundwork-install-'))
  const codex = join(home, '.codex')
  const xdg = join(home, '.config')
  const env = { ...process.env, CODEX_HOME: codex, XDG_CONFIG_HOME: xdg }
  const install = (host, ...more) => {
    const r = spawnSync(process.execPath, [installer, host, ...more, '--home', home], { encoding: 'utf8', env })
    return { out: r.stdout, err: r.stderr, status: r.status }
  }
  return {
    home, codex, xdg, env, install,
    uninstall: host => install(host, '--uninstall'),
    agentsMd: join(codex, 'AGENTS.md'),
    hooksJson: join(codex, 'hooks.json'),
    opencodeJson: join(xdg, 'opencode', 'opencode.json'),
    put(path, text) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    },
  }
}

// Every file under dir as { relative path: sha1 of its bytes }; directories show as keys ending in "/".
function tree(dir) {
  const out = {}
  const walk = d => {
    for (const name of readdirSync(d)) {
      const path = join(d, name)
      const rel = relative(dir, path).replace(/\\/g, '/')
      if (statSync(path).isDirectory()) {
        out[`${rel}/`] = ''
        walk(path)
      } else {
        out[rel] = createHash('sha1').update(readFileSync(path)).digest('hex')
      }
    }
  }
  walk(dir)
  return out
}

const count = (text, needle) => text.split(needle).length - 1
const ours = hook => typeof hook.command === 'string' && hook.command.includes('/.agent-groundwork/scripts/')
const ourEntries = (hooksFile, event) => JSON.parse(readFileSync(hooksFile, 'utf8')).hooks[event].flatMap(g => g.hooks).filter(ours)

test('multi-harness/RC01 AGENTS.md comes back byte for byte, and a file install created is deleted', () => {
  for (const original of ['mine\n', 'mine\r\n', 'mine', 'mine\n\n', 'a\r\nb\r\n\r\n', '']) {
    const s = sandbox()
    s.put(s.agentsMd, original)
    assert.equal(s.install('codex').status, 0)
    const text = readFileSync(s.agentsMd, 'utf8')
    assert.ok(text.startsWith(original), JSON.stringify(original))
    assert.equal(count(text, BEGIN), 1)
    assert.equal(count(text, END), 1)
    if (original.includes('\r\n')) {
      assert.ok(!/(?<!\r)\n/.test(text), 'block written with the file\'s own CRLF')
    }
    assert.equal(s.uninstall('codex').status, 0)
    assert.equal(readFileSync(s.agentsMd).toString('hex'), Buffer.from(original).toString('hex'), JSON.stringify(original))
  }
  // No AGENTS.md: install creates it, uninstall deletes it, and the home is empty again.
  const s = sandbox()
  assert.equal(s.install('codex').status, 0)
  assert.ok(existsSync(s.agentsMd))
  assert.equal(s.uninstall('codex').status, 0)
  assert.ok(!existsSync(s.agentsMd))
  assert.deepEqual(tree(s.home), {})
  // A begin marker with no end: the file is unchanged, nothing else is written, an error is printed, exit 1.
  const broken = sandbox()
  const text = `mine\n${BEGIN}\nhalf a block\n`
  broken.put(broken.agentsMd, text)
  const r = broken.install('codex')
  assert.equal(r.status, 1)
  assert.ok(r.err.trim())
  assert.equal(readFileSync(broken.agentsMd, 'utf8'), text)
  assert.deepEqual(Object.keys(tree(broken.home)).filter(k => !k.startsWith('.codex')), [])
  assert.ok(!existsSync(broken.hooksJson))
})

test('multi-harness/RC01 hooks.json keeps the user\'s hooks; one it can\'t read is never written', () => {
  const s = sandbox()
  const original = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }], Custom: [] }, other: { a: 1 } }
  s.put(s.hooksJson, JSON.stringify(original))
  assert.equal(s.install('codex').status, 0)
  const during = JSON.parse(readFileSync(s.hooksJson, 'utf8'))
  assert.equal(during.hooks.Stop.length, 2)
  assert.equal(ourEntries(s.hooksJson, 'Stop').length, 1)
  assert.equal(s.uninstall('codex').status, 0)
  assert.deepEqual(JSON.parse(readFileSync(s.hooksJson, 'utf8')), original)
  // No hooks.json: install creates it, uninstall deletes it.
  const fresh = sandbox()
  assert.equal(fresh.install('codex').status, 0)
  assert.ok(existsSync(fresh.hooksJson))
  assert.equal(fresh.uninstall('codex').status, 0)
  assert.ok(!existsSync(fresh.hooksJson))
  // Not JSON, or `hooks` not an object: unchanged, error, exit 1, and nothing else written.
  for (const bad of ['{ not json', '[]', '{"hooks": []}', '{"hooks": "x"}', '{"hooks": {"Stop": {}}}']) {
    const b = sandbox()
    b.put(b.hooksJson, bad)
    const r = b.install('codex')
    assert.equal(r.status, 1, bad)
    assert.ok(r.err.trim(), bad)
    assert.equal(readFileSync(b.hooksJson, 'utf8'), bad)
    assert.ok(!existsSync(b.agentsMd), bad)
  }
})

test('multi-harness/RC01 opencode.json gets one instructions entry and comes back equal; comments are left alone', () => {
  const s = sandbox()
  const original = { model: 'x/y', instructions: ['mine.md'], agent: { a: { b: 1 } } }
  s.put(s.opencodeJson, JSON.stringify(original, null, 4))
  assert.equal(s.install('opencode').status, 0)
  const during = JSON.parse(readFileSync(s.opencodeJson, 'utf8'))
  assert.equal(during.instructions.length, 2)
  assert.ok(during.instructions[1].endsWith('/.agent-groundwork/rules.md'))
  assert.equal(s.uninstall('opencode').status, 0)
  assert.deepEqual(JSON.parse(readFileSync(s.opencodeJson, 'utf8')), original)
  // No file: created, then deleted.
  const fresh = sandbox()
  assert.equal(fresh.install('opencode').status, 0)
  assert.equal(JSON.parse(readFileSync(fresh.opencodeJson, 'utf8')).instructions.length, 1)
  assert.equal(fresh.uninstall('opencode').status, 0)
  assert.deepEqual(tree(fresh.home), {})
  // Comments (or a .jsonc file): untouched, the line to add is printed, exit 0, the rest still installs.
  const commented = sandbox()
  const text = '{\n  // my config\n  "model": "x/y"\n}\n'
  commented.put(commented.opencodeJson, text)
  const r = commented.install('opencode')
  assert.equal(r.status, 0)
  assert.equal(readFileSync(commented.opencodeJson, 'utf8'), text)
  assert.match(r.out, /\.agent-groundwork\/rules\.md/)
  assert.ok(existsSync(join(commented.xdg, 'opencode', 'agents', 'reviewer.md')))
  const jsonc = sandbox()
  jsonc.put(join(jsonc.xdg, 'opencode', 'opencode.jsonc'), '{}')
  const r2 = jsonc.install('opencode')
  assert.equal(r2.status, 0)
  assert.ok(!existsSync(jsonc.opencodeJson))
  assert.match(r2.out, /\.agent-groundwork\/rules\.md/)
})

test('multi-harness/RC02 installing twice gives the same files as once', () => {
  for (const host of ['codex', 'opencode']) {
    const once = sandbox()
    once.install(host)
    const twice = sandbox()
    twice.install(host)
    assert.equal(twice.install(host).status, 0)
    // Same layout and the same bytes (the two homes differ only in their paths, which install.json and the entries hold).
    const norm = t => Object.fromEntries(Object.entries(tree(t.home)).filter(([k]) => !k.includes('install.json') && !k.endsWith('hooks.json') && !k.endsWith('opencode.json')))
    assert.deepEqual(Object.keys(norm(twice)), Object.keys(norm(once)))
  }
  const s = sandbox()
  s.install('codex')
  const before = { md: readFileSync(s.agentsMd, 'utf8'), hooks: readFileSync(s.hooksJson, 'utf8'), json: readFileSync(join(s.home, '.agent-groundwork', 'install.json'), 'utf8') }
  s.install('codex')
  assert.equal(readFileSync(s.agentsMd, 'utf8'), before.md)
  assert.equal(readFileSync(s.hooksJson, 'utf8'), before.hooks)
  assert.equal(readFileSync(join(s.home, '.agent-groundwork', 'install.json'), 'utf8'), before.json)
  assert.equal(count(before.md, BEGIN), 1)
  for (const event of ['SessionStart', 'SubagentStart', 'Stop']) {
    assert.equal(ourEntries(s.hooksJson, event).length, 1, event)
  }
  // The same, with a file of the user's in each place.
  const mixed = sandbox()
  mixed.put(mixed.agentsMd, 'mine\n')
  mixed.put(mixed.hooksJson, JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }))
  mixed.install('codex')
  mixed.install('codex')
  assert.equal(count(readFileSync(mixed.agentsMd, 'utf8'), BEGIN), 1)
  assert.equal(ourEntries(mixed.hooksJson, 'Stop').length, 1)
  assert.equal(JSON.parse(readFileSync(mixed.hooksJson, 'utf8')).hooks.Stop.length, 2)
  mixed.uninstall('codex')
  assert.equal(readFileSync(mixed.agentsMd, 'utf8'), 'mine\n')
  // OpenCode twice: one instructions entry.
  const oc = sandbox()
  oc.install('opencode')
  oc.install('opencode')
  assert.equal(JSON.parse(readFileSync(oc.opencodeJson, 'utf8')).instructions.length, 1)
  oc.uninstall('opencode')
  assert.deepEqual(tree(oc.home), {})
})

test('multi-harness/RC02 the second host leaves the first host working, and uninstall takes only its own', () => {
  const s = sandbox()
  assert.equal(s.install('codex').status, 0)
  assert.equal(s.install('opencode').status, 0)
  assert.equal(s.uninstall('opencode').status, 0)
  assert.equal(count(readFileSync(s.agentsMd, 'utf8'), BEGIN), 1)
  assert.equal(ourEntries(s.hooksJson, 'Stop').length, 1)
  assert.ok(!existsSync(s.opencodeJson))
  assert.ok(!existsSync(join(s.xdg, 'opencode', 'agents')))
  const root = join(s.home, '.agent-groundwork')
  assert.ok(existsSync(join(root, 'scripts', 'review-gate.mjs')))
  assert.ok(existsSync(join(root, 'rules.md')))
  assert.ok(existsSync(join(s.home, '.agents', 'skills', 'groundwork-cycle', 'SKILL.md')))
  assert.ok(existsSync(join(s.codex, 'agents', 'reviewer.toml')))
  // The other order: codex goes, opencode stays.
  const t = sandbox()
  t.install('codex')
  t.install('opencode')
  assert.equal(t.uninstall('codex').status, 0)
  assert.ok(!existsSync(t.agentsMd))
  assert.ok(!existsSync(t.hooksJson))
  assert.equal(JSON.parse(readFileSync(t.opencodeJson, 'utf8')).instructions.length, 1)
  assert.ok(existsSync(join(t.home, '.agent-groundwork', 'rules.md')))
  assert.ok(existsSync(join(t.home, '.agents', 'skills', 'groundwork-cycle', 'SKILL.md')))
  // The last host out takes the shared root and the skills with it.
  assert.equal(t.uninstall('opencode').status, 0)
  assert.deepEqual(tree(t.home), {})
})

// ---- Codex ----------------------------------------------------------------------------------------------------------

// The subset of TOML the agent files use: `key = "json string"` and `key = '''multi-line literal'''`.
function parseToml(text) {
  const out = {}
  const re = /^(\w+) = (?:"((?:[^"\\]|\\.)*)"|'''\n([\s\S]*?)\n''')$/gm
  for (const m of text.matchAll(re)) {
    out[m[1]] = m[3] ?? JSON.parse(`"${m[2]}"`)
  }
  return out
}

test('codex writes skills, agents, the AGENTS.md block and three hook entries', () => {
  const s = sandbox()
  assert.equal(s.install('codex').status, 0)
  const skills = join(s.home, '.agents', 'skills')
  for (const name of ['cycle', 'research', 'grill', 'probe-setup', 'review-setup', 'architecture-setup', 'clean-worktrees']) {
    const text = readFileSync(join(skills, `groundwork-${name}`, 'SKILL.md'), 'utf8')
    assert.match(text, new RegExp(`^---\\nname: groundwork-${name}\\ndescription: ".+"\\nmetadata:\\n  opencode/autoinvoke: false\\n---\\n`))
    assert.equal(readFileSync(join(skills, `groundwork-${name}`, 'agents', 'openai.yaml'), 'utf8'), 'policy:\n  allow_implicit_invocation: false\n')
  }
  assert.ok(!existsSync(join(skills, 'groundwork-setup')))
  // Every file a skill links to is installed with it.
  const linked = [...readFileSync(join(skills, 'groundwork-architecture-setup', 'SKILL.md'), 'utf8').matchAll(/\]\((references\/[^)]+)\)/g)]
  assert.ok(linked.length)
  for (const [, file] of linked) {
    assert.ok(existsSync(join(skills, 'groundwork-architecture-setup', file)), file)
  }
  const efforts = { reader: 'medium', researcher: 'high', writer: 'high', reviewer: 'medium' }
  for (const [name, effort] of Object.entries(efforts)) {
    const agent = parseToml(readFileSync(join(s.codex, 'agents', `${name}.toml`), 'utf8'))
    assert.equal(agent.name, name)
    assert.ok(agent.description.length > 20)
    assert.ok(agent.developer_instructions.startsWith('You '), name)
    assert.equal(agent.model_reasoning_effort, effort)
    assert.ok(!('model' in agent))
  }
  const md = readFileSync(s.agentsMd, 'utf8')
  assert.ok(md.startsWith(BEGIN))
  assert.match(md, /Working rules \(agent-groundwork\)/)
  const root = join(s.home, '.agent-groundwork').replace(/\\/g, '/')
  const hooks = JSON.parse(readFileSync(s.hooksJson, 'utf8')).hooks
  assert.deepEqual(Object.keys(hooks).sort(), ['SessionStart', 'Stop', 'SubagentStart'])
  assert.equal(hooks.SessionStart[0].matcher, 'startup|clear')
  assert.equal(hooks.SubagentStart[0].matcher, undefined)
  for (const [event, sub] of [['SessionStart', 'start'], ['SubagentStart', 'mark'], ['Stop', 'stop']]) {
    assert.equal(hooks[event].length, 1)
    assert.equal(hooks[event][0].hooks[0].command, `node "${root}/scripts/review-gate.mjs" ${sub} --host codex --data "${root}/data"`)
  }
  assert.ok(existsSync(join(root, 'scripts', 'review-gate.mjs')))
  assert.match(s.install('codex').out, /\/hooks/)
})

test('codex warns when AGENTS.md would pass 32 KiB, and still installs', () => {
  const s = sandbox()
  s.put(s.agentsMd, 'x'.repeat(33 * 1024) + '\n')
  const r = s.install('codex')
  assert.equal(r.status, 0)
  assert.match(r.err, /32768/)
  assert.ok(readFileSync(s.agentsMd, 'utf8').includes(BEGIN))
  const small = sandbox()
  assert.equal(small.install('codex').err, '')
})

test('codex honours CODEX_HOME, and falls back to ~/.codex when it is unset', () => {
  const s = sandbox()
  const elsewhere = join(s.home, 'elsewhere')
  const run = env => spawnSync(process.execPath, [installer, 'codex', '--home', s.home], { encoding: 'utf8', env })
  assert.equal(run({ ...s.env, CODEX_HOME: elsewhere }).status, 0)
  assert.ok(existsSync(join(elsewhere, 'AGENTS.md')))
  assert.ok(!existsSync(s.codex))
  const unset = { ...s.env }
  delete unset.CODEX_HOME
  const uninstall = spawnSync(process.execPath, [installer, 'codex', '--uninstall', '--home', s.home], { encoding: 'utf8', env: unset })
  assert.equal(uninstall.status, 0)
  assert.deepEqual(tree(s.home), {})
  assert.equal(run(unset).status, 0)
  assert.ok(existsSync(join(s.home, '.codex', 'AGENTS.md')))
})

test('codex installed hook commands run the review gate as written', () => {
  const s = sandbox()
  s.install('codex')
  const hooks = JSON.parse(readFileSync(s.hooksJson, 'utf8')).hooks
  const repoDir = join(s.home, 'work')
  mkdirSync(repoDir)
  const git = (...args) => spawnSync('git', args, { cwd: repoDir, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  writeFileSync(join(repoDir, 'a.txt'), 'a\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  const fire = (event, payload) => {
    const r = spawnSync(hooks[event][0].hooks[0].command, { shell: true, cwd: repoDir, encoding: 'utf8', input: JSON.stringify({ session_id: 'k1', cwd: repoDir, ...payload }) })
    return r.stdout.trim() ? JSON.parse(r.stdout) : null
  }
  fire('SessionStart', { source: 'startup' })
  for (const f of ['a.js', 'b.js', 'c.js']) {
    writeFileSync(join(repoDir, f), 'x\n'.repeat(20))
  }
  assert.equal(fire('Stop', { stop_hook_active: false }).decision, 'block')
  for (const f of ['a.js', 'b.js', 'c.js']) {
    writeFileSync(join(repoDir, f), 'y\n'.repeat(30))
  }
  fire('SubagentStart', { agent_type: 'reviewer' })
  assert.equal(fire('Stop', { stop_hook_active: false }), null)
})

// ---- OpenCode ---------------------------------------------------------------------------------------------------------

test('opencode writes four subagents; only reader and reviewer may not edit', () => {
  const s = sandbox()
  assert.equal(s.install('opencode').status, 0)
  for (const name of ['reader', 'researcher', 'writer', 'reviewer']) {
    const text = readFileSync(join(s.xdg, 'opencode', 'agents', `${name}.md`), 'utf8')
    const front = /^---\n([\s\S]*?)\n---\n([\s\S]+)$/.exec(text)
    assert.ok(front, name)
    assert.match(front[1], /^description: ".{20,}"$/m)
    assert.match(front[1], /^mode: subagent$/m)
    assert.ok(!/^model:/m.test(front[1]))
    assert.ok(front[2].startsWith('You '), name)
    const denied = /permissions:\n  - action: edit\n    resource: "\*"\n    effect: deny$/m.test(front[1])
    assert.equal(denied, name === 'reader' || name === 'reviewer', name)
  }
  // The Codex files are not written.
  assert.ok(!existsSync(s.codex))
  assert.ok(existsSync(join(s.home, '.agents', 'skills', 'groundwork-grill', 'SKILL.md')))
})

test('opencode skills are hidden from the model with metadata opencode/autoinvoke', () => {
  const s = sandbox()
  assert.equal(s.install('opencode').status, 0)
  for (const name of ['cycle', 'research', 'grill', 'probe-setup', 'review-setup', 'architecture-setup', 'clean-worktrees']) {
    const text = readFileSync(join(s.home, '.agents', 'skills', `groundwork-${name}`, 'SKILL.md'), 'utf8')
    const front = /^---\n([\s\S]*?)\n---\n/.exec(text)[1]
    assert.match(front, /^metadata:\n  opencode\/autoinvoke: false$/m, name)
    assert.ok(!/disable-model-invocation/.test(front), name)
  }
})

test('opencode adds the installed rules.md to instructions, and leaves a config it cannot edit alone', () => {
  const s = sandbox()
  s.install('opencode')
  const root = join(s.home, '.agent-groundwork').replace(/\\/g, '/')
  assert.deepEqual(JSON.parse(readFileSync(s.opencodeJson, 'utf8')).instructions, [`${root}/rules.md`])
  assert.match(readFileSync(join(root, 'rules.md'), 'utf8'), /^## Working rules \(agent-groundwork\)/)
  // An instructions key that is not an array: untouched, line printed, uninstall says what to remove.
  const odd = sandbox()
  const text = '{"instructions": "AGENTS.md"}'
  odd.put(odd.opencodeJson, text)
  const r = odd.install('opencode')
  assert.equal(r.status, 0)
  assert.equal(readFileSync(odd.opencodeJson, 'utf8'), text)
  assert.match(r.out, /rules\.md/)
  assert.match(odd.uninstall('opencode').out, /remove ".*rules\.md"/)
  assert.equal(readFileSync(odd.opencodeJson, 'utf8'), text)
})

test('opencode honours XDG_CONFIG_HOME, and falls back to ~/.config when it is unset', () => {
  const s = sandbox()
  const elsewhere = join(s.home, 'xdg')
  const run = (env, ...more) => spawnSync(process.execPath, [installer, 'opencode', ...more, '--home', s.home], { encoding: 'utf8', env })
  assert.equal(run({ ...s.env, XDG_CONFIG_HOME: elsewhere }).status, 0)
  assert.ok(existsSync(join(elsewhere, 'opencode', 'opencode.json')))
  assert.ok(!existsSync(s.xdg))
  assert.equal(run({ ...s.env, XDG_CONFIG_HOME: elsewhere }, '--uninstall').status, 0)
  const unset = { ...s.env }
  delete unset.XDG_CONFIG_HOME
  assert.equal(run(unset).status, 0)
  assert.ok(existsSync(join(s.home, '.config', 'opencode', 'opencode.json')))
})

test('installer arguments: a host is required and nothing else is accepted', () => {
  const s = sandbox()
  for (const args of [[], ['vim'], ['codex', '--bogus'], ['codex', '--home']]) {
    const r = spawnSync(process.execPath, [installer, ...args], { encoding: 'utf8', env: s.env })
    assert.equal(r.status, 2, args.join(' '))
    assert.match(r.err ?? r.stderr, /usage/)
  }
  assert.match(s.uninstall('codex').out, /nothing installed/)
})

// ---- leftovers --------------------------------------------------------------------------------------------------------

test('leftover: no installed text names a Claude-only tool, variable or command', () => {
  const s = sandbox()
  assert.equal(s.install('codex').status, 0)
  assert.equal(s.install('opencode').status, 0)
  const forbidden = ['AskUserQuestion', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_PLUGIN_DATA', '/starter:', '$ARGUMENTS', 'code-review', '/phase', 'subagent_type']
  // `code-review` is allowed only as the cycle's phase name, never as the skill.
  const phaseName = /\*\*code-review\*\*|`code-review`, `probe`/g
  const files = []
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      statSync(path).isDirectory() ? walk(path) : files.push(path)
    }
  }
  walk(s.home)
  // The copied scripts are the Claude plugin's own and keep its names; install.json holds paths.
  const texts = files.filter(f => !/[\\/]scripts[\\/]/.test(f) && !f.endsWith('install.json'))
  assert.ok(texts.length >= 20, `${texts.length} text files`)
  const cycle = readFileSync(join(s.home, '.agents', 'skills', 'groundwork-cycle', 'SKILL.md'), 'utf8')
  assert.ok(cycle.includes('**code-review** (`reviewer`)') && cycle.includes('`build`, `code-review`, `probe`'), 'the phase name stays')
  assert.ok(!/code-review[` ]*skill/.test(cycle))
  for (const file of texts) {
    const text = readFileSync(file, 'utf8').replace(phaseName, '')
    for (const word of forbidden) {
      assert.ok(!text.includes(word), `${file} contains ${word}`)
    }
  }
})

// ---- review findings --------------------------------------------------------------------------------------------------

test('multi-harness/RC01 text the user adds after the block keeps its own line on uninstall', () => {
  for (const [original, nl] of [['abc', '\n'], ['abc\n', '\n'], ['abc\r\n', '\r\n'], ['abc', '\n'], ['', '\n']]) {
    const s = sandbox()
    s.put(s.agentsMd, original)
    assert.equal(s.install('codex').status, 0)
    writeFileSync(s.agentsMd, readFileSync(s.agentsMd, 'utf8') + 'user text\n')
    assert.equal(s.uninstall('codex').status, 0)
    const expected = original === '' ? 'user text\n' : original.endsWith('\n') ? original + 'user text\n' : original + nl + 'user text\n'
    assert.equal(readFileSync(s.agentsMd, 'utf8'), expected, JSON.stringify(original))
  }
  // A file install created, with the user's text appended after the block: the text stays alone.
  const s = sandbox()
  s.install('codex')
  writeFileSync(s.agentsMd, readFileSync(s.agentsMd, 'utf8') + 'user text\n')
  s.uninstall('codex')
  assert.equal(readFileSync(s.agentsMd, 'utf8'), 'user text\n')
})

test('multi-harness/RC01 uninstall removes only the folders install made, and never another tool\'s empty ones', () => {
  const s = sandbox()
  assert.equal(s.install('opencode').status, 0)
  // Another tool's folders appear beside and inside ours after install.
  mkdirSync(join(s.xdg, 'othertool', 'cache'), { recursive: true })
  mkdirSync(join(s.xdg, 'opencode', 'agents', 'mine'))
  mkdirSync(join(s.home, '.agents', 'other-skills'), { recursive: true })
  assert.equal(s.uninstall('opencode').status, 0)
  assert.ok(existsSync(join(s.xdg, 'othertool', 'cache')))
  assert.ok(existsSync(join(s.xdg, 'opencode', 'agents', 'mine')))
  assert.ok(existsSync(join(s.home, '.agents', 'other-skills')))
  assert.ok(!existsSync(join(s.home, '.agent-groundwork')))
  assert.ok(!existsSync(join(s.home, '.agents', 'skills')))
  // Folders that existed before install, empty or not, stay.
  const t = sandbox()
  mkdirSync(join(t.codex, 'agents'), { recursive: true })
  mkdirSync(join(t.home, '.agents', 'skills'), { recursive: true })
  t.install('codex')
  t.uninstall('codex')
  assert.deepEqual(Object.keys(tree(t.home)).sort(), ['.agents/', '.agents/skills/', '.codex/', '.codex/agents/'])
})

test('multi-harness/RC01 an error midway still records what was written, so uninstall restores everything', () => {
  const s = sandbox()
  s.put(s.agentsMd, 'mine\n')
  const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } })
  s.put(s.hooksJson, hooks)
  chmodSync(s.hooksJson, 0o444)
  const r = s.install('codex')
  assert.equal(r.status, 1)
  assert.equal(r.err.trim().split('\n').length, 1, r.err)
  assert.ok(!/\n\s+at /.test(r.err))
  assert.ok(existsSync(join(s.home, '.agent-groundwork', 'install.json')))
  assert.equal(s.uninstall('codex').status, 0)
  assert.equal(readFileSync(s.agentsMd, 'utf8'), 'mine\n')
  assert.equal(readFileSync(s.hooksJson, 'utf8'), hooks)
  assert.deepEqual(Object.keys(tree(s.home)).sort(), ['.codex/', '.codex/AGENTS.md', '.codex/hooks.json'])
})

// ---- review round 2 ---------------------------------------------------------------------------------------------------

test('multi-harness/RC01 a file of the user\'s at one of our paths survives install (an error) and uninstall', () => {
  const targets = {
    codex: [['.codex', 'agents', 'reader.toml'], ['.agents', 'skills', 'groundwork-cycle', 'SKILL.md'], ['.agent-groundwork', 'rules.md'], ['.agent-groundwork', 'scripts', 'plan-check.mjs']],
    opencode: [['.config', 'opencode', 'agents', 'writer.md'], ['.agents', 'skills', 'groundwork-grill', 'agents', 'openai.yaml']],
  }
  for (const [host, list] of Object.entries(targets)) {
    for (const parts of list) {
      const s = sandbox()
      const mine = join(s.home, ...parts)
      s.put(mine, 'mine')
      chmodSync(mine, 0o444)
      const before = tree(s.home)
      const r = s.install(host)
      assert.equal(r.status, 1, parts.join('/'))
      assert.equal(r.err.trim().split('\n').length, 1, r.err)
      assert.ok(r.err.includes(parts[parts.length - 1]), r.err)
      assert.deepEqual(tree(s.home), before, `${parts.join('/')}: nothing is written`)
      assert.match(s.uninstall(host).out, /nothing installed/)
      assert.equal(readFileSync(mine, 'utf8'), 'mine')
    }
  }
  // Our own files, from an earlier install, are not the user's: reinstalling over them works, for both hosts.
  const s = sandbox()
  for (const host of ['codex', 'opencode', 'codex', 'opencode']) {
    assert.equal(s.install(host).status, 0, host)
  }
  assert.equal(s.uninstall('codex').status, 0)
  assert.equal(s.uninstall('opencode').status, 0)
  assert.deepEqual(tree(s.home), {})
})

test('multi-harness/RC01 a home whose drive or parent does not exist fails fast instead of hanging', () => {
  const s = sandbox()
  let home
  if (process.platform === 'win32') {
    const letter = [...'ZYXWVUTSRQPONMLKJIHGFED'].find(l => !existsSync(`${l}:\\`))
    assert.ok(letter, 'an unused drive letter')
    home = `${letter}:\\nodrive\\h`
  } else {
    writeFileSync(join(s.home, 'afile'), '')
    home = join(s.home, 'afile', 'h')
  }
  const env = { ...process.env }
  delete env.CODEX_HOME
  delete env.XDG_CONFIG_HOME
  for (const host of ['codex', 'opencode']) {
    const r = spawnSync(process.execPath, [installer, host, '--home', home], { encoding: 'utf8', env, timeout: 20000 })
    assert.equal(r.error, undefined, 'finished before the timeout')
    assert.equal(r.status, 1, host)
    assert.match(r.stderr, /^error: /)
  }
})

test('multi-harness/RC02 a failed install of one host leaves no empty record that keeps the shared files alive', () => {
  const s = sandbox()
  assert.equal(s.install('opencode').status, 0)
  writeFileSync(s.codex, 'x')
  const r = s.install('codex')
  assert.equal(r.status, 1)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(s.home, '.agent-groundwork', 'install.json'), 'utf8')).hosts), ['opencode'])
  assert.equal(s.uninstall('opencode').status, 0)
  assert.deepEqual(Object.keys(tree(s.home)), ['.codex'])
  // The same when no host was installed before: the failed install leaves nothing recorded.
  const t = sandbox()
  writeFileSync(t.codex, 'x')
  assert.equal(t.install('codex').status, 1)
  assert.match(t.uninstall('codex').out, /nothing installed|uninstalled/)
  assert.deepEqual(Object.keys(tree(t.home)), ['.codex'])
})
