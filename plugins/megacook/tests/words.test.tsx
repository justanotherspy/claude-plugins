/** What the person types and reads: the panel's manners, and the words that are nearly a command. */

import { describe, expect, test } from 'claude-code/testing'

import { begin, cook, cooking, hang, kitchen, parts, PLATE, requests, say, shown, STATIONS, step, TAKES, type } from './steps.ts'
import { PANE, PNG, ROOT, world } from './world.ts'

const COMMANDS = { show: 'shoot', taste: 'check' }

describe('the panel', () => {
  test('leaves the keyboard where it is when a ticket comes up, and takes it when asked', async ($, on) => {
    const it = world(on)
    await begin($)
    await hang($)
    expect(it.opened.map(({ focus }) => Boolean(focus))).toEqual([false])
    await say($, it)
    expect(it.opened.map(({ focus }) => Boolean(focus))).toEqual([false, true])
  })

  test('goes to its main button again when it is opened again', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    await ui.press({ key: 'close' })
    it.focused = []
    await say($, it)
    await shown(ui)
    await it.pass(1)
    expect(it.focused.at(-1)).toBe('open-basil')
  })

  test('a ticket the person could not see yet is shown first, and go counts the next time', async ($, on) => {
    const it = world(on)
    it.isPlaced = false
    await begin($)
    expect(await hang($)).toContain('the person does not see it yet')
    it.isPlaced = true
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await say($, it, 'go')
    expect(it.spawned).toEqual([])
    expect(await shown(ui)).toContain('Nothing has started. Read this first, and then press the button or type /megacook go again.')
    await say($, it, 'go')
    expect(it.spawned.length).toBe(3)
  })

  test('a picture that is too big for the wall is on its own page', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const big = PNG.replace('=', 'A') + 'A'.repeat(1_200_000)
    it.commands.shoot = ({ env }) => void it.files.set(env.PLATE!, big)
    const ui = await cooking($, it)
    for (const name of ['Basil', 'Miso', 'Pepper']) await cook($, it, name, { 'index.html': `${name}\n` })
    const pictures = (await ui.findAll({ type: 'Image' })).length
    const words = (await shown(ui)).split('Its picture is on its own page: open it.').length - 1
    expect(pictures).toBeGreaterThan(0)
    expect(pictures + words).toBe(3)
    for (const name of ['basil', 'miso', 'pepper']) {
      await ui.press({ key: `open-${name}` })
      expect((await ui.findAll({ type: 'Image' })).length).toBe(1)
      await ui.press({ key: 'back' })
    }
  })

  test('says when a picture is older than the files', async ($, on) => {
    const it = world(on)
    kitchen(it)
    const ui = await cooking($, it)
    await cook($, it, 'Basil', { 'index.html': 'calm\n' })
    expect(await shown(ui)).not.toContain('OLD')
    // The person changes the copy by hand, and the taste test keeps it out.
    it.files.set(`${it.copy('Basil')}/index.html`, 'calmer\n')
    it.commands.check = () => ({ exitCode: 1, stdout: 'too calm\n' })
    await say($, it, 'keep basil')
    expect(await shown(ui)).toContain('OLD PICTURE')
    await ui.press({ key: 'open-basil' })
    expect(await shown(ui)).toContain('The files have changed since this was taken. Look again.')
    await ui.press({ key: 'look' })
    await it.pass(3)
    expect(await shown(ui)).not.toContain('OLD PICTURE')
  })

  test('counts every file and names the first few', async ($, on) => {
    const it = world(on)
    const ui = await cooking($, it, parts(1))
    await cook($, it, 'Basil', Object.fromEntries(Array.from({ length: 230 }, (_, index) => [`src/0/${String(index).padStart(3, '0')}.js`, `${index}\n`])))
    await ui.press({ key: 'open-basil' })
    const page = await shown(ui)
    expect(page).toContain('Would land in your project (230 files)')
    expect(page).toContain('and 218 more: git diff --stat')
    await say($, it, 'keep basil')
    expect(await shown(ui)).toContain("It cooked. 230 files of Basil's are in your project")
    expect(it.look(ROOT)['src/0/229.js']).toBe('229\n')
  })
})

