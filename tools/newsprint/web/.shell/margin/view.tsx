/** @jsxImportSource preact */
import { bindAttachmentStatus } from "@zettel/island-figure";
import { blocksToHtml, type Reply, type Thread } from "@zettel/marginalia";
import { parsePositionId } from "@zettel/model";
import { createContext, h, render, type ComponentChildren } from "preact";
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { formatClaimedTime } from "../../attribution.ts";

export interface MarginTurn {
  readonly reply: Reply | null;
  readonly depth: 0 | 1;
  readonly retractedBy?: string;
}

export interface MarginGroup {
  readonly key: string;
  readonly threads: readonly Thread[];
}

export interface ComposerState {
  readonly pendingGrants: readonly string[];
  readonly sending: boolean;
}

export interface MarginViewProps {
  readonly self: string;
  readonly recordThreads: readonly Thread[];
  readonly anchoredGroups: readonly MarginGroup[];
  readonly footerThreads: readonly Thread[];
  readonly openThread: string | null;
  readonly replyOpen: string | null;
  readonly composeOpen: boolean;
  readonly footerOpen: boolean;
  readonly fanned: ReadonlySet<string>;
  readonly owed: ReadonlySet<string>;
  readonly expandedThreads: ReadonlySet<string>;
  readonly proposalParents: ReadonlyMap<string, string>;
  readonly allThreads: readonly Thread[];
  readonly versions: ReadonlyMap<string, { readonly original: string; readonly proposed: string }>;
  readonly originalOpen: ReadonlySet<string>;
  readonly now: number;
  readonly claimedTime: (handle: string) => number | undefined;
  readonly turns: (thread: Thread) => readonly MarginTurn[];
  readonly renderOptions: (thread: Thread, reply: Reply) => Parameters<typeof blocksToHtml>[1];
  readonly isQuestion: (thread: Thread, reply: Reply) => boolean;
  readonly attachComposer: (
    form: HTMLFormElement,
    input: HTMLTextAreaElement,
    cancel: HTMLAnchorElement,
    kind: "compose" | "reply",
    handle: string | null,
    paint: (state: ComposerState) => void,
  ) => () => void;
  readonly onComposeOpen: () => void;
  readonly onReplyOpen: (handle: string, opener?: HTMLElement) => void;
  readonly onThread: (thread: Thread, inFooter: boolean) => void;
  readonly onResolve: (thread: Thread) => void;
  readonly onHistory: (handle: string) => void;
  readonly onFan: (handles: readonly string[], focused: boolean) => void;
  readonly onFooterToggle: (open: boolean) => void;
  readonly onAssociate: (handle: string, associated: boolean) => void;
  readonly onSuggestion: (thread: Thread, verb: "accept" | "reject") => string | null;
  readonly onSuggestionOriginal: (handle: string, open: boolean) => void;
  readonly fieldRef: (node: HTMLDivElement | null) => void;
  readonly groupRef: (key: string, node: HTMLDivElement | null) => void;
}

const ViewContext = createContext<MarginViewProps>(null!);
const element = (tag: string, className: string, children?: ComponentChildren, attrs: Record<string, unknown> = {}) =>
  h(tag, { ...attrs, className }, children);

const oneLine = (text: string, width = 88): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
};

const passageGone = (thread: Thread): boolean => thread.scope === "anchored"
  && (thread.anchor === null || thread.anchor.from === thread.anchor.to);

const liveReplies = (thread: Thread): readonly Reply[] => thread.replies.filter((reply) => !reply.deleted);

const Action = ({ className, children, onClick, onKeyDown, ...attrs }: {
  readonly className: string;
  // Optional, matching Preact's own Attributes shape: every call site here passes children via
  // h()'s rest args rather than a `children` prop key, and Preact only merges those into props
  // at runtime -- the h() overloads type-check the props object on its own, so a *required*
  // children field here made every rest-arg call site a false positive (TS2769: "missing
  // children"), not a real bug.
  readonly children?: ComponentChildren;
  readonly onClick?: (event: MouseEvent) => void;
  readonly onKeyDown?: (event: KeyboardEvent) => void;
  readonly [key: string]: unknown;
}) => h("a", { ...attrs, className, role: "button", tabIndex: 0, onClick,
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      (event.currentTarget as HTMLElement).click();
    } else onKeyDown?.(event);
  },
}, children);

