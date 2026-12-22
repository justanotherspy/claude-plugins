/** How the panel and the band look. Every page is a function of what `state.ts` holds. */

import type { RenderInput } from 'claude-code'

import type { Dossier, Mission, MissionAsk, MissionLine, MissionStatus, SpymasterPage, SpymasterRecruit, SpymasterReply } from '../types'
import { HIGHEST_CAP, readCap } from '../lib/dossier.ts'
import { answerRows, signal, wave } from '../lib/look.ts'
import { duration, isOver, money } from '../lib/mission.ts'
import {
  applyPatch, bringHome, clearTyped, decide, enter, entered, sign, foldDossier, go, halt, handOver, lead, loadRecruits, loadSessions, markRead, message, nextCap,
  openDossier, raiseCap, readSessionId, readThrough, refused, sendAnswer, sendDossier, sendHomeFile, sendTraining, show, shownAt, trust, typed, watch, writeAgentFiles, writeBrief,
} from './actions.ts'
import type { Engine } from './cloud.ts'
import { forget, later, needsPerson, PANE, sendResult, start, tell } from './desk.ts'
import { editDossier, readBusy, readDiffs, readDossier, readIsOpen, readMissions, readNotice, readNow, readPage, readRecruits, readReplies, readRoster, readSessions } from './state.ts'

type Ui = ReturnType<Engine['ui']['resolve']>
type Shown = { ui: Ui; columns: number; rows: number; isTerminal: boolean }

const STATUS: Record<MissionStatus, { word: string; color: 'claude' | 'warning' | 'success' | 'error' | 'inactive' }> = {
  running: { word: 'working', color: 'claude' },
  'needs-you': { word: 'needs an answer', color: 'warning' },
  done: { word: 'back', color: 'success' },
  stopped: { word: 'stopped', color: 'inactive' },
  capped: { word: 'at its cap', color: 'warning' },
  failed: { word: 'failed', color: 'error' },
}

const CONSOLE = 'https://platform.claude.com/workspaces/default/agents/sessions/'

export async function panel($: Engine, e: RenderInput<'Pane'>) {
  const ui = $.ui.resolve(e)
  const { Box, Progress, Text } = ui
  const shown: Shown = { ui, columns: Math.max(30, e.props.bodyColumns), rows: e.props.scroll?.bodyRows ?? 24, isTerminal: e.surface === 'terminal' }
  const view = await readPage($)
  const doing = await readBusy($)
  const note = await readNotice($)
  const drawn = await draw($, shown, view)
  return (
    <Box flexDirection="column" gap={1}>
      {drawn}
      {doing !== null && <Progress label={doing} color="claude" />}
      {note !== null && <Text color={note.isBad ? 'error' : 'success'}>{note.text}</Text>}
    </Box>
  )
}

async function draw($: Engine, shown: Shown, view: SpymasterPage) {
  switch (view.at) {
    case 'station':
      return station($, shown)
    case 'mission':
      return missionPage($, shown, view.id)
    case 'patch':
      return patchPage($, shown, view.id)
    case 'dossier':
      return dossierPage($, shown)
    case 'recruits':
      return recruitsPage($, shown)
    case 'recruit':
      return recruitPage($, shown, view.path)
    case 'watch':
      return watchPage($, shown)
  }
}

// ----------------------------------------------------------------- the station

