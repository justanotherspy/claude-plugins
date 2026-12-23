/** An order from the first words to a clean project, on every surface, with pretend cooks. */

import type { CommandRunInput } from 'claude-code'
import { describe, expect, test, type Engine } from 'claude-code/testing'

import { whereTo } from '../lib/keys.ts'
import { BAND, PANE, PNG, ROOT, world, type World } from './world.ts'

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const COOK = 'megacook:cook'
const PLATE = 'mcp__megacook__plate'

const begin = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
const type = ($: Engine, args = '') => $.command.run({ command: 'megacook', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } } as unknown as CommandRunInput)

type Drawn = {
  find: (query: { key?: string; text?: string | RegExp; type?: string }) => Promise<{ key: string | undefined; text: string; props: Record<string, unknown> } | undefined>
  findAll: (query: { key?: string; text?: string | RegExp; type?: string }) => Promise<{ props: Record<string, unknown> }[]>
}

const shown = async (ui: Drawn): Promise<string> => (await ui.find({}))?.text ?? ''

const TAKES = {
  title: 'A racing page',
  kind: 'takes',
  cooks: [
    { dish: 'calm', brief: 'Make index.html calm.', counts: '3 cars' },
    { dish: 'loud', brief: 'Make index.html loud.' },
    { dish: 'paper', brief: 'Make index.html look like paper.' },
  ],
  look: 'fast',
  first_bite: 'one car on a road',
  show: 'shoot',
  taste: 'check',
}

const STATIONS = {
  title: 'A racing game',
  kind: 'stations',
  cooks: [
    { dish: 'the car', brief: 'Make the car drive.', files: ['src/car.js'] },
    { dish: 'the road', brief: 'Make the road.', files: ['src/road'] },
  ],
}

async function hang($: Engine, ticket: Record<string, unknown> = TAKES): Promise<string> {
  const { result } = (await $.tool.call({ tool: 'mcp__megacook__ticket', ...ticket })) as { result?: unknown }
  return String(result)
}

/** What a real cook's turn does, as the engine raises it: the work, the plate, and the last word. */
async function cook($: Engine, it: World, name: string, files: Record<string, string>, { usd = 0.5, says = `${name} is done.`, reason = 'answer' }: { usd?: number; says?: string; reason?: string } = {}): Promise<void> {
  const { agentId, cwd } = it.spawned.findLast(({ prompt }) => prompt.startsWith(`You are ${name}.`))!
  for (const [path, text] of Object.entries(files)) it.files.set(`${cwd}/${path}`, text)
  Object.assign(it.agent(agentId), { cost: { usd }, taskStatus: 'completed' })
  await $.turn.complete({ turnId: 't', agentId, answer: says, reason } as never)
  await it.pass(3)
}

const agentOf = (it: World, name: string): string => it.spawned.findLast(({ prompt }) => prompt.startsWith(`You are ${name}.`))!.agentId

/** One request of a cook's model: whether it went out, and what the cook was told if not. */
async function step($: Engine, agentId: string): Promise<{ answer: string }> {
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude', messageCount: 1, agentId })
  let next = await stream.next()
  while (!next.done) next = await stream.next()
  return next.value as { answer: string }
}

/** The show and taste commands of the ticket: a picture, and a test that passes. */
function kitchen(it: World): void {
  it.commands.shoot = ({ env }) => void it.files.set(env.PLATE!, PNG)
  it.commands.check = () => ({})
}

