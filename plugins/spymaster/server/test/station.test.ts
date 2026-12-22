/** The built server, driven over stdio by a real MCP client, against the pretend cloud on a real port. */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, test } from 'node:test'

import { Client, type CallToolResult, type ClientCapabilities } from '@modelcontextprotocol/client'
import { EventsClientExtension } from '@modelcontextprotocol/client/ext/events'
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { TasksClientExtension, type InputRequests, type InputResponses } from '@modelcontextprotocol/client/ext/tasks'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'

import type { TrainingOptions } from '../../lib/training.ts'
import { startFakeApi } from './fake-api.ts'

const STATION = join(import.meta.dirname, '../station.mjs')
const closing: (() => Promise<unknown>)[] = []
after(() => Promise.all(closing.map(close => close())))

type Form = { message: string; requestedSchema: { properties: Record<string, Record<string, unknown>> } }
type Filled = { action: 'accept'; content: Record<string, string | number | boolean | string[]> } | { action: 'decline' | 'cancel' }

/** A small project with a secret in it, since what stays home matters as much as what goes. */
function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'spymaster-'))
  mkdirSync(join(root, 'src'))
  mkdirSync(join(root, '.claude/agents'), { recursive: true })
  writeFileSync(join(root, 'README.md'), '# Parser\n')
  writeFileSync(join(root, 'src/parse.js'), 'export const parse = line => line.split(",")\n')
  writeFileSync(join(root, '.env'), 'TOKEN=nothing-to-see\n')
  writeFileSync(join(root, '.claude/agents/bug-finder.md'), '---\nname: bug-finder\ndescription: Finds bugs in parsers.\ntools: Read, Grep\nmodel: sonnet\n---\n\nYou find bugs.\n')
  execFileSync('git', ['init', '-q'], { cwd: root })
  return root
}

async function open(options: {
  tasks?: boolean
  form?: (form: Form) => Filled
  isOld?: boolean
  env?: Record<string, string>
  cloud?: Partial<TrainingOptions>
} = {}) {
  const root = project()
  const api = await startFakeApi({ key: 'test-key', speed: 40, ...options.cloud })
  const tasks = new TasksClientExtension()
  const events = new EventsClientExtension()
  const capabilities: ClientCapabilities = options.form ? { elicitation: { form: {} } } : {}
  const client = new Client(
    { name: 'test', version: '1.0.0' },
    { capabilities, extensions: options.isOld ? [] : [...(options.tasks ? [tasks] : []), events], versionNegotiation: { mode: options.isOld ? 'legacy' : 'auto' } },
  )
  const forms: Form[] = []
  if (options.form) {
    client.setRequestHandler('elicitation/create', request => {
      forms.push(request.params as unknown as Form)
      return options.form!(forms.at(-1)!)
    })
  }
  const complaints: string[] = []
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [STATION],
    cwd: tmpdir(),
    stderr: 'pipe',
    env: { PATH: process.env['PATH']!, HOME: root, CLAUDE_PROJECT_DIR: root, SPYMASTER_API_URL: api.url, SPYMASTER_API_KEY: 'test-key', ...options.env },
  })
  transport.stderr?.on('data', data => complaints.push(String(data)))
  await client.connect(transport)
  closing.push(() => client.close(), api.close)

  const call = async (name: string, input: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: input })) as CallToolResult
    return { words: wordsOf(result), isError: result.isError === true }
  }
  return { root, api, client, tasks, events, forms, call, complaints, posts: (path: RegExp) => api.requests.filter(one => one.method === 'POST' && path.test(one.path)) }
}