async function station($: Engine, { ui, columns }: Shown) {
  const { Box, Button, Text } = ui
  const list = await readMissions($)
  const at = await readNow($)
  const out = list.filter(mission => !isOver(mission))
  const spent = list.filter(mission => !mission.isTraining).reduce((sum, mission) => sum + mission.spentCents, 0)
  const next = list.find(needsPerson) ?? list.find(mission => isOver(mission) && !mission.isRead)
  leadTo($, next ? `open-${next.id}` : list.length ? 'send' : 'rehearse', 'station')
  return (
    <Box flexDirection="column" gap={1}>
      <Box justifyContent="space-between">
        <Text weight="bold" size="heading">Station</Text>
        <Text dimColor tabular>
          {out.length} out{spent > 0 ? ` · ${money(spent)} spent` : ''}
        </Text>
      </Box>
      {list.length === 0 && (
        <Box flexDirection="column" gap={1}>
          <Text>
            A mission is a job for a Claude agent in the cloud. It gets a brief and a copy of this project, works on its own, and comes back
            with a patch and a report.
          </Text>
          <Text dimColor>The rehearsal shows the whole thing in about a minute. It is free, needs no key, and sends nothing anywhere.</Text>
        </Box>
      )}
      {list.map(mission => (
        <Box key={mission.id} flexDirection="column">
          <Button key={`open-${mission.id}`} plain label={`${mission.codename}: ${mission.title}`} onPress={() => go($, { at: 'mission', id: mission.id })}>
            <Box flexDirection="column">
              <Box gap={1}>
                <Text color={STATUS[mission.status].color}>{isOver(mission) ? '○' : '●'}</Text>
                <Text weight="bold">{mission.codename}</Text>
                <Text color={STATUS[mission.status].color}>{STATUS[mission.status].word}</Text>
              </Box>
              <Text wrap="truncate-end">  {mission.title}</Text>
              <Box gap={1}>
                <Text mono color={isOver(mission) ? 'inactive' : 'claude'}>
                  {'  '}
                  {isOver(mission) ? wave(mission.beats, 20) : signal(mission.beats, clockOf(mission, at), 20)}
                </Text>
                <Text dimColor tabular>{totals(mission, at)}</Text>
              </Box>
            </Box>
          </Button>
        </Box>
      ))}
      <Box columnGap={1} flexWrap="wrap">
        <Button
          key="send"
          hotkey="s"
          label="Send a mission"
          variant={list.length ? 'primary' : 'secondary'}
          onPress={async () => {
            await openDossier($, '')
            await go($, { at: 'dossier' })
          }}
        />
        <Button
          key="rehearse"
          hotkey="r"
          label="Rehearse, free"
          variant={list.length ? 'secondary' : 'primary'}
          onPress={() => start($, 'Starting the rehearsal', async () => go($, { at: 'mission', id: (await sendTraining($)).id }))}
        />
        <Button
          key="recruit"
          hotkey="a"
          label="Recruit a subagent"
          onPress={async () => {
            await go($, { at: 'recruits' })
            start($, 'Reading your subagents', () => loadRecruits($))
          }}
        />
        <Button
          key="watch"
          hotkey="w"
          label="Watch a session"
          onPress={async () => {
            await go($, { at: 'watch' })
            start($, 'Reading your account', () => loadSessions($))
          }}
        />
        <Button key="close" label="Close" role="dismiss" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
      {columns >= 60 && list.length > 0 && list.length < 3 && (
        <Text dimColor>/spymaster send {'<task>'} drafts a brief from this conversation.</Text>
      )}
    </Box>
  )
}

/** The clock ticks only while something is out, so a mission's own events may be ahead of it. */
const clockOf = (mission: Mission, at: number) => Math.max(at, mission.beats.at(-1) ?? mission.startedAt)

const totals = (mission: Mission, at: number): string => {
  const cost = mission.isTraining ? 'free' : `${money(mission.spentCents)}${mission.capCents === undefined ? '' : ` of ${money(mission.capCents)}`}`
  return `${duration((mission.endedAt ?? clockOf(mission, at)) - mission.startedAt)} · ${cost}`
}

/**
 * Hands the keyboard to what the page is about, once for each `reason`. Left
 * alone it stays at the place on the page where the last page had it, which may
 * be a button nobody chose.
 */
function leadTo($: Engine, key: string | undefined, reason = key): void {
  if (!key || !reason || lead.last === reason) return
  lead.last = reason
  later($, async () => {
    try {
      await $.ui.focus({ requestId: PANE, key })
    } catch {
      // A help, not a need: the keyboard stays where it was.
    }
  })
}

/** A field that stays on the page after an Enter is drawn as a new one, since the terminal has emptied it. */
const fieldKey = (name: string): string => (entered.has(name) ? `${name}-${entered.get(name)}` : name)

// ----------------------------------------------------------------- one mission

