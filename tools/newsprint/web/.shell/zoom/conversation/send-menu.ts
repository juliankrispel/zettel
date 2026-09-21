// THE SEND CONTROL'S SECOND HALF: a caret beside Send, and behind it the two acts that end a
// conversation -- "Send and resolve" and "Resolve".
//
// RESOLVE MOVED HERE FROM THE FOOT ROW (Julian, 2026-09-21: "I think we should be able to reply
// and resolve at the same time... make the ui even quieter"). `foot.ts` used to argue that
// "resolving is not a way of writing" and kept the act on the row that states the debt. Finishing
// a conversation is usually the last thing you do WHILE replying to it, so the two now share one
// control: one click sends, the caret offers to send and finish, and the foot row keeps only the
// sentence that says what is owed.
//
// The caret is absent -- not disabled -- for a seat that may not resolve (`canResolve`), so the
// composer of someone who cannot finish this conversation is exactly the field and Send it was.
//
// Its shape follows `zoom/record-menu.ts`, the page's other menu: `aria-haspopup`, an `inert`
// sheet, Escape to close, a pointerdown elsewhere to dismiss WITHOUT activating what was clicked.

export interface SendMenuOptions {
  readonly host: HTMLElement;
  /** Send the draft, then finish the conversation once that write has landed. */
  readonly sendAndResolve: () => void;
  /** Finish the conversation, writing no reply. */
  readonly resolve: () => void;
  readonly win: Window;
}

export interface SendMenu {
  /** `offered` is `canResolve`; `hasDraft` decides whether the first act is worth offering. */
  render(state: { readonly offered: boolean; readonly hasDraft: boolean }): void;
  isOpen(): boolean;
  close(): boolean;
  destroy(): void;
}

export const mountSendMenu = (opts: SendMenuOptions): SendMenu => {
  const page = opts.host.ownerDocument;

  const trigger = page.createElement("button");
  trigger.type = "button";
  trigger.className = "zoom-composer-more";
  // A glyph with a name: the caret is the affordance, the label is what it opens.
  trigger.textContent = "⌄";
  trigger.setAttribute("aria-label", "More ways to send");
  trigger.setAttribute("aria-haspopup", "menu");
  trigger.setAttribute("aria-expanded", "false");
  trigger.hidden = true;

  const sheet = page.createElement("div");
  sheet.className = "zoom-composer-menu";
  sheet.setAttribute("role", "menu");
  sheet.hidden = true;
  sheet.inert = true;

  const itemFor = (act: "send-resolve" | "resolve", text: string): HTMLButtonElement => {
    const button = page.createElement("button");
    button.type = "button";
    button.className = "zoom-composer-menu-item";
    button.dataset["act"] = act;
    button.setAttribute("role", "menuitem");
    button.textContent = text;
    sheet.append(button);
    return button;
  };
  const sendResolve = itemFor("send-resolve", "Send and resolve");
  const resolveOnly = itemFor("resolve", "Resolve");

  const wrap = page.createElement("div");
  wrap.className = "zoom-composer-more-wrap";
  wrap.append(trigger, sheet);
  opts.host.append(wrap);

  const items = (): HTMLButtonElement[] => [sendResolve, resolveOnly].filter((item) => !item.hidden);

  const close = (): boolean => {
    if (sheet.hidden) return false;
    sheet.hidden = true;
    sheet.inert = true;
    trigger.setAttribute("aria-expanded", "false");
    return true;
  };

  const open = (): void => {
    if (trigger.hidden) return;
    sheet.hidden = false;
    sheet.inert = false;
    trigger.setAttribute("aria-expanded", "true");
    items()[0]?.focus();
  };

  trigger.addEventListener("click", () => { if (sheet.hidden) open(); else close(); });
  sendResolve.addEventListener("click", () => { close(); opts.sendAndResolve(); });
  resolveOnly.addEventListener("click", () => { close(); trigger.focus(); opts.resolve(); });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (sheet.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      trigger.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const open = items();
    const here = open.indexOf(page.activeElement as HTMLButtonElement);
    if (open.length === 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    open[(here + step + open.length) % open.length]!.focus();
  };
  // A dismissal is only a dismissal: a menu that also eats the click teaches a reader to click
  // twice everywhere (record-menu.ts's own rule).
  const onPointerDown = (event: Event): void => {
    if (sheet.hidden || wrap.contains(event.target as Node)) return;
    close();
  };
  opts.win.document.addEventListener("keydown", onKeyDown, true);
  opts.win.document.addEventListener("pointerdown", onPointerDown, true);

  return {
    render: ({ offered, hasDraft }) => {
      trigger.hidden = !offered;
      if (!offered) { close(); return; }
      // Nothing typed, nothing to send with it: the first act goes away rather than sending an
      // empty reply, and "Resolve" is then the whole menu.
      sendResolve.hidden = !hasDraft;
    },
    isOpen: () => !sheet.hidden,
    close,
    destroy: () => {
      opts.win.document.removeEventListener("keydown", onKeyDown, true);
      opts.win.document.removeEventListener("pointerdown", onPointerDown, true);
      wrap.remove();
    },
  };
};
