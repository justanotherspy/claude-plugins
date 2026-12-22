/**
 * Turns a Claude Code subagent (`.claude/agents/<name>.md`) into a Managed
 * Agent, and either one into the file `ant apply` keeps in a repository. What
 * does not carry over is listed, never dropped in silence.
 */

import { hideKeys } from './home.ts'
import { HOME_TOOLS, asRecord, clip } from './mission.ts'
import { MARK, slug, WEB_TOOLS, withHomeTools } from './dossier.ts'
import type { Agent, Api, NewAgent, Tool } from './wire.ts'

export type Recruit = { agent: NewAgent; notes: string[] }

type Frontmatter = Record<string, string | string[] | undefined>

const MODELS: Record<string, string> = {
  opus: 'claude-opus-5-6',
  sonnet: 'claude-sonnet-5-6',
  haiku: 'claude-haiku-5-5',
  fable: 'claude-fable-5-2',
}

/** Claude Code's tools, and what a Managed Agent calls the same thing. */
const TOOLS: Record<string, string> = {
  Bash: 'bash', Read: 'read', Write: 'write', Edit: 'edit', MultiEdit: 'edit',
  Glob: 'glob', Grep: 'grep', WebFetch: 'web_fetch', WebSearch: 'web_search',
}

/** Settings that only mean something on a person's own computer. */
const LOCAL_ONLY: Record<string, string> = {
  permissionMode: 'its permission mode, since a Managed Agent has a permission policy per tool instead',
  hooks: 'its hooks, which run on your computer',
  isolation: 'its isolation setting, since every session has a container of its own',
  background: 'its background setting, since every session runs in the background',
  maxTurns: 'its turn limit; a session is limited by a spending cap instead',
  memory: 'its memory setting; a Managed Agent uses a memory store',
  initialPrompt: 'its opening prompt; a session starts with the brief you send',
}

const SILENT = new Set(['name', 'description', 'tools', 'disallowedTools', 'model', 'effort', 'color', 'skills', 'mcpServers', ...Object.keys(LOCAL_ONLY)])

