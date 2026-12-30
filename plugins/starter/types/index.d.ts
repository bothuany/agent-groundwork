export type Phase = 'gather' | 'plan' | 'plan-review' | 'build' | 'code-review' | 'probe' | 'done'

// What the pane needs of a plan file (the contract in docs/plans): the front matter, the item counts and the log lines.
export type Plan = {
  cycle: string
  author?: string
  phase: Phase
  waiting: boolean
  items: number
  ticked: number
  log: { key: string; text: string }[]
  // The P0/P1 rule cards, in order, and whether each names its test.
  rules?: { id: string; tested: boolean }[]
}

// The open plan: its normalised path and the last good parse of it.
export type Cycle = { path: string; plan: Plan }

// The research this session works on (docs/research/<topic>.md): `begun` when it holds findings or a part file, `parts` the
// parts its question lists and how many are read, `answered` once the
// lead answers from the checked note, `done` when that turn has ended.
export type Research = {
  path: string
  topic: string
  status: 'draft' | 'read' | 'checked'
  begun: boolean
  parts: number
  partsRead: number
  answered?: boolean
  done?: boolean
}

// A subagent that is running now.
export type Agent = {
  id: string
  agentId?: string
  role: string
  model: string
  effort?: string
  startedAt: number
  tool?: string
  target?: string
}

// The main session as the pane shows it: the model and effort of its last request, and the tool it runs.
export type Lead = { busy: boolean; model?: string; effort?: string; tool?: string; target?: string }

declare module 'claude-code' {
  interface PluginState {
    starter: { cycle: Shaped<Cycle | null>; research: Shaped<Research | null>; agents: Shaped<Agent[]>; lead: Shaped<Lead> }
  }
}
