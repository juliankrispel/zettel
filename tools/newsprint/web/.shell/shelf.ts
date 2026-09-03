import "./shelf.css";
import { fetchArrangement, type ArrangedGroup } from "../documents.ts";
import { fetchShelfState, stateSentence, type ShelfState } from "../shelf-state.ts";

interface ShelfDocument {
  readonly name: string;
  readonly title?: string;
  readonly path: string;
  readonly root: string;
  readonly seat: string | null;
  readonly active: string | null;
}

interface IndexAnswer {
  readonly docs: readonly ShelfDocument[];
  readonly error?: string;
}

export interface ShelfMount { destroy(): void }

export interface ShelfOptions {
  readonly document?: Document;
  readonly url?: URL;
  readonly fetch?: typeof fetch;
  readonly navigate?: (href: string) => void;
  readonly storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
}

const isDocument = (value: unknown): value is ShelfDocument => {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row["name"] === "string"
    && (row["title"] === undefined || typeof row["title"] === "string")
    && typeof row["path"] === "string"
    && typeof row["root"] === "string"
    && (row["seat"] === null || typeof row["seat"] === "string")
    && (row["active"] === null || typeof row["active"] === "string");
};

const fetchIndex = async (origin: string, doFetch: typeof fetch): Promise<IndexAnswer> => {
  const unknown = "The document list is unknown, not empty.";
  let response: Response;
  try {
    response = await doFetch(new URL("/", origin));
  } catch (err) {
    return { docs: [], error: `Could not read the document list (${err instanceof Error ? err.message : String(err)}). ${unknown}` };
  }
  if (!response.ok) return { docs: [], error: `The document list answered ${response.status}. ${unknown}` };
  try {
    const body: unknown = await response.json();
    return Array.isArray(body) && body.every(isDocument)
      ? { docs: body }
      : { docs: [], error: `The document list was not a list of documents. ${unknown}` };
  } catch (err) {
    return { docs: [], error: `The document list was not readable JSON (${err instanceof Error ? err.message : String(err)}). ${unknown}` };
  }
};

const nameFromShellPath = (pathname: string): string | null => {
  const parts = pathname.replace(/\/\.shell\/?$/, "").split("/").filter(Boolean);
  if (parts.length === 0) return null;
  try { return parts.map(decodeURIComponent).join("/"); } catch { return null; }
};

const shelfHref = (name: string, seat: string): string => {
  const path = name.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return `/${path}/.shell/?as=${encodeURIComponent(seat)}`;
};

const displayTitle = (doc: ShelfDocument): string => doc.title || doc.name;
const searchText = (value: string): string => value.trim().toLowerCase().normalize("NFKD");
const activeAt = (doc: ShelfDocument): number => {
  const parsed = Date.parse(doc.active ?? "");
  return Number.isNaN(parsed) ? -Infinity : parsed;
};

