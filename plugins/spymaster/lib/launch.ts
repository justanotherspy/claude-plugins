/** Sends a mission: the agent, the container, the code, and the session that starts it all. */

import type { Dossier } from '../types/index.d.ts'
import { FIELD_AGENT, fieldAgent, fingerprint, MARK, MOUNT, openingEvents, safeHouse, SAFE_HOUSE, withHomeTools } from './dossier.ts'
import { partName, splitParts } from './home.ts'
import { pack, type Computer } from './pack.ts'
import { ApiError, dollars, type Api, type NewSession, type Session } from './wire.ts'

/** When the uploaded code expires. The session keeps a copy of its own until it is deleted. */
export const KEEP_CODE_DAYS = 7

/** Where a session says that its mission is on the panel. */
export const ON_PANEL = `${MARK}_panel`

export type Launch = {
  api: Api
  dossier: Dossier
  /** The hash that says which project sent it. */
  home: string
  /** The model of the field agent. */
  model: string
  /** Where the code is, when it goes along. */
  code?: { computer: Computer; top: string }
  /** Whether the mod's panel puts its questions to the person, so that nothing else has to. */
  isOnPanel?: boolean
  onStep?: (step: string) => void
  /** Calls it off. Nothing is spent until the last step, and this is looked at right before it. */
  signal?: { readonly aborted: boolean }
}

let turn: Promise<unknown> = Promise.resolve()

/** One at a time: two launches that look at once would both find no agent, and make two. */
function alone<T>(work: () => Promise<T>): Promise<T> {
  const mine = turn.then(work)
  turn = mine.catch(() => {})
  return mine
}

export async function launch({ api, dossier, home, model, code, isOnPanel, onStep = () => {}, signal }: Launch): Promise<{ session: Session; kept: string[] }> {
  const check = () => {
    if (signal?.aborted) throw new Error('It was called off before it was sent, so nothing was spent.')
  }
  onStep('Finding an agent')
  const [agent, environmentId] = await alone(() => {
    check()
    return Promise.all([pickAgent(api, dossier, model), findSafeHouse(api)])
  })

  const resources: NonNullable<NewSession['resources']> = []
  let kept: string[] = []
  const sent: string[] = []
  let isStarting = false
  try {
    if (dossier.sendsCode && code) {
      check()
      onStep('Packing the code')
      const packed = await pack(code.computer, code.top)
      try {
        const parts = splitParts(packed.size)
        for (const [index, { offset, length }] of parts.entries()) {
          check()
          onStep(parts.length > 1 ? `Sending the code, part ${index + 1} of ${parts.length}` : 'Sending the code')
          const bytes = await code.computer.readPart(packed.path, offset, length)
          const file = await api.upload(partName(index), bytes, 'application/octet-stream', KEEP_CODE_DAYS)
          sent.push(file.id)
          resources.push({ type: 'file', file_id: file.id, mount_path: `${MOUNT}/${partName(index)}` })
        }
      } finally {
        await packed.discard()
      }
      kept = packed.kept
    }

    check()
    onStep('Starting the mission')
    isStarting = true
    const session = await api.createSession({
      agent,
      environment_id: environmentId,
      title: dossier.title,
      metadata: { [MARK]: '1', [`${MARK}_codename`]: dossier.codename, [`${MARK}_home`]: home, ...(isOnPanel ? { [ON_PANEL]: '1' } : {}) },
      ...(resources.length ? { resources } : {}),
      initial_events: openingEvents({ ...dossier, sendsCode: resources.length > 0 }, resources.length, kept),
      budget: dollars(dossier.cap),
    })
    return { session, kept }
  } catch (error) {
    // Without a session the code has no business on the account. A lost answer may still mean that there is one.
    const isRefused = error instanceof ApiError && error.status >= 400 && error.status < 500
    if (!isStarting || isRefused) await Promise.all(sent.map(id => api.deleteFile(id).catch(() => {})))
    throw error
  }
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
  const current = async () => {
    const mine = (await api.agents()).find(agent => agent.name === FIELD_AGENT && agent.metadata[MARK] !== undefined && !agent.archived_at)
    if (!mine) return api.createAgent({ ...wanted, metadata })
    return mine.metadata[MARK] === mark ? mine : api.updateAgent(mine.id, mine.version, { ...wanted, metadata })
  }
  // Another window or computer may have brought it up to date in between.
  const { id, version } = await current().catch(error => {
    if (error instanceof ApiError && error.status === 409) return current()
    throw error
  })
  // The version stays with the session, whatever the next mission makes of the agent.
  return { type: 'agent', id, version }
}

async function findSafeHouse(api: Api): Promise<string> {
  const mine = (await api.environments()).find(environment => environment.name === SAFE_HOUSE && !environment.archived_at)
  return (mine ?? (await api.createEnvironment(safeHouse))).id
}

/** Which project this is and whose, without saying where it lives. */
export const homeOf = (folder: string, owner = ''): string => fingerprint(owner + folder.replace(/\\/g, '/').replace(/\/$/, ''))

/**
 * Who this is, as a hash of the address git signs their work with. It keeps
 * apart the people who share one account, where folders and names may match.
 */
export async function ownerOf(computer: Computer): Promise<string> {
  const ran = await computer.run(['git', 'config', '--global', 'user.email']).catch(() => undefined)
  const address = ran?.exitCode === 0 ? ran.stdout.trim().toLowerCase() : ''
  return address ? fingerprint(address) : ''
}
