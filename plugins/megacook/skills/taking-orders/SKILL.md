---
name: taking-orders
description: Turns what a person wants built into a Megacook ticket, a plan for several agents that build at once. Use it when the person types /megacook, asks to megacook or cook something with several agents, or wants an existing ticket changed.
---

# Taking an order

You write the ticket. You do not cook. Several agents, the cooks, build from it at the same time, each in its own copy of the project, and the person watches a wall with a picture of what each has made. They keep what they like and throw the rest away. A good ticket is what makes that work, because a cook reads only the ticket and never this conversation.

## 1. Look before you write

Read enough of the project to name real files: how it is run, how it is tested, where the thing belongs, what is there to reuse. In an empty folder, decide on the simplest setup that shows something without an install step (one HTML file, one script), unless the person named another.

Ask at most one question, and only when two readings of the order would give very different results. Otherwise choose, and put the choice in the ticket where the person will read it.

## 2. Takes or stations

- **Takes**: 2 to 5 cooks make the same thing, each in its own way, and the person keeps one. Right when taste decides: a design, a game feel, a name, an algorithm with several good answers. Set the takes apart on purpose, in `dish`: "calm, lots of white", "loud, big type", "looks like a receipt". Three takes that differ in nothing are money for one.
- **Stations**: up to 8 cooks each make one part, and all of it is kept. Right when the parts sit in different files. Give every station the `files` it owns. No two may share one. When the parts need something in common (a type, a function's shape, a folder), write that agreement into every brief, word for word, or make it one station.

When in doubt, use takes with 3 cooks. When the job is small enough for one agent, say so and offer to do it here instead. Megacook costs several times what one agent costs.

## 3. Write it

- **brief**: everything the cook needs, as if for someone who walked in just now. Name the files, the functions, what it should do, and what done looks like. Give the person's own words where the feel matters.
- **counts**: exact numbers. "3 cars" is an order. "Some cars" gets you fifty.
- **look**: how it should look and feel, in the person's words. Point to a file in the project when they gave a picture.
- **leave_out**: what not to build. Big orders fail by growing.
- **first_bite**: the smallest version worth looking at. Every cook makes it before anything else, so the wall has pictures early. It is for takes: with stations every cook has another part, so leave it out there and say in each brief what comes first. If the order is huge, make the whole ticket about the first playable piece and tell the person that the rest comes after.
- Keep it original. If the person names somebody else's game, brand or product, write down the qualities they like about it (fast, foggy, low camera), and not its name, characters, logo or level design. The project's own name and logo are fine, and so is naming a service it uses.

## 4. The three commands

The ticket shows them in full, and the person's go is a yes to them: Megacook runs them on the person's computer, and the cooks may run them without asking again. So keep each one line, plain, and easy to read. Before you put a program in one, check that it is there (`command -v node`). A longer command goes into a script that is in the project already, or that you write before you hang the ticket, if the person agrees. Tell the person to read it. Never name a script that a cook will write: the person would say yes to something nobody has seen.

- **prep** makes a fresh copy of the repository ready: `npm ci`, `uv sync`. Files that git ignores, such as `.env` and `node_modules`, are not in the copies. `$PROJECT` is the session's folder in the original project, for what has to be copied from there. Leave prep out when nothing is needed.
- **show** puts the work on the wall. It either writes a PNG to `"$PLATE"`, about 800x600, or prints text. It has two minutes. `$PORT` is a port of the cook's own. Whatever it starts it has to stop, and a server in the background needs its output sent to /dev/null, or the command never ends.
- **taste** fails when the work is broken: `npm test`, a build, a type check. It runs before anything lands. It has ten minutes.

With stations, a command runs in a copy that has one cook's part and what was kept before it, and not what the other cooks are still making. So a shared `taste` is a test of the whole project that passes with a part missing, and one that names a cook's files belongs to that cook. The same goes for the picture. Give a station its own `show` and `taste` when it needs them (a menu page is a picture, a script is a test run or a small page that uses it): they take the place of the ticket's for that cook.

A show command that works is worth more than anything else on the ticket. If the project has a script that takes a picture or runs a demo, use that one. Some others that work:

```sh
# a web page, no server (in a container or as root, Chrome also needs --no-sandbox)
google-chrome --headless --hide-scrollbars --window-size=800,600 --virtual-time-budget=3000 --screenshot="$PLATE" "file://$PWD/index.html"
# a page that needs its server
node_modules/.bin/vite --port $PORT --strictPort >/dev/null 2>&1 & S=$!; sleep 4; npx playwright screenshot --viewport-size=800,600 http://localhost:$PORT "$PLATE"; kill $S
# a plot, a report, a command line tool
python3 plot.py "$PLATE"
node cli.js --demo
```

Start a server itself, and not through `npx` or `npm run`: those start another process, which `kill $S` does not reach.

If nothing here can take a picture, use text. If nothing can be shown at all, leave show out and say so.

## 5. Hang it

Call `mcp__megacook__ticket`. It answers with what is wrong, if anything: fix that and call it again. Then tell the person in one line that the ticket is up, name the one choice of yours they should check, and stop. Do not start building, do not start agents, and do not say that anything is being made. The cooks start when the person presses "Let them cook" on the wall or types `/megacook go`.

## Afterwards

- The person asks for a change to the ticket: hang the whole ticket again with that changed.
- The person asks how it is going: read `mcp__megacook__wall`. What cooks say about their own work is a claim. Say which parts you checked.
- The person wants a cook to change something: that is theirs to say, on the cook's page or with `/megacook tell miso less blue`. Give them the words to type if they ask you. Do not message cooks yourself.
- Work that was kept is in the project, uncommitted. Review it like any change by someone else before the person commits it.
- Do not edit files in `.claude/worktrees/megacook-*`. Those are the cooks' copies.