async function missionPage($: Engine, shown: Shown, id: string) {
  const { ui, rows, columns } = shown
  const { Box, Button, Input, Link, Progress, Text } = ui
  const mission = (await readMissions($)).find(one => one.id === id)
  const at = await readNow($)
  const back = () => go($, { at: 'station' })
  if (!mission) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text>That mission is no longer here.</Text>
        <Box>
          <Button key="back" label="Back" variant="primary" onPress={back} />
        </Box>
      </Box>
    )
  }
  const drafted = await readReplies($)
  await noteShown($, mission.asks)
  const note = `note:${mission.id}`
  const isWriting = Boolean(typed.get(note))
  const isEnded = isOver(mission)
  const { word, color } = STATUS[mission.status]
  // Its last words are the report, which has a place of its own.
  const log = mission.status === 'done' && mission.log.at(-1)?.kind === 'say' ? mission.log.slice(0, -1) : mission.log
  const lines = log.slice(-(isEnded ? 6 : Math.max(8, rows - 16)))
  const cap = mission.capCents
  const messageKey = `message-${mission.id}-${mission.log.filter(line => line.kind === 'you').length}`
  const ask = mission.asks[0]
  if (!isWriting) leadTo($, ask ? (leadKey(ask, drafted[ask.id]) ?? 'back') : !isEnded ? messageKey : mission.haul ? 'read' : 'bring')
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Text weight="bold" size="heading">{mission.codename}</Text>
          <Text color={color}>
            {isEnded ? '○' : '●'} {word}
          </Text>
        </Box>
        <Text>{mission.title}</Text>
        <Text mono color={isEnded ? 'inactive' : 'claude'}>
          {isEnded ? wave(mission.beats, Math.min(60, columns - 2)) : signal(mission.beats, clockOf(mission, at), Math.min(60, columns - 2))}
        </Text>
        <Text dimColor tabular>
          {totals(mission, at)} · {mission.agentName}
        </Text>
        {cap !== undefined && !mission.isTraining && mission.spentCents / cap >= 0.6 && (
          <Progress label="Spent" value={mission.spentCents} max={cap} valueText={`${money(mission.spentCents)} of ${money(cap)}`} color="warning" />
        )}
        {mission.goal && <Text dimColor>{goalLine(mission.goal)}</Text>}
        {mission.reason && <Text color={color}>{mission.reason}</Text>}
      </Box>

      {mission.asks.map(ask => askCard($, shown, mission, ask, drafted[ask.id]))}
      {isEnded && homecoming($, shown, mission)}

      <Box flexDirection="column">
        {lines.length === 0 && <Text dimColor>Waiting for its first word.</Text>}
        {lines.map(line => logLine(ui, line, isEnded))}
      </Box>

      {(isWriting || !needsPerson(mission)) && (
        <Input
          key={messageKey}
          label="Message"
          placeholder={isEnded ? 'Send it back with notes' : 'Tell it something'}
          submitLabel="send"
          onInput={words => typed.set(note, words)}
          onSubmit={words => {
            typed.delete(note)
            start($, 'Sending', () => message($, id, words))
          }}
        />
      )}
      <Box columnGap={1} flexWrap="wrap">
        {!isEnded && <Button key="halt" label="Stop it" onPress={() => start($, 'Stopping it', () => halt($, id))} />}
        {!mission.isTraining && cap !== undefined && (mission.status === 'capped' || mission.spentCents / cap >= 0.6) && nextCap(mission) <= HIGHEST_CAP && (
          <Button
            key="raise"
            label={`Raise the cap to $${nextCap(mission)}`}
            variant={mission.status === 'capped' ? 'primary' : 'secondary'}
            onPress={() => start($, 'Raising the cap', () => raiseCap($, id, nextCap(mission)))}
          />
        )}
        {isEnded && (
          <Button
            key="forget"
            label="Remove from the list"
            dimColor
            onPress={async () => {
              await forget($, id)
              await back()
            }}
          />
        )}
        <Button key="back" hotkey="b" label="Back" onPress={back} />
      </Box>
      {!mission.isTraining && (
        <Box>
          <Link href={`${CONSOLE}${mission.id}`} label="Open in the Console" />
        </Box>
      )}
    </Box>
  )
}

function goalLine(goal: NonNullable<Mission['goal']>): string {
  const round = `round ${goal.round + 1} of ${goal.rounds}`
  if (goal.isGrading) return `A grader is checking the work, ${round}.`
  if (goal.verdict === 'satisfied') return `Passed its checks in ${round}.`
  if (goal.verdict === 'needs_revision') return `Sent back by the grader after ${round}.`
  return goal.verdict ? `Did not pass its checks, ${round}.` : `A grader checks the work when it is done, up to ${goal.rounds} rounds.`
}

const MARKS: Record<MissionLine['kind'], { mark: string; color?: 'claude' | 'suggestion' | 'success' | 'error' }> = {
  say: { mark: '“' },
  do: { mark: '›' },
  you: { mark: '→', color: 'suggestion' },
  home: { mark: '⌂', color: 'suggestion' },
  note: { mark: '·' },
  good: { mark: '✓', color: 'success' },
  bad: { mark: '✗', color: 'error' },
}

function logLine({ Box, Text }: Ui, line: MissionLine, isOld: boolean) {
  const { mark, color } = MARKS[line.kind]
  const isQuiet = isOld || line.kind === 'do' || line.kind === 'note'
  return (
    <Box gap={1}>
      <Text {...(color ? { color } : {})} dimColor={isQuiet}>{mark}</Text>
      <Box flexShrink={1}>
        <Text {...(color && !isOld ? { color } : {})} dimColor={isQuiet} mono={line.kind === 'do'} maxLines={line.kind === 'say' ? 4 : 1}>
          {line.text}
        </Text>
      </Box>
    </Box>
  )
}

// ---------------------------------------------------------- what an agent asks

function askCard($: Engine, shown: Shown, mission: Mission, ask: MissionAsk, reply: SpymasterReply | undefined) {
  const { Box, Text } = shown.ui
  const heading = {
    approve: 'Asks for permission',
    'question-for-session': 'Asks this session',
    'question-for-you': 'Asks you',
    file: 'Asks for a file from this computer',
    foreign: 'Waits for its own app',
  }[ask.kind]
  return (
    <Box key={`ask-${ask.id}`} flexDirection="column" borderStyle="round" borderColor="warning" paddingX={1} gap={1} {...wide(shown, 0)}>
      <Text weight="bold" color="warning">{heading}</Text>
      {askBody($, shown, mission, ask, reply)}
    </Box>
  )
}

