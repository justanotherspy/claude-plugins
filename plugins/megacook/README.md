# Megacook

Several Claude agents cook the same order at once, and you keep what tastes good.

You say what you want built. Claude looks at your project and writes a ticket: who makes what, what it may cost, and which commands will run. When you say go, the cooks start, each in its own copy of your project, and a wall beside your conversation shows the newest picture of what every one of them has made. You keep the one you like, send one back with "less blue", or fire one. Nothing touches your project until you keep it.

![The wall after an order for a bakery page in three takes: three pictures of three different pages, what each cost, and which one was kept](docs/wall.png)

*A real order, cooked by three Claude Haiku agents for about three cents.*

## Try it

In Claude Code, add the marketplace and install the plugin:

```
/plugin marketplace add justanotherspy/claude-plugins
/plugin install megacook@justanotherspy
```

Then, in any project or in an empty folder:

```
/megacook a landing page for a bakery, three takes: calm, loud, and one that looks like a receipt
```

## How an order goes

1. **The ticket.** Claude writes it from your words and your project: exact numbers ("3 cars", not "some cars"), what to leave out, the smallest version worth looking at first, and one command that shows the work. You read it, set the cap and say go, or say what to change.
2. **The cooks.** They come in two kinds. *Takes* are two to five versions of the same thing, and you keep one. *Stations* are up to eight parts of one thing, each with its own files, and you keep them all.
3. **The wall.** Every cook has a place on it: what it is doing, what it has cost, and the newest picture of its work. A command from the ticket takes the picture from the files in that cook's copy, so it shows what they make and not what the cook says about it. OLD PICTURE means the files have changed since it was taken. OLD BUILD means your project has moved on since that copy was made.
4. **The pass.** Open a cook to see which files it changed and where its copy is, so you can try it there. Then keep the work, send the cook back with a note, or fire it. Work that fails the ticket's test does not land unless you have seen what the test printed and keep it anyway. When two cooks changed the same lines, the second one settles it in its own copy before anything reaches yours.
5. **The heat.** One cap covers all the cooks of an order. At the cap the next request of every cook is held back, and you can turn it up or stop there.

Kept work is in your project as uncommitted changes. You can take it back the same way, as long as you have not changed the same lines since.

| Command | |
| --- | --- |
| `/megacook <what to build>` | Place an order (`/cook` works too) |
| `/megacook` | Open the wall |
| `/megacook go` | Start the ticket that is up, once you have had it on your screen |
| `/megacook tell <cook> <what>` | Say something to one cook, at work or not |
| `/megacook keep <cook>`, `undo <cook>` | Put its work in your project, or take it out again |
| `/megacook keep <cook> anyway` | Keep it although the ticket's test failed on it |
| `/megacook undo <cook> anyway` | Leave its files as they are, and only take it off the wall as kept |
| `/megacook fire <cook>`, `rehire <cook>` | Let it go, or bring it back |
| `/megacook stop [cook]` | Stop everyone, or one |
| `/megacook cap <dollars>` | Change what this order may cost |
| `/megacook status` | The order, as text |
| `/megacook close`, `reopen` | Close the order or tear up its ticket, or open a closed order again |
| `/megacook clean` | Delete the copies and save points an order left behind |

## When it is worth it

Use takes when taste decides: a design, how a game feels, a page, a name, several good ways to write one algorithm. Use stations when the parts sit in different files. For a small or clearly described change, ask Claude to do it here instead. Several agents cost several times what one costs, and they do not make a clear task come out better.

## What it costs

The cooks use your Claude plan or API account like any other subagent. The wall counts what they use at API prices, so on a plan it is a measure and not a bill.

- The cap is $10 unless you change it. It is checked before every request a cook makes. A request that is already out still finishes, so an order can end above its cap by about one request per cook.
- What Claude spends on writing the ticket is part of your own session and is not counted.

## What it does to your project

