/** The ticket: what Claude may write on it, what a cook reads of it, and the rules that need no engine. */

import type { Cook, CookStatus, Dish, Order } from '../types'

export const MOST_TAKES = 5
export const MOST_STATIONS = 8
/** Past this share of the cap no cook that is still in line starts. */
export const LAST_CALL = 0.8
export const HIGHEST_CAP = 500

const NAMES = ['Basil', 'Miso', 'Pepper', 'Saffron', 'Clove', 'Nori', 'Sage', 'Tahini']
/** What gets written where a command should have been left out. */
const NO_COMMAND = /^(?:true|:|none|null|n\/a|-)$/i
const LIMITS = { title: 80, dish: 80, brief: 4000, counts: 400, line: 600, command: 500, files: 20 }

export const STANDING: Record<CookStatus, string> = {
  waiting: 'in line',
  prepping: 'prepping',
  cooking: 'cooking',
  plated: 'plated',
  stopped: 'stopped',
  cold: 'out of heat',
  kept: 'kept',
  fired: 'fired',
  failed: 'failed',
}

/** Whether anything of a cook's is in the project now, whatever it is doing. */
export const isIn = (cook: Cook): boolean => Boolean(cook.landed?.length)
export const isOut = (cook: Cook): boolean => cook.status === 'prepping' || cook.status === 'cooking'

// ----------------------------------------------------------------- small words

/** Text from an agent, a command or a file, without what could move the cursor. */
export function plain(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
}