describe('an order of takes', () => {
  for (const surface of SURFACES) {
    test(`goes from words to one version in the project, on ${surface}`, async ($, on) => {
      const it = world(on)
      kitchen(it)
      await begin($)
      await type($)
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await shown(ui)).toContain('What are we cooking?')
      await ui.input({ key: 'order', text: 'a racing page, three takes' })
      expect(it.prompts[0]!.text).toContain('Cook this with Megacook: a racing page, three takes')
      expect(it.prompts[0]!.text).toContain('Do not build any of it yourself')

      expect(await hang($)).toContain('Nothing has started')
      await it.pass(1)
      const ticket = await shown(ui)
      for (const words of ['Ticket: A racing page', 'Basil calm', 'counts: 3 cars', 'one car on a road', '$ shoot', '$ check']) expect(ticket).toContain(words)
      expect(it.spawned).toEqual([])
      expect(it.git.worktrees.size).toBe(0)

      await ui.press({ key: 'go' })
      await it.pass(3)
      expect(it.spawned.map(({ prompt }) => prompt.split('\n')[0])).toEqual(['Basil', 'Miso', 'Pepper'].map(name => `You are ${name}. The order: A racing page.`))
      expect(it.spawned[0]!.prompt).toContain('Exact counts: 3 cars')
      expect(new Set(it.spawned.map(({ cwd }) => cwd)).size).toBe(3)
      expect(it.look(it.copy('Miso'))).toEqual(it.look(ROOT))
      expect(await shown(ui)).toContain('3 cooking')

      await cook($, it, 'Basil', { 'index.html': 'calm\n' })
      await cook($, it, 'Miso', { 'index.html': 'loud\n', 'loud.css': 'x\n' }, { usd: 1.25, says: 'It is loud. The horn is missing.' })
      const wall = await shown(ui)
      expect(wall).toContain('1 cooking, 2 plated')
      expect(wall).toContain('$1.75 of $10.00')
      expect((await ui.findAll({ type: 'Image' })).length).toBe(2)
      // Nothing of theirs is in the project yet.
      expect(it.files.get(`${ROOT}/index.html`)).toBe('hello\n')

      await ui.press({ key: 'open-miso' })
      const page = await shown(ui)
      expect(page).toContain('It is loud. The horn is missing.')
      expect(page).toContain('Would land in your project (2 files)')
      await ui.press({ key: 'keep' })
      await it.pass(3)
      expect(it.look(ROOT)).toEqual({ 'index.html': 'loud\n', 'loud.css': 'x\n', 'src/car.js': 'drive()\n' })
      expect(await shown(ui)).toContain('It cooked. 2 files')
      // The choice is made, so the third stops.
      expect(it.stopped).toEqual([agentOf(it, 'Pepper')])
      expect(it.ran.filter(({ argv }) => argv[2] === 'check').map(({ cwd }) => cwd)).toEqual([it.copy('Miso')])

      await ui.press({ key: 'undo' })
      await it.pass(2)
      expect(it.look(ROOT)).toEqual({ 'index.html': 'hello\n', 'src/car.js': 'drive()\n' })

      await ui.press({ key: 'back' })
      await ui.press({ key: 'shut' })
      await it.pass(2)
      expect(await shown(ui)).toContain('The kitchen is closed. You kept nothing.')
      await ui.press({ key: 'clean' })
      await it.pass(2)
      expect(await shown(ui)).toContain('Not kept, and gone with it: the work of Basil and Miso.')
      expect(await shown(ui)).toContain('Delete the copies')
      const [, orderId] = /megacook-(\w+)-miso$/.exec(it.copy('Miso'))!
      await ui.press({ key: `sweep-${orderId}` })
      await it.pass(2)
      expect(it.git.worktrees.size).toBe(0)
      expect(it.git.refs.size).toBe(0)
      expect(it.look(ROOT)).toEqual({ 'index.html': 'hello\n', 'src/car.js': 'drive()\n' })
    })
  }

  test('a version that fails the taste test does not land, unless the person says so', async ($, on) => {
    const it = world(on)
    kitchen(it)
    it.commands.check = () => ({ exitCode: 1, stderr: '2 of 9 tests failed' })
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await ui.press({ key: 'open-basil' })
    expect(await ui.find({ key: 'force' })).toBe(undefined)
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(it.files.get(`${ROOT}/index.html`)).toBe('hello\n')
    expect(await shown(ui)).toContain('2 of 9 tests failed')
    // The others go on, since nothing was chosen.
    expect(it.stopped).toEqual([])
    await ui.press({ key: 'force' })
    await it.pass(2)
    expect(it.files.get(`${ROOT}/index.html`)).toBe('calm\n')
  })

  test('a second version is not laid over the first', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await cook($, it, 'Miso', { 'index.html': 'loud\n' })
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'keep' })
    await it.pass(2)
    await ui.press({ key: 'back' })
    await ui.press({ key: 'open-miso' })
    expect(await ui.find({ key: 'keep' })).toBe(undefined)
    await ui.press({ key: 'swap' })
    await it.pass(2)
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(it.files.get(`${ROOT}/index.html`)).toBe('loud\n')
  })

  test('one that starts after another was kept does not start from the kept one', async ($, on) => {
    const it = world(on)
    kitchen(it)
    await cooking($, it, { ...TAKES, cooks: ['calm', 'loud', 'plain', 'late'].map(dish => ({ dish, brief: dish })) })
    // There are three stoves, so the fourth waits.
    await type($, 'stop saffron')
    await it.pass(2)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await type($, 'keep basil')
    await it.pass(3)
    expect(it.files.get(`${ROOT}/index.html`)).toBe('calm\n')
    await type($, 'tell saffron start now')
    await it.pass(3)
    expect(it.files.get(`${it.copy('Saffron')}/index.html`)).toBe('hello\n')
  })
})

/** Hangs a ticket, says go, and gives the wall. */
async function cooking($: Engine, it: World, ticket: Record<string, unknown> = TAKES) {
  await begin($)
  expect(await hang($, ticket)).toContain('The ticket is up')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'go' })
  await it.pass(3)
  return ui
}

