// Writes server/src/pulls/queries.blood from T3 Code's own GraphQL documents, so that both servers
// ask GitHub for the same fields. Run: node tools/github-queries.mjs T3CODE_CHECKOUT
import fs from "node:fs";
import path from "node:path";

const root = process.argv[2];
if (!root) throw new Error("usage: node tools/github-queries.mjs T3CODE_CHECKOUT");
const folder = path.join(root, "packages/source-control-github/src/server");
const files = ["pullRequestReads", "pullRequestListings", "pullRequestBatches", "pullRequestReviews", "pullRequestMutations", "sourceControlProvider", "stackActions", "issues"];
// Bodies that several aliases of one request repeat, each with variables of its own.
const batched = ["PullRequestSummaryWithStacks", "PullRequestStats", "PullRequestsByHead", "PullRequestWatchFingerprint", "PullRequestBranchAccess", "IssueSearch", "IssueSearchWithStatus"];

const parts = new Map();
for (const file of files) {
  const text = fs.readFileSync(path.join(folder, `${file}.graphql`), "utf8").replace(/^\s*#.*$/gm, "");
  for (const block of text.split(/^(?=(?:query|mutation|fragment) )/m)) {
    const name = /^(query|mutation|fragment) (\w+)/.exec(block);
    if (name) parts.set(name[2], { kind: name[1], text: block.replace(/\s+/g, " ").replace(/ ?([{}():,!=|]) ?/g, "$1").trim() });
  }
}
const needs = (text, seen = new Set()) => {
  for (const [, name] of text.matchAll(/\.\.\.(\w+)/g)) {
    if (name === "on" || seen.has(name)) continue;
    if (!parts.has(name)) throw new Error(`no fragment ${name}`);
    seen.add(name);
    needs(parts.get(name).text, seen);
  }
  return seen;
};
const whole = (text) => [text, ...[...needs(text)].map((name) => parts.get(name).text)].join(" ");
// GitHub names no type unless asked, and an unknown reviewer or commenter is told by its type.
const typed = (text) => text.replace(/\b(author|requestedReviewer|mergedBy|headRepositoryOwner|node|parameters)((?:\([^)]*\))?(?:@include\([^)]*\))?)\{/g, "$1$2{__typename ").replace(/(\bnodes(?:\(ids:\$ids\))?)\{(?=\.\.\.)/g, "$1{__typename ");

const lines = [
  "/// The questions and orders for GitHub. Written by tools/github-queries.mjs from T3 Code's documents; do not edit.",
  "namespace t3.pulls",
  "",
  "/// One whole GraphQL document.",
  "fn document(name: str) -> str {",
  "    match name {",
];
for (const [name, part] of parts) {
  if (part.kind === "fragment" || /Legacy|Enterprise/.test(name)) continue;
  const text = typed(whole(part.text));
  if (text.includes('"#')) throw new Error(`${name} cannot be quoted`);
  lines.push(`        "${name}" => r#"${text}"#`);
}
lines.push('        _ => ""', "    }", "}", "", "/// What each part of a request for many things at once repeats, and the fragments it needs.", "fn batch(name: str) -> (str, str) {", "    match name {");
for (const name of batched) {
  const text = parts.get(name).text.replace("@include(if:$mergeQueue)", "");
  const body = text.slice(text.indexOf("{") + 1, -1);
  lines.push(`        "${name}" => (r#"${typed(body)}"#, r#"${typed([...needs(body)].map((n) => parts.get(n).text).join(" "))}"#)`);
}
lines.push('        _ => ("", "")', "    }", "}", "");
fs.writeFileSync("server/src/pulls/queries.blood", lines.join("\n"));
console.log(`${lines.length} lines`);
