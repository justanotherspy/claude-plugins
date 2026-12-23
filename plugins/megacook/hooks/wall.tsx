/** How the panel and the band look. Every page is a function of what `state.ts` holds. */

import type { RenderInput } from 'claude-code'

import { whereTo, type Aim } from '../lib/keys.ts'
import { fit, MOST_BYTES } from '../lib/plate.ts'
import {
  clip, commandsOf, count, duration, isHeatOff, isIn, isOut, LAST_CALL, money, plain, readCap, spent, spentBy, STANDING,
} from '../lib/ticket.ts'
import type { Cook, CookStatus, Order, Plate } from '../types'
import {
  backToWork, cleanUp, closeOrder, go, isOld, keepIt, later, letThemCook, loadLeftovers, nextCap, OVERCOOKED, PANE, pictureOf, REHIRED, reopen, rivalOf, sendBack, setCap, show, start,
  stopAll, stopCook, takeBack, takeOrder, takePlate, tearUp, tell, turnUp,
} from './kitchen.ts'
import { readAgreed, readBusy, readIsOpen, readLeftovers, readNotice, readNow, readOrder, readPage, readPlates, type Engine } from './state.ts'

type Ui = ReturnType<Engine['ui']['resolve']>
type Drawing = JSX.Element | false
type Shown = { ui: Ui; columns: number; rows: number; hasCards: boolean; opensFiles: boolean; news: Drawing }

const COLOR: Record<CookStatus, 'claude' | 'warning' | 'success' | 'error' | 'inactive'> = {
  waiting: 'inactive',
  prepping: 'claude',
  cooking: 'claude',
  plated: 'success',
  stopped: 'inactive',
  cold: 'warning',
  kept: 'success',
  fired: 'inactive',
  failed: 'error',
}

// ----------------------------------------------------------------- the fields

/** What is typed in a field that has not been sent yet. The panel draws itself again every few seconds. */
const typed = new Map<string, string>()
const entered = new Map<string, number>()

/** A field that stays on the page after an Enter is drawn as a new one, since the terminal has emptied it. */
const fieldKey = (name: string): string => (entered.has(name) ? `${name}-${entered.get(name)}` : name)

function done(name: string): void {
  const isHeld = held === fieldKey(name)
  typed.delete(name)
  entered.set(name, (entered.get(name) ?? 0) + 1)
  if (isHeld) held = fieldKey(name)
}

/** A field whose words go somewhere on Enter. They come back when that fails. */
function field($: Engine, name: string, label: string, job: (words: string) => Promise<unknown>) {
  return {
    key: fieldKey(name),
    value: typed.get(name) ?? '',
    onInput: (words: string) => void typed.set(name, words),
    onSubmit: async (words: string) => {
      done(name)
      if (!words.trim()) return
      try {
        await job(words)
      } catch (error) {
        typed.set(name, words)
        await tell($, `${label} did not work. ${plain(error instanceof Error ? error.message : String(error))}`, true)
      }
    },
  }
}

// --------------------------------------------------------------- the keyboard

/** What has the keyboard, as the engine last said. */
let held = ''
let aimed: Aim | undefined

export function hold(key: string | undefined): void {
  if (key !== undefined) held = key
}

/** The keyboard goes to this once the page that has it is drawn. */
function leadTo($: Engine, key: string): void {
  later($, () => $.ui.focus({ requestId: PANE, key }).catch(() => {}), 80)
}

function aim($: Engine, now: Aim): void {
  const key = whereTo(aimed, now, held)
  aimed = now
  if (key !== undefined) leadTo($, key)
}

type Press = { key: string; label: string; hotkey?: string; variant?: 'primary' | 'secondary'; role?: 'dismiss'; onPress: () => unknown }

const those = <T,>(list: (T | false | undefined)[]): T[] => list.filter((one): one is T => Boolean(one))

function buttonRow({ Box, Button }: Ui, buttons: Press[]) {
  return (
    <Box columnGap={1} flexWrap="wrap">
      {buttons.map(({ key, ...rest }) => (
        <Button key={key} {...rest} />
      ))}
    </Box>
  )
}

// ------------------------------------------------------------------ the panel