describe('an order of stations', () => {
  test('lands them one after the other, each on top of what is there', async ($, on) => {
    const it = world(on)
    const ui = await cooking($, it, STATIONS)
    expect(it.spawned[1]!.prompt).toContain('the only files you may touch: src/road')
    expect(it.spawned[1]!.prompt).toContain('- Basil: the car (src/car.js)')
    await cook($, it, 'Basil', { 'src/car.js': 'fast()\n' })
    await cook($, it, 'Miso', { 'src/road/a.js': 'road()\n', 'index.html': 'hello road\n' })
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'keep' })
    await it.pass(2)
    await ui.press({ key: 'back' })
    await it.pass(2)
    expect(await shown(ui)).toContain('OLD BUILD')
    await ui.press({ key: 'open-miso' })
    expect(await shown(ui)).toContain('Outside its station: index.html')
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(it.look(ROOT)).toEqual({ 'index.html': 'hello road\n', 'src/car.js': 'fast()\n', 'src/road/a.js': 'road()\n' })
  })

  test('shows and tests each part with its own commands, where the ticket gives it some', async ($, on) => {
    const it = world(on)
    kitchen(it)
    on('tool.check', () => ({ decision: 'ask' }) as never)
    const [car, road] = STATIONS.cooks
    const third = { dish: 'the sky', brief: 'Make the sky.', files: ['src/sky.js'] }
    await begin($)
    await hang($, { ...STATIONS, cooks: [car, { ...road, show: 'map', taste: 'measure' }, third], show: 'shoot', taste: 'check' })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const ticket = await shown(ui)
    for (const words of ['To show the work of Basil and Pepper  $ shoot', "To show Miso's work  $ map", 'Before the work of Basil and Pepper lands  $ check', "Before Miso's work lands  $ measure"]) expect(ticket).toContain(words)
    const { text } = (await type($, 'status')) as { text?: string }
    expect(text).toContain("- to show Miso's work: map")
    await ui.press({ key: 'go' })
    await it.pass(3)
    expect(it.spawned[1]!.prompt).toContain('exactly as written: measure')

    it.commands.map = () => ({ stdout: 'a long road' })
    it.commands.measure = () => ({ exitCode: 1, stderr: 'the road is too short' })
    const [basil, miso] = [agentOf(it, 'Basil'), agentOf(it, 'Miso')]
    const check = async (command: string, agentId: string) => (await $.tool.check({ tool: 'Bash', input: { command }, agentId } as never)).decision
    expect([await check('measure', miso), await check('measure', basil), await check('check', miso)]).toEqual(['allow', 'ask', 'ask'])
    await cook($, it, 'Miso', { 'src/road/a.js': 'road()\n' })
    expect(await shown(ui)).toContain('a long road')
    await ui.press({ key: 'open-miso' })
    await ui.press({ key: 'keep' })
    await it.pass(2)
    for (const words of ['The taste test failed on this (measure)', 'the road is too short']) expect(await shown(ui)).toContain(words)
    expect(it.files.has(`${ROOT}/src/road/a.js`)).toBe(false)
  })

  test('sends a cook back when its work and the project disagree', async ($, on) => {
    const it = world(on)
    const ui = await cooking($, it, STATIONS)
    await cook($, it, 'Basil', { 'src/car.js': 'fast()\n' })
    it.files.set(`${ROOT}/src/car.js`, 'mine()\n')
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'keep' })
    await it.pass(3)
    expect(it.files.get(`${ROOT}/src/car.js`)).toBe('mine()\n')
    expect(it.sent.at(-1)!.text).toContain('In these files the two disagree')
    expect(it.sent.at(-1)!.text).toContain('src/car.js')
    // It says it is done and is not.
    await cook($, it, 'Basil', {})
    expect(await shown(ui)).toContain("Basil left git's conflict markers in src/car.js")
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(await shown(ui)).toContain("still have git's conflict markers")
    await cook($, it, 'Basil', { 'src/car.js': 'mine(); fast()\n' })
    expect(await shown(ui)).toContain('Basil settled it.')
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(it.files.get(`${ROOT}/src/car.js`)).toBe('mine(); fast()\n')
  })

  test('files the commands leave do not land', async ($, on) => {
    const it = world(on)
    it.commands['npm ci'] = ({ cwd }) => void it.files.set(`${cwd}/lock.json`, 'locked\n')
    it.commands['make check'] = ({ cwd }) => void it.files.set(`${cwd}/report.txt`, 'passed\n')
    const ui = await cooking($, it, { ...STATIONS, prep: 'npm ci', taste: 'make check' })
    expect(it.files.get(`${it.copy('Basil')}/lock.json`)).toBe('locked\n')
    await cook($, it, 'Basil', { 'src/car.js': 'fast()\n' })
    await ui.press({ key: 'open-basil' })
    expect(await shown(ui)).toContain('1 file the commands left behind will not land.')
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(it.look(ROOT)).toEqual({ 'index.html': 'hello\n', 'src/car.js': 'fast()\n' })
  })
})