/** In the terminal a field wraps its text only when every box around it has a width of its own. */
const wide = ({ isTerminal, columns }: Shown, less: number) => (isTerminal ? { width: columns - less } : {})

/** An Enter meant for something else must not answer an ask that just slid under it. */
const SETTLE_MS = 700

/** The element that answers an ask, once it has something to answer with. */
function leadKey(ask: MissionAsk, reply: SpymasterReply | undefined): string | undefined {
  switch (ask.kind) {
    case 'approve':
      return `allow-${ask.id}`
    case 'question-for-you':
      return ask.choices.length ? `choice-0-${ask.id}` : fieldKey(`answer-${ask.id}`)
    case 'question-for-session':
      return reply && (reply.text ? `send-${ask.id}` : fieldKey(`answer-${ask.id}`))
    case 'file':
      return reply && (reply.problem ? `refuse-${ask.id}` : `file-${ask.id}`)
  }
}

async function noteShown($: Engine, asks: MissionAsk[]): Promise<void> {
  const at = await $.clock.now()
  for (const ask of asks) if (!shownAt.has(ask.id)) shownAt.set(ask.id, at)
}

async function answer($: Engine, ask: MissionAsk, job: () => Promise<unknown>, words?: string): Promise<void> {
  if ((await $.clock.now()) - (shownAt.get(ask.id) ?? 0) < SETTLE_MS) {
    if (words !== undefined) enter(`answer-${ask.id}`, words)
    return tell($, 'That question had only just appeared, so nothing was sent. Press again if you meant it.')
  }
  start($, 'Sending', job)
}

function askBody($: Engine, shown: Shown, { id, trust: given }: Mission, ask: MissionAsk, reply: SpymasterReply | undefined) {
  const { ui, columns } = shown
  const { Box, Button, Code, Input, Progress, Text } = ui
  switch (ask.kind) {
    case 'approve':
      return (
        <Box flexDirection="column" gap={1}>
          <Text>It wants to run {ask.tool} in its container:</Text>
          <Code source={ask.detail} />
          <Box gap={1}>
            <Button key={`allow-${ask.id}`} label="Allow" variant="primary" onPress={() => answer($, ask, () => decide($, id, ask, true))} />
            <Button key={`refuse-${ask.id}`} label="Refuse" onPress={() => answer($, ask, () => decide($, id, ask, false))} />
          </Box>
        </Box>
      )
    case 'question-for-session':
      return (
        <Box flexDirection="column" gap={1} {...wide(shown, 4)}>
          <Text>{ask.question}</Text>
          {reply === undefined && <Progress label="Claude is writing an answer from this conversation" />}
          {reply?.problem && <Text dimColor>{reply.problem}</Text>}
          {reply !== undefined && (
            <Input
              key={fieldKey(`answer-${ask.id}`)}
              autoFocus
              label="Answer"
              value={refused.get(`answer-${ask.id}`) ?? reply.text}
              placeholder="Write the answer"
              rows={answerRows(reply.text, columns - 13)}
              submitLabel="send"
              onInput={words => typed.set(`answer-${ask.id}`, words)}
              onSubmit={words => {
                typed.set(`answer-${ask.id}`, words)
                answer($, ask, () => sendAnswer($, id, ask), words)
              }}
            />
          )}
          {reply !== undefined && (
            <Box columnGap={1} flexWrap="wrap">
              <Button key={`send-${ask.id}`} label="Send this answer" variant="primary" onPress={() => answer($, ask, () => sendAnswer($, id, ask))} />
              {!given.answers && reply.text !== '' && (
                <Button
                  key={`trust-${ask.id}`}
                  label="Send, and let Claude answer from here on"
                  onPress={() =>
                    answer($, ask, async () => {
                      await trust($, id, 'answers')
                      await sendAnswer($, id, ask)
                    })
                  }
                />
              )}
            </Box>
          )}
        </Box>
      )
    case 'question-for-you':
      return (
        <Box flexDirection="column" gap={1} {...wide(shown, 4)}>
          <Text>{ask.question}</Text>
          {ask.choices.length > 0 && (
            <Box columnGap={1} flexWrap="wrap">
              {ask.choices.map((choice, index) => (
                <Button key={`choice-${index}-${ask.id}`} label={choice} onPress={() => answer($, ask, () => sendResult($, id, ask, choice))} />
              ))}
            </Box>
          )}
          <Input
            key={fieldKey(`answer-${ask.id}`)}
            autoFocus
            label="Answer"
            value={refused.get(`answer-${ask.id}`) ?? ''}
            placeholder={ask.choices.length ? 'Or write your own' : 'Write your answer'}
            submitLabel="send"
            onSubmit={words => {
              typed.set(`answer-${ask.id}`, words)
              answer($, ask, () => sendAnswer($, id, ask), words)
            }}
          />
        </Box>
      )
    case 'file':
      return (
        <Box flexDirection="column" gap={1}>
          <Text>
            <Text weight="bold">{ask.path}</Text>
            {ask.why ? `  ${ask.why}` : ''}
          </Text>
          {reply === undefined && <Progress label="Looking at the file" />}
          {reply?.problem && <Text color="warning">{reply.problem}</Text>}
          {reply !== undefined && <Code source={reply.text} path={ask.path} />}
          {reply !== undefined && (
            <Box columnGap={1} flexWrap="wrap">
              <Button key={`file-${ask.id}`} label="Send the file" variant="primary" onPress={() => answer($, ask, () => sendHomeFile($, id, ask))} />
              <Button
                key={`refuse-${ask.id}`}
                label="Refuse"
                onPress={() => answer($, ask, () => sendResult($, id, ask, 'The person who sent you would rather keep that file home. Carry on without it.', true))}
              />
              {!given.files && !reply.problem && (
                <Button
                  key={`trust-${ask.id}`}
                  label="Send, and any other it asks for"
                  onPress={() =>
                    answer($, ask, async () => {
                      await trust($, id, 'files')
                      await sendHomeFile($, id, ask)
                    })
                  }
                />
              )}
            </Box>
          )}
        </Box>
      )
    case 'foreign':
      return (
        <Text>
          It called {ask.tool}, a tool that lives in the app this agent belongs to. That app has to answer.
        </Text>
      )
  }
}