export async function wall($: Engine, e: RenderInput<'Pane'>) {
  const ui = $.ui.resolve(e)
  const { Box, Progress, Text } = ui
  const doing = await readBusy($)
  const note = await readNotice($)
  const shown: Shown = {
    ui,
    // Every page has this right above its buttons, where the eyes are after a press.
    news: (doing !== null || note !== null) && (
      <Box flexDirection="column">
        {doing !== null && <Progress label={doing} color="claude" />}
        {note !== null && <Text color={note.isBad ? 'error' : 'success'}>{note.text}</Text>}
      </Box>
    ),
    columns: Math.max(30, e.props.bodyColumns),
    rows: e.props.scroll?.bodyRows ?? 24,
    // VS Code and the mobile apps draw a button's label and not what is in it.
    hasCards: e.surface === 'terminal' || e.surface === 'desktop',
    opensFiles: e.surface === 'terminal',
  }
  const page = await readPage($)
  const order = await readOrder($)
  const cook = page.at === 'cook' ? order?.cooks.find(({ id }) => id === page.id) : undefined
  if (page.at === 'clean') return cleanPage($, shown, order)
  if (!order) return emptyPage($, shown)
  if (order.stage === 'ticket') return ticketPage($, shown, order)
  return cook ? cookPage($, shown, order, cook) : wallPage($, shown, order)
}

// ------------------------------------------------------------- nothing cooking

function emptyPage($: Engine, { ui, news }: Shown) {
  const { Box, Button, Text } = ui
  aim($, { page: 'empty', keys: ['order'], first: fieldKey('order'), safe: 'close' })
  return (
    <Box flexDirection="column" gap={1}>
      <Text weight="bold" size="heading">What are we cooking?</Text>
      <Text>
        Say it in your own words. Claude looks at the project and writes a ticket: who makes what, what it may cost, and which commands will run.
        Nobody starts before you say so.
      </Text>
      {orderField($, ui)}
      {news}
      <Box columnGap={1} flexWrap="wrap">
        <Button key="clean" label="Clean up old orders" onPress={() => openClean($)} />
        <Button key="close" label="Close" role="dismiss" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
    </Box>
  )
}

function orderField($: Engine, { Input }: Ui) {
  return (
    <Input
      {...field($, 'order', 'The order', async words => {
        await takeOrder($, words, 'Typed an order in the Megacook panel')
        await $.ui.close({ id: PANE })
      })}
      label="Order"
      placeholder="a landing page for the bakery, three takes"
      submitLabel="write the ticket"
      rows={3}
    />
  )
}

async function openClean($: Engine): Promise<void> {
  await go($, { at: 'clean' })
  start($, 'Looking for copies', () => loadLeftovers($))
}

// ------------------------------------------------------------------ the ticket

/** The commands that will run on this computer, whole. */
function commandList({ ui }: Shown, order: Order) {
  const { Box, Text } = ui
  const rows = [
    ['To get a copy ready', order.prep],
    ['To show the work', order.show],
    ['Before it lands', order.taste],
  ].filter((row): row is [string, string] => row[1] !== undefined)
  return rows.map(([when, command]) => (
    <Box key={when} flexDirection="column">
      <Text dimColor>{when}</Text>
      <Text mono color="warning">  $ {command}</Text>
    </Box>
  ))
}