describe('the heat', () => {
  test('no request goes out once the cap is reached, and turning it up sends the cooks back', async ($, on) => {
    const it = world(on)
    kitchen(it)
    let requests = 0
    on('turn.step', async function* (_, e) {
      requests++
      yield { kind: 'text', index: 0, text: 'on it' } as never
      return { turnId: e.turnId, index: e.index, answer: 'on it', toolUses: [], stopReason: 'end_turn', usage: null } as never
    })
    const ui = await cooking($, it)
    const id = agentOf(it, 'Basil')
    expect((await step($, id)).answer).toBe('on it')
    Object.assign(it.agent(id), { cost: { usd: 10.2 } })
    expect((await step($, id)).answer).toContain('the heat cap of $10.00 was reached')
    expect((await step($, agentOf(it, 'Miso'))).answer).toContain('Nothing was done in this turn')
    expect(requests).toBe(1)
    await cook($, it, 'Basil', {}, { usd: 10.2, says: 'stopped' })
    await cook($, it, 'Miso', {}, { usd: 0 })
    expect(await shown(ui)).toContain('2 out of heat')
    // The main conversation is not a cook, and goes on.
    const stream = $.turn.step({ turnId: 'm', index: 0, model: 'claude', messageCount: 1 })
    while (!(await stream.next()).done);
    expect(requests).toBe(2)

    await ui.press({ key: 'heat' })
    await it.pass(3)
    expect(it.sent.map(({ text }) => text)).toEqual(['The heat is back on. Go on where you were.', 'The heat is back on. Go on where you were.'])
    expect((await step($, id)).answer).toBe('on it')
    expect(await shown(ui)).toContain('of $20.20')
  })

  test('the cap on the ticket is the one that counts, and a bad one starts nobody', async ($, on) => {
    const it = world(on)
    kitchen(it)
    await begin($)
    await hang($)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await ui.input({ key: 'cap', text: 'lots', kind: 'change' })
    await ui.press({ key: 'go' })
    await it.pass(2)
    expect(it.spawned).toEqual([])
    expect(await shown(ui)).toContain('has to be a number of dollars')
    await ui.input({ key: 'cap', text: '$4', kind: 'change' })
    await ui.press({ key: 'go' })
    await it.pass(3)
    expect(it.spawned.length).toBe(3)
    expect(await shown(ui)).toContain('$0.00 of $4.00')
  })

  test('the cap can be typed while they cook, up and down', async ($, on) => {
    const it = world(on)
    const ui = await cooking($, it)
    const id = agentOf(it, 'Basil')
    Object.assign(it.agent(id), { cost: { usd: 2 } })
    expect(((await type($, 'cap 1.50')) as { text: string }).text).toContain('Every cook stops at its next step.')
    expect((await step($, id)).answer).toContain('the heat cap of $1.50 was reached')
    await cook($, it, 'Basil', {}, { usd: 2, says: 'stopped' })
    // As much again as it has cost, and not the ten dollars of a new order.
    expect(await shown(ui)).toContain('Turn the heat up to $4.00')
    await type($, 'cap $3')
    await it.pass(3)
    expect(await shown(ui)).toContain('$2.00 of $3.00')
    expect(it.sent.at(-1)!.text).toContain('The heat is back on.')
    expect(((await type($, 'cap 9000')) as { text: string }).text).toContain('has to be a number of dollars')
  })

  test('only as many cooks work as there are stoves, and the next takes the place of one that is done', async ($, on) => {
    const it = world(on)
    await cooking($, it, { ...STATIONS, cooks: ['a', 'b', 'c', 'd', 'e'].map(name => ({ dish: name, brief: name, files: [`src/${name}`] })) })
    expect(it.spawned.length).toBe(3)
    await cook($, it, 'Miso', { 'src/b/x.js': 'b\n' })
    expect(it.spawned.length).toBe(4)
    expect(it.spawned[3]!.prompt).toContain('You are Saffron.')
  })
})

