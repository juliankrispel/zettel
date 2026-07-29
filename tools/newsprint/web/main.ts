import { type Allocator } from "@zettel/model";
import { createEditor, type Editor } from "@zettel/editor";
import { matchHeadingBinding } from "../../../packages/editor/src/keybindings.ts";
import { Client } from "../../collab-proto/src/client-core.ts";
import { nextCounterFor } from "../../collab-proto/src/doc-dir.ts";
import { txnFromJson, txnOf, rangeStart } from "../../collab-proto/src/txn-io.ts";
import { createCommitScheduler } from "./commit-scheduler.ts";

// The newsprint surface: doc-agnostic, ONE continuous @zettel/editor mount over the WHOLE
// record -- no data-pos regions, no comments/glosses/marginalia/presence/mention-menu/publish
// pipeline/golden gate (those are homepage-specific organs this surface deliberately does not
// carry -- M1's scope is the blank page: type, and heading keybindings). Wired to the same
// butler transport every other agent uses (GET /doc, GET /txns, POST /txn, SSE /events).

// A blank query param (`?agent=`, the trailing-`=` form) is not null -- see homepage's own
// `nonBlank` for the same reasoning: an empty identity must fall back the same way an absent
// param already does, not silently connect to the butler as anonymous.
const nonBlank = (s: string | null): string | null => (s !== null && s.trim() !== "" ? s : null);
const params = new URLSearchParams(location.search);
const BUTLER = params.get("butler") ?? "http://127.0.0.1:4321";
const AGENT = nonBlank(params.get("agent"));
if (AGENT === null) {
  document.body.textContent = "newsprint: missing ?agent= parameter";
  throw new Error("newsprint: missing ?agent= parameter");
}

const $ = (id: string) => document.getElementById(id)!;

const asFiles = (txns: readonly { name: string; content: unknown }[]) =>
  txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));

// The SAME causal order the Store/doc-dir.ts replay by (seq, then agent, then the batch's
// first counter) -- a batch of remote files must be applied to the live editor IN THIS ORDER,
// or its doc could diverge from a re-derivation of the full doc. Mirrors tools/homepage/web/
// main.ts's own compareOrder.
const compareOrder = (a: { json: string }, b: { json: string }): number => {
  const ea = txnFromJson(a.json), eb = txnFromJson(b.json);
  return ea.seq !== eb.seq ? ea.seq - eb.seq
    : ea.agent < eb.agent ? -1 : ea.agent > eb.agent ? 1
      : rangeStart(ea.range) - rangeStart(eb.range);
};

let client: Client | null = null;
let editor: Editor | null = null;

// ---- transport (same butler as every agent) --------------------------------
const post = async (file: { name: string; json: string }): Promise<void> => {
  const res = await fetch(`${BUTLER}/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });
  if (!res.ok && res.status !== 409) console.error("POST /txn", res.status, await res.text());
};

const refresh = async (): Promise<void> => {
  if (!client || !editor) return;
  const body = (await (await fetch(`${BUTLER}/txns`)).json()) as { txns: { name: string; content: unknown }[] };
  const known = new Set(client.files().map((f) => f.name));
  const fresh = asFiles(body.txns).filter((f) => !known.has(f.name));
  if (fresh.length === 0) return;
  client.integrate(fresh); // fold every remote txn into the full doc first (caller-sync contract)
  fresh.sort(compareOrder);
  for (const f of fresh) editor.applyExternal(txnOf(txnFromJson(f.json)));
};

// `?as=` is how this tab appears in the butler's presence roster.
const connect = (): void => {
  const es = new EventSource(`${BUTLER}/events?as=${encodeURIComponent(AGENT)}`);
  es.addEventListener("txn", () => void refresh());
};

// A per-call counting allocator seeded from the append-only ledger's own filenames
// (doc-dir.ts's `nextCounterFor`, never a doc walk) -- the ONLY safe way to mount
// `createEditor` with `agent: AGENT` over a doc that may already carry txns authored
// under that same agent (a reconnecting seat). Passing no `alloc` here would restart
// this session's local counter at 1 and collide with the loaded doc's existing
// same-agent ids (see @zettel/editor's createEditor doc comment).
const seatAllocator = (agent: string, names: readonly string[]): Allocator => {
  let next = nextCounterFor(names, agent);
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ })),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
  };
};

const load = async (): Promise<void> => {
  const body = (await (await fetch(`${BUTLER}/doc`)).json()) as { base: unknown; txns: { name: string; content: unknown }[] };
  const files = asFiles(body.txns);
  client = new Client(AGENT, JSON.stringify(body.base), files);

  $("masthead").textContent = AGENT;

  const alloc = seatAllocator(AGENT, client.files().map((f) => f.name));
  editor = createEditor({ agent: AGENT, doc: client.doc, alloc }).mount($("editor"));

  // Local commits -> fold into the client's own doc/wire ledger, then POST -- coalesced by
  // the commit-scheduler (M1 acceptance amendment; see commit-scheduler.ts's own doc
  // comment for the full rationale/verification). `client` is captured non-null here (this
  // closure only runs after `client = new Client(...)` above).
  const scheduler = createCommitScheduler({
    commitLocal: (txn) => client!.commitLocal(txn),
    post: (file) => void post(file),
  });
  editor.onCommit((txn, meta) => scheduler.onCommit(txn, meta));

  // Composition safety (gate 4): tracked independently of mount's own internal composition
  // gate, which the public Editor surface doesn't expose. compositionstart/compositionend
  // BUBBLE (unlike blur), so listening on the same host element mount() just wired its own
  // (non-exposed) composition listeners to is enough. Registered AFTER `.mount()` above, so
  // for the SAME element + SAME event, the DOM fires same-element listeners in registration
  // order: mount's own compositionend handler (which commits the composed run, landing it in
  // the scheduler's pending queue via onCommit) always runs before this one.
  $("editor").addEventListener("compositionstart", () => scheduler.setComposing(true));
  $("editor").addEventListener("compositionend", () => scheduler.setComposing(false));

  // blur does not bubble -- capture on `document` catches it on its way down to whatever
  // element actually lost focus, same pattern the amendment calls for.
  document.addEventListener("blur", () => scheduler.flush(), { capture: true });

  // Heading keybindings (Task 20's matchHeadingBinding): Cmd/Ctrl+Alt+0/1/2.
  document.addEventListener("keydown", (e) => {
    const b = matchHeadingBinding(e);
    if (!b || !editor) return;
    e.preventDefault();
    editor.setBlockType(b.type);
  });
};

void load().then(connect);
