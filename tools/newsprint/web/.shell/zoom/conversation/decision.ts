import { renderSuggestionDiff } from "./suggestion-diff.ts";
// Suggestions use the editor's commit door, with the same whole-write guard as other deletes.
import type { Editor } from "@zettel/editor";
import { parsePositionId, type Allocator } from "@zettel/model";
import { buildAccept, buildReject, type Thread } from "@zettel/marginalia";
import { blockedDeleteRefusal, blockedDeletes } from "@zettel/collaboration";

export const decideSuggestion = (editor: Editor, alloc: Allocator, handle: string, verb: "accept" | "reject"): void => {
  const txn = (verb === "accept" ? buildAccept : buildReject)(editor.doc, editor.agent, alloc, handle);
  const blocked = blockedDeletes(editor.doc, txn);
  if (blocked.length > 0) throw new Error(blockedDeleteRefusal(blocked, verb));
  editor.dispatchRoot(txn.ops);
};

export const renderDecision = (
  doc: Document, thread: Thread, versions: { original: string; proposed: string },
  decide?: (handle: string, verb: "accept" | "reject") => void,
  reason?: string,
): HTMLElement => {
  const proposal = thread.proposal!;
  const section = doc.createElement("section");
  section.className = "zoom-decision";
  section.setAttribute("aria-label", "Suggested wording");
  section.dataset["status"] = proposal.status;
  const attribution = `suggested by ${parsePositionId(thread.handle).agent}`;
  if (proposal.status !== "open") {
    section.textContent = `${attribution} · ${proposal.status} by ${proposal.decidedBy ?? "?"}`;
    return section;
  }
  const author = doc.createElement("p");
  author.className = "zoom-suggestion-author";
  author.textContent = attribution;
  section.append(author);
  if (reason) {
    const answer = doc.createElement("p");
    answer.className = "zoom-suggestion-reason";
    answer.textContent = reason;
    section.append(answer);
  }
  if (proposal.wording !== undefined && versions.original !== proposal.wording.original) {
    const stale = doc.createElement("p");
    stale.className = "zoom-suggestion-stale";
    stale.textContent = "Stale — the wording has changed since this was suggested. Reject it or request a new suggestion.";
    section.append(stale);
  }
  section.append(renderSuggestionDiff(doc, versions));
  const refusal = doc.createElement("p");
  refusal.className = "zoom-suggestion-refusal";
  refusal.setAttribute("role", "alert");
  refusal.hidden = true;
  for (const verb of ["accept", "reject"] as const) {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = `zoom-decision-${verb}`;
    button.textContent = verb === "accept" ? "Accept" : "Reject";
    button.disabled = decide === undefined;
    button.addEventListener("click", () => {
      try { decide?.(thread.handle, verb); }
      catch (error) {
        refusal.textContent = error instanceof Error ? error.message : String(error);
        refusal.hidden = false;
      }
    });
    section.append(button);
  }
  section.append(refusal);
  return section;
};

export interface AttachedSuggestion {
  readonly thread: Thread;
  readonly versions: { original: string; proposed: string };
  readonly reason?: string | undefined;
}

export const renderSuggestionGroup = (
  doc: Document, suggestions: readonly AttachedSuggestion[],
  decide?: (handle: string, verb: "accept" | "reject") => void,
): HTMLElement => {
  const group = doc.createElement("section");
  group.className = "zoom-suggestions";
  const title = doc.createElement("h3");
  title.textContent = `${suggestions.length} suggested ${suggestions.length === 1 ? "edit" : "edits"}`;
  group.setAttribute("aria-label", title.textContent);
  group.append(title);
  for (const { thread, versions, reason } of suggestions) {
    const row = renderDecision(doc, thread, versions, decide, reason);
    row.dataset["proposal"] = thread.handle;
    const label = doc.createElement("h4");
    const words = (versions.original || versions.proposed).trim().replace(/\s+/g, " ");
    label.textContent = `${words.slice(0, 60)}${words.length > 60 ? "…" : ""} · ${thread.proposal!.status}`;
    row.prepend(label);
    group.append(row);
  }
  return group;
};