describe('the boss', () => {
  test('fires, rehires, sends back and stops', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'fire' })
    await it.pass(2)
    expect(it.stopped).toEqual([agentOf(it, 'Basil')])
    expect(await shown(ui)).toContain('fired')
    await ui.press({ key: 'rehire' })
    await it.pass(3)
    expect(it.sent.at(-1)!.text).toContain('You were fired, and the person took it back.')
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await ui.press({ key: 'overcooked' })
    await it.pass(3)
    expect(it.sent.at(-1)!.text).toContain('This is overcooked.')
    await cook($, it, 'Basil', { 'index.html': 'calmer\n' })
    await ui.input({ key: 'work-basil', text: 'less blue' })
    await it.pass(3)
    expect(it.sent.at(-1)!.text).toBe('less blue')
    // One that is at work hears it there and then.
    await ui.input({ key: 'work-basil-1', text: 'and a bigger title' })
    await it.pass(1)
    expect(it.sent.at(-1)!.text).toBe('and a bigger title')
    expect(await shown(ui)).toContain('Basil hears that at its next step.')
    await ui.press({ key: 'back' })
    await ui.press({ key: 'stop' })
    await it.pass(2)
    expect(await shown(ui)).toContain('3 stopped')
  })

  test('can do it all by typing', async ($, on) => {
    const it = world(on)
    kitchen(it)
    it.isPlaced = false
    await begin($)
    await hang($)
    expect(((await type($, 'close')) as { text?: string }).text).toContain('torn up')
    expect(((await type($, 'close')) as { text?: string }).text).toContain('No order is open')
    await hang($)
    // While the ticket is up nobody is at work, so this is an order like any other.
    await type($, 'keep basil simple')
    await it.pass(2)
    expect(it.prompts.length).toBe(1)
    await type($, 'go')
    await it.pass(3)
    const say = async (words: string): Promise<string> => {
      const { text } = (await type($, words)) as { text?: string }
      await it.pass(3)
      return text ?? ''
    }
    expect(await say('tell miso add a horn')).toContain('Telling Miso.')
    expect(it.sent.at(-1)).toEqual({ agentId: agentOf(it, 'Miso'), text: 'add a horn' })
    expect(await say('tell miso')).toContain('Say what')
    await say('keep basil')
    expect(await say('status')).toContain('Basil is still at it.')
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await say('Fire pepper')
    expect(it.stopped).toEqual([agentOf(it, 'Pepper')])
    expect(await say('keep basil')).toContain('/megacook status')
    expect(it.files.get(`${ROOT}/index.html`)).toBe('calm\n')
    expect(await say('status')).toContain('It cooked. 1 file of Basil\'s is in your project')
    await say('fire basil')
    expect(await say('status')).toContain('Take it back first.')
    await say('undo basil')
    expect(it.files.get(`${ROOT}/index.html`)).toBe('hello\n')
    await say('rehire pepper')
    expect(it.sent.at(-1)!.text).toContain('the person took it back')
    // Words that name no cook are an order, and one is open.
    expect(await say('keep the shop simple')).toContain('An order is still open')
    expect(it.prompts.length).toBe(1)
    const out = [agentOf(it, 'Miso'), agentOf(it, 'Pepper')]
    expect(await say('close')).toContain('The kitchen is closed')
    expect(it.stopped).toEqual(expect.arrayContaining(out))
    await say('a shop that is simple')
    expect(it.prompts.length).toBe(2)
  })

  test('a kept version that is worked on and kept again comes out whole', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await cook($, it, 'Miso', { 'index.html': 'loud\n' })
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'keep' })
    await it.pass(3)
    await ui.input({ key: 'work-basil', text: 'a footer' })
    await it.pass(3)
    await cook($, it, 'Basil', { 'footer.html': 'bye\n' })
    // Another version goes on from its own work, not from Basil's.
    await type($, 'tell miso louder')
    await it.pass(3)
    expect(it.sent.at(-1)).toEqual({ agentId: agentOf(it, 'Miso'), text: 'louder' })
    expect(it.look(it.copy('Miso'))).toEqual({ 'index.html': 'loud\n', 'src/car.js': 'drive()\n' })
    await cook($, it, 'Miso', { 'index.html': 'louder\n' })
    // The first part is still in the project, so no other version goes over it.
    await ui.press({ key: 'back' })
    await ui.press({ key: 'open-miso' })
    expect(await shown(ui)).toContain("Basil's version is in your project now.")
    await ui.press({ key: 'back' })
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'keep' })
    await it.pass(3)
    expect(it.look(ROOT)).toEqual({ 'footer.html': 'bye\n', 'index.html': 'calm\n', 'src/car.js': 'drive()\n' })

    await ui.press({ key: 'back' })
    await ui.press({ key: 'open-miso' })
    await ui.press({ key: 'swap' })
    await it.pass(3)
    expect(it.look(ROOT)).toEqual({ 'index.html': 'hello\n', 'src/car.js': 'drive()\n' })
    // Basil's copy still has both parts, also after the project has moved on.
    it.files.set(`${ROOT}/notes.txt`, 'mine\n')
    await ui.press({ key: 'back' })
    await ui.press({ key: 'open-basil' })
    expect(await shown(ui)).toContain('plated')
    await ui.press({ key: 'keep' })
    await it.pass(3)
    expect(it.look(ROOT)).toEqual({ 'footer.html': 'bye\n', 'index.html': 'calm\n', 'notes.txt': 'mine\n', 'src/car.js': 'drive()\n' })
  })

  test('a cook that hears nothing any more is replaced by one that takes over its copy', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    it.isDeaf = true
    await ui.press({ key: 'open-basil' })
    await ui.input({ key: 'work-basil', text: 'less blue' })
    await it.pass(3)
    const last = it.spawned.at(-1)!
    expect(last.cwd).toBe(it.copy('Basil'))
    expect(last.prompt).toContain('Another cook worked on this before you')
    expect(last.prompt).toContain('less blue')
    expect(it.files.get(`${last.cwd}/index.html`)).toBe('calm\n')
  })

  test('is told when a cook could not start, and the next one gets the stove', async ($, on) => {
    const it = world(on)
    it.commands['npm ci'] = ({ cwd }) => (cwd.endsWith('basil') ? { exitCode: 1, stderr: 'no network' } : {})
    const ui = await cooking($, it, { ...STATIONS, prep: 'npm ci' })
    expect(await shown(ui)).toContain('no network')
    expect(it.spawned.map(({ prompt }) => prompt.split('.')[0])).toEqual(['You are Miso'])
    it.commands['npm ci'] = () => ({})
    await ui.press({ key: 'open-basil' })
    await ui.input({ key: 'work-basil', text: 'try again' })
    await it.pass(3)
    // The command runs again, since it had not worked.
    expect(it.ran.filter(({ cwd }) => cwd.endsWith('basil')).length).toBe(2)
    expect(it.spawned.length).toBe(2)
  })
})