export const clip = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most - 1).trimEnd()}…`)

export function tail(text: string, lines: number, most = 1500): string {
  const kept = plain(text).trim().split('\n').slice(-lines).join('\n')
  return kept.length <= most ? kept : `…${kept.slice(-most)}`
}

export const money = (dollars: number): string => `$${dollars.toFixed(2)}`

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(seconds / 60)
  return minutes >= 60 ? `${Math.floor(minutes / 60)}h ${minutes % 60}m` : minutes ? `${minutes}m ${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`
}

export const names = (cooks: { name: string }[]): string => cooks.map(({ name }) => name).join(', ').replace(/, ([^,]+)$/, ' and $1')

export const count = (many: number, one: string, more = `${one}s`): string => `${many} ${many === 1 ? one : more}`

export function readCap(text: string): number | undefined {
  const dollars = Number(text.trim().replace(/^\$/, ''))
  return Number.isFinite(dollars) && dollars > 0 && dollars <= HIGHEST_CAP ? Math.round(dollars * 100) / 100 : undefined
}

// -------------------------------------------------------------------- the heat

export const spentBy = (cook: Cook): number => Object.values(cook.bills).reduce((sum, usd) => sum + usd, 0)

export const spent = (order: Order): number => order.cooks.reduce((sum, cook) => sum + spentBy(cook), 0)

export const isHeatOff = (order: Order): boolean => spent(order) >= order.cap

// ------------------------------------------------------------------ the files

/** A path in the project as the ticket writes one, or nothing when it leads out of the project. */
export function cleanPath(path: string): string | undefined {
  const clean = path.trim().replace(/^(\.\/)+/, '').replace(/\/+/g, '/').replace(/\/$/, '')
  if (!clean || clean.startsWith('/') || clean.startsWith('~') || /^[a-z]:/i.test(clean) || clean.includes('\\') || clean.split('/').includes('..')) return undefined
  return plain(clean) === clean && !clean.includes('\n') ? clean : undefined
}

function toPattern(path: string): RegExp {
  const source = path.replace(/\*\*\/|\*\*|[*?]|[^*?]+/g, part => {
    if (part === '**/') return '(?:.*/)?'
    if (part === '**') return '.*'
    if (part === '*') return '[^/]*'
    if (part === '?') return '[^/]'
    return part.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  })
  return new RegExp(`^${source}(?:/.*)?$`)
}

/** Whether a station's list covers a file. A folder covers all that is in it. */
export const covers = (files: string[], path: string): boolean => files.some(file => file === '.' || toPattern(file).test(path))

/** The part of a pattern before its first wildcard, for finding two stations on the same ground. */
const ground = (path: string): string => path.split(/[*?]/)[0]!

function overlap(one: string, other: string): boolean {
  if (one === '.' || other === '.' || covers([one], other) || covers([other], one)) return true
  const isWild = (path: string) => /[*?]/.test(path)
  if (isWild(one) && isWild(other)) {
    // Two patterns meet for sure only when they are the same words, which `covers` has seen. Different endings do not.
    const ending = (path: string) => /\.[\w.]+$/.exec(path)?.[0] ?? ''
    return ending(one) === ending(other) && (ground(one).startsWith(ground(other)) || ground(other).startsWith(ground(one)))
  }
  return false
}

// ------------------------------------------------------------------ the ticket

/** What the ticket tool takes, as the model sees it. */
export const TICKET_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'What is being made, in a few plain words.' },
    kind: { type: 'string', enum: ['takes', 'stations'], description: `takes: 2 to ${MOST_TAKES} versions of the same thing, one is kept. stations: up to ${MOST_STATIONS} parts of one thing, all are kept.` },
    cooks: {
      type: 'array',
      minItems: 1,
      maxItems: MOST_STATIONS,
      items: {
        type: 'object',
        properties: {
          dish: { type: 'string', description: 'What this cook makes, in a few words. For a take: what sets it apart.' },
          brief: { type: 'string', description: 'Everything this cook needs. It has seen none of this conversation: name the files, the functions, the behavior wanted and what done looks like.' },
          counts: { type: 'string', description: 'Exact numbers and sizes, such as "3 cars, 1 track, 800x600".' },
          files: { type: 'array', items: { type: 'string' }, description: 'Stations only: the paths, folders or patterns this cook may touch, relative to the repository root. No two stations may share one.' },
          show: { type: 'string', description: "This cook's own show command, in place of the ticket's. For stations whose parts are looked at in different ways." },
          taste: { type: 'string', description: "This cook's own taste command, in place of the ticket's. It has to pass with only this cook's part there." },
        },
        required: ['dish', 'brief'],
      },
    },
    look: { type: 'string', description: 'How it should look and feel, in the words of the person who asked.' },
    leave_out: { type: 'string', description: 'What not to build, and what nobody may touch.' },
    first_bite: { type: 'string', description: 'The smallest version worth looking at. Every cook makes it before anything else.' },
    prep: { type: 'string', description: 'One shell line that makes a fresh copy of the repository ready, such as "npm ci". $PROJECT is the original folder. Leave it out when nothing is needed.' },
    show: { type: 'string', description: 'One shell line that shows the result: it writes a PNG of about 800x600 to "$PLATE", or prints text. It runs in every copy, where only that cook\'s part is there, may use $PORT, and must stop whatever it starts.' },
    taste: { type: 'string', description: 'One shell line that fails when the result is broken, such as "npm test". It runs in a cook\'s copy before its part lands, so it may not count on parts that other cooks are still making.' },
  },
  required: ['title', 'kind', 'cooks'],
} as const

export type Ticket = Pick<Order, 'title' | 'kind' | 'look' | 'leaveOut' | 'firstBite' | 'prep' | 'show' | 'taste'> & { dishes: (Dish & { id: string })[] }

/** Reads what Claude wrote. What is wrong with it comes back as sentences for Claude. */
export function readTicket(input: Record<string, unknown>): { ticket: Ticket; problems: [] } | { ticket?: undefined; problems: string[] } {
  const problems: string[] = []
  const text = (value: unknown, name: string, most: number, isLine = false): string | undefined => {
    if (value === undefined || value === null || value === '') return undefined
    if (typeof value !== 'string') return void problems.push(`${name} has to be text.`)
    const clean = plain(value).trim()
    if (clean.length > most) problems.push(`${name} is ${clean.length} characters long. The most is ${most}.`)
    // What the person agrees to has to be what runs, to the letter, and readable at a glance.
    if (isLine && (clean !== value.trim() || clean.includes('\n'))) problems.push(`${name} has to be one line of plain text. Put a longer one in a script file.`)
    return clean || undefined
  }
  const command = (value: unknown, name: string) => (NO_COMMAND.test(String(value).trim()) ? undefined : text(value, name, LIMITS.command, true))
  const title = text(input.title, 'title', LIMITS.title)
  if (!title) problems.push('The ticket needs a title.')
  const kind = input.kind === 'takes' || input.kind === 'stations' ? input.kind : undefined
  if (!kind) problems.push('kind has to be "takes" or "stations".')

  const list = Array.isArray(input.cooks) ? (input.cooks as unknown[]) : []
  const most = kind === 'takes' ? MOST_TAKES : MOST_STATIONS
  if (kind === 'takes' && list.length < 2) problems.push('Takes need at least 2 cooks. For one version of one thing, one station does.')
  if (!list.length) problems.push('The ticket needs at least one cook.')
  if (list.length > most) problems.push(`${kind === 'takes' ? 'Takes' : 'Stations'} are for ${most} cooks at most. This has ${list.length}.`)

  const dishes = list.slice(0, MOST_STATIONS).map((entry, index) => {
    const one = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    const name = NAMES[index]!
    const where = `cooks[${index}]`
    const dish = text(one.dish, `${where}.dish`, LIMITS.dish)
    const brief = text(one.brief, `${where}.brief`, LIMITS.brief)
    if (!dish) problems.push(`${where} needs a dish.`)
    if (!brief) problems.push(`${where} needs a brief.`)
    const counts = text(one.counts, `${where}.counts`, LIMITS.counts)
    const files: string[] = []
    for (const path of Array.isArray(one.files) ? (one.files as unknown[]).slice(0, LIMITS.files + 1) : []) {
      const clean = typeof path === 'string' ? cleanPath(path) : undefined
      if (clean) files.push(clean)
      else problems.push(`${where}.files has ${JSON.stringify(path)}. Paths are relative to the repository root and stay inside it.`)
    }
    if (files.length > LIMITS.files) problems.push(`${where}.files has more than ${LIMITS.files} entries. Name folders instead.`)
    if (kind === 'stations' && !files.length) problems.push(`${where} needs the files or folders it owns.`)
    const show = command(one.show, `${where}.show`)
    const taste = command(one.taste, `${where}.taste`)
    return { id: name.toLowerCase(), name, dish: dish ?? '', brief: brief ?? '', ...(counts && { counts }), files: kind === 'takes' ? [] : files, ...(show && { show }), ...(taste && { taste }) }
  })

  dishes.forEach((one, index) => {
    for (const other of dishes.slice(index + 1)) {
      const shared = one.files.find(file => other.files.some(path => overlap(file, path)))
      if (shared) problems.push(`cooks[${index}] and cooks[${dishes.indexOf(other)}] both own ${shared}. Give each file to one station, or make them one station.`)
    }
  })

  const rest = {
    look: text(input.look, 'look', LIMITS.line),
    leaveOut: text(input.leave_out, 'leave_out', LIMITS.line),
    firstBite: text(input.first_bite, 'first_bite', LIMITS.line),
    prep: command(input.prep, 'prep'),
    show: command(input.show, 'show'),
    taste: command(input.taste, 'taste'),
  }
  if (problems.length || !title || !kind) return { problems }
  const set = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) as Partial<typeof rest>
  return { ticket: { title, kind, dishes, ...set } as Ticket, problems: [] }
}

export function newOrder(ticket: Ticket, { id, cap }: { id: string; cap: number }): Order {
  const { dishes, ...rest } = ticket
  return { ...rest, id, cap, stage: 'ticket', cooks: dishes.map(dish => ({ ...dish, status: 'waiting', bills: {}, changed: [], strays: [], mustFix: [] })) }
}

/** The commands that run in one cook's copy: its own where the ticket gives it one, or else the order's. */
export const commandsFor = (order: Order, cook: Cook): Pick<Order, 'prep' | 'show' | 'taste'> => ({ prep: order.prep, show: cook.show ?? order.show, taste: cook.taste ?? order.taste })

/** Every command of the order that will run, and what for, in the order a person reads them. */
export function commandsOf(order: Order): { when: string; command: string }[] {
  const rows = order.prep ? [{ when: 'To get a copy ready', command: order.prep }] : []
  for (const key of ['show', 'taste'] as const) {
    const say = (whose: string) => (key === 'show' ? `To show ${whose}` : `Before ${whose} lands`)
    const shared = order.cooks.filter(cook => !cook[key])
    if (order[key] && shared.length) rows.push({ when: say(shared.length === order.cooks.length ? 'the work' : `the work of ${names(shared)}`), command: order[key] })
    for (const cook of order.cooks) if (cook[key]) rows.push({ when: say(`${cook.name}'s work`), command: cook[key] })
  }
  return rows
}