function ticketPage($: Engine, shown: Shown, order: Order) {
  const { ui, news } = shown
  const { Box, Button, Input, Text } = ui
  aim($, { page: `ticket ${order.id}`, keys: ['go'], first: 'go', safe: 'go' })
  const about = [['Look', order.look], ['First bite', order.firstBite], ['Leaves out', order.leaveOut]].filter(([, words]) => words !== undefined)
  const light = async () => {
    const cap = readCap(typed.get('cap') ?? String(order.cap))
    if (cap === undefined) return tell($, 'The heat cap has to be a number of dollars, up to 500.', true)
    done('cap')
    start($, 'Opening the kitchen', async () => {
      await setCap($, cap)
      await letThemCook($)
    })
  }
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Text weight="bold" size="heading">Ticket: {order.title}</Text>
          <Text dimColor>not started</Text>
        </Box>
        <Text dimColor>
          {order.kind === 'takes' ? `${order.cooks.length} takes on the same thing. You keep one.` : `${count(order.cooks.length, 'station')}, each its own part. You keep the ones you like.`}
        </Text>
      </Box>
      <Box flexDirection="column">
        {order.cooks.map(cook => (
          <Box key={cook.id} flexDirection="column">
            <Text>
              <Text weight="bold">{cook.name}</Text> {cook.dish}
            </Text>
            {cook.counts && <Text>  <Text dimColor>counts:</Text> {cook.counts}</Text>}
            {cook.files.length > 0 && <Text dimColor>  may touch {cook.files.join(', ')}</Text>}
          </Box>
        ))}
      </Box>
      {about.length > 0 && (
        <Box flexDirection="column">
          {about.map(([name, words]) => (
            <Text key={name}>
              <Text dimColor>{name}:</Text> {words}
            </Text>
          ))}
        </Box>
      )}
      <Box flexDirection="column">
        <Text>{commandsOf(order).length ? 'These run on this computer, in every copy:' : 'No commands will run besides what the cooks do themselves.'}</Text>
        {commandList(shown, order)}
        {!order.show && <Text color="warning">Without a command that shows the work, the wall has no pictures. Send the ticket back to get one.</Text>}
      </Box>
      {order.isNew && <Text>This folder has no git yet, so this starts with git init. Nothing is committed to a branch of yours.</Text>}
      <Input
        key={fieldKey('cap')}
        label="Heat cap in dollars"
        value={typed.get('cap') ?? String(order.cap)}
        submitLabel="set"
        onInput={words => void typed.set('cap', words)}
        onSubmit={async words => {
          const cap = readCap(words)
          if (cap === undefined) return tell($, 'The heat cap has to be a number of dollars, up to 500.', true)
          done('cap')
          await setCap($, cap)
          leadTo($, 'go')
        }}
      />
      {news}
      <Box columnGap={1} flexWrap="wrap">
        <Button key="go" hotkey="g" label="Let them cook" variant="primary" autoFocus onPress={light} />
        <Button key="tear" label="Tear it up" onPress={() => tearUp($)} />
        <Button key="close" label="Later" role="dismiss" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
      <Input
        {...field($, 'send-back', 'Sending it back', async words => {
          await sendBack($, words, 'Sent the Megacook ticket back')
          await $.ui.close({ id: PANE })
        })}
        label="Or change it"
        placeholder="two takes are enough, and make one of them dark"
        submitLabel="send it back"
      />
    </Box>
  )
}

// -------------------------------------------------------------------- the wall

/** An order that came back with the conversation runs nothing before the person has read its commands again. */
async function needsYes($: Engine, order: Order): Promise<boolean> {
  return commandsOf(order).length > 0 && order.stage === 'cooking' && (await readAgreed($)) !== order.id
}

/** The pictures that fit in one drawing, the newest first. */
async function picturesFor($: Engine, plates: Record<string, Plate>, first?: string): Promise<Map<string, string>> {
  const found = new Map<string, string>()
  let room = MOST_BYTES
  const list = Object.entries(plates).sort(([one, a], [other, b]) => Number(other === first) - Number(one === first) || b.at - a.at)
  for (const [id, plate] of list) {
    if (!plate.picture || plate.picture.bytes > room) continue
    const png = await pictureOf($, plate)
    if (!png) continue
    room -= plate.picture.bytes
    found.set(id, png)
  }
  return found
}

const clockOf = (cook: Cook, at: number): string => (cook.startedAt === undefined ? '' : duration((cook.endedAt ?? Math.max(at, cook.startedAt)) - cook.startedAt))

/** Why the picture on a plate may not be what would land now. */
function stampOf(order: Order, cook: Cook, plate: Plate | undefined): string | undefined {
  if (plate && cook.work && plate.tree !== cook.work.tree) return 'OLD PICTURE'
  return isOld(order, cook) ? 'OLD BUILD' : undefined
}

function heat({ ui }: Shown, order: Order) {
  const { Progress } = ui
  const usd = spent(order)
  return (
    <Progress
      label="Heat"
      value={usd}
      max={order.cap}
      valueText={`${money(usd)} of ${money(order.cap)}`}
      color={isHeatOff(order) ? 'error' : usd / order.cap >= LAST_CALL ? 'warning' : 'claude'}
    />
  )
}

