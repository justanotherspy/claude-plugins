/**
 * Spymaster: Claude agents in the cloud, run from inside Claude Code.
 *
 * `cloud.ts` reaches the API, `desk.ts` keeps each mission current, `actions.ts`
 * is what the buttons do, and `views.tsx` draws. The rules they share with the
 * station server are in `../lib`.
 */

import type { Register } from 'claude-code'

import { readCap } from '../lib/dossier.ts'
import { explain } from '../lib/wire.ts'
import { describe, go, loadRecruits, loadSessions, openDossier, pickUp, readSessionId, sendTraining, show, watch } from './actions.ts'
import { settings, type Engine } from './cloud.ts'
import { close, isMinded, later, open, settleIn, start, where } from './desk.ts'
import { band, bandMission, panel } from './views.tsx'

const HELP = `/spymaster                 open the station
/spymaster send <task>     write a brief for a cloud agent from this conversation
/spymaster demo            a free rehearsal, no key needed
/spymaster recruit         turn a subagent into a Managed Agent
/spymaster watch [session] follow any Managed Agents session on your account
/spymaster status          the missions, as text`

const SUMMARY = 'Send Claude agents on missions in the cloud and run them from a live panel'
const HINT = '[send <task> | demo | recruit | watch | status]'

/** Adds the command. A name another plugin holds must not stop the missions that are out. */
async function enroll($: Engine): Promise<void> {
  try {
    await $.command.register({ name: 'spymaster', description: SUMMARY, argumentHint: HINT, aliases: ['spy'] })
  } catch {
    try {
      // The short name may be the one that is taken.
      await $.command.register({ name: 'spymaster', description: SUMMARY, argumentHint: HINT })
    } catch {
      $.ui.toast('Another command is called /spymaster, so Spymaster has none.')
    }
  }
}

export const register: Register = (on, options) => {
  settings.apiKey = typeof options.api_key === 'string' ? options.api_key.trim() : ''
  settings.model = typeof options.model === 'string' ? options.model : settings.model
  settings.cap = readCap(String(options.cap ?? '')) ?? settings.cap
  settings.answersFreely = options.answers === 'send by itself'

  on('session.start', async ($, e, next) => {
    await enroll($)
    await open($, e.isInteractive !== false)
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    // Another conversation takes over in this window, and no session.start comes for it.
    if (e.reason === 'clear' || e.reason === 'resume') later($, () => settleIn($))
    else await close($)
    return next(e)
  })

  on('command.run', { command: 'spymaster' }, async ($, e) => {
    const [, first = '', rest = ''] = /^\s*(\S*)\s*([\s\S]*)$/.exec(e.args ?? '') ?? []
    const orText = async (isPlaced: boolean) => (isPlaced ? {} : { text: await describe($) })
    switch (first.toLowerCase()) {
      case '':
      case 'open':
        return orText(await show($, { at: 'station' }))
      case 'demo':
      case 'rehearse':
      case 'training': {
        const mission = await sendTraining($)
        return (await show($, { at: 'mission', id: mission.id })) ? {} : { text: `${mission.codename} is out on a rehearsal. Its asks appear above the prompt.` }
      }
      case 'recruit':
        start($, 'Reading your subagents', () => loadRecruits($))
        return orText(await show($, { at: 'recruits' }))
      case 'watch': {
        const id = readSessionId(rest)
        if (id) {
          // The page comes first, so that what goes wrong is said where the person looks.
          if (!(await show($, { at: 'watch' }))) return { text: await watch($, id).then(({ codename, title }) => `Following ${codename}: ${title}`, explain) }
          start($, 'Finding the session', async () => go($, { at: 'mission', id: (await watch($, id)).id }))
          return {}
        }
        if (rest.trim()) return { text: 'That has no session id in it. One looks like sesn_01AbCdEf.' }
        start($, 'Reading your account', () => loadSessions($))
        return orText(await show($, { at: 'watch' }))
      }
      case 'status':
        return { text: await describe($) }
      case 'help':
        return { text: HELP }
      default: {
        // Anything else is a task: `/spymaster port the docs` means what it says.
        await openDossier($, first.toLowerCase() === 'send' ? rest.trim() : `${first} ${rest}`.trim())
        return (await show($, { at: 'dossier' })) ? {} : { text: 'Spymaster writes and sends missions from its panel, and nothing here can show one. Claude can send one with the station server\'s tools.' }
      }
    }
  })

  // Claude sends missions through the station server. The panel follows those and
  // shows what they ask for, so the server is told to put up no forms of its own.
  on('tool.call', { tool: 'mcp__plugin_spymaster_station__send_mission' }, async ($, e, next) => {
    if (e.rehearsal === true || !isMinded()) return next(e)
    let isOut = true
    const look = () => {
      if (isOut) later($, () => pickUp($).catch(() => {}).then(look), 6_000)
    }
    look()
    try {
      await settleIn($)
      return await next({ ...e, panel: true, folder: where().root })
    } finally {
      isOut = false
      later($, () => pickUp($))
    }
  })

  on('ui.render', { component: 'Pane', requestId: 'spymaster' }, ($, e) => panel($, e))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const mission = await bandMission($)
    return mission ? band($, e, mission) : next(e)
  })
}
