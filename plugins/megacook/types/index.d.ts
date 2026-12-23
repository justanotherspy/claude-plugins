/** What Megacook keeps in `$.state`: the order, the pictures the cooks plated, and what the panel shows. */

/** A repository, and the folder in it that the session works in. */
export type Repo = { root: string; prefix: string; common: string }

/** A save point: a commit of ours, and the files in it. */
export type Snap = { commit: string; tree: string }

/** Files that the ticket's commands left: what each was, and what the command made of it. `null` is no file. */
export type Mess = Record<string, { was: string | null; now: string | null }>

export type Change = { path: string; added: number; removed: number; isBinary: boolean }

export type CookStatus =
  /** In line for a stove, or for word to be passed on. */
  | 'waiting'
  /** Its copy is being made, or brought up to date. */
  | 'prepping'
  | 'cooking'
  /** It finished its turn. Its work is there to look at. */
  | 'plated'
  /** The person stopped it, or it went away with the session. */
  | 'stopped'
  /** The heat cap stopped it. */
  | 'cold'
  /** Its work is in the project. */
  | 'kept'
  | 'fired'
  | 'failed'

/** What Claude writes for one cook. */
export type Dish = {
  name: string
  /** What it makes, in a few words. */
  dish: string
  /** Everything it needs to know. It has seen none of the conversation. */
  brief: string
  /** Exact numbers, so that three cars are three cars. */
  counts?: string
  /** The files it may touch: paths, folders or patterns. Empty for a take, which has the project to itself. */
  files: string[]
  /** Its own commands, in place of the order's. */
  show?: string
  taste?: string
}

export type Cook = Dish & {
  id: string
  status: CookStatus
  /** The subagent that is this cook now. */
  agentId?: string
  /** What each of its subagents cost, in dollars at API prices. */
  bills: Record<string, number>
  /** Its copy of the project. */
  path?: string
  /** What it did last, in a few words. */
  doing?: string
  /** What it wants to run and has not been allowed to yet. */
  asks?: string
  startedAt?: number
  endedAt?: number
  /** The prep command has run on the version of the project its copy stands on. */
  isReady?: boolean
  /** The save point its copy stands on. */
  base?: Snap
  /** Its copy as last saved, without what the commands left there. */
  work?: Snap
  /** The first of the files it changed, and how many there are in all. */
  changed: Change[]
  changedCount: number
  /** Files it changed outside its station. */
  strays: string[]
  /** How many files the commands left in its copy, which will not land. */
  left?: number
  /** What else is in its copy and will not land: files git ignores, and folders with a git of their own. */
  unlanded?: string[]
  /** Files where its work and the project disagreed, until it settles them. */
  mustFix: string[]
  /** Its work from before the two were put together, for looking up what was where. */
  beforeMerge?: string
  /** It has been told what there is to settle. */
  knowsConflict?: boolean
  /** What it said last. */
  said?: string
  /** Word for it, passed on when a stove is free. */
  toSay?: string
  /** One line on why it is in this state, when that needs saying. */
  note?: string
  /** What the taste test printed when it failed on this work. */
  tasted?: { tree: string; text: string }
  /** What of it is in the project, the newest last, so it can be taken back. */
  landed?: { from: string; to: string }[]
  /** Taking it back did not work, since the project has other changes in the same lines. */
  isStuck?: boolean
}

export type Order = {
  id: string
  title: string
  /** Takes: several versions of one thing, of which one is kept. Stations: parts of one thing, all of them kept. */
  kind: 'takes' | 'stations'
  look?: string
  leaveOut?: string
  /** The smallest version worth looking at, which every cook makes first. */
  firstBite?: string
  /** Shell commands the person agreed to: they run in the copies, never in the project. */
  prep?: string
  show?: string
  taste?: string
  stage: 'ticket' | 'cooking' | 'done'
  /** The folder the session is in has no git yet. */
  isNew?: boolean
  repo?: Repo
  save?: Snap
  cooks: Cook[]
  /** The most the cooks may cost together, in dollars at API prices. */
  cap: number
}

/** The last thing a cook's show command put on the plate. */
export type Plate = {
  at: number
  /** The files it was made from. */
  tree: string
  isBad: boolean
  /** What the command printed, at the end. */
  text: string
  picture?: { file: string; width: number; height: number; bytes: number }
}

export type MegacookPage = { at: 'wall' } | { at: 'cook'; id: string } | { at: 'clean' }

/** An order that still has copies in this project. */
export type Leftovers = { orderId: string; copies: string[]; isThis: boolean }

declare module 'claude-code' {
  interface PluginState {
    megacook: {
      order: Shaped<Order | null>
      /** By the id of the cook. */
      plates: Shaped<Record<string, Plate>>
      /** The order whose commands the person agreed to in this process. An order that came back with a resumed conversation asks again. */
      agreed: string | null
      page: Shaped<MegacookPage>
      leftovers: Shaped<Leftovers[]>
      /** What Megacook is doing right now, in a few words. */
      busy: string | null
      /** The last thing that went wrong or worked out. */
      notice: Shaped<{ text: string; isBad: boolean } | null>
      /** Whether the panel is on screen, so the band above the prompt does not repeat it. */
      isOpen: boolean
      /** The time the panel draws elapsed times against. */
      now: number
    }
  }
}