async function wallPage($: Engine, shown: Shown, order: Order) {
  const { ui, columns, news } = shown
  const { Box, Button, Text } = ui
  const at = await readNow($)
  const plates = await readPlates($)
  const pictures = await picturesFor($, plates)
  const out = order.cooks.filter(cook => isOut(cook) || cook.status === 'waiting')
  const kept = order.cooks.filter(isIn)
  const isAsking = await needsYes($, order)
  const isClosed = order.stage === 'done'
  const across = columns >= 60 && order.cooks.length > 1 ? 2 : 1
  const width = Math.floor((columns - (across - 1) * 2) / across)
  const isShort = isHeatOff(order) || order.cooks.some(cook => cook.status === 'cold' || (cook.status === 'waiting' && cook.note !== undefined))
  const ready = order.cooks.find(cook => cook.status === 'plated')
  const canHeat = !isClosed && nextCap(order) > order.cap && spent(order) / order.cap >= 0.6
  const buttons: Press[] = those<Press>([
    canHeat && { key: 'heat', hotkey: 'h', label: `Turn the heat up to ${money(nextCap(order))}`, variant: isShort ? 'primary' : 'secondary', onPress: () => start($, 'Turning the heat up', () => turnUp($)) },
    out.length > 0 && { key: 'stop', hotkey: 'x', label: 'Stop everyone', onPress: () => start($, 'Stopping everyone', () => stopAll($)) },
    !isClosed && { key: 'shut', label: 'Close the kitchen', onPress: () => start($, 'Closing the kitchen', () => closeOrder($)) },
    isClosed && { key: 'clean', label: 'Clean up', variant: 'primary', onPress: () => openClean($) },
    isClosed && { key: 'reopen', label: 'Open it again', onPress: () => reopen($) },
    { key: 'close', label: 'Hide', role: 'dismiss', onPress: () => $.ui.close({ id: PANE }) },
  ])
  aim($, {
    page: `wall ${order.id}`,
    keys: [...(isAsking ? ['carry-on'] : []), ...order.cooks.map(({ id }) => `open-${id}`), ...buttons.map(({ key }) => key)],
    first: isClosed ? 'clean' : isAsking ? 'carry-on' : canHeat && isShort ? 'heat' : ready ? `open-${ready.id}` : 'close',
    after: { shut: 'clean' },
    safe: 'close',
  })
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Text weight="bold" size="heading">{order.title}</Text>
          <Text dimColor>{isClosed ? 'closed' : headline(order)}</Text>
        </Box>
        {heat(shown, order)}
      </Box>
      {isAsking && (
        <Box flexDirection="column">
          <Text color="warning">This order came back with the conversation. Its commands run again once you have read them:</Text>
          {commandList(shown, order)}
          <Box>
            <Button key="carry-on" label="Carry on" variant="primary" onPress={() => start($, 'Opening the kitchen', () => letThemCook($))} />
          </Box>
        </Box>
      )}
      <Box flexWrap="wrap" columnGap={2} rowGap={1}>
        {order.cooks.map(cook => tile($, shown, order, cook, { width, at, plate: plates[cook.id], png: pictures.get(cook.id) }))}
      </Box>
      {isClosed && <Text>The kitchen is closed. {kept.length ? `You kept ${names(kept)}.` : 'You kept nothing.'} The copies stay until you clean up.</Text>}
      {news}
      {buttonRow(ui, buttons)}
      {isClosed && orderField($, ui)}
    </Box>
  )
}

const names = (cooks: Cook[]): string => cooks.map(({ name }) => name).join(', ').replace(/, ([^,]+)$/, ' and $1')

/** How the order stands, in a few words: `2 cooking, 1 plated`. */
function headline(order: Order): string {
  const all: CookStatus[] = ['prepping', 'cooking', 'waiting', 'plated', 'cold', 'failed', 'stopped', 'kept', 'fired']
  return all
    .map(status => [status, order.cooks.filter(cook => cook.status === status).length] as const)
    .filter(([, many]) => many > 0)
    .map(([status, many]) => `${many} ${STANDING[status]}`)
    .join(', ')
}

type Tile = { width: number; at: number; plate: Plate | undefined; png: string | undefined }