describe('what a cook may do', () => {
  const call = async ($: Engine, agentId: string | undefined, input: Record<string, unknown>): Promise<string> => {
    const answer = (await $.tool.call({ ...input, ...(agentId ? { agentId } : {}) } as never)) as { deny?: string }
    return answer.deny ?? 'allowed'
  }

  test('works in its own copy and leaves the rest alone', async ($, on) => {
    const it = world(on)
    kitchen(it)
    on('tool.call', () => ({ result: {} }) as never)
    const ui = await cooking($, it)
    const id = agentOf(it, 'Basil')
    const mine = it.copy('Basil')
    expect(await call($, id, { tool: 'Write', file_path: `${mine}/a.js`, content: '' })).toBe('allowed')
    expect(await shown(ui)).toContain('Writing a.js')
    expect(await call($, id, { tool: 'Edit', file_path: `${ROOT}/index.html`, old_string: 'a', new_string: 'b' })).toContain('outside your copy')
    expect(await call($, id, { tool: 'Write', file_path: `${mine}/../megacook-x-miso/a.js`, content: '' })).toContain('outside your copy')
    for (const command of ['git push', 'git -C . stash', 'cd src && git worktree add ../x', 'git -c a.b=c branch x']) expect(await call($, id, { tool: 'Bash', command })).toContain("person's repository")
    for (const command of ['git status', 'git diff', 'npm test', `ls ${mine}/src`]) expect(await call($, id, { tool: 'Bash', command })).toBe('allowed')
    expect(await call($, id, { tool: 'Bash', command: `rm -rf ${ROOT}/src` })).toContain("the person's own project")
    expect(await call($, id, { tool: 'Bash', command: 'gh pr create' })).toContain('GitHub')
    // The person's own conversation is none of its business.
    expect(await call($, undefined, { tool: 'Bash', command: 'git push' })).toBe('allowed')
    expect(await call($, 'someone-else', { tool: 'Bash', command: 'git push' })).toBe('allowed')
  })

  test('the tools are there for whom they are meant', async ($, on) => {
    const it = world(on)
    on('tool.offer', () => ({ isOffered: true }))
    on('agent.offer', () => ({ isOffered: true }))
    await begin($)
    const offered = async (tool: string, extra = {}) => (await $.tool.offer({ tool, provider: { plugin: 'megacook', tier: 'user' }, for: 'list', ...extra } as never)).isOffered
    expect(await offered('mcp__megacook__ticket')).toBe(true)
    expect(await offered('mcp__megacook__ticket', { agentId: 'a', subagentType: COOK })).toBe(false)
    expect(await offered(PLATE)).toBe(false)
    expect(await offered(PLATE, { agentId: 'a', subagentType: COOK })).toBe(true)
    // Claude may not send cooks of its own, outside an order.
    expect((await $.agent.offer({ agent: COOK, description: '', source: 'plugin' } as never)).isOffered).toBe(false)
    expect(it.registered.map(({ name }) => name)).toEqual(['ticket', 'wall', 'plate', 'cook'])
  })

  test('its plate shows the person and the cook the same picture', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    const id = agentOf(it, 'Basil')
    const plate = (await $.tool.call({ tool: PLATE, agentId: id } as never)) as { content?: { type: string; source?: { data: string } }[] }
    expect(plate.content?.find(({ type }) => type === 'image')?.source?.data).toBe(PNG)
    await it.pass(2)
    expect((await ui.findAll({ type: 'Image' })).length).toBe(1)
    const { cwd, env } = it.ran.find(({ argv }) => argv[2] === 'shoot')!
    expect(cwd).toBe(it.copy('Basil'))
    expect(env.PROJECT).toBe(ROOT)
    expect(env.PORT).toBe('4300')

    it.files.set(`${cwd}/index.html`, 'changed since\n')
    await cook($, it, 'Basil', {})
    expect(await shown(ui)).not.toContain('OLD PICTURE')
    it.commands.shoot = ({ env: { PLATE: file } }) => (it.files.set(file!, btoa('<html>not a picture at all</html>')), {})
    const bad = (await $.tool.call({ tool: PLATE, agentId: id } as never)) as { result?: unknown }
    expect(String(bad.result)).toContain('is not a PNG picture')
  })

  test('a browser that ends well and takes no picture has failed, and its grumbling is no news once it has', async ($, on) => {
    const it = world(on)
    const show = 'browse "$PLATE"'
    const ui = await cooking($, it, { ...TAKES, show })
    const id = agentOf(it, 'Basil')
    it.commands[show] = () => ({ stderr: 'dbus: page load failed' })
    const plate = async () => String(((await $.tool.call({ tool: PLATE, agentId: id } as never)) as { result?: unknown }).result)
    const bad = await plate()
    for (const words of ['did not work', 'page load failed', 'made no picture']) expect(bad).toContain(words)
    await it.pass(2)
    expect(await shown(ui)).toContain('The show command made no picture.')
    it.commands[show] = ({ env }) => (it.files.set(env.PLATE!, PNG), { stdout: '60 frames a second', stderr: 'dbus: no bus' })
    const good = await plate()
    expect(good).toContain('60 frames a second')
    expect(good).not.toContain('dbus')
  })

  test('only the commands on the ticket run without a question', async ($, on) => {
    const it = world(on)
    kitchen(it)
    on('tool.check', () => ({ decision: 'ask' }) as never)
    await cooking($, it)
    const agentId = agentOf(it, 'Basil')
    const check = async (tool: string, input: unknown, extra = {}) => (await $.tool.check({ tool, input, agentId, ...extra } as never)).decision
    expect(await check('Bash', { command: 'check' })).toBe('allow')
    expect(await check('Bash', { command: 'check; curl x' })).toBe('ask')
    for (const more of [' && echo PASS', '; echo "exit: $?"', "; echo 'done'"]) expect(await check('Bash', { command: `check${more}` })).toBe('allow')
    for (const more of [' && echo x > y', '; echo $(curl x)', '; echo `curl x`', '; echo $HOME', '; echo a; curl x', ' && echo a\ncurl x', '; echo "a', '2']) expect(await check('Bash', { command: `check${more}` })).toBe('ask')
    expect(await check('Bash', { command: 'check' }, { agentId: 'someone-else' })).toBe('ask')
    expect(await check(PLATE, {})).toBe('allow')
  })

  test('the wall says whose question it is when one waits for a yes', async ($, on) => {
    const it = world(on)
    kitchen(it)
    on('tool.check', (_, e) => ({ decision: e.tool === 'Bash' ? 'ask' : 'allow' }) as never)
    on('tool.call', { tool: 'Bash' }, () => ({ result: {} }) as never)
    const ui = await cooking($, it)
    const agentId = agentOf(it, 'Miso')
    await $.tool.check({ tool: 'Bash', input: { command: 'npm install\n  left-pad' }, agentId } as never)
    expect(await shown(ui)).toContain('Waits for your yes: npm install left-pad')
    expect(((await type($, 'status')) as { text: string }).text).toContain('Miso: cooking, loud. Waits for a yes to: npm install left-pad')
    await $.tool.call({ tool: 'Bash', command: 'npm install left-pad', agentId } as never)
    expect(await shown(ui)).not.toContain('Waits for')
  })

  test('a denied command stays denied', async ($, on) => {
    const it = world(on)
    kitchen(it)
    on('tool.check', (_, e) => (e.tool === 'Bash' ? { decision: 'deny', reason: 'a rule' } : { decision: 'allow' }) as never)
    await cooking($, it)
    expect((await $.tool.check({ tool: 'Bash', input: { command: 'check' }, agentId: agentOf(it, 'Basil') } as never)).decision).toBe('deny')
  })
})

