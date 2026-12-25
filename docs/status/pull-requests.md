# Pull requests: client status

The panel for a thread's pull requests, in the code that the desktop app and the web client share.
Checked on 2026-12-24 against our own server with stand-ins for `gh`, `claude` and `codex`. Nothing here was
ever tried against the real GitHub.

- `desktop/src/model/pulls.blood`: what the screens get and what they can ask for.
- `desktop/src/client/pulls.blood`: links, reading, the folder's state, and the git work. Tests beside it.
- `desktop/src/shell/pulls.blood` and `pulls_view.blood`: the panel, its menu and its commands. Tests beside them.
- `desktop/src/shell/pull_writes.blood`: comments, reviews, merges and what else is written to the host.
- `desktop/src/shell/remarks.blood`: the one box for text and where it is, replies, remarks on lines, and keeping what
  was begun. The numbers that can be pressed are in `desktop/src/chat/diffs.blood`.

```sh
. tools/dev-env.sh f3
web/build out/client
STEPS=$PWD/web/steps_pulls.mjs web/check.sh /ABSOLUTE/t3 48902 out/pulls out/client    # "Live", 36 s
STEPS=$PWD/web/steps_pull_writes.mjs web/check.sh /ABSOLUTE/t3 48919 out/pull-writes out/client    # "Live", 55 s
out/t3desktop --headless-render "$PWD/x.png" --state pulls    # also pulls-none pulls-branch pulls-narrow pull pull-files
                                                              # pull-line pull-lines pull-reply
```

The steps make their own home, search path, sign-in and repositories (`tools/stand-ins.mjs`), so no real
account can be reached even when a stand-in is missing.

## What there is

| What | Checked how |
| --- | --- |
| The button in the header, "Open pull requests" in the palette, and the panel on the right with the thread's pull requests: title, branch, state, checks, review, conflicts, size | Live |
| Linking by address; opening on the host, copying the address, unlinking, waking the agent on news | Linking live; the rest in tests |
| Reading one: description, checks, reviewers, labels, commits, conversation with remarks on lines | Live, except the conversation, which has tests |
| Its changes, in the diff panel, a page of files at a time | Live; pages in tests |
| Discard old responses on refresh or reopen. Verify the head for every review and both revisions for remarks on lines. | Client and headless panel tests, local stand-in for the host. No live verification of the new diff fields. |
| Making one: commits what is open, onto a new branch when on the default one, pushes and creates | Live: one order, on its own pushed branch, linked to the thread |
| An open pull request is brought up to date with "Push" | Tests |
| Nothing is sent twice: not after a double press, a lost socket or a reload. A lost answer is said to be unknown | Tests; the reload live |
| The branch or the changes differ from what was on screen: nothing is done, and the panel says so | Tests |
| A comment, or a review that comments, approves or asks for changes. Only the verdicts the host allows this person are there | Live |
| A reply to a remark, under its conversation. "Read and reply" leads there from the changes | Live; the way from the changes in tests |
| Remarks on lines: a press on a line's number in the changes opens a box below them. They wait, marked in the changes and listed above the review, and go out with it in one piece | Live |
| A begun comment, reply or remark is kept when the panel, the page or the app closes, for 30 days | Live in the page; tests |
| Merging and auto-merge, in the ways the repository allows. The project's own setting comes first | Live |
| Ready for review, back to draft, closing, reopening, leaving a merge queue | Tests |
| Running the failed checks again, with the names of those that did not start. Only shown when the server says it can (`capabilities.rerunChecks`) | Live |
| New commits came in: nothing is reviewed or merged until "Load new commits" was pressed | Live |

It shows when the server announces `threadPullRequests`.

## What is written, and when

Every write needs a press of its own, and goes out once. A comment or review has the repository, the number and the
commit beside its button, which names the number too; Enter in the box is only a new line. Everything else asks first in a
dialog that names repository and number, with the focus on Cancel. Reviews and merges carry the commit that was read
(`expectedHeadSha`), and the server refuses them when the host has another. While one order is under way no other goes
out. When the connection drops before the answer, the panel says that it may have gone through, and reads the pull
request again. The text of a comment stays until the host has taken it.

"Refresh" asks the server to forget first and reads only after its answer; asked together, a busy server answered from
what it knew before. After an order the panel offers no other one until the host was read again, because what it knows is older than the
order. It says "Reading it again…" meanwhile, and a menu that is open gets the new entries by itself. The live steps
make the host slow at that point.

A remark on a line belongs to the base and head that were on screen together. A change to either revision
can move its position. The panel keeps old remarks and those saved without a base for copying or removal.
The review button remembers the pull request, verdict and both displayed revisions. It ignores delayed
presses if any of them changed.
Plain comments and replies stay independent of these revisions. The desktop saves drafts in `bloodcode-drafts.json`.
The browser uses its own storage.

The desktop asks for each page with `expectedHeadSha`. The server checks both revisions before looking
in the cache, compares the two commit IDs for the whole diff, and replies with `headSha` and `baseSha`. For large changes it reads
the numbered list of files instead. That endpoint takes no revision, so the server checks both commits
before and after each read and includes the base in the next cursor. A change and immediate reversal
during that one read could escape detection. Requests without `expectedHeadSha` keep the old response
shape. Changes from servers that omit either revision remain readable, with line reviews disabled.

Every review requires `expectedHeadSha`. A review with inline remarks also carries `expectedBaseSha`.
The server checks both against the host read immediately before submission. The host accepts a commit
ID for the head only, so a change of base between that check and the write remains possible.

For MCP reviews, call `pull_request_read` with `"include":["diff"]`. Pass the returned `headSha` as
`expectedHeadSha` to `pull_request_review` for every verdict. For line comments, also pass `baseSha`
as `expectedBaseSha`. Reading later pages and locating comments both check the same two revisions.

## Missing compared with the original

- Remarks on several lines at once; the text of a conversation inside the changes (its line has a mark, and a button
  leads to it); suggested changes; writing with a preview; `@` and `#` in a comment.
- Resolving conversations; asking for reviewers; editing the title, the text and labels; updating the
  branch from its base; deleting the branch afterwards. The server has them.
- A pull request in a stack is not merged from here: the server would merge the ones below it too, so the panel says so.
- The way to merge that was picked last is remembered until the app closes; the original keeps it.
- Stacks. The list of all pull requests and the issues are pages of their own, see [shell.md](shell.md).
- The sidebar's mark on threads with a pull request does not open the panel.
- Text in the panel cannot be selected. Addresses in it can be opened.
- Pictures in a description show as links.
- Hosts other than GitHub: links to them are kept and shown, but the server cannot read them.
- On the phone the panel does not exist, and the changes could not be fetched there: its bridge takes no job
  that posts text.