/** One cook on the wall. The whole of it opens the cook's own page. */
function tile($: Engine, { ui, hasCards }: Shown, order: Order, cook: Cook, { width, at, plate, png }: Tile) {
  const { Box, Button, Image, Text } = ui
  const color = COLOR[cook.status]
  const stamp = stampOf(order, cook, plate)
  const figures = [clockOf(cook, at), money(spentBy(cook)), cook.changed.length ? count(cook.changed.length, 'file') : ''].filter(Boolean).join(' · ')
  const label = `${cook.name}, ${STANDING[cook.status]}: ${cook.dish}. ${figures}${stamp ? `. ${stamp}` : ''}`
  const size = plate?.picture && fit(plate.picture, { columns: width - 2, rows: 12 })
  const picture = png !== undefined && size && <Image key={`plate-${cook.id}`} source={{ png }} {...size} alt={`${cook.name}'s plate. This place shows no pictures.`} />
  const words = !picture && (plate?.text ? clip(plate.text.split('\n').slice(plate.isBad ? -3 : 0).slice(0, 3).join('\n'), 240) : isOut(cook) ? !cook.doing && 'Nothing on the plate yet' : 'Nothing on the plate')
  const open = () => go($, { at: 'cook', id: cook.id })
  const rest = [
    isOut(cook) && cook.doing && <Text dimColor wrap="truncate-end">{cook.doing}</Text>,
    picture,
    cook.asks !== undefined && <Text color="warning">Waits for your yes: {clip(cook.asks, 80)}</Text>,
    words && <Text dimColor={!plate?.isBad} color={plate?.isBad ? 'error' : undefined}>{words}</Text>,
    stamp && <Text color="warning" weight="bold">{stamp}</Text>,
    cook.note && <Text color={cook.status === 'failed' ? 'error' : 'warning'}>{clip(cook.note, 160)}</Text>,
  ]
  if (!hasCards) {
    return (
      <Box key={cook.id} width={width} flexDirection="column">
        <Button key={`open-${cook.id}`} label={label} onPress={open} />
        {rest}
      </Box>
    )
  }
  return (
    <Box key={cook.id} width={width} flexDirection="column">
      <Button key={`open-${cook.id}`} plain label={label} onPress={open}>
        <Box flexDirection="column">
          <Box gap={1}>
            <Text color={color}>{isOut(cook) ? '●' : '○'}</Text>
            <Text weight="bold">{cook.name}</Text>
            <Text color={color}>{STANDING[cook.status]}</Text>
            <Text dimColor tabular>{figures}</Text>
          </Box>
          <Text wrap="truncate-end">{cook.dish}</Text>
          {rest}
        </Box>
      </Button>
    </Box>
  )
}

// -------------------------------------------------------------------- one cook