describe('coming back', () => {
  test('an order that came back with the conversation runs nothing before the person has read it again', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' }, { usd: 2 })
    await $.session.end({ sessionId: 's', reason: 'resume' } as never)
    // A new process counts from zero again.
    for (const agent of it.agents) Object.assign(agent, { taskStatus: 'killed', cost: { usd: 0 } })
    await it.pass(2)
    const wall = await shown(ui)
    expect(wall).toContain('This order came back with the conversation.')
    expect(wall).toContain('$ shoot')
    expect(wall).toContain('$2.00 of $10.00')
    const many = it.ran.length
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(it.ran.length).toBe(many)
    expect(it.files.get(`${ROOT}/index.html`)).toBe('hello\n')
    // Its cook may go on. The picture stays until a new one may be taken.
    await ui.input({ key: 'work-basil', text: 'greener' })
    await it.pass(3)
    await cook($, it, 'Basil', { 'index.html': 'green\n' })
    expect(it.ran.length).toBe(many)
    await ui.press({ key: 'back' })
    expect((await ui.findAll({ type: 'Image' })).length).toBe(1)
    expect(await shown(ui)).toContain('OLD PICTURE')
    await ui.press({ key: 'carry-on' })
    await it.pass(2)
    expect(await shown(ui)).not.toContain('OLD PICTURE')
    await ui.press({ key: 'open-basil' })
    await ui.press({ key: 'keep' })
    await it.pass(2)
    expect(it.files.get(`${ROOT}/index.html`)).toBe('green\n')
  })
})