// ------------------------------------------------------------- when it is back

function homecoming($: Engine, { ui, columns }: Shown, mission: Mission) {
  const { Box, Button, Markdown, Text } = ui
  const { id, haul, files = [] } = mission
  // One that broke off midway has no report, only a last thing it said.
  const report = haul?.report ?? (mission.status === 'done' ? mission.report : undefined)
  const patch = haul?.patch
  const width = Math.max(20, columns - 20)
  return (
    <Box flexDirection="column" gap={1}>
      {!haul && files.length > 0 && (
        <Box flexDirection="column" gap={1}>
          <Text>
            It left {files.length === 1 ? 'one file' : `${files.length} files`}: {files.slice(0, 6).map(file => file.filename).join(', ')}
            {files.length > 6 ? ' and more' : ''}.
          </Text>
          <Box>
            <Button key="bring" hotkey="h" label="Bring it home" variant="primary" onPress={() => start($, 'Bringing it home', () => bringHome($, id))} />
          </Box>
        </Box>
      )}
      {patch && (
        <Box flexDirection="column">
          <Text weight="bold">
            {patch.isApplied ? 'Applied to your working tree' : `The patch changes ${patch.files.length === 1 ? 'one file' : `${patch.files.length} files`}`}
          </Text>
          {patch.files.slice(0, 12).map(file => (
            <Box gap={1}>
              <Box width={width}>
                <Text mono wrap="truncate-start" {...(file.isRisky ? { color: 'warning' as const } : {})}>{file.path}</Text>
              </Box>
              <Text color="success" tabular>+{file.added}</Text>
              <Text color="error" tabular>−{file.removed}</Text>
            </Box>
          ))}
          {patch.files.length > 12 && <Text dimColor>and {patch.files.length - 12} more</Text>}
          {!patch.isApplied && patch.files.some(file => file.isRisky) && (
            <Text color="warning">The marked files can run or steer things by themselves. Read them before you apply this.</Text>
          )}
        </Box>
      )}
      {haul && (
        <Box flexDirection="column" gap={1}>
          <Text dimColor>
            {haul.files.length ? `In ${haul.folder}/: ${haul.files.join(', ')}` : 'It left no files.'}
          </Text>
          {haul.missed.length > 0 && <Text color="warning">Too big to bring home: {haul.missed.join(', ')}</Text>}
          <Box columnGap={1} flexWrap="wrap">
            {patch && <Button key="read" hotkey="d" label="Read the patch" onPress={() => start($, 'Opening the patch', () => readThrough($, id))} />}
            {patch && !patch.isApplied && (
              <Button key="apply" label="Apply the patch" variant="primary" onPress={() => start($, 'Applying the patch', () => applyPatch($, id))} />
            )}
            {haul.files.length > 0 && <Button key="hand" label="Hand it to Claude" onPress={() => start($, 'Handing it over', () => handOver($, id))} />}
          </Box>
        </Box>
      )}
      {report && <Markdown text={report} />}
    </Box>
  )
}