export function recruit(source: string, options: { fileName: string; defaultModel: string }): Recruit {
  const { fields, body } = readFrontmatter(source)
  const notes: string[] = []
  const name = asText(fields['name']) ?? options.fileName.replace(/\.md$/, '')

  const wanted = asText(fields['model'])
  let model = options.defaultModel
  if (wanted && wanted !== 'inherit') {
    const alias = MODELS[wanted.toLowerCase()]
    if (alias) model = alias
    else if (/^claude-[\w.-]+$/.test(wanted)) model = wanted
    else notes.push(`Model "${wanted}" is not one the API knows, so it uses ${options.defaultModel}.`)
  }
  const effort = asText(fields['effort'])
  const hasEffort = effort !== undefined && ['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)
  if (effort && !hasEffort) notes.push(`Effort "${effort}" has no match, so it uses the model's own default.`)

  const tools = readTools(asList(fields['tools']), asList(fields['disallowedTools']), notes)
  if (tools.some(reachesWeb)) {
    notes.push('It opens and searches only the websites its environment lists in allowed_hosts. The environment Spymaster uses lists none.')
  }
  const skills = asList(fields['skills'])
  if (skills?.length) notes.push(`Skills (${skills.join(', ')}) are not uploaded. Add them to the agent with the Skills API or \`ant apply\`.`)
  if (fields['mcpServers'] !== undefined) {
    notes.push('MCP servers are not carried over. A Managed Agent reaches remote servers by URL, with sign-ins kept in a vault.')
  }
  for (const [field, reason] of Object.entries(LOCAL_ONLY)) if (fields[field] !== undefined) notes.push(`Left out ${reason}.`)
  for (const field of Object.keys(fields)) if (!SILENT.has(field)) notes.push(`Left out "${field}", which has no match.`)

  const described = asText(fields['description']) ?? `The ${name} subagent, from Claude Code.`
  const description = hideKeys(described)
  const instructions = hideKeys(body)
  if (description !== described || instructions !== body) notes.push('What looks like a key in its text is blanked out, since everyone on the account can read an agent.')
  if (Array.from(description).length > MOST_DESCRIPTION) notes.push(`Its description is cut to ${MOST_DESCRIPTION} characters, the most the API takes.`)

  return {
    agent: {
      name,
      description: clip(description, MOST_DESCRIPTION),
      model: hasEffort ? { id: model, effort } : model,
      system: `${instructions.trim()}

You run in a cloud container on a copy of the project, not on the sender's computer. Leave anything they should get in /mnt/session/outputs.`,
      tools: withHomeTools(tools),
    },
    notes,
  }
}

const MOST_DESCRIPTION = 2048

/** What to know before an agent that has a line home is used without Spymaster. */
export const LINE_HOME = `Its tools ${Object.values(HOME_TOOLS).join(', ')} are answered by Spymaster. A session you start elsewhere waits when it calls one, until your own code answers or /spymaster watch follows it.`

/** Whether a toolset has web fetch or web search on. */
function reachesWeb(tool: Tool): boolean {
  if (tool.type === 'custom') return false
  const configs = (tool['configs'] as { name: string; enabled: boolean }[] | undefined) ?? []
  const isOn = asRecord(tool['default_config'])['enabled'] !== false
  return WEB_TOOLS.some(name => configs.find(config => config.name === name)?.enabled ?? isOn)
}

function readTools(allowed: string[] | undefined, denied: string[] | undefined, notes: string[]): Tool[] {
  const policy = { type: 'auto' }
  // `Bash(git:*)` allows some commands. There is no such rule in the cloud, so
  // the tool comes along whole and the note says so.
  const plain = (tool: string) => tool.replace(/\(.*\)$/, '').trim()
  const narrowed = [...(allowed ?? []), ...(denied ?? [])].filter(tool => /\(.*\)$/.test(tool))
  if (narrowed.length) notes.push(`Rules for part of a tool (${narrowed.join(', ')}) do not carry over. Check what the agent may do.`)

  const refused = new Set((denied ?? []).filter(tool => !/\(.*\)$/.test(tool)).map(tool => TOOLS[plain(tool)]).filter(Boolean))
  if (!allowed || allowed.includes('*')) {
    return [
      {
        type: 'agent_toolset_20260401',
        default_config: { enabled: true, permission_policy: policy },
        ...(refused.size ? { configs: [...refused].map(name => ({ name, enabled: false })) } : {}),
      },
    ]
  }
  const names = [...new Set(allowed.map(plain))]
  const known = [...new Set(names.map(tool => TOOLS[tool]).filter((tool): tool is string => tool !== undefined && !refused.has(tool)))]
  const unknown = names.filter(tool => !(tool in TOOLS))
  if (unknown.length) notes.push(`These tools exist only in Claude Code: ${unknown.join(', ')}.`)
  return known.length
    ? [
        {
          type: 'agent_toolset_20260401',
          default_config: { enabled: false, permission_policy: policy },
          configs: known.map(name => ({ name, enabled: true })),
        },
      ]
    : []
}

/**
 * Reads the frontmatter subagent files use: plain fields, folded or literal
 * text, and lists. A nested block is kept as its text, which is enough to say
 * that it was there.
 */
export function readFrontmatter(source: string): { fields: Frontmatter; body: string } {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(source)
  if (!match) return { fields: {}, body: source }
  const fields: Frontmatter = {}
  const lines = match[1]!.split(/\r?\n/)
  for (let at = 0; at < lines.length; at++) {
    const field = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*))?$/.exec(lines[at]!)
    if (!field) continue
    const inside: string[] = []
    while (at + 1 < lines.length && (/^\s/.test(lines[at + 1]!) || lines[at + 1] === '' || /^- /.test(lines[at + 1]!))) inside.push(lines[++at]!)
    const value = (field[2] ?? '').trim()
    const items = inside.map(line => /^\s*-\s+(.*)$/.exec(line)?.[1])
    if (/^[|>][+-]?$/.test(value)) fields[field[1]!] = inside.map(line => line.trim()).join(value.startsWith('|') ? '\n' : ' ').trim()
    else if (!value && inside.length && items.every((item, index) => item !== undefined || !inside[index]!.trim())) {
      fields[field[1]!] = items.filter(item => item !== undefined).map(unquote)
    } else if (/^\[.*\]$/.test(value)) fields[field[1]!] = value.slice(1, -1).split(',').map(item => unquote(item.trim())).filter(Boolean)
    else fields[field[1]!] = unquote([value, ...inside.map(line => line.trim())].filter(Boolean).join(' '))
  }
  return { fields, body: match[2]! }
}

