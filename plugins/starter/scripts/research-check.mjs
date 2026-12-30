#!/usr/bin/env node
// Checks the research notes: every link to a file is relative and points at something that exists, every topic is in
// index.md, and every part is linked from another note. Topics still being worked on (status draft or read) are skipped.
//
//   node research-check.mjs [dir]     (default: docs/research)
//
// Prints one line per problem, then `PASS <n> notes` or `FAIL <n> problems`. Exits 0, 1, or 2 when there is no such dir.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const root = resolve(process.argv[2] ?? 'docs/research')
const show = path => relative(root, path).replace(/\\/g, '/')

function notes(dir) {
  return readdirSync(dir, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.')).flatMap(entry => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? notes(path) : entry.name.endsWith('.md') ? [path] : []
  })
}

// The text without fenced blocks (also in quotes and lists) and code spans.
function prose(text) {
  const kept = []
  let fence = null
  for (const line of text.split(/\r?\n/)) {
    const mark = /^(?:\s|>|[-*+]\s|\d+[.)]\s)*(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null
    } else if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
      fence = mark[1]
    } else {
      kept.push(line)
    }
  }
  return kept.join('\n').replace(/(?<!`)(`+)(?!`)(?:(?!\n\s*\n)[\s\S])*?(?<!`)\1(?!`)/g, '')
}

// Links to files; web links and links inside the page are left out. `path` is missing when the link is not relative.
// shortcut: inline links only, add reference links ([a]: ./b.md) when a note uses them
function targets(file) {
  return [...prose(readFileSync(file, 'utf8')).matchAll(/\]\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))/g)]
    .map(m => m[1] ?? m[2])
    .filter(link => !/^([a-z][a-z\d+.-]+:|#|\/\/)/i.test(link))
    .map(link => {
      if (/^([a-z]:|\/)|\\/i.test(link)) return { link }
      const path = link.replace(/[?#].*$/, '')
      try {
        return { link, path: resolve(dirname(file), decodeURIComponent(path)) }
      } catch {
        return { link, path: resolve(dirname(file), path) }
      }
    })
}

// Windows and macOS open a path in the wrong case, GitHub does not: compare each name below the common folder.
function exists(path) {
  if (!existsSync(path)) return false
  for (let p = path; p !== dirname(p) && !(root + sep).startsWith(p + sep); p = dirname(p)) {
    if (!readdirSync(dirname(p)).includes(basename(p))) return false
  }
  return true
}

function status(file) {
  const front = existsSync(file) && /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(readFileSync(file, 'utf8'))
  return front ? /^status:\s*(\w+)/m.exec(front[1])?.[1] : undefined
}

function main() {
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    console.error(`${root}: no such directory`)
    return 2
  }
  const index = join(root, 'index.md')
  const all = notes(root)
  // A part goes by its topic: cache/ttl.md by cache.md.
  const topic = file => join(root, `${show(file).split('/')[0].replace(/\.md$/, '')}.md`)
  const files = all.filter(file => !['draft', 'read'].includes(status(topic(file))))
  const links = new Map(files.map(file => [file, targets(file)]))
  const problems = []
  for (const [file, found] of links) {
    for (const { link, path } of found) {
      if (!path) problems.push(`${show(file)}: not a relative link ${link}`)
      else if (!exists(path)) problems.push(`${show(file)}: broken link ${link}`)
    }
  }
  // Case is ignored here: a link in the wrong case is reported above, as broken.
  const linked = (from, to) => (links.get(from) ?? []).some(({ path }) => path?.toLowerCase() === to.toLowerCase())
  for (const file of files.filter(f => f !== index)) {
    if (dirname(file) === root) {
      if (status(file) !== 'superseded' && !linked(index, file)) problems.push(`${show(file)}: not in index.md`)
    } else if (!files.some(other => other !== file && linked(other, file))) {
      problems.push(`${show(file)}: no note links to it`)
    }
  }
  for (const problem of problems) console.log(problem)
  const skipped = all.length > files.length ? `, ${all.length - files.length} unfinished skipped` : ''
  console.log((problems.length ? `FAIL ${problems.length} problems` : `PASS ${files.length} notes`) + skipped)
  return problems.length ? 1 : 0
}

process.exitCode = main()