const Byline = ({ author, self, claimedTime }: {
  readonly author: string;
  readonly self: string;
  readonly claimedTime: { readonly text: string; readonly exact: string; readonly dateTime?: string };
}) => element("div", "margin-byline", [
  element("span", `margin-seat${author === self ? " is-self" : ""}`, author),
  element("time", "margin-time", claimedTime.text, { title: claimedTime.exact, dateTime: claimedTime.dateTime }),
]);

const Composer = ({ kind, handle, attach }: {
  readonly kind: "compose" | "reply";
  readonly handle: string | null;
  readonly attach: MarginViewProps["attachComposer"];
}) => {
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef<HTMLAnchorElement>(null);
  const [state, paint] = useState<ComposerState>({ pendingGrants: [], sending: false });
  useLayoutEffect(() => attach(form.current!, input.current!, cancel.current!, kind, handle, paint), [kind, handle]);
  const pending = state.pendingGrants.length > 0;
  const seats = new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(state.pendingGrants);
  const compose = kind === "compose";
  return h("form", {
    ref: form,
    className: `${compose ? "margin-compose-form" : "margin-reply-form"}${pending ? " has-pending-grant" : ""}`,
    "data-margin-motion-key": compose ? undefined : `reply:${handle}`,
  }, [
    h("textarea", {
      ref: input,
      className: compose ? "margin-compose-input" : "margin-reply-input",
      rows: compose ? 4 : 3,
      readOnly: state.sending,
      "aria-label": compose ? "Write to this document" : "Reply to thread",
      placeholder: compose ? "Write to this document — @ a seat" : "Reply…",
    }),
    pending ? element("p", "margin-grant-note", `${seats} ${state.pendingGrants.length === 1 ? "is" : "are"} not yet granted on this document. Sending grants them — a signed act under your seat, revocable from the staff page.`) : null,
    element("div", "margin-form-actions", [
      h(Action, { className: compose ? "margin-send" : "margin-reply", "aria-disabled": state.sending,
        onClick: () => { if (!state.sending) form.current?.requestSubmit(); } }, pending ? "Grant and send" : compose ? "Send" : "Send reply"),
      h("a", { ref: cancel, className: "margin-cancel", role: "button", tabIndex: 0,
        onKeyDown: (event: KeyboardEvent) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            (event.currentTarget as HTMLElement).click();
          }
        },
      }, "Cancel"),
    ]),
  ]);
};

const Suggestion = ({ thread, versions }: {
  readonly thread: Thread;
  readonly versions: { readonly original: string; readonly proposed: string };
}) => {
  const props = useContext(ViewContext);
  const proposal = thread.proposal!;
  const [refusal, setRefusal] = useState("");
  if (proposal.status !== "open") return element("section", "suggestion-card", [
    element("p", `suggestion-decision${proposal.survives ? "" : " is-vanished"}`, [
      `${proposal.status === "accepted" ? "Accepted" : "Rejected"} by ${proposal.decidedBy ?? "?"}`,
      proposal.survives ? null : proposal.status === "accepted"
        ? ", but the accepted text was since removed" : ", but the kept text was since removed",
    ]),
    proposal.wording === undefined ? null : element("details", "suggestion-original", [
      h("summary", {}, proposal.status === "accepted" ? "View change" : "View suggestion"),
      h("p", {}, [element("span", "suggestion-history-label", "Original"), proposal.wording.original || "Empty passage."]),
      h("p", {}, [element("span", "suggestion-history-label", "Proposed"), proposal.wording.proposed || "Empty passage."]),
    ]),
  ], { "data-shell-suggestion-card": thread.handle, "data-margin-motion-key": `suggestion:${thread.handle}:${proposal.status}`,
    "data-margin-motion-state": "", "aria-label": "Suggested edit" });
  return element("section", "suggestion-card", [
    element("div", "suggestion-head", [h("span", {}, "Suggested wording"), element("span", "suggestion-status", "Pending")]),
    element("p", "suggestion-proposed", versions.proposed || "Remove this passage."),
    element("details", "suggestion-original", [h("summary", {}, "Original"), h("p", {}, versions.original || "Empty passage.")], {
      open: props.originalOpen.has(thread.handle),
      onToggle: (event: Event) => props.onSuggestionOriginal(thread.handle, (event.currentTarget as HTMLDetailsElement).open),
    }),
    element("div", "suggestion-actions", (["accept", "reject"] as const).map((verb) => h("button", {
      key: verb, type: "button", className: `suggestion-action${verb === "reject" ? " is-reject" : ""}`,
      "data-toolbar-treatment": verb, onClick: () => setRefusal(props.onSuggestion(thread, verb) ?? ""),
    }, verb === "accept" ? "Accept" : "Reject"))),
    element("p", "suggestion-refusal", refusal, { role: "alert", hidden: refusal === "" }),
  ], { "data-shell-suggestion-card": thread.handle, "data-margin-motion-key": `suggestion:${thread.handle}:${proposal.status}`,
    "data-margin-motion-state": "", "aria-label": "Suggested edit" });
};