// ------------------------------------------------------------------- the patch

async function patchPage($: Engine, { ui }: Shown, id: string) {
  const { Box, Button, Code, Text } = ui
  const parts = await readDiffs($)
  const patch = (await readMissions($)).find(one => one.id === id)?.haul?.patch
  const risky = new Set(patch?.files.filter(file => file.isRisky).map(file => file.path))
  const back = () => go($, { at: 'mission', id })
  const buttons = (place: string) => (
    <Box columnGap={1} flexWrap="wrap">
      <Button key={`back-${place}`} hotkey="b" label="Back" onPress={back} />
      {patch && !patch.isApplied && (
        <Button
          key={`apply-${place}`}
          label="Apply the patch"
          variant="primary"
          onPress={() =>
            start($, 'Applying the patch', async () => {
              await back()
              await applyPatch($, id)
            })
          }
        />
      )}
    </Box>
  )
  return (
    <Box flexDirection="column" gap={1}>
      <Text weight="bold" size="heading">The patch</Text>
      {buttons('top')}
      {parts.map(part => (
        <Box key={part.path} flexDirection="column">
          <Text weight="bold" mono wrap="truncate-start" {...(risky.has(part.path) ? { color: 'warning' as const } : {})}>{part.path}</Text>
          {part.notes.map(note => (
            <Text dimColor>{note}</Text>
          ))}
          {risky.has(part.path) && <Text color="warning">This file can run or steer things by itself.</Text>}
          {part.hunks && <Code source={part.hunks} path={part.path} format="diff" />}
          {part.isCut && <Text dimColor>The rest is long. Read it in {patch?.path}.</Text>}
        </Box>
      ))}
      {parts.length > 2 && buttons('end')}
    </Box>
  )
}

// ----------------------------------------------------------------- the dossier

/** Where Enter goes from each field of a dossier. Sending takes a press of its own. */
const NEXT: Record<string, string> = { title: 'brief', brief: 'checks', checks: 'cap', cap: 'go' }

/** The element of the dossier that has the keyboard, by the dossier's codename. */
let turn = { of: '', key: 'title', count: 0 }

async function dossierPage($: Engine, { ui, columns }: Shown) {
  const { Box, Button, Input, Select, Text } = ui
  const one = await readDossier($)
  const agents = await readRoster($)
  const doing = await readBusy($)
  if (!one) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text>No dossier is open.</Text>
        <Box>
          <Button key="back" label="Back" variant="primary" onPress={() => go($, { at: 'station' })} />
        </Box>
      </Box>
    )
  }
  if (turn.of !== one.codename) turn = { of: one.codename, key: 'title', count: 0 }
  const field = (name: string, value: string) => ({
    key: fieldKey(name),
    value: refused.get(name) ?? value,
    onInput: (words: string) => void typed.set(name, words),
    onSubmit: async (words: string) => {
      typed.set(name, words)
      const isRefused = name === 'cap' ? readCap(words) === undefined : name === 'brief' && !words.trim()
      enter(name, isRefused ? words : undefined)
      turn = { of: one.codename, key: isRefused ? name : NEXT[name]!, count: turn.count + 1 }
      const { problem } = await foldDossier($)
      if (problem && isRefused) await tell($, problem, true)
    },
    submitLabel: 'next',
  })
  const edit = async (change: (now: Dossier) => Dossier) => {
    await foldDossier($)
    await editDossier($, now => now && change(now))
  }
  leadTo($, fieldKey(turn.key), `${turn.of} ${turn.count}`)
  const picked = one.agentId && !agents.some(agent => agent.id === one.agentId) ? [{ id: one.agentId, name: one.agentName ?? 'Your agent' }] : []
  return (
    <Box flexDirection="column" gap={1}>
      <Box justifyContent="space-between">
        <Text weight="bold" size="heading">Dossier: {one.codename}</Text>
        <Text dimColor>not sent yet</Text>
      </Box>
      <Input {...field('title', one.title)} label="Title" placeholder="Three to eight words" />
      <Input
        {...field('brief', one.brief)}
        label="Brief"
        placeholder="What should be true when it is done, and what it needs to know"
        rows={Math.max(6, answerRows(one.brief, columns - 7, 14))}
      />
      <Box flexDirection="column">
        <Input
          {...field('checks', one.checks.join('\n'))}
          label="Checks"
          placeholder="None: it stops when it thinks it is done"
          rows={Math.max(3, answerRows(one.checks.join('\n'), columns - 8, 10))}
        />
        <Text dimColor>One a line. A separate grader holds the finished work to them.</Text>
      </Box>
      <Input {...field('cap', String(one.cap))} label="Cap in dollars" />
      {agents.length + picked.length > 0 && (
        <Select
          key="agent"
          label="Agent"
          value={one.agentId ?? ''}
          options={[{ value: '', label: 'Field agent' }, ...picked.concat(agents).map(agent => ({ value: agent.id, label: agent.name }))]}
          onSelect={value => {
            const agent = agents.concat(picked).find(other => other.id === value)
            return void edit(({ agentId: _id, agentName: _name, ...now }) => (agent ? { ...now, agentId: agent.id, agentName: agent.name } : now))
          }}
        />
      )}
      <Text dimColor>
        {one.sendsCode
          ? 'The code goes along as it is now, saved or not. What git ignores and anything that looks like a secret stays home, and the copy is deleted after 7 days.'
          : 'No code goes along. It works from the brief alone.'}
      </Text>
      <Box columnGap={1} flexWrap="wrap">
        <Button key="go" label={`Send it, $${typedCap(one)} at most`} variant="primary" onPress={() => (doing === null ? sendDossier($) : undefined)} />
        <Button
          key="code"
          label={one.sendsCode ? 'Leave the code out' : 'Send the code too'}
          onPress={() => edit(now => ({ ...now, sendsCode: !now.sendsCode }))}
        />
        <Button
          key="rewrite"
          label="Write it again"
          onPress={async () => {
            await foldDossier($)
            const task = [one.title, one.brief].filter(Boolean).join('\n\n')
            start($, 'Writing the brief', () => writeBrief($, task))
          }}
        />
        <Button
          key="back"
          label="Discard"
          dimColor
          onPress={async () => {
            clearTyped()
            await editDossier($, () => null)
            await go($, { at: 'station' })
          }}
        />
      </Box>
    </Box>
  )
}

