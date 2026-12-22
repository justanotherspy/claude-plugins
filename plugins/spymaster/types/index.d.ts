/**
 * What Spymaster keeps in `$.state`, and the shape of a mission everywhere
 * else: the mod, the station server and the tests all read it from here.
 */

export type MissionStatus =
  /** The agent is working. */
  | 'running'
  /** It is stopped on something only home can answer. */
  | 'needs-you'
  /** It finished its turn. */
  | 'done'
  /** Someone stopped it. A message sends it on again. */
  | 'stopped'
  /** It reached its spending cap. */
  | 'capped'
  | 'failed'

export type MissionLine = {
  at: number
  kind: 'say' | 'do' | 'you' | 'home' | 'note' | 'good' | 'bad'
  text: string
}

export type MissionAsk = { id: string; at: number } & (
  | { kind: 'approve'; tool: string; detail: string; isOutside?: boolean; custom?: { name: string; input: Record<string, unknown> } }
  | { kind: 'question-for-session'; question: string }
  | { kind: 'question-for-you'; question: string; choices: string[] }
  | { kind: 'file'; path: string; why: string }
  /** A custom tool of someone else's agent, which Spymaster cannot run. */
  | { kind: 'foreign'; tool: string; detail: string }
)

export type MissionGoal = {
  description: string
  rounds: number
  round: number
  isGrading: boolean
  verdict?: string
  explanation?: string
}

export type MissionFile = { id: string; filename: string; size_bytes: number; mime_type: string; downloadable?: boolean }

/** What came home, and what became of it. */
export type MissionHaul = {
  /** The folder it is in, relative to the project. */
  folder: string
  files: string[]
  report?: string
  /** The patch, when the mission made one. */
  patch?: { path: string; files: { path: string; added: number; removed: number; isRisky: boolean }[]; isApplied: boolean }
  /** Files that could not be brought home, and why. */
  missed: string[]
}

export type Mission = {
  id: string
  codename: string
  title: string
  agentId: string
  agentName: string
  /** Which project sent it: a hash of the folder, never the path. The cloud knows it too. */
  home: string
  /** The folder itself, for its files and its patch. It stays on this computer. */
  root?: string
  /** Spymaster sent it, and not some other program on the account. */
  isOurs?: boolean
  startedAt: number
  endedAt?: number
  status: MissionStatus
  /** One line on why it is in this state, when that needs saying. */
  reason?: string
  spentCents: number
  capCents?: number
  activeSeconds: number
  log: MissionLine[]
  /** When recent events happened, for the signal strip. */
  beats: number[]
  asks: MissionAsk[]
  goal?: MissionGoal
  /** Workflow runs still open. The work is not done while one is. */
  runs: { id: string; name: string; phases: Record<string, string> }[]
  /** It was told to stop while runs were open, and has not come to rest yet. */
  isStopping?: boolean
  /** The last thing the agent said: its report, once it is done. */
  report?: string
  /** What it left in the cloud, once that has been looked up. */
  files?: MissionFile[]
  haul?: MissionHaul
  /** Standing permission for this one mission. */
  trust: { answers: boolean; files: boolean }
  isTraining?: boolean
  /** The person has seen how it ended. */
  isRead?: boolean
  /** The account stopped knowing it. Should it turn up again, it is read from the start. */
  isGone?: boolean
  cursor?: string
  seen: string[]
  /** Asks already answered from here, so a slow echo does not bring one back. */
  settled: string[]
}

/** A mission being written, before it is sent. */
export type Dossier = {
  codename: string
  title: string
  /** Everything the agent needs to know. It has seen none of the conversation. */
  brief: string
  /** What a separate grader checks the work against. Empty for no grading. */
  checks: string[]
  /** The most this may cost, at list price, in dollars. */
  cap: number
  sendsCode: boolean
  /** The folder it was written in, whose code goes along. It stays on this computer. */
  root?: string
  /** Git knows the folder, so its code can go along. */
  hasCode?: boolean
  /** An agent already on the account; the field agent when absent. */
  agentId?: string
  agentName?: string
}

/** Which page the panel shows. */
export type SpymasterPage =
  | { at: 'station' }
  | { at: 'mission'; id: string }
  | { at: 'patch'; id: string }
  | { at: 'erase'; id: string }
  | { at: 'dossier' }
  | { at: 'recruits' }
  | { at: 'recruit'; path: string }
  | { at: 'watch' }

/** What this session would send back for an ask, waiting for the person: an answer, or the top of a file. */
export type SpymasterReply = { text: string; problem?: string }

/** One file's part of a patch, for reading. */
export type SpymasterDiff = { path: string; notes: string[]; hunks: string; isCut: boolean }

/** A session on the account that Spymaster did not start. */
export type SpymasterSession = { id: string; title: string; agentName: string; status: string; startedAt: number }

/** A subagent file, as the Managed Agent it would become. */
export type SpymasterRecruit = {
  path: string
  name: string
  description: string
  model: string
  tools: string[]
  notes: string[]
  /** The agent it already is on the account. */
  agentId?: string
  /** Files written for `ant apply`. */
  files?: string[]
}

declare module 'claude-code' {
  interface PluginState {
    spymaster: {
      missions: Shaped<Mission[]>
      page: Shaped<SpymasterPage>
      dossier: Shaped<Dossier | null>
      /** Drafted answers, by the id of the ask. */
      replies: Shaped<Record<string, SpymasterReply>>
      /** The patch that is open for reading. */
      diffs: Shaped<SpymasterDiff[]>
      recruits: Shaped<SpymasterRecruit[]>
      /** Agents already on the account, to pick from. */
      roster: Shaped<{ id: string; name: string }[]>
      /** Recent sessions on the account, to watch. */
      sessions: Shaped<SpymasterSession[]>
      /** What Spymaster is doing right now, in a few words. */
      busy: string | null
      /** The last thing that went wrong or worked out, in one line. */
      notice: Shaped<{ text: string; isBad: boolean } | null>
      /** Whether the panel is on screen, so the band above the prompt does not repeat it. */
      isOpen: boolean
      /** The time the panel draws elapsed times against. */
      now: number
    }
  }
}