// -------------------------------------------------------------- what cooks read

export const COOK_PROMPT = `You are a cook in a Megacook kitchen: one of several agents, each in its own copy of a project, each making its own part or its own version. A person watches a wall with the newest result of every cook, and decides what is kept.

How you work:
- Your copy is the folder you are in. Work only there. Your changes land in the real project if the person keeps them, so leave no scratch files behind.
- Make the first bite first: the smallest version that can be looked at. Then put it on the plate, look at it, and go on from there.
- Put your work on the plate with the plate tool (mcp__megacook__plate) whenever there is something new to see, and at least once before you finish. It runs the ticket's show command in your copy, and you see what the person sees. When it looks wrong, or it failed, fix that before anything else.
- Exact counts are exact. If the ticket says three cars, make three.
- If you own a station, touch only the files on your ticket. When something outside it has to change, say so in your report instead.
- Do not make what the ticket leaves out, and do not add extras nobody asked for.
- Make original work. Do not copy the name, the art or the design of a real product or game, released or not.
- Do not commit, branch, push, stash or touch other worktrees. Megacook saves your copy by itself.
- A command may stop you until the person says yes to it, and they may be looking elsewhere. The ticket's check needs no yes when you run it by itself, exactly as written. Run few other commands, and none only to look around: read files with your file tools. When one is refused, find another way or say what you could not do, and do not try to get around it.

When you are done, say in at most five short sentences what you made, how you know that it works, and what is still wrong or missing. Say it plainly when something does not work.`

