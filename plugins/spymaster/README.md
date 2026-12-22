# Spymaster

Send Claude agents on missions in the cloud, and run them from a panel inside Claude Code.

You say what you want done. Claude writes the brief from the conversation you are having, a [Managed Agent](https://platform.claude.com/docs/en/managed-agents/overview) does the work on a copy of your code in its own container, and everything it needs from you comes back to your session: questions, approvals, files, and at the end a patch to review.

![An example mission beside a conversation: the agent has stopped to ask for a decision, with its log below](docs/mission.png)

## Try it

In Claude Code, add the marketplace and install the plugin:

```
/plugin marketplace add justanotherspy/claude-plugins
/plugin install spymaster@justanotherspy
```

Then run a rehearsal. It is free and needs no key: a scripted agent plays a mission of about a minute, and it stops for your real answers. Claude writes one of them from your conversation, as it would in a real mission.

```
/spymaster demo
```

## Send a mission

Missions run on your Claude Platform account, so sign in once in a terminal:

```
ant auth login   # or set SPYMASTER_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

A key in `ANTHROPIC_API_KEY` works too, if you have one set. Setting it just for this can move Claude Code itself to that key.

Then, in the middle of a conversation:

```
/spymaster send add tests for the import code and fix what they find
```

1. **The brief.** Claude writes it from your conversation, with the decisions you made and what you already tried, plus a few checks the work has to pass. You edit it, set a spending cap and send it.
2. **The work.** The agent gets your code as it is now, uncommitted changes included. You see what it reads, runs and writes as it happens, and you can send it a note whenever it is not waiting for an answer. Several missions can be out at once.
3. **The questions.** When the agent lacks context it asks your session, and Claude answers from the conversation, after you have read the answer. When it needs a decision, a file or permission to run something, it asks you.
4. **The grading.** A separate grader holds the work to your checks and sends it back, up to twice, if it falls short.
5. **The way home.** Bring it home, and the patch and a report land in `.spymaster/<codename>/`, which git ignores. Claude can review the patch before anything is applied, and nothing in your project changes until you say so. If it is not right yet, send it on again with your notes.

| Command | |
| --- | --- |
| `/spymaster` or `/spy` | Open the panel |
| `/spymaster send <task>` | Write a brief from this conversation |
| `/spymaster demo` | A free rehearsal |
| `/spymaster recruit` | Turn a subagent into a Managed Agent |
| `/spymaster watch [session]` | Follow any Managed Agents session on your account |
| `/spymaster status` | The missions, as text |

Missions keep going when you close Claude Code. Open it again in the same project and the panel picks them up.

## Turn a subagent into a Managed Agent

`/spymaster recruit` lists the subagents in `.claude/agents` and converts the one you pick. Create it on your account and send it on missions right away, or write `agent.md` and `environment.yaml` for [`ant apply`](https://platform.claude.com/docs/en/managed-agents/quickstart) and keep it in your repository. It tells you what does not carry over, such as hooks and MCP servers.

## Let Claude send them

The plugin also has an MCP server, so you can say "send an agent to do that while we carry on". Claude writes the brief, and a form shows you the brief and the cap before anything is spent. Any other MCP client can use the same server: run `node server/station.mjs`. A client that cannot show forms sends nothing, unless you start the server with `SPYMASTER_OPTION_CONFIRM=false` and let Claude spend up to the cap by itself.

It uses the newest parts of MCP where your client has them, and works without them:

- **Tasks.** A mission runs in the background, and its result comes to Claude when it is done.
- **Events.** Claude can subscribe to `mission.needs_you` and `mission.finished`. In Claude Code this is experimental: start it with `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`.
- **Skills over MCP.** Every subagent you recruit is offered back as a skill that knows how to send it. Claude Code asks you before it uses one, and again when it changes.

The server has been tested with the MCP project's own client. Whether Claude Code picks up its events and skills has not been tried yet.

The server needs Node.js 20 or later. The panel does not.

## What it costs

The Claude Platform bills missions as usual: the tokens the agent uses and [$0.08 for each hour](https://platform.claude.com/docs/en/about-claude/pricing) its session is active. Every mission has a cap, $5 unless you change it. An agent that reaches its cap stops, and you can raise it.

## What leaves your computer

A mission uploads the files git knows about or would add, to your own Claude Platform account. The upload expires after 7 days. The session keeps its own copy of the code, and a record of everything the agent did, until you delete it: the mission's page has a button for that. Before anything goes:

- Files that look like secrets stay home: `.env`, private keys and key stores, `credentials.json`, `.npmrc`, Terraform state and others. The panel lists what it held back. A name is all it goes by, so a password written in a source file does go along.
- A file git ignores is sent only if the agent asks for it and you say yes. A file that looks like a secret is refused even then.
- Common kinds of key are blanked out of briefs, answers, notes, files the agent asks for, and the text of a subagent you recruit. It cannot know every kind, so look at a file before you send it.
- The agent's container reaches package registries, container registries, GitHub, GitLab and Bitbucket, and nothing else on the internet. Those are places it could also write to, if it had a login there. An agent of your own also reaches its remote MCP servers, but only the ones that need no sign-in, since Spymaster does not pass on a vault yet.
- The account sees which project a mission belongs to as a hash of its folder and your git address, and neither of them as text.

What an agent writes back is treated as text from outside. Its questions cannot make your session run anything, a session you only watch gets no answer from your computer until you say so, and its patch is applied only by you or with your approval. Read it as you would a pull request from someone you do not know.

## Options

Set these when you install it, or later in `/plugin`.

| Option | |
| --- | --- |
| Claude API key | Leave it empty to use `ant auth login`, or a key in `SPYMASTER_API_KEY` or `ANTHROPIC_API_KEY` |
| Field agent's model | Claude Opus 5.6, unless you pick another |
| Spending cap | What a new mission starts with, $5 |
| Answers to a mission's questions | Show you each answer first, or let Claude send them by itself |
| Ask before Claude sends a mission | On. Turned off, Claude sends missions up to the cap by itself |

## Good to know

- The panel is a Claude Code [mod](https://code.claude.com/docs/en/plugins/mods/overview) and needs Claude Code 2.1.347 or later, in the terminal, the desktop app or VS Code.
- Claude Code cloud sessions block calls to Managed Agents, so missions need Claude Code on your own computer. The rehearsal works anywhere.
- Managed Agents is in beta, and this is version 0.1. A first real mission has gone from brief to patch, sent through the MCP server with a sign-in from `ant`. The panel has not sent a real one yet, and the automated tests use a stand-in for the API. If a mission goes wrong, please [open an issue](https://github.com/justanotherspy/claude-plugins/issues).

## Work on it

`hooks/` is the panel, `server/src/` is the MCP server, and `lib/` is what they share. `server/station.mjs` is built from the last two, so build it again after a change to either.

```
claude --plugin-dir plugins/spymaster        # run it from this folder
claude plugin test plugins/spymaster         # the panel, on every surface it draws on

cd plugins/spymaster/server
bun install
bun run check && bun run test                # the shared rules and the server
bun run build                                # server/station.mjs
```