- **Copies.** Each cook works in a git worktree under `.claude/worktrees/megacook-*`, which is kept out of `git status`. The copies start from your files as they are now, uncommitted changes included. Files that git ignores, such as `.env` and `node_modules`, are not in them. The ticket can name a command that gets a copy ready, such as `npm ci`.
- **What does not land.** Files that git ignores, and changes inside a submodule or a folder with a git of its own. The cook's page names them, and they stay in the copy.
- **Save points.** Megacook saves your files before the first cook starts, and every cook's work as it goes, as git objects under `refs/megacook/`. Your branches, your index and your stash are not touched. Those save points hold files that you have not committed, and only `git push --mirror` would send them anywhere. `/megacook clean` deletes them along with the copies. Git itself forgets what was in them some weeks later, or at once with `git gc --prune=now`.
- **No git yet?** Then the ticket says so, and it starts with `git init` when you say go.
- **Commands.** The ticket shows, in full, the commands Megacook runs itself. They run in the copies, on your computer, and cooks may run them without asking again. If one of them is a script, read the script. A command such as `npm test` also runs what the cooks have written. In a conversation you resume later, you are asked again.

This is not a sandbox. Cooks edit files in their own copy without asking, are kept out of the rest of your project, and are refused `git push` and the like, but a command they run is a program on your computer. They ask before they run a command that is not on the ticket, by the same permission rules as the rest of your session, so in a mode that allows everything they are allowed everything too.

## Options

Set these when you install it, or later in `/plugin`.

| Option | |
| --- | --- |
| Heat cap | What a new order may cost, $10 |
| Stoves | How many cooks work at the same time, 3 |
| The cooks' model | The same as your session, unless you pick another |

## Good to know

- Megacook is a Claude Code [mod](https://code.claude.com/docs/en/plugins/mods/overview). It needs Claude Code 2.1.347 or later, git 2.38 or later, and macOS, Linux or WSL.
- Pictures are for the desktop app and for terminals that can draw them, such as kitty, Ghostty and iTerm2. VS Code, the phone apps and other terminals get words in their place, and the cook's page names the file. A show command may also print text.
- One order at a time in a session.
- This is version 0.1. Whole orders have been cooked for real in a kitty terminal on Linux, with Claude Haiku: takes, stations, conflicts, the cap and cleaning up. On the other surfaces only the automated tests have run. If an order goes wrong, please [open an issue](https://github.com/justanotherspy/claude-plugins/issues).

## Where it comes from

In December 2026 the streamer xQc built games live by directing a crowd of AI agents, first with Claude Code and later with other tools, and, as we read it, made "mega cook" popular as the word for it. The agents wrote the code. What he did was run the room: words of his own for the agents, departments, showing instead of describing, [a wall with every worker's newest picture](https://xqc.academy/singularity/live-wall), firing and rehiring, and throwing work away without regret.

This plugin turns those habits into tools, and tries to fix what went wrong on the way: [no version control at the start](https://www.datacamp.com/blog/lessons-from-xqc-vibe-coding-sessions), [instructions that contradicted each other and results nobody had asked for](https://decrypt.co/385215/xqc-rage-coding-ai-prompt-engineering-officially-dead), [spending that was hard to stop](https://gizmodo.com/streamer-xqc-is-rage-prompting-a-video-game-with-openais-help-he-should-probably-relax-2000852426), and a prototype that he was [accused of copying from somebody's unreleased game](https://kotaku.com/twitch-streamer-xqc-accused-of-vibe-coding-rip-off-indie-game-steam-demo-2001012132). The cooks are told to make original work.

Others got there first in their own ways, and are worth a look:

- [megacook.si](https://megacook.si/guides/what-is-megacook/) has skills and a plugin that is also called megacook: a save point, several versions, keep the best.
- [megaswarm](https://github.com/Govindest/megaswarm) lands the work of many agents through a scripted merge and a test for each.
- [mega-cooking](https://github.com/DamienReichhart/mega-cooking) is a pipeline in stages. Its author reports, from one run per task, a gain on open-ended work and none on well-specified code.
- [xqc-cook-mode](https://github.com/kevindechang/xqc-cook-mode) is a skill for building games this way.

Inspired by xQc's December 2026 streams. Not affiliated with or endorsed by xQc, Anthropic or OpenAI.

## Work on it

`hooks/` is the mod, `lib/` holds what needs no Claude Code to run (git, tickets, pictures), and `skills/taking-orders/` is what Claude reads before it writes a ticket. From the root of the repository:

```
claude --plugin-dir plugins/megacook        # run it from this folder
claude plugin test plugins/megacook         # whole orders, on every surface it draws on
(cd plugins/megacook && bun test ./checks/git.bun.ts)   # the git part, on real repositories
```