/** What a cook is told when it starts. */
export function briefFor(order: Order, cook: Cook, folder: string): string {
  const others = order.cooks.filter(({ id }) => id !== cook.id)
  const { show, taste } = commandsFor(order, cook)
  const parts = [
    `You are ${cook.name}. The order: ${order.title}.`,
    order.kind === 'takes'
      ? `${count(order.cooks.length, 'cook makes', 'cooks make')} the same thing, each in its own way, and the person keeps one. Yours: ${cook.dish}.`
      : `Each cook makes one part of it, and all the parts are put together. Yours: ${cook.dish}.`,
    cook.brief,
    `Your copy of the project, and the folder you are in: ${folder}`,
    cook.counts && `Exact counts: ${cook.counts}`,
    order.look && `The look: ${order.look}`,
    order.firstBite && `First bite: ${order.firstBite}`,
    order.leaveOut && `Leave out: ${order.leaveOut}`,
    order.kind === 'stations' && `Your station, the only files you may touch: ${cook.files.join(', ')}`,
    order.kind === 'stations' && others.length > 0 && `The other stations:\n${others.map(other => `- ${other.name}: ${other.dish} (${other.files.join(', ')})`).join('\n')}`,
    show ? `The plate tool runs this in your copy: ${show}` : 'This order has no show command, so the plate shows only which files changed.',
    taste && `Before your work is kept, this has to pass in your copy. You may run it yourself, exactly as written: ${taste}`,
  ]
  return parts.filter(Boolean).join('\n\n')
}

/** What a cook is told when git could not put its work on top of the newest version by itself. */
export function mergeNote(files: string[], work: string): string {
  return `The project moved on while you worked, and your copy now has the newest version with your changes on top. In these files the two disagree, and git left its conflict markers there: ${files.join(', ')}. Settle each one so that both changes still work, and take the markers out. A file without markers is one git could not mix, such as a picture: it has the project's version now, and yours is at \`git show ${work.slice(0, 12)}:<path>\`. Then put the result on the plate.`
}

// --------------------------------------------------------------- what it says

export function describe(order: Order | null, { isFull = false } = {}): string {
  if (!order) return 'No order is open. Type /megacook and what to build.'
  const lines = [`${order.title} (${order.kind === 'takes' ? 'takes, one is kept' : 'stations, all are kept'}): ${{ ticket: 'the ticket waits for a yes', cooking: 'open', done: 'closed' }[order.stage]}. ${money(spent(order))} of ${money(order.cap)}, an estimate at API prices.`]
  for (const cook of order.cooks) {
    const work = cook.changed.length ? `, ${count(cook.changed.length, 'file')} changed` : ''
    lines.push(`- ${cook.name}: ${STANDING[cook.status]}, ${cook.dish}${work}${cook.note ? `. ${cook.note}` : ''}${cook.asks ? `. Waits for a yes to: ${cook.asks}` : ''}`)
    if (!isFull) continue
    if (cook.path) lines.push(`  Copy: ${cook.path}`)
    if (cook.said) lines.push(`  It said: ${clip(cook.said.replace(/\s+/g, ' '), 600)}`)
  }
  return lines.join('\n')
}

/** The whole ticket as text, with every command that will run. */
export function ticketText(order: Order): string {
  return [
    `${order.title}`,
    order.kind === 'takes' ? `${order.cooks.length} takes on the same thing. You keep one.` : `${count(order.cooks.length, 'station')}, each its own part. You keep them all.`,
    ...order.cooks.map(cook => `- ${cook.name}: ${cook.dish}${cook.counts ? ` (${cook.counts})` : ''}${cook.files.length ? `\n  may touch: ${cook.files.join(', ')}` : ''}`),
    order.look && `The look: ${order.look}`,
    order.firstBite && `First bite: ${order.firstBite}`,
    order.leaveOut && `Leaves out: ${order.leaveOut}`,
    commandsOf(order).length > 0 && "Runs on this computer, in the cooks' copies:",
    ...commandsOf(order).map(({ when, command }) => `- ${when[0]!.toLowerCase()}${when.slice(1)}: ${command}`),
    `Heat cap: ${money(order.cap)} at API prices.`,
    order.isNew && 'This folder has no git yet, so it starts with git init.',
  ].filter(Boolean).join('\n')
}
