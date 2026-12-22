/**
 * Two MCP events: a mission needs someone, and a mission is over. They carry
 * only what is needed to look closer, since what an agent wrote is not for
 * waking Claude with.
 *
 * https://modelcontextprotocol.io/extensions/events
 */

import { EventsExtension, type CheckContext, type EventResult } from '@modelcontextprotocol/server/ext/events'
import * as z from 'zod'

import { waitingFor } from './words.ts'
import type { Fleet, Moment } from './fleet.ts'

/** How often the account is read while someone is subscribed. */
const CHECK_MS = 15_000
/** Cloud events can settle a little out of order, so each check looks back this far. */
const OVERLAP_MS = 60_000

const only = z.object({ mission: z.string().optional().describe('Only this mission, by codename or session id. Leave it out for all of the project\'s missions.') })

const needsYou = z.object({
  mission: z.string().describe('The codename.'),
  session_id: z.string(),
  title: z.string(),
  waiting_for: z.string().describe('What it waits for, such as "a decision". check_mission has the question itself.'),
})

const finished = z.object({
  mission: z.string().describe('The codename.'),
  session_id: z.string(),
  title: z.string(),
  status: z.enum(['done', 'stopped', 'capped', 'failed']),
  spent_usd: z.number(),
})

type Cursor = { at: number; seen: string[] }

export const writeCursor = ({ at, seen }: Cursor): string => [at, ...seen].join('~')

export function readCursor(value: string | null): Cursor | undefined {
  const [at, ...seen] = value?.split('~') ?? []
  return at !== undefined && /^\d+$/.test(at) ? { at: Number(at), seen } : undefined
}

/** The moments after a cursor, and where the next check starts. */
export function since(moments: Moment[], cursor: string | null, most = 100): { fresh: Moment[]; next: string; hasMore: boolean } {
  const from = readCursor(cursor)
  const after = from ? moments.filter(moment => moment.at >= from.at - OVERLAP_MS && !from.seen.includes(moment.id)) : []
  const fresh = after.slice(0, most)
  const at = Math.max(from?.at ?? 0, ...(from ? fresh : moments).map(moment => moment.at))
  const known = new Set([...(from?.seen ?? []), ...(from ? fresh : moments).map(moment => moment.id)])
  const seen = moments.filter(moment => moment.at >= at - OVERLAP_MS && known.has(moment.id)).map(moment => moment.id)
  return { fresh, next: writeCursor({ at, seen }), hasMore: after.length > fresh.length }
}

export function missionEvents(fleet: Fleet): EventsExtension {
  const events = new EventsExtension({ checkIntervalMs: CHECK_MS, defaultNextPollMs: CHECK_MS })

  async function check<T>(
    kind: Moment['kind'],
    ctx: CheckContext,
    { mission: name }: { mission?: string | undefined },
    cursor: string | null,
    payload: (moment: Moment) => Promise<T | undefined>,
  ): Promise<EventResult<T>> {
    await fleet.scan(CHECK_MS / 2)
    const wanted = name === undefined ? undefined : (await fleet.find(name)).id
    const moments = fleet.moments().filter(moment => moment.kind === kind && (wanted === undefined || moment.mission === wanted))
    const { fresh, next, hasMore } = since(moments, cursor, ctx.maxEvents)
    const told: EventResult<T>['events'] = []
    for (const moment of fresh) {
      const data = await payload(moment)
      if (data !== undefined) told.push({ eventId: moment.id, timestamp: new Date(moment.at).toISOString(), data })
    }
    return { events: told, cursor: next, hasMore }
  }

  events.registerEvent('mission.needs_you', {
    description: 'A Spymaster mission in the cloud is stopped until someone answers it: a question, a permission or a file.',
    inputSchema: only,
    payloadSchema: needsYou,
    check: (ctx, args, cursor) =>
      check('needs_you', ctx, args, cursor, async moment => {
        const mission = await fleet.look(moment.mission, Infinity)
        const ask = mission.asks.find(one => one.id === moment.id)
        // Answered already, so there is nothing to call anyone for.
        return ask && { mission: mission.codename, session_id: mission.id, title: mission.title, waiting_for: waitingFor(ask) }
      }),
  })

  events.registerEvent('mission.finished', {
    description: 'A Spymaster mission in the cloud is over: finished, stopped, out of budget or failed. bring_home fetches its files.',
    inputSchema: only,
    payloadSchema: finished,
    check: (ctx, args, cursor) =>
      check('finished', ctx, args, cursor, async moment => {
        const mission = await fleet.look(moment.mission, Infinity)
        return {
          mission: mission.codename,
          session_id: mission.id,
          title: mission.title,
          status: finished.shape.status.parse(moment.what),
          spent_usd: mission.spentCents / 100,
        }
      }),
  })

  return events
}