const ThreadRow = ({ thread, inFooter = false, holderRef }: {
  readonly thread: Thread;
  readonly inFooter?: boolean;
  readonly holderRef?: (node: HTMLDivElement | null) => void;
}) => {
  const props = useContext(ViewContext);
  const replies = liveReplies(thread);
  const latest = replies.at(-1);
  const excerpt = thread.scope === "anchored"
    ? oneLine(passageGone(thread) ? "the passage is gone" : props.versions.get(thread.handle)!.original)
    : oneLine(latest?.text ?? "No turns yet");
  const open = props.openThread === thread.handle;
  const waiting = props.owed.has(thread.handle);
  return h("div", { ref: holderRef, className: "margin-row-holder",
    "data-margin-row": thread.scope === "anchored" && !inFooter ? thread.handle : undefined,
    "data-margin-motion-key": `thread:${thread.handle}`,
  }, [element("div", "margin-passage-row", [h("button", { type: "button", className: `margin-row${thread.resolved ? " is-resolved" : ""}`,
      "data-thread": thread.handle,
      "aria-label": `${thread.scope === "record" ? "Thread to this document" : "Thread in the text"}: ${excerpt}`
        + (thread.resolved ? ", resolved" : "") + (waiting ? ", waiting on you" : ""),
      "aria-expanded": open,
      onClick: () => props.onThread(thread, inFooter),
    }, [
      element("span", "margin-row-copy", [
        element("span", "margin-row-text", excerpt),
        latest === undefined ? null : element("span", `margin-seat${latest.author === props.self ? " is-self" : ""}`, latest.author),
      ]),
      element("span", "margin-row-count", String(replies.length)),
      element("span", "margin-chevron", open ? "⌄" : "›", { "aria-hidden": "true" }),
    ]), waiting ? h(Action, { className: "margin-waiting", "data-thread": thread.handle,
      onClick: (event: MouseEvent) => props.onReplyOpen(thread.handle, event.currentTarget as HTMLElement),
    }, "waiting on you") : null]), open ? h(Card, { thread }) : null]);
};

const RichBody = ({ html }: { readonly html: string }) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    bindAttachmentStatus(ref.current);
    for (const mention of ref.current!.querySelectorAll<HTMLElement>(".mention[style]")) mention.removeAttribute("style");
  }, [html]);
  return h("div", { ref, className: "margin-turn-body", dangerouslySetInnerHTML: { __html: html } });
};

const Turn = ({ thread, row, first, suggestion }: {
  readonly thread: Thread;
  readonly row: MarginTurn;
  readonly first: boolean;
  readonly suggestion?: Thread;
}) => {
  const props = useContext(ViewContext);
  const classes = `margin-turn${row.depth === 1 ? " is-branch" : ""}${first ? " is-first" : ""}`;
  if (row.reply === null) return element("article", `${classes} is-retracted`,
    row.retractedBy === undefined ? "A reply was retracted." : `A reply was retracted by ${row.retractedBy}.`, {
      "data-audit-row": row.depth === 1 ? "33" : undefined,
      "data-margin-motion-key": `turn:${thread.handle}:opening`,
    });
  const claim = props.claimedTime(row.reply.handle);
  const time = formatClaimedTime(claim, props.now);
  const question = props.isQuestion(thread, row.reply);
  return element("article", `${classes}${question ? " is-question" : ""}`, [
    h(Byline, { author: row.reply.author, self: props.self,
      claimedTime: { ...time, ...(claim === undefined ? {} : { dateTime: time.exact }) } }),
    h(RichBody, { html: blocksToHtml(row.reply.blocks, props.renderOptions(thread, row.reply)) }),
    suggestion === undefined ? null : h(Suggestion, { thread: suggestion,
      versions: props.versions.get(suggestion.handle)! }),
  ], {
    "data-audit-row": question ? "34" : row.depth === 1 ? "33" : undefined,
    "data-reply": row.reply.handle,
    "data-margin-motion-key": `turn:${row.reply.handle}`,
  });
};