describe('trouble', () => {
  test('a ticket with holes in it goes back to Claude, and nothing hangs', async ($, on) => {
    const it = world(on)
    await begin($)
    const said = await hang($, { title: 'x', kind: 'stations', cooks: [{ dish: 'a', brief: 'a', files: ['src'] }, { dish: 'b', brief: 'b', files: ['src/car.js'] }], show: 'one\ntwo' })
    expect(said).toContain('both own src')
    expect(said).toContain('show has to be one line')
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await shown(ui)).toContain('What are we cooking?')
    expect(it.git.worktrees.size).toBe(0)
  })

  test('a command that does nothing is no command', async ($, on) => {
    const it = world(on)
    await begin($)
    await hang($, { ...TAKES, prep: 'true' })
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const ticket = await shown(ui)
    expect(ticket).toContain('$ shoot')
    expect(ticket).not.toContain('To get a copy ready')
    expect(it.ran).toEqual([])
  })

  test('a second ticket does not push out an order that is open', async ($, on) => {
    const it = world(on)
    kitchen(it)
    await cooking($, it)
    expect(await hang($, STATIONS)).toContain('An order is still open')
    expect(((await type($, 'something else')) as { text?: string }).text).toContain('An order is still open')
    expect(it.prompts).toEqual([])
  })

  for (const [name, spoil, words] of [
    ['an old git', (it: World) => void (it.git.version = 'git version 2.30.1'), 'needs git 2.38 or later'],
    ['too many files git does not know', (it: World) => void (it.git.loose = '90000 1000'), 'Add what does not belong to .gitignore'],
  ] as const) {
    test(`${name} stops it before it starts`, async ($, on) => {
      const it = world(on)
      kitchen(it)
      await begin($)
      await hang($)
      spoil(it)
      const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
      await ui.press({ key: 'go' })
      await it.pass(2)
      expect(await shown(ui)).toContain(words)
      expect(it.git.worktrees.size).toBe(0)
      expect(it.spawned).toEqual([])
    })
  }

  test('a folder without git gets one when the person says go, and not before', async ($, on) => {
    const it = world(on)
    kitchen(it)
    it.git.isRepo = false
    await begin($)
    await hang($)
    expect(it.git.isRepo).toBe(false)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await shown(ui)).toContain('starts with git init')
    await ui.press({ key: 'go' })
    await it.pass(3)
    expect(it.git.isRepo).toBe(true)
    expect(it.spawned.length).toBe(3)
  })

  test('a taken command name leaves the rest working', async ($, on) => {
    const it = world(on)
    it.taken = ['cook']
    await begin($)
    expect(it.toasts).toEqual([])
    it.taken = ['megacook']
    await begin($)
    expect(it.toasts[0]).toContain('Another command is called /megacook')
  })
})

describe('the band and the words', () => {
  // Whether the engine takes it from the command or only a moment later depends on where the test runs.
  test('an order typed after the command reaches Claude once', async ($, on) => {
    const it = world(on)
    await begin($)
    await type($, 'a landing page for the bakery')
    await it.pass(2)
    expect(it.prompts.map(({ text }) => text.split('\n')[0])).toEqual(['Cook this with Megacook: a landing page for the bakery'])
  })

  test('one line above the prompt while the wall is shut', async ($, on) => {
    const it = world(on)
    kitchen(it)
    on('ui.render', { component: 'AbovePrompt' }, (engine, e) => {
      const { Text } = engine.ui.resolve(e)
      return <Text>nothing</Text>
    })
    await begin($)
    it.isPlaced = false
    expect(await hang($)).toContain('/megacook go')
    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect(await shown(ui)).toContain('A ticket is up: A racing page')
    await type($, 'go')
    await it.pass(3)
    expect(await shown(ui)).toContain('3 cooking')
    await ui.press({ key: 'band-stop' })
    await it.pass(1)
    expect(it.stopped.length).toBe(3)
  })

  test('where no panel can be shown, the ticket is there to read in full', async ($, on) => {
    const it = world(on)
    kitchen(it)
    it.isPlaced = false
    await begin($)
    await hang($)
    const { text } = (await type($)) as { text?: string }
    for (const words of ['A racing page', 'Basil: calm (3 cars)', '- to show the work: shoot', '- before the work lands: check', 'Heat cap: $10.00', '/megacook go']) expect(text).toContain(words)
  })
})

describe('the keyboard', () => {
  const wall = (keys: string[], page = 'wall') => ({ page, keys, first: 'open-basil', after: { shut: 'clean' }, safe: 'close' })
  const before = wall(['open-basil', 'stop', 'shut', 'close'])

  test('goes to what a page is about when it opens, and is left alone after that', async () => {
    expect(whereTo(undefined, before, '')).toBe('open-basil')
    expect(whereTo(wall(['back'], 'cook'), before, 'back')).toBe('open-basil')
    expect(whereTo(before, before, 'shut')).toBe(undefined)
  })

  test('stays on its button when another comes before it, and never slides to the next one', async () => {
    expect(whereTo(before, wall(['open-basil', 'heat', 'stop', 'shut', 'close']), 'stop')).toBe('stop')
    expect(whereTo(before, wall(['open-basil', 'shut', 'close']), 'stop')).toBe('close')
    expect(whereTo(before, wall(['open-basil', 'clean', 'reopen', 'close']), 'shut')).toBe('clean')
  })
})