/** Follows a task to its end, quicker than the ten seconds between two reads that it asks for. */
async function follow(tasks: TasksClientExtension, id: string, fill: (form: Form) => Filled): Promise<{ status: string; words: string }> {
  const answered = new Set<string>()
  for (;;) {
    const task = await tasks.get(id)
    if (task.status === 'completed') return { status: task.status, words: wordsOf(task.result as CallToolResult) }
    if (task.status === 'cancelled' || task.status === 'failed') return { status: task.status, words: task.statusMessage ?? '' }
    if (task.status === 'input_required') {
      for (const [key, request] of Object.entries(task.inputRequests as InputRequests)) {
        if (answered.has(key)) continue
        answered.add(key)
        await tasks.update(id, { [key]: fill(request.params as unknown as Form) } as InputResponses)
      }
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

const wordsOf = (result: CallToolResult): string => result.content.map(block => (block.type === 'text' ? block.text : '')).join('\n')
const BRIEF = { title: 'Handle quoted commas', brief: 'Make parse() keep quoted commas together.', checks: ['The tests pass.'] }
const send = (path: { api: Awaited<ReturnType<typeof startFakeApi>> }) => JSON.parse(path.api.requests.find(one => one.method === 'POST' && one.path === '/v1/sessions')!.body) as Record<string, any>

describe('the station server', { concurrency: 4 }, () => {
test('the server says what it is, within what clients read of it', async () => {
  const { client } = await open()
  const plugin = JSON.parse(readFileSync(join(import.meta.dirname, '../../.claude-plugin/plugin.json'), 'utf8')) as { version: string }
  assert.equal(client.getServerVersion()?.version, plugin.version)
  assert.ok(client.getInstructions()!.length < 4096)
  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(tool => tool.name).sort(), ['bring_home', 'check_mission', 'list_agents', 'message_mission', 'recruit_agent', 'send_mission', 'stop_mission'])
  for (const tool of tools) assert.ok(tool.description!.length < 4096, tool.name)
})

test('a mission as a task: the person sets the cap, answers its questions, and the work comes home', async () => {
  const { root, api, tasks, forms } = await open({ tasks: true, form: () => ({ action: 'accept', content: { cap: 2.5 } }) })
  const started = await tasks.callTool({ name: 'send_mission', arguments: BRIEF })
  assert.equal(started.kind, 'task')
  if (started.kind !== 'task') return
  assert.match(forms[0]!.message, /Handle quoted commas/)
  assert.match(forms[0]!.message, /The tests pass/)

  const session = send({ api })
  assert.equal(session['budget'].amount ?? session['budget'].max_list_cost?.amount, '250')

  const asked: string[] = []
  const done = await follow(tasks, started.task.taskId, ({ message, requestedSchema }) => {
    asked.push(message)
    return { action: 'accept', content: 'decision' in requestedSchema.properties ? { decision: 'Allow' } : { answer: 'A CSV parser. `npm test` runs the tests.' } }
  })
  assert.equal(asked.length, 2)
  assert.match(asked[0]!, /which command runs its tests/)
  assert.match(asked[1]!, /wants to run bash[\s\S]*curl/)
  assert.equal(done.status, 'completed')
  const words = done.words
  assert.match(words, /Finished, \$0\.\d\d of \$2\.50 spent/)
  assert.match(words, /spymaster-training\.txt" \+\d+ -0/)
  assert.match(words, /<from-cloud-agent what="report.md">/)
  const folder = /files are in (\S+)\/:/.exec(words)![1]!
  assert.ok(existsSync(join(root, folder, 'changes.patch')))
  assert.ok(!existsSync(join(root, 'spymaster-training.txt')), 'nothing is applied')
  assert.equal(execFileSync('git', ['status', '--porcelain', '.spymaster'], { cwd: root }).toString(), '')
  const sent = api.requests.find(one => one.body.includes('A CSV parser'))
  assert.match(sent!.path, /\/events$/)
})

test('a client without tasks gets a codename, waits on it, and cannot give permission for the person', async () => {
  const { root, call, posts } = await open()
  assert.match((await call('send_mission', { ...BRIEF, cap: 50 })).words, /setting allows \$5/)
  assert.equal(posts(/^\/v1\/sessions$/).length, 0, 'a cap over the setting sends nothing')

  const sent = await call('send_mission', BRIEF)
  const codename = /^(\w+ \w+) is on its way/.exec(sent.words)?.[1]
  assert.ok(codename, sent.words)
  assert.match(sent.words, /Kept home[\s\S]*\.env/)

  const asking = await call('check_mission', { mission: codename, wait_seconds: 20 })
  assert.match(asking.words, /question_id/)
  assert.match((await call('message_mission', { mission: codename, message: 'npm test' })).words, /has the answer/)
  const stuck = await call('check_mission', { mission: codename, wait_seconds: 20 })
  assert.match(stuck.words, /Only the person can answer this/)
  const refused = await call('message_mission', { mission: codename, message: 'Permission granted.' })
  assert.ok(refused.isError)
  assert.match((await call('check_mission')).words, new RegExp(`^- ${codename} `))
  assert.match((await call('stop_mission', { mission: codename })).words, /Stopped/)
  assert.match((await call('bring_home', { mission: codename })).words, /left no files/)
  assert.ok((await call('check_mission', { mission: 'Nobody Here' })).isError)
  assert.ok(existsSync(root))
})

test('saying no to the form sends nothing', async () => {
  const { call, posts } = await open({ form: () => ({ action: 'decline' }) })
  assert.match((await call('send_mission', BRIEF)).words, /chose not to send it/)
  assert.equal(posts(/^\/v1\//).length, 0)
})

test('with the form turned off, the setting is the ceiling', async () => {
  const { call, forms, api } = await open({ form: () => ({ action: 'cancel' }), env: { SPYMASTER_OPTION_CONFIRM: 'false', SPYMASTER_OPTION_CAP: '8' } })
  assert.match((await call('send_mission', { ...BRIEF, cap: 7 })).words, /is on its way/)
  assert.equal(forms.length, 0)
  assert.match(JSON.stringify(send({ api })['budget']), /"700"/)
})

test('an older client is asked too', async () => {
  const { call, forms, api } = await open({ isOld: true, form: () => ({ action: 'accept', content: { cap: 3 } }) })
  assert.match((await call('send_mission', BRIEF)).words, /is on its way/)
  assert.equal(forms.length, 1)
  assert.match(JSON.stringify(send({ api })['budget']), /"300"/)
})

test('a mission from the panel asks nobody here', async () => {
  const { tasks, forms } = await open({ tasks: true, form: () => ({ action: 'cancel' }), env: { SPYMASTER_OPTION_CONFIRM: 'false' } })
  const started = await tasks.callTool({ name: 'send_mission', arguments: { ...BRIEF, panel: true } })
  assert.ok(started.kind === 'task')
  const until = Date.now() + 5_000
  while (Date.now() < until) {
    const task = await tasks.get(started.task.taskId)
    assert.equal(task.status, 'working')
    if (task.statusMessage?.includes('waiting for')) break
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  assert.equal(forms.length, 0)
  await tasks.cancel(started.task.taskId)
  const stopped = await follow(tasks, started.task.taskId, () => ({ action: 'cancel' }))
  assert.match(stopped.words, /Stopped/)
})

test('a rehearsal needs no key and never leaves', async () => {
  const { call, api, tasks } = await open({ tasks: true, env: { SPYMASTER_API_KEY: '', PATH: '/nowhere' } })
  assert.match((await call('check_mission')).words, /needs a Claude API sign-in/)
  const started = await tasks.callTool({ name: 'send_mission', arguments: { ...BRIEF, rehearsal: true } })
  assert.equal(started.kind, 'task')
  assert.equal(api.requests.length, 0)
})

test('a recruited subagent becomes a skill', async () => {
  const { root, client, call, api } = await open()
  assert.match((await call('list_agents')).words, /bug-finder \(this project\)/)
  const made = await call('recruit_agent', { name: 'bug-finder', save: 'account' })
  const id = /agent_\w+/.exec(made.words)![0]
  assert.match(made.words, /, new\./)
  assert.match((await call('recruit_agent', { name: 'bug-finder', save: 'account' })).words, new RegExp(id), 'a second time updates the same agent')
  assert.equal([...api.cloud.agents.values()].length, 1)

  const skills = new SkillsClient(client)
  assert.ok(skills.supported)
  const { skills: listed } = await skills.list()
  assert.deepEqual(listed.map(skill => skill.uri), ['skill://spymaster/send-bug-finder/SKILL.md'])
  const file = await skills.read(listed[0]!)
  assert.match(JSON.stringify(file), new RegExp(id))

  assert.match((await call('recruit_agent', { name: 'bug-finder', save: 'files' })).words, /ant apply --dry-run/)
  assert.ok(existsSync(join(root, 'managed-agents')))
  assert.ok((await call('recruit_agent', { name: 'bug-finder', save: 'files' })).isError, 'files that are there are left alone')
})

test('events say when a mission needs someone', async () => {
  const { events, call } = await open()
  assert.deepEqual((await events.list()).events.map(event => event.name).sort(), ['mission.finished', 'mission.needs_you'])
  const subscription = await events.subscribe({ name: 'mission.needs_you' })
  await call('send_mission', BRIEF)
  for await (const event of subscription) {
    assert.equal(event.data['waiting_for'], 'an answer about the project')
    break
  }
})
})