const typedCap = (one: Dossier): string => (Number.isInteger(one.cap) ? String(one.cap) : one.cap.toFixed(2))

// ------------------------------------------------------------------- recruiting

async function recruitsPage($: Engine, { ui }: Shown) {
  const { Box, Button, Text } = ui
  const list = await readRecruits($)
  const doing = await readBusy($)
  return (
    <Box flexDirection="column" gap={1}>
      <Text weight="bold" size="heading">Recruit a subagent</Text>
      <Text dimColor>Turns a Claude Code subagent into a Managed Agent on your account, or into files for ant apply.</Text>
      {list.length === 0 && doing === null && <Text>There are none in .claude/agents, here or in your home folder. /agents makes one.</Text>}
      {list.map(one => (
        <Box key={one.path}>
          <Button key={`recruit-${one.path}`} plain label={one.name} onPress={() => go($, { at: 'recruit', path: one.path })}>
            <Box flexDirection="column">
              <Box gap={1}>
                <Text weight="bold">{one.name}</Text>
                {one.agentId && <Text color="success">on your account</Text>}
              </Box>
              <Text dimColor wrap="truncate-end">{one.description}</Text>
            </Box>
          </Button>
        </Box>
      ))}
      <Box>
        <Button key="back" hotkey="b" label="Back" onPress={() => go($, { at: 'station' })} />
      </Box>
    </Box>
  )
}

async function recruitPage($: Engine, { ui }: Shown, path: string) {
  const { Box, Button, Text } = ui
  const one = (await readRecruits($)).find((other: SpymasterRecruit) => other.path === path)
  const back = () => go($, { at: 'recruits' })
  if (!one) {
    return (
      <Box flexDirection="column" gap={1}>
        <Text>That subagent is no longer here.</Text>
        <Box>
          <Button key="back" label="Back" variant="primary" onPress={back} />
        </Box>
      </Box>
    )
  }
  return (
    <Box flexDirection="column" gap={1}>
      <Text weight="bold" size="heading">{one.name}</Text>
      <Text>{one.description}</Text>
      <Box flexDirection="column">
        <Text>
          <Text dimColor>Model  </Text>
          {one.model}
        </Text>
        <Text>
          <Text dimColor>Tools  </Text>
          {one.tools.length ? one.tools.join(', ') : 'none of its own'}, and a line home to you
        </Text>
      </Box>
      {one.notes.length > 0 && (
        <Box flexDirection="column">
          <Text weight="bold">What changes on the way</Text>
          {one.notes.map(note => (
            <Text>· {note}</Text>
          ))}
        </Box>
      )}
      {one.files && <Text color="success">Wrote {one.files.join(' and ')}. Run ant apply --dry-run -v {one.files.join(' ')} to see what it would do.</Text>}
      <Box columnGap={1} flexWrap="wrap">
        {one.agentId && (
          <Button
            key="use"
            label="Send it on a mission"
            variant="primary"
            onPress={async () => {
              await openDossier($, '', { id: one.agentId!, name: one.name })
              await go($, { at: 'dossier' })
            }}
          />
        )}
        <Button
          key="sign"
          label={one.agentId ? 'Update it on your account' : 'Put it on your account'}
          variant={one.agentId ? 'secondary' : 'primary'}
          onPress={() => start($, 'Talking to your account', () => sign($, path))}
        />
        {!one.files && <Button key="files" label="Write files for ant apply" onPress={() => start($, 'Writing the files', () => writeAgentFiles($, path))} />}
        <Button key="back" hotkey="b" label="Back" onPress={back} />
      </Box>
    </Box>
  )
}