async function cookPage($: Engine, shown: Shown, order: Order, cook: Cook) {
  const { ui, columns, rows, opensFiles, news } = shown
  const { Box, Image, Input, Link, Text } = ui
  const at = { orderId: order.id, id: cook.id }
  const clock = await readNow($)
  const plates = await readPlates($)
  const plate = plates[cook.id]
  const png = plate && (await picturesFor($, { [cook.id]: plate }, cook.id)).get(cook.id)
  const size = plate?.picture && fit(plate.picture, { columns: Math.min(columns, 90), rows: Math.max(8, Math.round(rows * 0.4)) })
  const stamp = stampOf(order, cook, plate)
  const isAsking = await needsYes($, order)
  const other = rivalOf(order, cook)
  const isIdle = !isOut(cook) && cook.status !== 'waiting'
  const isClosed = order.stage === 'done'
  const canLand = isIdle && cook.path !== undefined && cook.status !== 'kept' && cook.status !== 'fired'
  const canHear = !isClosed && cook.status !== 'fired'
  const hasFailed = cook.tasted !== undefined && cook.tasted.tree === cook.work?.tree
  const act = (label: string, job: () => Promise<unknown>) => () => start($, label, job)
  const buttons: Press[] = those<Press>([
    canLand && !other && { key: 'keep', hotkey: 'k', label: 'It cooked, keep it', variant: 'primary', onPress: act('Trying it, then putting it in your project', () => keepIt($, at)) },
    canLand && !other && hasFailed && { key: 'force', label: 'Keep it anyway', onPress: act('Putting it in your project', () => keepIt($, at, { isForced: true })) },
    canLand && other && { key: 'swap', label: `Take ${other.name}'s back`, variant: 'primary', onPress: act('Taking it out of your project', () => takeBack($, { orderId: order.id, id: other.id }, { isAll: true })) },
    isIn(cook) && cook.status !== 'prepping' && { key: 'undo', hotkey: 'u', label: 'Take it back', onPress: act('Taking it out of your project', () => takeBack($, at)) },
    cook.path !== undefined && cook.status !== 'prepping' && !isAsking && { key: 'look', hotkey: 'l', label: 'Look again', onPress: act(`Looking at what ${cook.name} has`, () => takePlate($, at)) },
    canHear && isIdle && cook.path !== undefined && { key: 'overcooked', hotkey: 'o', label: 'Overcooked, simplify it', onPress: act(`Sending ${cook.name} back`, () => backToWork($, at, OVERCOOKED)) },
    (isOut(cook) || cook.status === 'waiting') && { key: 'stop', hotkey: 'x', label: 'Stop', onPress: act(`Stopping ${cook.name}`, () => stopCook($, at, 'stopped')) },
    cook.status !== 'fired' && !isIn(cook) && { key: 'fire', label: "You're fired", onPress: act(`Letting ${cook.name} go`, () => stopCook($, at, 'fired')) },
    cook.status === 'fired' && !isClosed && { key: 'rehire', label: "No, you're rehired", variant: 'primary', onPress: act(`Getting ${cook.name} back`, () => backToWork($, at, REHIRED)) },
    { key: 'back', hotkey: 'b', label: 'Back to the wall', onPress: () => go($, { at: 'wall' }) },
  ])
  aim($, {
    page: `cook ${order.id} ${cook.id}`,
    keys: [...(plate?.picture ? ['picture'] : []), ...buttons.map(({ key }) => key), ...(canHear ? [fieldKey(`work-${cook.id}`)] : [])],
    first: canLand ? (other ? 'swap' : 'keep') : 'back',
    after: { swap: 'keep' },
    safe: 'back',
  })
  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Text weight="bold" size="heading">{cook.name}</Text>
          <Text color={COLOR[cook.status]}>
            {isOut(cook) ? '●' : '○'} {STANDING[cook.status]}
          </Text>
        </Box>
        <Text>{cook.dish}</Text>
        <Text dimColor tabular>
          {[clockOf(cook, clock), money(spentBy(cook)), cook.files.length ? `may touch ${cook.files.join(', ')}` : ''].filter(Boolean).join(' · ')}
        </Text>
        {cook.status === 'cooking' && cook.doing && <Text dimColor wrap="truncate-end">{cook.doing}</Text>}
        {cook.asks !== undefined && <Text color="warning">Waits for your yes: {cook.asks}</Text>}
        {cook.note && <Text color={cook.status === 'failed' ? 'error' : 'warning'}>{cook.note}</Text>}
        {cook.toSay && cook.status === 'waiting' && <Text dimColor>In line to hear: {clip(cook.toSay, 200)}</Text>}
      </Box>

      {stamp && (
        <Text color="warning">
          <Text weight="bold" color="warning">{stamp}</Text>{' '}
          {stamp === 'OLD PICTURE' ? 'The files have changed since this was taken. Look again.' : 'The project has changed since this copy was made. Keeping it, or sending it back to work, brings it up to date first.'}
        </Text>
      )}
      {png !== undefined && size && <Image key={`plate-${cook.id}`} source={{ png }} {...size} alt={`${cook.name}'s plate. This place shows no pictures, but the file is named below.`} />}
      {plate?.picture && (opensFiles ? <Link href={`file://${encodeURI(plate.picture.file)}`} label={plate.picture.file} /> : <Text dimColor wrap="truncate-middle">{plate.picture.file}</Text>)}
      {plate && plate.text && (!plate.picture || plate.isBad) && <Text mono color={plate.isBad ? 'error' : undefined}>{plate.text}</Text>}
      {!plate && <Text dimColor>Nothing on the plate yet.</Text>}

      {cook.said && (
        <Box flexDirection="column">
          <Text dimColor>{cook.name} says, in its own words:</Text>
          <Text>{cook.said}</Text>
        </Box>
      )}

      {cook.changed.length > 0 && (
        <Box flexDirection="column">
          <Text dimColor>{cook.status === 'kept' ? 'In your project now:' : `Would land in your project (${count(cook.changed.length, 'file')}):`}</Text>
          {cook.changed.slice(0, 12).map(({ path, added, removed, isBinary }) => (
            <Text key={path} wrap="truncate-middle">
              {'  '}{plain(path)} {isBinary ? <Text dimColor>binary</Text> : <Text dimColor tabular>+{added} -{removed}</Text>}
            </Text>
          ))}
          {cook.changed.length > 12 && <Text dimColor>  and {cook.changed.length - 12} more</Text>}
          {cook.strays.length > 0 && <Text color="warning">Outside its station: {clip(cook.strays.map(plain).join(', '), 300)}</Text>}
          {cook.mustFix.length > 0 && <Text color="warning">Still in conflict with your project: {clip(cook.mustFix.map(plain).join(', '), 300)}</Text>}
          {Boolean(cook.left) && <Text dimColor>{count(cook.left!, 'file')} the commands left behind will not land.</Text>}
        </Box>
      )}

      {hasFailed && (
        <Box flexDirection="column">
          <Text color="error">The taste test failed on this ({order.taste}):</Text>
          <Text mono>{cook.tasted!.text || 'It printed nothing.'}</Text>
        </Box>
      )}
      {isAsking && <Text color="warning">The commands of this order do not run yet. Read them on the wall and carry on there first.</Text>}
      {canLand && other && <Text>{other.name}'s version is in your project now.</Text>}
      {news}

      {buttonRow(ui, buttons)}
      {canHear && (
        <Input
          {...field($, `work-${cook.id}`, 'Passing it on', words => backToWork($, at, words))}
          label={isIdle ? 'Back to work' : `Tell ${cook.name}`}
          placeholder="the car should drift more, and lose the lens flare"
          submitLabel="send"
        />
      )}
    </Box>
  )
}

