import { buildAccept, buildReject, type Thread } from "@zettel/marginalia";
import { blockedDeleteRefusal, blockedDeletes } from "@zettel/collaboration";
import type { Allocator } from "@zettel/model";
import type { Editor } from "@zettel/editor";

export const suggestionStyles = (doc: Document): HTMLLinkElement => {
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = "./suggestions.css";
  link.dataset["shellSuggestions"] = "";
  doc.head.append(link);
  return link;
};

/** The document keeps its current reading; the comparison belongs to the conversation. */
export const paintSuggestionDoors = (editor: Editor, host: HTMLElement, threads: readonly Thread[], open: (handles: readonly string[]) => void): void => {
  host.querySelectorAll(".suggestion-door").forEach((node) => node.remove());
  const blocks = new Map<HTMLElement, string[]>();
  for (const thread of threads) {
    if (thread.proposal?.status !== "open" || thread.anchor === null) continue;
    const key = editor.blockHandleAt(thread.anchor.from);
    const block = key === null ? null : host.ownerDocument.getElementById(key);
    if (block === null || !host.contains(block)) continue;
    const handles = blocks.get(block) ?? [];
    handles.push(thread.handle);
    blocks.set(block, handles);
  }
  for (const [block, handles] of blocks) {
    const door = host.ownerDocument.createElement("a");
    door.className = "suggestion-door";
    door.tabIndex = 0;
    door.setAttribute("role", "button");
    door.setAttribute("contenteditable", "false");
    door.setAttribute("data-z-card-part", "true");
    door.textContent = `${handles.length} suggested ${handles.length === 1 ? "edit" : "edits"} · in the conversation →`;
    door.addEventListener("click", (event) => { event.stopPropagation(); open(handles); });
    door.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); open(handles); }
    });
    block.append(door);
  }
};

export const renderSuggestion = (
  editor: Editor, doc: Document, thread: Thread, versions: { original: string; proposed: string }, alloc: Allocator,
  originalOpen: Set<string>, onRefusal: (reason?: string) => void,
  decide: (thread: Thread, verb: "accept" | "reject", commit: () => void) => void,
): HTMLElement => {
  const proposal = thread.proposal!;
  const card = doc.createElement("section");
  card.className = "suggestion-card";
  card.dataset["shellSuggestionCard"] = thread.handle;
  card.dataset["marginMotionKey"] = `suggestion:${thread.handle}:${proposal.status}`;
  card.dataset["marginMotionState"] = "";
  card.setAttribute("aria-label", "Suggested edit");
  if (proposal.status !== "open") {
    const receipt = doc.createElement("p");
    receipt.className = `suggestion-decision${proposal.survives ? "" : " is-vanished"}`;
    receipt.textContent = `${proposal.status === "accepted" ? "Accepted" : "Rejected"} by ${proposal.decidedBy ?? "?"}`;
    if (!proposal.survives) receipt.append(proposal.status === "accepted"
      ? ", but the accepted text was since removed" : ", but the kept text was since removed");
    card.append(receipt);
    if (proposal.wording !== undefined) {
      const history = doc.createElement("details");
      history.className = "suggestion-original";
      const summary = doc.createElement("summary");
      summary.textContent = proposal.status === "accepted" ? "View change" : "View suggestion";
      history.append(summary);
      for (const [label, text] of [["Original", proposal.wording.original], ["Proposed", proposal.wording.proposed]]) {
        const paragraph = doc.createElement("p");
        const caption = doc.createElement("span");
        caption.className = "suggestion-history-label";
        caption.textContent = label!;
        paragraph.append(caption, text || "Empty passage.");
        history.append(paragraph);
      }
      card.append(history);
    }
    return card;
  }
  const head = doc.createElement("div");
  head.className = "suggestion-head";
  const label = doc.createElement("span");
  label.textContent = "Suggested wording";
  const pending = doc.createElement("span");
  pending.className = "suggestion-status";
  pending.textContent = "Pending";
  head.append(label, pending);
  const proposed = doc.createElement("p");
  proposed.className = "suggestion-proposed";
  proposed.textContent = versions.proposed || "Remove this passage.";
  const original = doc.createElement("details");
  original.className = "suggestion-original";
  original.open = originalOpen.has(thread.handle);
  original.addEventListener("toggle", () => {
    if (!original.isConnected) return;
    if (original.open) originalOpen.add(thread.handle); else originalOpen.delete(thread.handle);
  });
  const summary = doc.createElement("summary");
  summary.textContent = "Original";
  const originalText = doc.createElement("p");
  originalText.textContent = versions.original || "Empty passage.";
  original.append(summary, originalText);
  const actions = doc.createElement("div");
  actions.className = "suggestion-actions";
  const refusal = doc.createElement("p");
  refusal.className = "suggestion-refusal";
  refusal.setAttribute("role", "alert");
  refusal.hidden = true;
  for (const verb of ["accept", "reject"] as const) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = `suggestion-action${verb === "reject" ? " is-reject" : ""}`;
    button.dataset["toolbarTreatment"] = verb;
    button.textContent = verb === "accept" ? "Accept" : "Reject";
    button.addEventListener("click", () => {
      try {
        const txn = (verb === "accept" ? buildAccept : buildReject)(editor.doc, editor.agent, alloc, thread.handle);
        const blocked = blockedDeletes(editor.doc, txn);
        if (blocked.length > 0) throw new Error(blockedDeleteRefusal(blocked, verb));
        decide(thread, verb, () => editor.dispatchRoot(txn.ops));
        onRefusal();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        refusal.textContent = message;
        refusal.hidden = false;
        onRefusal(message);
      }
    });
    actions.append(button);
  }
  card.append(head, proposed, original, actions, refusal);
  return card;
};