// ------------------------------------------------------------ watching a session

async function watchPage($: Engine, { ui }: Shown) {
  const { Box, Button, Input, Text } = ui
  const list = await readSessions($)
  const follow = (id: string) => start($, 'Finding the session', async () => go($, { at: 'mission', id: (await watch($, id)).id }))
  return (
    <Box flexDirection="column" gap={1}>
      <Text weight="bold" size="heading">Watch a session</Text>
      <Text dimColor>Any Managed Agents session on your account, whoever started it: read along, answer its approvals, send it messages.</Text>
      <Input
        key={fieldKey('session')}
        label="Session"
        value={refused.get('session') ?? ''}
        placeholder="An id or a Console link"
        submitLabel="watch"
        onSubmit={async value => {
          const id = readSessionId(value)
          if (id) {
            refused.delete('session')
            return follow(id)
          }
          enter('session', value)
          await tell($, 'That has no session id in it. One looks like sesn_01AbCdEf.', true)
        }}
      />
      {list.map(session => (
        <Box key={session.id}>
          <Button key={`watch-${session.id}`} plain label={session.title} onPress={() => follow(session.id)}>
            <Box gap={1}>
              <Text color={session.status === 'running' ? 'claude' : 'inactive'}>{session.status === 'running' ? '●' : '○'}</Text>
              <Text wrap="truncate-end">{session.title}</Text>
              <Text dimColor>{session.agentName}</Text>
            </Box>
          </Button>
        </Box>
      ))}
      <Box>
        <Button key="back" hotkey="b" label="Back" onPress={() => go($, { at: 'station' })} />
      </Box>
    </Box>
  )
}

// ------------------------------------------------------- the row over the prompt

/** What the band has to say: an agent that needs an answer, else one that is back. */
export async function bandMission($: Engine): Promise<Mission | undefined> {
  const view = await readPage($)
  const isShown = (mission: Mission) => view.at === 'mission' && view.id === mission.id
  const list = (await readIsOpen($)) ? (await readMissions($)).filter(mission => !isShown(mission)) : await readMissions($)
  return (
    list.find(mission => mission.asks.some(ask => ask.kind !== 'foreign')) ??
    list.find(mission => isOver(mission) && !mission.isRead && mission.status !== 'stopped' && mission.beats.length > 0)
  )
}

export async function band($: Engine, e: RenderInput<'AbovePrompt'>, mission: Mission) {
  const { Box, Button, Text } = $.ui.resolve(e)
  const ask = mission.asks.find(one => one.kind !== 'foreign')
  if (ask) await noteShown($, [ask])
  const { color } = STATUS[mission.status]
  const line = ask
    ? {
        approve: `wants to run ${ask.kind === 'approve' ? `${ask.tool}: ${ask.detail}` : ''}`,
        'question-for-session': 'has a question for this session',
        'question-for-you': `asks: ${ask.kind === 'question-for-you' ? ask.question : ''}`,
        file: `asks for ${ask.kind === 'file' ? ask.path : ''}`,
        foreign: '',
      }[ask.kind]
    : mission.status === 'done'
      ? `is back: ${mission.goal?.verdict === 'satisfied' ? 'passed its checks' : (mission.reason ?? mission.title)}`
      : (mission.reason ?? STATUS[mission.status].word)
  return (
    <Box flexDirection="column">
      <Text color={color} wrap="truncate-end">
        ◆ <Text weight="bold" color={color}>{mission.codename}</Text> {line.split('\n')[0]}
      </Text>
      <Box columnGap={1} flexWrap="wrap">
        <Button
          key="band-open"
          label={ask ? 'Open' : 'See what it did'}
          variant="primary"
          onPress={() => show($, { at: 'mission', id: mission.id })}
        />
        {ask?.kind === 'approve' && <Button key="band-allow" label="Allow" onPress={() => answer($, ask, () => decide($, mission.id, ask, true))} />}
        {ask?.kind === 'approve' && <Button key="band-refuse" label="Refuse" onPress={() => answer($, ask, () => decide($, mission.id, ask, false))} />}
        {ask?.kind === 'question-for-you' &&
          ask.choices.map((choice, index) => (
            <Button key={`band-choice-${index}`} label={choice} onPress={() => answer($, ask, () => sendResult($, mission.id, ask, choice))} />
          ))}
        {!ask && <Button key="band-dismiss" label="Dismiss" role="dismiss" onPress={() => markRead($, mission.id)} />}
      </Box>
    </Box>
  )
}