const Card = ({ thread }: { readonly thread: Thread }) => {
  const props = useContext(ViewContext);
  let hovered = false;
  let focused = false;
  const sync = () => props.onAssociate(thread.handle, hovered || focused);
  const bindAssociation = (card: HTMLElement | null): void => {
    if (card === null) return;
    card.onmouseenter = () => { hovered = true; sync(); };
    card.onmouseleave = () => { hovered = false; sync(); };
  };
  const fullText = props.versions.get(thread.handle)!.original.trim();
  const excerpt = oneLine(fullText);
  const rows = props.turns(thread);
  const suggestionReplies = new Map(props.allThreads.flatMap((suggestion) =>
    props.proposalParents.get(suggestion.handle) === thread.handle && suggestion.proposal?.conversation?.reply !== undefined
      ? [[suggestion.proposal.conversation.reply, suggestion] as const] : []));
  const contracted = new Set([0, rows.length - 1]);
  rows.forEach((row, index) => { if (row.reply !== null && suggestionReplies.has(row.reply.handle)) contracted.add(index); });
  const hidden = Math.max(0, rows.length - contracted.size);
  const expanded = props.expandedThreads.has(thread.handle);
  const visible = rows.filter((_, index) => expanded || contracted.has(index));
  const first = visible[0];
  const grouped: (MarginTurn | MarginTurn[])[] = [];
  for (const row of visible.slice(1)) {
    const last = grouped.at(-1);
    if (row.depth === 1 && Array.isArray(last)) last.push(row);
    else grouped.push(row.depth === 1 ? [row] : row);
  }
  const turn = (row: MarginTurn, first = false) => h(Turn, { key: row.reply?.handle ?? `${thread.handle}:opening`,
    thread, row, first, suggestion: row.reply === null ? undefined : suggestionReplies.get(row.reply.handle) });
  const history = hidden === 0 ? null : h(Action, { className: "margin-turns-disclose",
    "data-margin-motion-key": `history:${thread.handle}`, "data-thread-history": thread.handle,
    onClick: () => props.onHistory(thread.handle),
  }, expanded ? `Hide ${hidden} earlier ${hidden === 1 ? "turn" : "turns"}` : `Show ${hidden} hidden ${hidden === 1 ? "turn" : "turns"}`);
  const turns = rows.length === 0 ? null : element("div", "margin-turns", [
    first === undefined ? null : turn(first, true),
    history,
    ...grouped.map((group) => Array.isArray(group) ? element("div", "margin-branch", [
      element("span", "margin-branch-rail", undefined, { "aria-hidden": "true" }),
      element("div", "margin-branch-turns", group.map((row) => turn(row))),
    ]) : turn(group)),
  ]);
  const proposal = thread.proposal === undefined ? null : rows.length === 0
    ? element("div", "margin-turn", [
      h(Byline, { author: parsePositionId(thread.handle).agent, self: props.self,
        claimedTime: (() => {
          const time = props.claimedTime(thread.handle);
          const claim = formatClaimedTime(time, props.now);
          return { ...claim, ...(time === undefined ? {} : { dateTime: claim.exact }) };
        })(),
      }),
      h(Suggestion, { thread, versions: props.versions.get(thread.handle)! }),
    ])
    : h(Suggestion, { thread, versions: props.versions.get(thread.handle)! });
  const reply = props.replyOpen === thread.handle
    ? h(Composer, { kind: "reply", handle: thread.handle, attach: props.attachComposer })
    : h("button", { type: "button", className: "margin-reply-input margin-reply-door", "data-thread": thread.handle,
      "aria-label": "Reply to this conversation", onClick: () => props.onReplyOpen(thread.handle),
      onKeyDown: (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); } },
    }, "Reply…");
  return h("article", { ref: bindAssociation, className: "margin-card", "data-thread": thread.handle,
    "data-margin-motion-key": `card:${thread.handle}`, "data-audit-row": "32", tabIndex: -1,
    onFocusIn: () => { focused = true; sync(); },
    onFocusOut: (event: FocusEvent) => { focused = event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget); sync(); },
  }, [
    element("header", "margin-card-head", [
      element("span", "margin-quote", thread.scope === "record" ? "to this document" : passageGone(thread)
        ? "the passage is gone" : excerpt ? `on “${excerpt}”` : "on this passage", { title: excerpt !== fullText ? fullText : undefined }),
    ]),
    turns,
    proposal,
    thread.resolved ? reply : element("div", "margin-exit", [
      props.owed.has(thread.handle) ? element("div", "margin-owed-line", [
        element("span", "margin-waiting", "waiting on you"),
        element("span", "margin-owed-exits", "— reply below, or resolve if this settles it"),
      ]) : null,
      element("div", "margin-exit-row", [
        reply,
        h(Action, { className: "margin-resolve", onClick: () => props.onResolve(thread) }, "Resolve"),
      ]),
    ]),
  ]);
};

