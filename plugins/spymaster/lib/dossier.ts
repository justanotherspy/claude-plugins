/**
 * What is sent out: the brief a person approves, the agent that carries it, and
 * the first message that agent reads.
 */

import type { Dossier } from '../types/index.d.ts'
import { clip, HOME_TOOLS } from './mission.ts'
import { text, type NewAgent, type OutgoingEvent, type Tool } from './wire.ts'

export type { Dossier }

export const ROUNDS = 3
export const LOWEST_CAP = 0.5
export const HIGHEST_CAP = 100

/** Asks the model that shares this conversation to write the brief. */
export const draftPrompt = (task: string): string => `Write the brief for a mission I am about to send to a separate agent. That agent works alone in a cloud container, on a copy of this project's code as it stands now. It has not seen this conversation, so the brief must carry whatever it needs: the goal, the relevant files, decisions already made and why, things already tried, and how to run the tests.

The task, in my words: ${task || 'Work it out from what we were doing last, and pick the piece that can be done without me.'}

Rules for the brief:
- Say what should be true when the work is done. Leave the method to the agent unless we settled one.
- Use only facts from this conversation and project. Where something is unknown, tell the agent to find out or ask.
- Leave out passwords, keys, tokens and personal details.

Then write 2 to 5 checks. Each is one sentence a stranger could verify from the finished files and a test run.

Answer with one JSON object and nothing else:
{"title": "three to eight words", "brief": "...", "checks": ["...", "..."]}`

/** Reads the drafted brief, or says why it cannot be used. */
export function readDraft(answer: string): { title: string; brief: string; checks: string[] } | undefined {
  const start = answer.indexOf('{')
  const end = answer.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined
  try {
    const draft = JSON.parse(answer.slice(start, end + 1)) as Record<string, unknown>
    if (typeof draft['title'] !== 'string' || typeof draft['brief'] !== 'string' || !draft['brief'].trim()) return undefined
    const checks = Array.isArray(draft['checks']) ? draft['checks'].filter(check => typeof check === 'string') : []
    return {
      title: clip(draft['title'].trim(), 80),
      brief: draft['brief'].trim(),
      checks: checks.map(check => clip(check.trim(), 300)).filter(Boolean).slice(0, 8),
    }
  } catch {
    return undefined
  }
}

/** Reads a cap a person typed, such as "5" or "$2.50". */
export function readCap(value: string): number | undefined {
  const amount = Number(value.trim().replace(/^\$/, ''))
  return Number.isFinite(amount) && amount >= LOWEST_CAP && amount <= HIGHEST_CAP ? Math.round(amount * 100) / 100 : undefined
}

export const CODE_FOLDER = '/workspace/project'
/** Where the code is mounted. The API puts a mount path under its own uploads folder. */
export const MOUNT = '/spymaster'
export const UPLOADS = `/mnt/session/uploads${MOUNT}`
export const OUTPUTS = '/mnt/session/outputs'
export const PATCH = 'changes.patch'
export const REPORT = 'report.md'

/** The first events of a session: the goal to be graded on, or the brief alone. */
export function openingEvents(dossier: Dossier, partCount: number, kept: string[] = []): OutgoingEvent[] {
  const setup = dossier.sendsCode
    ? `The project's code is in ${partCount === 1 ? 'one archive' : `${partCount} pieces`}. Unpack it first:

mkdir -p ${CODE_FOLDER} && cat ${UPLOADS}/code.tar.gz.* | tar xz -C ${CODE_FOLDER}
cd ${CODE_FOLDER} && git init -q && git add -A && git -c user.name=home -c user.email=home@example.com commit -qm "As sent"

Work in ${CODE_FOLDER}. When you finish, write your changes as one patch against that first commit:

mkdir -p ${OUTPUTS} && cd ${CODE_FOLDER} && git add -A && git diff --cached --binary $(git rev-list --max-parents=0 HEAD) > ${OUTPUTS}/${PATCH}

${kept.length ? `Left out of your copy, since they may hold secrets: ${kept.slice(0, 20).map(path => JSON.stringify(clip(path, 200))).join(', ')}${kept.length > 20 ? ` and ${kept.length - 20} more` : ''}. Work without them.\n\n` : ''}`
    : `No code was sent with this mission. Put anything you make in ${OUTPUTS}.

`
  const brief = `${dossier.brief}

---
${setup}Also write ${OUTPUTS}/${REPORT}: what you did, what you checked and how, and anything left open. Keep it under a page.`
  if (!dossier.checks.length) return [{ type: 'user.message', content: text(brief) }]
  return [
    {
      type: 'user.define_outcome',
      description: brief,
      rubric: { type: 'text', content: dossier.checks.map(check => `- ${check}`).join('\n') },
      max_iterations: ROUNDS,
    },
  ]
}

const ALWAYS = { type: 'always_allow' }