// ---------------------------------------------------------------- cleaning up

async function cleanPage($: Engine, { ui, news }: Shown, order: Order | null) {
  const { Box, Button, Text } = ui
  const left = await readLeftovers($)
  const loose = order ? order.cooks.filter(cook => cook.path !== undefined && cook.changed.length > 0 && cook.status !== 'kept') : []
  aim($, { page: 'clean', keys: [...left.map(({ orderId }) => orderId), 'back'], first: 'back', safe: 'back' })
  return (
    <Box flexDirection="column" gap={1}>
      <Text weight="bold" size="heading">Clean up</Text>
      <Text>Every order leaves its cooks' copies in .claude/worktrees and its save points in git. Deleting them is for good. What you kept stays in your project.</Text>
      {left.length === 0 && <Text dimColor>There is nothing to clean here.</Text>}
      {left.map(({ orderId, copies, isThis }) => (
        <Box key={orderId} flexDirection="column">
          <Text weight="bold">
            {isThis ? (order?.title ?? 'This order') : `Another order (${orderId})`}, {count(copies.length, 'copy', 'copies')}
          </Text>
          {isThis && loose.length > 0 && <Text color="warning">Not kept, and gone with it: the work of {names(loose)}.</Text>}
          {!isThis && <Text color="warning">Another session may still be cooking this one.</Text>}
          <Box>
            <Button key={`sweep-${orderId}`} label={isThis ? (order?.stage === 'done' ? 'Delete the copies' : 'Stop everyone and delete the copies') : 'Delete it anyway'} onPress={() => start($, 'Cleaning up', () => cleanUp($, orderId))} />
          </Box>
        </Box>
      ))}
      {news}
      <Box>
        <Button key="back" hotkey="b" label="Back" variant="primary" onPress={() => go($, { at: 'wall' })} />
      </Box>
    </Box>
  )
}

// -------------------------------------------------------------------- the band

/** One line above the prompt while an order is open and the panel is not. */
export async function band($: Engine, e: RenderInput<'AbovePrompt'>) {
  const order = await readOrder($)
  if (!order || order.stage === 'done' || (await readIsOpen($))) return undefined
  const { Box, Button, Text } = $.ui.resolve(e)
  const isTicket = order.stage === 'ticket'
  const isOver = !isTicket && !order.cooks.some(cook => isOut(cook) || (cook.status === 'waiting' && !cook.note))
  return (
    <Box columnGap={1} flexWrap="wrap">
      <Text color={isTicket ? 'warning' : isOver ? 'success' : 'claude'}>
        {isOver ? '○' : '●'} {isTicket ? `A ticket is up: ${order.title}` : `${order.title}: ${headline(order)} · ${money(spent(order))} of ${money(order.cap)}`}
      </Text>
      <Button key="band-wall" label={isTicket ? 'Read it' : 'Open the wall'} variant="primary" onPress={() => show($)} />
      {!isTicket && !isOver && <Button key="band-stop" label="Stop everyone" onPress={() => stopAll($)} />}
    </Box>
  )
}