const Group = ({ group }: { readonly group: MarginGroup }) => {
  const props = useContext(ViewContext);
  if (group.threads.length === 1) return h(ThreadRow, { thread: group.threads[0]!, holderRef: (node) => props.groupRef(group.key, node) });
  const expanded = group.threads.every((thread) => props.fanned.has(thread.handle))
    || group.threads.some((thread) => thread.handle === props.openThread);
  const samePassage = group.threads.every((thread) => {
    const first = group.threads[0]!;
    return thread.anchor === null ? first.anchor === null
      : first.anchor !== null && thread.anchor.from === first.anchor.from && thread.anchor.to === first.anchor.to;
  });
  return h("div", { ref: (node: HTMLDivElement | null) => props.groupRef(group.key, node), className: "margin-row-holder margin-cluster-holder",
    "data-margin-motion-key": `cluster:${group.threads.map((thread) => thread.handle).sort().join("+")}`,
  }, [
    h("button", { type: "button", className: "margin-cluster", "aria-expanded": expanded,
      onClick: (event: MouseEvent) => props.onFan(group.threads.map((thread) => thread.handle),
        (event.currentTarget as HTMLElement).ownerDocument.activeElement === event.currentTarget),
    }, [
      element("span", "margin-cluster-title", `${group.threads.length} threads ${samePassage ? "on this passage" : "here"}`),
      element("span", "margin-cluster-action", (group.threads.some((thread) => props.owed.has(thread.handle)) ? "one is waiting on you — " : "")
        + (expanded ? "fold them here" : "fan them out here")),
    ]),
    element("div", "margin-cluster-members", group.threads.map((thread) => h(ThreadRow, { key: thread.handle, thread })), { hidden: !expanded }),
  ]);
};

export const MarginView = (props: MarginViewProps) => {
  const resolved = props.footerThreads.filter((thread) => thread.resolved).length;
  const gone = props.footerThreads.length - resolved;
  const compose = props.composeOpen
    ? h(Composer, { kind: "compose", handle: null, attach: props.attachComposer })
    : h(Action, { className: "margin-compose-door", onClick: props.onComposeOpen,
      onKeyDown: (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); } },
    }, "Write to this document — @ a seat");
  const footer = props.footerThreads.length === 0 ? null : element("details", "margin-footer", [
    element("summary", "margin-footer-summary", [
      resolved > 0 ? `${resolved} resolved` : "",
      resolved > 0 && gone > 0 ? " · " : "",
      gone > 0 ? `${gone} whose passage is gone` : "",
    ], { "data-margin-motion-key": `footer-count:${resolved}:${gone}`, "data-margin-motion-state": "" }),
    element("div", "margin-rows", props.footerThreads.map((thread) => h(ThreadRow, { key: thread.handle, thread, inFooter: true }))),
  ], { "data-margin-motion-key": "footer", open: props.footerOpen,
    onToggle: (event: Event) => props.onFooterToggle((event.currentTarget as HTMLDetailsElement).open) });
  return h(ViewContext.Provider, { value: props }, [
    element("section", "margin-register margin-register-record", [
      element("h2", "margin-register-title", "TO THIS DOCUMENT"),
      compose,
      element("div", "margin-rows", props.recordThreads.map((thread) => h(ThreadRow, { key: thread.handle, thread }))),
    ]),
    element("div", "margin-anchored-field", props.anchoredGroups.map((group) => h(Group, { key: group.key, group })), { ref: props.fieldRef }),
    footer,
  ]);
};

export const renderMarginView = (host: HTMLElement, props: MarginViewProps): void => render(h(MarginView, props), host);
export const unmountMarginView = (host: HTMLElement): void => render(null, host);