export const mountShelf = (options: ShelfOptions = {}): ShelfMount | null => {
  const doc = options.document ?? document;
  const trigger = doc.getElementById("documents") as HTMLAnchorElement | null;
  if (trigger === null) return null;
  const url = options.url ?? new URL(doc.defaultView?.location.href ?? location.href);
  const doFetch = options.fetch ?? fetch;
  const viewer = url.searchParams.get("as") ?? "";
  const current = nameFromShellPath(url.pathname);
  const navigate = options.navigate ?? ((href: string) => doc.defaultView?.location.assign(href));
  let storage = options.storage;
  if (storage === undefined) {
    try { storage = doc.defaultView?.localStorage; } catch {}
  }

  if (doc.querySelector('link[data-shelf-styles]') === null) {
    const stylesheet = doc.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "./dist/bundle.css";
    stylesheet.dataset["shelfStyles"] = "";
    doc.head.append(stylesheet);
  }

  const dialog = doc.createElement("dialog");
  dialog.id = "shelf";
  dialog.className = "shelf-dialog";
  dialog.setAttribute("aria-labelledby", "shelf-title");
  dialog.innerHTML = `
    <section class="shelf-frame">
      <header class="shelf-header">
        <h2 id="shelf-title">Documents</h2>
        <div class="shelf-actions">
          <button id="shelf-new-toggle" type="button">＋ New document</button>
          <details class="shelf-more">
            <summary aria-label="More shelf views">•••</summary>
            <div>
              <button type="button" data-shelf-view="arrangement">Arrangement</button>
              <button type="button" data-shelf-view="activity">Activity</button>
              <a href="./staff.html?as=${encodeURIComponent(viewer)}">Staff</a>
              <button type="button" data-shelf-view="folder">Folder</button>
              <p>Arrangement follows each root's shelf.zettel.</p>
            </div>
          </details>
        </div>
      </header>
      <form id="shelf-new-form" class="shelf-new-form" hidden>
        <label for="shelf-new-name">Headline</label>
        <input id="shelf-new-name" name="name" autocomplete="off" required>
        <span class="shelf-new-buttons">
          <button type="submit">Create</button>
          <button id="shelf-new-cancel" type="button">Cancel</button>
        </span>
        <output id="shelf-new-status" role="status" aria-live="polite"></output>
      </form>
      <div class="shelf-band"></div>
      <label class="shelf-find-label" for="shelf-find">Quick find — ⌘P</label>
      <input id="shelf-find" class="shelf-find" type="search" placeholder="Quick find — ⌘P" autocomplete="off">
      <div class="shelf-refusals" aria-live="polite"></div>
      <div class="shelf-results"><p class="shelf-loading" role="status">Reading the shelf…</p></div>
    </section>`;
  doc.body.append(dialog);

  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-controls", dialog.id);
  trigger.setAttribute("aria-expanded", "false");

  const band = dialog.querySelector<HTMLElement>(".shelf-band")!;
  const refusals = dialog.querySelector<HTMLElement>(".shelf-refusals")!;
  const results = dialog.querySelector<HTMLElement>(".shelf-results")!;
  const find = dialog.querySelector<HTMLInputElement>("#shelf-find")!;
  const form = dialog.querySelector<HTMLFormElement>("#shelf-new-form")!;
  const newName = dialog.querySelector<HTMLInputElement>("#shelf-new-name")!;
  const newStatus = dialog.querySelector<HTMLOutputElement>("#shelf-new-status")!;
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  let readId = 0;
  let view: "arrangement" | "activity" | "folder" = "arrangement";
  let last: {
    readonly index: IndexAnswer;
    readonly arrangement: Awaited<ReturnType<typeof fetchArrangement>>;
    readonly state: Awaited<ReturnType<typeof fetchShelfState>>;
  } | null = null;

  const rowFor = (item: ShelfDocument, state: ShelfState | undefined, trailing = false): HTMLElement => {
    const title = displayTitle(item);
    const owed = state?.waiting === true && state.reason.rule === "owed";
    const waiting = owed ? `${state.reason.count} waiting on you` : null;
    const row = doc.createElement(item.name === current ? "span" : "a");
    row.className = "shelf-record";
    row.dataset["record"] = item.name;
    row.dataset["search"] = searchText(`${title} ${item.name}`);
    if (row instanceof HTMLAnchorElement) row.href = shelfHref(item.name, viewer);
    const sentence = owed
      ? `${waiting} — ${state.reason.counterpart}`
      : state === undefined ? null : stateSentence(state.reason, viewer);
    row.title = sentence === null ? item.path : `${item.path} — ${sentence}`;
    row.setAttribute("aria-label", [title, waiting, item.name === current ? "open now" : null].filter(Boolean).join(", "));

    const copy = doc.createElement("span");
    copy.className = "shelf-record-copy";
    const headline = doc.createElement("span");
    headline.className = "shelf-record-headline";
    const face = doc.createElement("span");
    face.className = "shelf-record-title";
    face.textContent = title;
    headline.append(face);
    if (owed) {
      const dot = doc.createElement("span");
      dot.className = "shelf-record-dot";
      dot.setAttribute("aria-hidden", "true");
      dot.textContent = "●";
      headline.append(dot);
    }
    copy.append(headline);
    if (waiting !== null) {
      const debt = doc.createElement("span");
      debt.className = "shelf-record-waiting";
      debt.textContent = waiting;
      copy.append(debt);
    } else if (item.name === current) {
      const here = doc.createElement("span");
      here.className = "shelf-record-current";
      here.textContent = "open now";
      copy.append(here);
    }
    if (trailing && state?.reason.rule === "owed") {
      const counterpart = doc.createElement("span");
      counterpart.className = "shelf-record-counterpart";
      counterpart.textContent = state.reason.counterpart;
      copy.append(counterpart);
    }
    row.append(copy);
    return row;
  };

  const groupFor = (title: string, items: readonly ShelfDocument[], states: ReadonlyMap<string, ShelfState>, level = 1): HTMLElement => {
    const group = doc.createElement("section");
    group.className = `shelf-group shelf-group-${level}`;
    group.dataset["filterGroup"] = "";
    const heading = doc.createElement("h3");
    heading.textContent = title;
    group.append(heading, ...items.map((item) => rowFor(item, states.get(item.name))));
    return group;
  };

  const applyFilter = (): void => {
    const needle = searchText(find.value);
    for (const row of dialog.querySelectorAll<HTMLElement>(".shelf-record")) {
      row.hidden = needle !== "" && !(row.dataset["search"] ?? "").includes(needle);
    }
    for (const group of dialog.querySelectorAll<HTMLElement>("[data-filter-group]")) {
      group.hidden = ![...group.querySelectorAll<HTMLElement>(".shelf-record")].some((row) => !row.hidden);
    }
  };

  const render = (): void => {
    if (last === null) return;
    const { index, arrangement, state } = last;
    const states = new Map(state.states.map((one) => [one.record, one]));
    const waiting = index.docs.filter((item) => states.get(item.name)?.waiting === true);

    band.replaceChildren();
    if (waiting.length > 0) {
      const details = doc.createElement("details");
      details.className = "shelf-waiting";
      const summary = doc.createElement("summary");
      summary.setAttribute("aria-label", `${waiting.length} waiting on you`);
      summary.innerHTML = `<span aria-hidden="true">●</span><strong>${waiting.length} waiting on you</strong><span aria-hidden="true">⌄</span>`;
      const rows = doc.createElement("div");
      rows.append(...waiting.map((item) => rowFor(item, states.get(item.name), true)));
      details.append(summary, rows);
      band.append(details);
    }

    refusals.replaceChildren();
    for (const message of [index.error, arrangement.error, state.error]) {
      if (message === undefined) continue;
      const error = doc.createElement("p");
      error.setAttribute("role", "alert");
      error.textContent = message;
      refusals.append(error);
    }
    for (const unreadable of arrangement.unreadable) {
      const error = doc.createElement("p");
      error.setAttribute("role", "alert");
      error.textContent = `${unreadable.root}: ${unreadable.detail}`;
      refusals.append(error);
    }

    results.replaceChildren();
    if (view === "activity") {
      const ordered = [...index.docs].sort((a, b) =>
        activeAt(b) - activeAt(a) || a.name.localeCompare(b.name));
      results.append(groupFor("Recent", ordered, states));
    } else if (view === "folder") {
      const roots = new Map<string, ShelfDocument[]>();
      for (const item of index.docs) roots.set(item.root, [...(roots.get(item.root) ?? []), item]);
      for (const [root, items] of roots) results.append(groupFor(root.split("/").filter(Boolean).at(-1) || "Other documents", items, states));
    } else {
      const byName = new Map(index.docs.map((item) => [item.name, item]));
      const filed = new Set<string>();
      for (const arranged of arrangement.groups) {
        const group = doc.createElement("section");
        group.className = `shelf-group shelf-group-${arranged.level}`;
        group.dataset["filterGroup"] = "";
        const heading = doc.createElement("h3");
        heading.textContent = arranged.title;
        group.append(heading);
        for (const member of arranged.members) {
          const item = member.outcome === "resolved" && member.record !== undefined ? byName.get(member.record) : undefined;
          if (item !== undefined) {
            filed.add(item.name);
            group.append(rowFor(item, states.get(item.name)));
          } else {
            const missing = doc.createElement("span");
            missing.className = "shelf-record shelf-record-unresolved";
            missing.dataset["record"] = member.name;
            missing.dataset["search"] = searchText(member.name);
            missing.textContent = `${member.name} — not found`;
            group.append(missing);
          }
        }
        results.append(group);
      }
      const unfiled = index.docs.filter((item) => !filed.has(item.name));
      if (unfiled.length > 0) {
        const loose = doc.createElement("details");
        loose.className = "shelf-group shelf-unfiled";
        loose.dataset["filterGroup"] = "";
        const summary = doc.createElement("summary");
        summary.textContent = `UNFILED · ${unfiled.length}`;
        loose.append(summary, ...unfiled.map((item) => rowFor(item, states.get(item.name))));
        results.append(loose);
      }
    }
    if (index.docs.length === 0 && index.error === undefined) {
      const empty = doc.createElement("p");
      empty.textContent = "No documents.";
      results.append(empty);
    }
    for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-shelf-view]")) {
      button.setAttribute("aria-pressed", String(button.dataset["shelfView"] === view));
    }
    applyFilter();
  };

  const read = (): void => {
    const mine = ++readId;
    results.innerHTML = '<p class="shelf-loading" role="status">Reading the shelf…</p>';
    band.replaceChildren();
    refusals.replaceChildren();
    void Promise.all([
      fetchIndex(url.origin, doFetch),
      fetchArrangement(url.origin, doFetch),
      fetchShelfState(url.origin, viewer, doFetch),
    ]).then(([index, arrangement, state]) => {
      if (mine !== readId || !dialog.open) return;
      last = { index, arrangement, state };
      render();
    });
  };

  const open = (): void => {
    if (dialog.open) return void dialog.close();
    trigger.setAttribute("aria-expanded", "true");
    dialog.showModal();
    read();
  };
  const onTrigger = (event: MouseEvent): void => { event.preventDefault(); open(); };
  const onClose = (): void => {
    readId++;
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  };
  const onBackdrop = (event: MouseEvent): void => { if (event.target === dialog) dialog.close(); };
  const onKey = (event: KeyboardEvent): void => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
      if (!dialog.open) open();
      find.focus();
    }
  };

  trigger.addEventListener("click", onTrigger);
  dialog.addEventListener("close", onClose);
  dialog.addEventListener("click", onBackdrop);
  doc.addEventListener("keydown", onKey);
  find.addEventListener("input", applyFilter);
  dialog.querySelector("#shelf-new-toggle")!.addEventListener("click", () => {
    form.hidden = !form.hidden;
    if (!form.hidden) newName.focus();
  });
  dialog.querySelector("#shelf-new-cancel")!.addEventListener("click", () => {
    form.hidden = true;
    newStatus.textContent = "";
  });
  for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-shelf-view]")) {
    button.addEventListener("click", () => {
      view = button.dataset["shelfView"] as typeof view;
      button.closest("details")?.removeAttribute("open");
      render();
    });
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = newName.value.trim();
    if (name === "") return;
    submit.disabled = true;
    newStatus.textContent = `Birthing ${name}…`;
    void doFetch(new URL("/.well-known/zettel/records", url.origin), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, seat: viewer }),
    }).then(async (response) => {
      const receipt = await response.json() as { name?: unknown; keyNote?: unknown; error?: unknown };
      if (!response.ok) throw new Error(typeof receipt.error === "string" ? receipt.error : `Birth refused (HTTP ${response.status}).`);
      if (typeof receipt.name !== "string" || receipt.name === "") throw new Error("Birth returned no record name.");
      if (typeof receipt.keyNote === "string" && receipt.keyNote !== "") {
        try { storage?.setItem(`newsprint:birth-receipt:${receipt.name}`, receipt.keyNote); } catch {}
      }
      navigate(shelfHref(receipt.name, viewer));
    }).catch((err: unknown) => {
      newStatus.textContent = err instanceof Error ? err.message : String(err);
      submit.disabled = false;
    });
  });

  return {
    destroy() {
      readId++;
      trigger.removeEventListener("click", onTrigger);
      dialog.removeEventListener("close", onClose);
      dialog.removeEventListener("click", onBackdrop);
      doc.removeEventListener("keydown", onKey);
      dialog.remove();
    },
  };
};