/** Lets a cloud agent reach the session that sent it. Home decides each answer. */
export const homeTools: Tool[] = [
  {
    type: 'custom',
    name: HOME_TOOLS.askSession,
    description:
      'Ask the Claude Code session that sent you on this mission. It knows the conversation behind the brief: why a decision was made, what was already tried, how the project is run. Use it when the brief leaves a gap you cannot close from the code. Ask one specific question. A person may review the answer before it reaches you, so it can take a while.',
    input_schema: {
      type: 'object',
      properties: { question: { type: 'string', description: 'One specific question, with the context needed to answer it.' } },
      required: ['question'],
    },
    permission_policy: ALWAYS,
  },
  {
    type: 'custom',
    name: HOME_TOOLS.askPerson,
    description:
      'Ask the person who sent you, for a decision only they can make: a choice between approaches that changes what they get, or permission to go beyond the brief. They may be away, so finish what does not depend on the answer first.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The decision, in one or two plain sentences.' },
        choices: { type: 'array', items: { type: 'string' }, maxItems: 4, description: 'Short answers to pick from, if there are clear ones.' },
      },
      required: ['question'],
    },
    permission_policy: ALWAYS,
  },
  {
    type: 'custom',
    name: HOME_TOOLS.readFile,
    description:
      "Read one text file from the sender's project folder that is missing from your copy, such as a log or a file git ignores. Files that look like secrets are always refused.",
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The path, relative to the project folder.' },
        why: { type: 'string', description: 'What you need it for, in one sentence. The person sees this.' },
      },
      required: ['path', 'why'],
    },
    permission_policy: ALWAYS,
  },
]

/** They return nothing in the safe house, which opens no websites to them. */
export const WEB_TOOLS = ['web_fetch', 'web_search']

export const FIELD_AGENT = 'spymaster-field-agent'
export const SAFE_HOUSE = 'spymaster-safe-house'
export const MARK = 'spymaster'

export const fieldAgent = (model: string): NewAgent => ({
  name: FIELD_AGENT,
  description: 'Carries out missions sent from Claude Code by the Spymaster plugin.',
  model,
  system: `You carry out software missions for someone who works in Claude Code on their own computer. You work in a cloud container on a copy of their project, and they read your results later.

Work from the brief. Read the code around a change before you make it, and match how the project already does things. Run the project's own tests and checks when it has them, and report what they said, including failures.

You can reach home with ${HOME_TOOLS.askSession}, ${HOME_TOOLS.askPerson} and ${HOME_TOOLS.readFile}. Prefer finding out for yourself. Ask when a wrong guess would waste the mission.

The container reaches package registries and code hosts, and no other websites, so web search and web fetch are off.

Stay inside the brief. If you find something else worth fixing, put it in the report and leave the code alone. Your changes reach home only as the files you leave in ${OUTPUTS}, so write them before you finish.`,
  tools: [
    {
      type: 'agent_toolset_20260401',
      default_config: { enabled: true, permission_policy: { type: 'auto' } },
      configs: WEB_TOOLS.map(name => ({ name, enabled: false })),
    },
    ...homeTools,
  ],
})

export const safeHouse = {
  name: SAFE_HOUSE,
  config: { type: 'cloud', networking: { type: 'limited', allow_package_managers: true, allow_mcp_servers: true } },
}

/** Adds the way home to someone else's agent, for one session only. */
export const withHomeTools = (tools: Tool[]): Tool[] => {
  const taken = new Set(tools.filter(tool => tool.type === 'custom').map(tool => tool.name))
  return [...tools, ...homeTools.filter(tool => !taken.has(tool.name))]
}

/** A short mark of a configuration, to tell when the agent on the account is out of date. */
export function fingerprint(value: unknown): string {
  let hash = 0x811c9dc5
  for (const character of JSON.stringify(value)) hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193) >>> 0
  return hash.toString(16).padStart(8, '0')
}

const FIRST = 'Amber Autumn Brass Cedar Cobalt Copper Crimson Distant Empty Final Gentle Golden Hidden Hollow Idle Ivory Jade Lonely Lucky Marble Midnight Minor Northern Paper Patient Quiet Restless Scarlet Second Silent Silver Sleeping Slow Sudden Tall Velvet Winter Yellow'.split(' ')
const SECOND = 'Anchor Badger Bishop Candle Canary Cello Comet Compass Curtain Falcon Ferry Fiddler Garden Harbour Heron Hornet Kettle Lantern Lighthouse Magpie Marigold Needle Orchid Otter Pelican Pilgrim Quill Raven Sparrow Suitcase Tailor Teacup Umbrella Violin Walrus Watchmaker Weathervane'.split(' ')

export function pickCodename(random: () => number, taken: string[] = []): string {
  for (let tries = 0; tries < 40; tries++) {
    const name = `${FIRST[Math.floor(random() * FIRST.length)]} ${SECOND[Math.floor(random() * SECOND.length)]}`
    if (!taken.includes(name)) return name
  }
  return `Quiet Heron ${taken.length + 1}`
}

/** A folder name for a mission's results. */
export const slug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'mission'
