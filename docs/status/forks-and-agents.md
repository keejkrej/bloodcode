# Forks, side chats and agents: client status

The screens for threads that belong to another thread, in the code that the desktop app, the web client
and the phone apps share. Checked on 2026-12-24 against our own server with a stand-in for `claude`.

- `desktop/src/client/kin.blood`: reads where threads come from, agents and merged context; sends `thread.fork`,
  `thread.merge_back` and the first message of a side chat. Tests beside it.
- `desktop/src/chat/family.blood`: what the conversation shows and the `/side`, `/btw`, `/fork` commands.
- `desktop/src/shell/kin.blood`: the palette's commands and what the window does with these threads.

```sh
. tools/dev-env.sh f3
web/build out/web
STEPS=$PWD/web/steps_family.mjs web/check.sh out/t3 48910 out/family out/web    # all of "Seen live", 11 s
STEPS=$PWD/web/steps_agents.mjs web/check.sh out/t3 48912 out/agents out/web    # delegated work, 15 s
out/chatdemo --headless-render x.png --state family    # also crew agents aside fork side
```

## What there is

| What | Checked how |
| --- | --- |
| Fork from the last answer of a finished turn: button under it, `/fork`, palette. The fork opens by itself, and Back leads to the thread it came from | Live |
| "Forked from conversation" and "Conversation fork" across the timeline, opening the other thread | Live; tests |
| Above the composer: where a thread came from, "Merge back", and that the next message will bring the merged context | Live: the agent got that context |
| Side chat: `/side QUESTION`, `/btw`, palette. It opens with the question sent, stays out of the sidebar and is listed above its parent's composer, with "Add to chat" | Live |
| A fork or side chat whose command lost its socket is sent again with the same id; a refused side chat gives its question back | Tests |
| Who has gone to another thread meanwhile is not taken away from it | Tests |
| An agent has a line of its own in the timeline: what it is doing, its state and time; its task and result fold out | Live, for an agent inside the provider |
| Agents at work are counted above the composer, with a list | Live, the same |
| An agent with a thread of its own, given work through `delegate_task`: "Subagent waiting", opening it, answering its question there, its result in the parent | Live, `steps_agents.mjs` |
| Stopping such an agent, while its parent goes on | Live, the same |
| "Created thread", "Delegated task … finished" and "Launched thread completed" open the right thread | Live, the same |
| "Open approval" for an agent that waits for one | Tests with made-up answers |
| A side chat is still open after a reload, and links to one work | Live; tests |

Forks and side chats show when the server announces `sideChats`; agents show when a thread has some.

Claude Code's local workflow workers appear in **Lineage** and the **Subagents** panel.
Select a worker to see its workflow, phase, sampled tool activity and result. The sidebar counts
active workers even after the parent replies or you open another thread. Finished workers are under
**Previous agents**. Claude manages them inside the parent session, so they have no independent
thread or individual stop button. Stopping the thread ends its background work.

## Missing compared with the original

- Side chats and agents open in place of the conversation, not beside it: a connection follows one thread
  at a time. `sideThreadOpenTarget` has no effect.
- An agent inside the provider has no Stop. That needs `subagent.stop`, which our server does not have.
- Agents on another machine cannot be opened.
- "Add to chat" merges the side chat into the parent's next message. The original puts it into the draft,
  where it can be removed again. "Delete side chat" is in the thread's menu only.
- A list above the composer has at most 18 lines, and fewer in a low window. The rest is in the timeline.
- After "Merge back", Back does not lead to the fork.