const unquote = (value: string): string => {
  if (/^".*"$/.test(value)) {
    try {
      return JSON.parse(value) as string
    } catch {
      return value.slice(1, -1)
    }
  }
  return /^'.*'$/.test(value) ? value.slice(1, -1).replace(/''/g, "'") : value.replace(/\s+#.*$/, '')
}

const asText = (value: string | string[] | undefined): string | undefined => (typeof value === 'string' && value ? value : undefined)

/** `tools: Read, Bash(git:*, npm test), Grep` splits at the commas outside brackets. */
const asList = (value: string | string[] | undefined): string[] | undefined => {
  if (value === undefined || value === '') return undefined
  return (Array.isArray(value) ? value : value.split(/,(?![^(]*\))/)).map(item => item.trim()).filter(Boolean)
}

/** Where an agent on the account says which subagent it came from. */
export const SUBAGENT = `${MARK}_subagent`

/** Stands for the subagents in a person's own folder. */
export const personalOf = (owner: string): string => (owner ? `personal-${owner}` : 'personal')

/** Which subagent a file is: its project and name, or its person and name. */
export const markOf = (from: { path: string; name: string; root: string; home: string; owner: string }): string =>
  `${from.path.startsWith(`${from.root}/`) ? from.home : personalOf(from.owner)}/${slug(from.name)}`

export const recruited = (agents: Agent[], mark: string): Agent | undefined =>
  agents.find(agent => !agent.archived_at && agent.metadata[SUBAGENT] === mark)

/** Puts a subagent on the account, or brings the one already there up to date. */
export async function enlist(api: Api, agent: NewAgent, mark: string): Promise<{ agent: Agent; isNew: boolean }> {
  const known = recruited(await api.agents(), mark)
  const wanted = { ...agent, metadata: { [SUBAGENT]: mark } }
  if (known && typeof agent.model === 'string' && asRecord(known.model)['id'] === agent.model && asRecord(known.model)['effort'] !== undefined) {
    // Left out, the effort it had would stay.
    wanted.model = { id: agent.model, effort: MEDIUM.test(agent.model) ? 'medium' : 'high' }
  }
  return { agent: known ? await api.updateAgent(known.id, known.version, wanted) : await api.createAgent(wanted), isNew: !known }
}

/** Models that work at medium effort unless told otherwise. The rest work at high. */
const MEDIUM = /^claude-(opus-5-[56]|sonnet-5-6|haiku-5-5)\b/

/** The files `ant apply` keeps this agent in, by path. */
export function agentFiles(agent: NewAgent): { path: string; content: string }[] {
  const folder = `managed-agents/${slug(agent.name)}`
  const { system, name, description, model, tools, mcp_servers, metadata } = agent
  const front = yaml({ name, description, model, tools, mcp_servers, metadata })
  return [
    { path: `${folder}/agent.md`, content: `---\n${front}---\n\n${system.trim()}\n` },
    {
      path: `${folder}/environment.yaml`,
      content: yaml({
        name: `${slug(agent.name)}-environment`,
        config: { type: 'cloud', networking: { type: 'limited', allow_package_managers: true, allow_mcp_servers: true } },
      }),
    },
  ]
}

/** Plain YAML for plain data. Text is written as JSON strings, which YAML reads as they are. */
export function yaml(value: unknown, indent = ''): string {
  if (Array.isArray(value)) {
    if (!value.length) return `${indent}[]\n`
    return value
      .map(item => {
        if (!isBlock(item)) return `${indent}- ${scalar(item)}\n`
        const block = yaml(item, `${indent}  `)
        return `${indent}- ${block.slice(indent.length + 2)}`
      })
      .join('')
  }
  return Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => {
      const label = /^[A-Za-z_][\w-]*$/.test(key) ? key : JSON.stringify(key)
      return isBlock(item) ? `${indent}${label}:\n${yaml(item, `${indent}  `)}` : `${indent}${label}: ${scalar(item)}\n`
    })
    .join('')
}

const isBlock = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && (Array.isArray(value) ? value.length > 0 : Object.keys(value).length > 0)

const scalar = (value: unknown): string => {
  if (typeof value === 'string') return /^[A-Za-z][\w ./-]*$/.test(value) && !/^(true|false|yes|no|on|off|null|y|n)$/i.test(value) && !value.endsWith(' ') ? value : JSON.stringify(value)
  if (value !== null && typeof value === 'object') return Array.isArray(value) ? '[]' : '{}'
  return String(value)
}
