/** Sends a mission: the agent, the container, the code, and the session that starts it all. */

import type { Dossier } from '../types/index.d.ts'
import { FIELD_AGENT, fieldAgent, fingerprint, MARK, MOUNT, openingEvents, safeHouse, SAFE_HOUSE, withHomeTools } from './dossier.ts'
import { partName, splitParts } from './home.ts'
import { pack, type Computer } from './pack.ts'
import { dollars, type Api, type NewSession, type Session } from './wire.ts'

/** How long the uploaded code stays on the account. */
export const KEEP_CODE_DAYS = 7

export type Launch = {
  api: Api
  dossier: Dossier
  /** The hash that says which project sent it. */
  home: string
  /** The model of the field agent. */
  model: string
  /** Where the code is, when it goes along. */
  code?: { computer: Computer; top: string }
  onStep?: (step: string) => void
}

export async function launch({ api, dossier, home, model, code, onStep = () => {} }: Launch): Promise<{ session: Session; kept: string[] }> {
  onStep('Finding an agent')
  const [agent, environmentId] = await Promise.all([pickAgent(api, dossier, model), findSafeHouse(api)])

  const resources: NonNullable<NewSession['resources']> = []
  let kept: string[] = []
  if (dossier.sendsCode && code) {
    onStep('Packing the code')
    const packed = await pack(code.computer, code.top)
    try {
      const parts = splitParts(packed.size)
      for (const [index, { offset, length }] of parts.entries()) {
        onStep(parts.length > 1 ? `Sending the code, part ${index + 1} of ${parts.length}` : 'Sending the code')
        const bytes = await code.computer.readPart(packed.path, offset, length)
        const file = await api.upload(partName(index), bytes, 'application/octet-stream', KEEP_CODE_DAYS)
        resources.push({ type: 'file', file_id: file.id, mount_path: `${MOUNT}/${partName(index)}` })
      }
    } finally {
      await packed.discard()
    }
    kept = packed.kept
  }

  onStep('Starting the mission')
  const session = await api.createSession({
    agent,
    environment_id: environmentId,
    title: dossier.title,
    metadata: { [MARK]: '1', [`${MARK}_codename`]: dossier.codename, [`${MARK}_home`]: home },
    ...(resources.length ? { resources } : {}),
    initial_events: openingEvents({ ...dossier, sendsCode: resources.length > 0 }, resources.length),
    budget: dollars(dossier.cap),
  })
  return { session, kept }
}

/** The person's own agent with a way home added for this session, or the field agent, kept up to date. */
async function pickAgent(api: Api, dossier: Dossier, model: string): Promise<NewSession['agent']> {
  if (dossier.agentId) {
    const agent = await api.agent(dossier.agentId)
    return { type: 'agent_with_overrides', id: agent.id, version: agent.version, tools: withHomeTools(agent.tools) }
  }
  const wanted = fieldAgent(model)
  const mark = fingerprint(wanted)
  const metadata = { [MARK]: mark }
  const mine = (await api.agents()).find(agent => agent.name === FIELD_AGENT && agent.metadata[MARK] !== undefined && !agent.archived_at)
  if (!mine) return { type: 'agent', id: (await api.createAgent({ ...wanted, metadata })).id }
  if (mine.metadata[MARK] !== mark) await api.updateAgent(mine.id, mine.version, { ...wanted, metadata })
  return { type: 'agent', id: mine.id }
}

async function findSafeHouse(api: Api): Promise<string> {
  const mine = (await api.environments()).find(environment => environment.name === SAFE_HOUSE && !environment.archived_at)
  return (mine ?? (await api.createEnvironment(safeHouse))).id
}

/** Which project this is, without saying where it lives. */
export const homeOf = (folder: string): string => fingerprint(folder.replace(/\\/g, '/').replace(/\/$/, ''))
