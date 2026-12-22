/**
 * Skills over MCP: each subagent that was put on the account becomes a skill
 * that says when to send it and how. Claude Code asks before it uses a new
 * version of one, so an agent that changes is looked at again.
 *
 * https://modelcontextprotocol.io/extensions/skills
 */

import { skillEntry, SkillsExtension, type Skill } from '@modelcontextprotocol/server/ext/skills'

import { slug } from '../../lib/dossier.ts'
import { clip } from '../../lib/mission.ts'
import { personalOf, SUBAGENT } from '../../lib/recruit.ts'
import type { Agent } from '../../lib/wire.ts'
import type { Fleet } from './fleet.ts'

const BASE = 'skill://spymaster/'
const FRESH_MS = 60_000
const MOST_SKILLS = 50

const flat = (value: string, most: number) => clip(value.replace(/\s+/g, ' ').trim(), most)

/** The same agent version always gives the same file. */
export function skillFor(agent: Agent): { path: string; content: string } {
  const name = `send-${slug(agent.name)}`.slice(0, 64).replace(/-+$/, '')
  const description = flat(`Send the "${agent.name}" agent on a mission in the cloud, on a copy of this project. ${agent.description ?? ''}`, 900)
  return {
    path: name,
    content: `---
name: ${name}
description: ${JSON.stringify(description)}
---

# Send ${flat(agent.name, 80)}

"${flat(agent.name, 80)}" is a Managed Agent on the person's Claude Platform account, made from one of their Claude Code subagents. It works alone in a container on a copy of this project, and its work comes back as files.

What it is for, as its author put it: ${JSON.stringify(flat(agent.description ?? 'not described', 900))}

1. Write a brief that stands on its own. The agent has not seen this conversation, so include the goal, the files that matter, what was decided and how to run the tests.
2. Call \`send_mission\` with \`agent_id\` set to \`${agent.id}\`, a short \`title\`, the \`brief\`, and 2 to 5 \`checks\` that a stranger could verify.
3. Carry on with other work. When it is back, read its report, review the patch and tell the person before anything is applied.
`,
  }
}

export function agentSkills(fleet: Fleet, now: () => number = Date.now): { extension: SkillsExtension; forget: () => void } {
  type Kept = { at: number; skills: Map<string, { entry: Skill; content: string }> }
  let kept: Promise<Kept> | undefined

  async function load(): Promise<Kept> {
    const skills: Kept['skills'] = new Map()
    const { home, owner } = fleet.settings
    try {
      const agents = (await fleet.account.agents()).filter(agent => {
        const mark = agent.metadata[SUBAGENT]
        return !agent.archived_at && mark !== undefined && (mark.startsWith(`${home}/`) || mark.startsWith(`${personalOf(owner)}/`))
      })
      for (const agent of agents.slice(0, MOST_SKILLS)) {
        const { path, content } = skillFor(agent)
        // Two agents of one name would be two skills of one name. The project's own goes first.
        const isTaken = [...skills.values()].some(({ entry }) => entry.uri === `${BASE}${path}/SKILL.md`)
        if (!isTaken) {
          const entry = await skillEntry(path, { 'SKILL.md': content }, { baseUri: BASE })
          skills.set(entry.uri, { entry, content })
        }
      }
    } catch {
      // Without a sign-in there are no agents to speak of.
    }
    return { at: now(), skills }
  }

  const current = async (): Promise<Kept['skills']> => {
    if (!kept || now() - (await kept).at > FRESH_MS) kept = load()
    return (await kept).skills
  }

  const extension = new SkillsExtension({
    baseUri: BASE,
    source: {
      list: async () => ({ skills: [...(await current()).values()].map(({ entry }) => entry) }),
      get: async uri => (await current()).get(uri)?.entry,
      read: async uri => {
        const skill = (await current()).get(uri)
        return skill && { text: skill.content, mimeType: 'text/markdown' }
      },
    },
  })
  /** Reads the account again the next time, for an agent that was just put there. */
  return { extension, forget: () => void (kept = undefined) }
}