describe('typed words', () => {
  test('that are nearly a command are not taken for one, nor for an order', async ($, on) => {
    const it = world(on)
    await cooking($, it, STATIONS)
    for (const [words, answer] of [
      ['keep bazil', 'No cook is called bazil. The cooks are Basil and Miso.'],
      ['keep basil and then miso', 'Say it as /megacook keep basil.'],
      ['keep', 'Say it as /megacook keep <cook>. The cooks are Basil and Miso.'],
      ['tell basil', 'Say what: /megacook tell basil <what to change>'],
      ['cap lots', 'Say it as /megacook cap 5. It takes up to 500 dollars.'],
      ['cap 900', 'up to 500'],
      ['cap 5 dollars', '$5.00'],
      ['go', 'This order is open already. /megacook status says how it goes.'],
      ['reopen', 'There is no closed order to open again.'],
      ['a new menu page', 'An order is still open. Close it first (/megacook close)'],
      ['stop everyone', 'Every cook is stopped. Their copies are as they left them.'],
      ['stop everyone', 'Nothing is cooking.'],
    ] as const) expect(await say($, it, words)).toContain(answer)
    expect(it.prompts).toEqual([])
  })

  test('that only begin like a command are an order when nobody is at work', async ($, on) => {
    const it = world(on)
    await begin($)
    for (const words of ['keep score in the game', 'stop motion studio, three takes', 'cap table page for investors', 'clean website for the bakery', 'clean website']) {
      await say($, it, words)
      expect(it.prompts.at(-1)?.text).toContain(`Cook this with Megacook: ${words}`)
    }
    expect(await say($, it, 'clean m4xq2k')).toBe('No order called m4xq2k has left anything here.')
    expect(it.prompts.length).toBe(5)
  })

  test('stop with a ticket up says how to get rid of it', async ($, on) => {
    const it = world(on)
    await begin($)
    await hang($)
    expect(await say($, it, 'stop')).toBe('Nothing is cooking. /megacook close tears up the ticket.')
    expect(await say($, it, 'close')).toBe('The ticket is torn up. Nothing had started.')
  })

  test('open a closed order again, and nobody starts by it', async ($, on) => {
    const it = world(on)
    const ui = await cooking($, it, STATIONS)
    await say($, it, 'close')
    await say($, it, 'tell basil go on')
    expect(it.sent).toEqual([])
    await ui.press({ key: 'reopen' })
    await say($, it, 'close')
    expect(await say($, it, 'reopen')).toContain('The order is open again, and nobody has started.')
    expect(it.sent).toEqual([])
    await say($, it, 'tell basil go on')
    expect(it.sent.map(({ text }) => text).join()).toContain('go on')
  })
})

describe('without a panel', () => {
  test('an order is read, started, tasted, overruled and cleaned up by typing', async ($, on) => {
    const it = world(on)
    kitchen(it)
    it.commands.check = () => ({ exitCode: 1, stdout: '1 test failed: the road is missing\n' })
    it.isPlaced = false
    await begin($)
    await hang($, { ...STATIONS, ...COMMANDS })
    const first = await say($, it, 'go')
    expect(first).toContain('```sh\nshoot\n```')
    expect(first).toContain('Nothing has started. Read this first, and type /megacook go again.')
    expect(await say($, it, 'go')).toContain('The cooks are starting.')
    await cook($, it, 'Basil', { 'src/car.js': 'fast()\n' })
    await cook($, it, 'Miso', { 'src/road/a.js': 'road\n' })
    await say($, it, 'keep basil')
    const status = await say($, it, 'status')
    expect(status).toContain('The taste test failed on it, and printed:\n  | 1 test failed: the road is missing')
    expect(status).toContain('/megacook keep basil anyway overrules it')
    expect(it.files.get(`${ROOT}/src/car.js`)).toBe('drive()\n')
    await say($, it, 'keep basil anyway')
    expect(it.files.get(`${ROOT}/src/car.js`)).toBe('fast()\n')
    const list = await say($, it, 'clean')
    expect(list).toContain('Not kept, and gone with it: the work of Miso.')
    const [, id] = /- (\w+): A racing game/.exec(list)!
    expect(await say($, it, `clean ${id}`)).toContain(`The copies and save points of ${id} are gone.`)
    expect(await say($, it, 'clean')).toBe('No order has left anything here.')
    expect(it.git.refs.size).toBe(0)
  })
})

test('an order that came back carries on by typing, once its commands were read', async ($, on) => {
  const it = world(on)
  kitchen(it)
  await cooking($, it, { ...STATIONS, ...COMMANDS })
  await cook($, it, 'Basil', { 'src/car.js': 'fast()\n' })
  it.isPlaced = false
  it.isOpen = false
  await $.session.end({ sessionId: 's', reason: 'resume' } as never)
  await it.pass(3)
  await say($, it, 'keep basil')
  expect(it.files.get(`${ROOT}/src/car.js`)).toBe('drive()\n')
  expect(await say($, it, 'status')).toContain('It runs these commands on this computer again')
  expect(await say($, it, 'go')).toContain('The commands of this order may run again.')
  await say($, it, 'keep basil')
  expect(it.files.get(`${ROOT}/src/car.js`)).toBe('fast()\n')
})

describe('what it says of the money', () => {
  test('a cook over the cap says so, also where nobody has a panel', async ($, on) => {
    const it = world(on)
    requests(on)
    await cooking($, it, parts(1))
    Object.assign(it.agents[0]!, { cost: { usd: 11 } })
    await step($, it.agents[0]!.id)
    it.isPlaced = false
    const { text } = (await type($, 'status')) as { text?: string }
    expect(text).toContain('$11.00 of $10.00, an estimate at API prices.')
    expect(text).toContain('The order reached its cap of $10.00.')
  })
})

test('the plate of an order that is gone says so to its cook', async ($, on) => {
  const it = world(on)
  kitchen(it)
  await cooking($, it, TAKES)
  const agentId = it.agents[0]!.id
  await say($, it, 'close')
  const [, id] = /megacook-(\w+)-basil$/.exec(it.copy('Basil'))!
  await say($, it, `clean ${id}`)
  const { result } = (await $.tool.call({ tool: PLATE, agentId } as never)) as { result?: string }
  expect(result).toContain('This order is closed')
})
