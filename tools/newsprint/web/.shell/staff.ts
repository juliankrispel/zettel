import { absenceLabel, type SeatAvailability } from "./seat-availability.ts";
import { desktopHire, mountDesktopTitlebar } from "./desktop-host.ts";
import { bindDismissible } from "./transient.js";
import { object, snapshotOf, staffRows, recordRows, type LedgerRow, type StaffSnapshot, type StaffRow, type SignedRecord } from "./staff-model.ts";

const element = <K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className = "", text?: string): HTMLElementTagNameMap[K] => {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const duration = (milliseconds: number) => {
  const seconds = milliseconds === 0 ? 0 : Math.max(1, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
};

const ledgerLine = (row: LedgerRow) =>
  `temperature=${String(row.temperature)} · durationMs=${String(row.durationMs)} · code=${String(row.code)} · `
  + `signal=${String(row.signal)} · timedOut=${String(row.timedOut)} · logDir=${String(row.logDir)}`;

const ledgerVoice = (row: LedgerRow) => {
  const temperature = row.temperature === "resume" ? "resumed" : "cold";
  const ended = row.signal !== null ? `stopped by ${row.signal}`
    : row.code !== null ? `exit ${row.code}`
      : "exit unavailable";
  return `${temperature} · ${duration(row.durationMs)} · ${ended}${row.timedOut ? " at timeout" : ""}`;
};

const carryRawLedger = (node: HTMLElement, row: LedgerRow) => {
  node.dataset.temperature = String(row.temperature);
  node.dataset.durationMs = String(row.durationMs);
  node.dataset.code = String(row.code);
  node.dataset.signal = String(row.signal);
  node.dataset.timedOut = String(row.timedOut);
  node.dataset.logDir = String(row.logDir);
  node.title = ledgerLine(row);
  return node;
};

const fact = (doc: Document, label: string, text: string, className = "") => {
  const node = element(doc, "p", `staff-fact ${className}`.trim());
  node.append(element(doc, "span", "staff-label", label), doc.createTextNode(text));
  return node;
};

type Confirm = (kind: "grant" | "revoke", record: string, seat: string, trigger: HTMLButtonElement, regime?: "sealed" | "clear") => void;

const disc = (doc: Document, row: StaffRow) => {
  const node = element(doc, "span", "staff-disc", row.initial);
  node.setAttribute("aria-hidden", "true");
  return node;
};

const renderRunner = (doc: Document, runner: StaffRow, snapshot: StaffSnapshot, viewer: string, confirm: Confirm) => {
  const card = element(doc, "article", "staff-card");
  const heading = element(doc, "header", "staff-heading");
  const title = element(doc, "div");
  title.append(element(doc, "h1", "", runner.name), element(doc, "p", "staff-seat", runner.seat));
  heading.append(disc(doc, runner), title);
  card.append(heading, element(doc, "p", "staff-intro", `Runs on this Mac · ${runner.activity.charAt(0).toLowerCase()}${runner.activity.slice(1)}`));

  const records = element(doc, "section", "staff-records");
  records.append(element(doc, "h2", "", "Can read"));
  const list = element(doc, "div", "staff-record-list");
  const rows = recordRows(snapshot, viewer, runner.seat);
  const action = (kind: "grant" | "revoke", record: SignedRecord) => {
    const button = element(doc, "button", "staff-record-action", kind);
    button.type = "button";
    button.dataset.confirmKind = kind;
    button.dataset.confirmRecord = record.name;
    button.dataset.confirmSeat = runner.seat;
    button.addEventListener("click", () => confirm(kind, record.name, runner.seat, button, record.regime));
    return button;
  };
  for (const record of rows.granted) {
    const row = element(doc, "div", "staff-record");
    row.append(element(doc, "span", "staff-record-name", record.name));
    if (record.mayAct) row.append(action("revoke", record));
    list.append(row);
  }
  if (rows.ungranted.length > 0) {
    const grant = element(doc, "details", "staff-grant");
    grant.append(element(doc, "summary", "", "grant…"));
    for (const record of rows.ungranted) {
      const row = element(doc, "div", "staff-record");
      row.append(element(doc, "span", "staff-record-name", record.name));
      row.append(record.isRevoked ? element(doc, "span", "staff-record-state is-revoked", "revoked") : action("grant", record));
      grant.append(row);
    }
    list.append(grant);
  }
  for (const record of rows.errors) list.append(element(doc, "p", "staff-record-error", `${record.name} — ${record.error}`));
  records.append(list, element(doc, "p", "staff-open-documents", "Every other document is open to any staff on this Mac. Only signed documents are listed here."));

  const details = element(doc, "details", "staff-details");
  details.append(element(doc, "summary", "", "Details — how it runs"));
  // "DECLARES", NOT "HAS". `machine.egress` confines nothing and says so in its own source
  // (runners-config.ts: "This label confines nothing: the executable or sandbox wrapper in the runner
  // entry's command line is the machine-access enforcement boundary"). A page that prints "no internet" beside a staff's
  // name reads as a guarantee this host does not make, which is the same false-copy class row 114
  // came here to retire. The runner entry is where both the claim and the real boundary are
  // edited, so the fact names the file rather than leaving a reader to hunt for it.
  const machine = `declares ${runner.machine.egress === "none" ? "no internet" : "internet"} · ${runner.machine.repos.length === 0 ? "no declared repositories" : runner.machine.repos.join(" · ")}`;
  details.append(fact(doc, "Machine", machine, "staff-machine"),
    fact(doc, "Resume", runner.hasResumeArgv ? "resume command configured" : "no resume command configured"));
  if (runner.account !== undefined) details.append(fact(doc, "Account", `answers from: ${runner.account}`, "staff-account"));
  const last = runner.last;
  const lastRun = fact(doc, "Last run", last ? ledgerVoice(last) : "none in the recent ledger window", "staff-last-run");
  if (last) carryRawLedger(lastRun, last);
  details.append(lastRun);
  if (last) details.append(fact(doc, "Exited", last.exited), fact(doc, "Record", last.record),
    fact(doc, "Thread", last.thread), element(doc, "p", "staff-log-dir", last.logDir));
  if (runner.runs.length > 0) {
    const history = element(doc, "details", "staff-history");
    history.append(element(doc, "summary", "", "Recent runs"));
    const historyList = element(doc, "ol");
    for (const run of [...runner.runs].reverse()) {
      const item = element(doc, "li");
      item.append(carryRawLedger(element(doc, "p", "staff-history-run", ledgerVoice(run)), run),
        element(doc, "p", "staff-log-dir", run.logDir));
      historyList.append(item);
    }
    history.append(historyList);
    details.append(history);
  }
  card.append(records, details);
  return card;
};

// ---- the hire door ------------------------------------------------------------------------

/** Perform a hire, or null when this surface has no trusted door (a plain browser). */
export type Hire = ((name: string, runner: string, account?: string, seat?: string) => void) | null;

/**
 * "Hire someone", and the panel behind it.
 *
 * THE PAGE ASKS; THE NATIVE SIDE ACTS. Row 115 drew the whole sheet native, including the name
 * field. Row 147 later ruled the other way for rename, after the owner said he wanted controls
 * "entirely in app" that "don't feel disjointed": the sheet is required only for the ACT, never
 * for the ASKING. The same reasoning applies here and applies more strongly — what a hired staff
 * executes is composed by the CLI from a fixed template, so the page naming a colleague is not
 * the page naming an executable, and row 130's law is untouched.
 *
 * A RUNNER THAT IS NOT HERE IS SHOWN, NOT HIDDEN. "Nobody is listed" and "the tool is not
 * installed" are different problems with different fixes, and a chooser that silently omits the
 * second leaves a person to conclude the first.
 */
/**
 * What the panel holds between repaints.
 *
 * THE PAGE REPAINTS WHENEVER THE READING CHANGES, and a hire is one of the things that changes it
 * — so without this the panel would be rebuilt from nothing underneath a person mid-sentence, and
 * the name they were typing would vanish when an unrelated staff finished a run. The controls
 * write here and the render reads here, so a repaint restores exactly what was on screen.
 */
export interface HireState {
  open: boolean;
  name: string;
  runner: string;
  /** The account label chosen, or "" when this Mac has only one and there is nothing to choose. */
  account: string;
  status: "idle" | "working" | "refused";
  message: string;
}

export const freshHireState = (): HireState => ({ open: false, name: "", runner: "", account: "", status: "idle", message: "" });

const hireDoor = (doc: Document, snapshot: StaffSnapshot, hire: Hire, state: HireState, seat?: string): HTMLElement => {
  const section = element(doc, "section", "staff-hire");
  const offered = snapshot.hiring?.runners ?? [];
  // An older host sends no hiring offer at all. Say what is missing rather than drawing a door
  // that cannot open — the absence is the host's age, not the person's mistake.
  if (offered.length === 0) {
    section.append(element(doc, "p", "staff-hire-unavailable",
      "This host does not offer hiring yet. Update Colophon to staff this seat."));
    return section;
  }

  const open = element(doc, "button", "staff-hire-open", seat === undefined ? "Hire someone" : "Staff this seat");
  open.type = "button";
  section.append(open);

  const usable = offered.filter((runner) => runner.installed && runner.hireable);
  if (state.runner === "" || !usable.some((runner) => runner.kind === state.runner)) {
    state.runner = usable[0]?.kind ?? "";
  }
  const panel = element(doc, "div", "staff-hire-panel");
  panel.hidden = !state.open;

  const field = doc.createElement("input");
  field.type = "text";
  field.className = "staff-hire-name";
  field.setAttribute("aria-label", "Their name");
  field.placeholder = "Their name";
  field.value = seat ?? state.name;
  field.readOnly = seat !== undefined;
  if (seat !== undefined) field.setAttribute("aria-label", "Seat to staff");

  const chooser = element(doc, "div", "staff-hire-runners");
  for (const runner of offered) {
    const label = doc.createElement("label");
    label.className = "staff-hire-runner";
    const radio = doc.createElement("input");
    radio.type = "radio";
    radio.name = "staff-hire-runner";
    radio.value = runner.kind;
    radio.checked = runner.kind === state.runner;
    radio.disabled = !runner.installed || !runner.hireable;
    radio.addEventListener("change", () => { state.runner = runner.kind; });
    const why = !runner.installed ? " — not installed on this Mac" : runner.hireable ? "" : ` — ${runner.instead ?? "cannot be hired here"}`;
    label.append(radio, element(doc, "span", "staff-hire-runner-label", `${runner.label}${why}`));
    chooser.append(label);
  }

  // WHICH CLAUDE THEY SIGN IN AS. Drawn only when there is a choice: one account on this Mac means
  // the select would be a control with a single answer. The default is preselected, so a person
  // who never thinks about accounts gets exactly what a bare `claude` would. The choice crosses
  // the bridge as a LABEL, never a directory or a command line -- the CLI resolves it.
  const accounts = snapshot.hiring?.accounts ?? [];
  let accountSelect: HTMLSelectElement | null = null;
  if (accounts.length > 1) {
    if (state.account === "" || !accounts.some((account) => account.label === state.account)) {
      state.account = accounts.find((account) => account.default)?.label ?? accounts[0]!.label;
    }
    accountSelect = doc.createElement("select");
    accountSelect.className = "staff-hire-account";
    accountSelect.setAttribute("aria-label", "Which account they answer from");
    for (const account of accounts) {
      const option = doc.createElement("option");
      option.value = account.label;
      option.textContent = account.label;
      option.selected = account.label === state.account;
      accountSelect.append(option);
    }
    accountSelect.addEventListener("change", () => { state.account = accountSelect!.value; });
  } else {
    state.account = "";
  }

  const act = element(doc, "button", "staff-hire-act", "Hire and say hello");
  act.type = "button";
  const note = element(doc, "p", "staff-hire-note", "");

  // The seat is permanent and the name is a label over it, so it is shown BEFORE the act rather
  // than reported after: a person who meant something else can still retype it here.
  const seatLine = element(doc, "p", "staff-hire-seat", "");
  const refreshSeat = () => {
    state.name = field.value;
    const slug = state.name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
    seatLine.textContent = seat !== undefined ? `Their seat stays ${seat}.` : slug === "" || state.runner === ""
      ? "" : `Their seat will be ${slug}/${state.runner}, permanently.`;
    act.disabled = slug === "" || state.runner === "" || hire === null || state.status === "working";
  };
  field.addEventListener("input", refreshSeat);
  chooser.addEventListener("change", refreshSeat);

  if (hire === null) {
    note.textContent = "Open this record in the Colophon app to staff this seat on your Mac.";
  } else {
    act.addEventListener("click", () => {
      const name = field.value.trim();
      if (name === "") return;
      state.status = "working";
      state.message = `Hiring ${name}…`;
      if (seat !== undefined) hire(name, state.runner, state.account || undefined, seat);
      else if (state.account === "") hire(name, state.runner);
      else hire(name, state.runner, state.account);
      note.textContent = state.message;
      act.disabled = true;
    });
  }
  // A refusal comes back from the trusted door in the CLI's own words; show them rather than a
  // sentence of our own, because they are written for a person to act on.
  if (state.status !== "idle" && state.message !== "") note.textContent = state.message;

  const accountRow = accountSelect === null ? null : element(doc, "label", "staff-hire-account-row", "Answers from ");
  accountRow?.append(accountSelect!);
  panel.append(field, chooser, ...(accountRow === null ? [] : [accountRow]), seatLine, act, note);
  section.append(panel);
  open.addEventListener("click", () => {
    state.open = !state.open;
    panel.hidden = !state.open;
    open.setAttribute("aria-expanded", state.open ? "true" : "false");
    if (state.open) { refreshSeat(); field.focus(); }
  });
  open.setAttribute("aria-expanded", state.open ? "true" : "false");
  refreshSeat();
  return section;
};

// THE STAFF PAGE ACTS THROUGH THE BUTLER'S OWN ROUTES, NOT THE MCP DOOR (2026-09-14). Grant and
// revoke are signed acts under the person's seat, and the MCP door now refuses a bare human seat
// (people write through the browser; an agent writes as itself). The routes are the SAME
// `grantAtDoor`/`revokeAtDoor` the MCP tools call -- "two doors, one law" -- and a refusal is the
// door's own sentence in `{error}` with a 403.
const actAtDoor = async (
  fetcher: typeof fetch, kind: "grant" | "revoke", args: Record<string, string>,
): Promise<void> => {
  const response = await fetcher(`/.well-known/zettel/records/${kind}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (response.ok) return;
  let reason = `signed write door answered ${response.status}`;
  try {
    const body = await response.json();
    if (object(body) && typeof body.error === "string") reason = body.error;
  } catch { /* an unreadable refusal keeps the status line */ }
  throw new Error(reason);
};

export const mountStaff = ({
  doc = document,
  location = window.location,
  fetcher = window.fetch.bind(window),
  every = window.setInterval.bind(window),
  cancel = window.clearInterval.bind(window),
  now = Date.now,
  hire,
}: {
  doc?: Document;
  location?: { href: string };
  /** The trusted door, or null in a browser. Omitted, it is read from this window. */
  hire?: Hire;
  fetcher?: typeof fetch;
  every?: (callback: () => Promise<void>, delayMs: number) => number;
  cancel?: (id: number) => void;
  now?: () => number;
} = {}) => {
  const viewer = new URL(location.href).searchParams.get("as")?.trim() ?? "";
  const list = doc.getElementById("staff-list");
  const refusal = doc.getElementById("staff-refusal");
  const crumb = doc.getElementById("staff-crumb");
  if (!list || !refusal || !crumb) throw new Error("staff page is incomplete");
  // THE APP DRAWS ITS WINDOW CONTROLS OVER THIS PAGE. `mountDesktopTitlebar` is a no-op in a
  // browser (it reads `data-host`), so this costs the browser nothing and stops the first crumb
  // segment sitting under the traffic lights in the app -- which is where it sat until now,
  // because this page was written before the overlay title bar and never learned about it. The
  // second argument is the element that gets a drag band; this page has no sidebar, so the
  // masthead itself is both the inset and the handle.
  const masthead = doc.querySelector<HTMLElement>(".staff-masthead");
  if (masthead) mountDesktopTitlebar(masthead, doc.createElement("div"));
  const back = doc.querySelector<HTMLAnchorElement>("#staff-back");
  const fromZoom = new URL(location.href).searchParams.get("view") === "zoom";
  const address = new URL(location.href);
  const record = address.searchParams.get("record");
  const segments = record?.split("/");
  const validRecord = segments?.every(part => part !== "" && part !== "." && part !== ".." && !part.includes("\\"));
  const base = address.pathname.startsWith("/.staff/")
    ? (validRecord && segments ? `/${segments.map(encodeURIComponent).join("/")}/` : "/")
    : "./";
  if (back) back.href = `${base}${fromZoom && (base !== "/") ? "zoom/" : ""}?as=${encodeURIComponent(viewer)}`;
  const selectedSeat = () => {
    const hash = new URL(location.href).hash.slice(1);
    try { return decodeURIComponent(hash); } catch { return hash; }
  };
  const view = mountStaffView({
    list, refusal, viewer, fetcher, every, cancel, now,
    ...(hire === undefined ? {} : { hire }),
    selectedSeat,
    hrefForSeat: seat => `#${encodeURIComponent(seat)}`,
    setTrail: trail => {
      const staffLink = element(doc, "a", "", "Staff");
      staffLink.href = "#";
      crumb.replaceChildren(selectedSeat() ? staffLink : element(doc, "span", "", "Staff"));
      if (trail[1] !== undefined) {
        crumb.append(element(doc, "span", "staff-crumb-separator", "›"), element(doc, "span", "", trail[1]));
      }
      doc.title = trail.join(" › ");
    },
  });
  doc.defaultView?.addEventListener("hashchange", view.render);
  return () => {
    doc.defaultView?.removeEventListener("hashchange", view.render);
    view.destroy();
  };
};

/** The shared staff reading; its caller owns the address and the surrounding chrome. */
export const mountStaffView = ({
  list, refusal, viewer, selectedSeat, hrefForSeat, setTrail, availability, askHere,
  hire = desktopHire(window),
  fetcher = window.fetch.bind(window),
  every = window.setInterval.bind(window),
  cancel = window.clearInterval.bind(window),
  now = Date.now,
}: {
  list: HTMLElement;
  refusal: HTMLElement;
  viewer: string;
  selectedSeat: () => string;
  availability?: () => readonly SeatAvailability[] | null;
  askHere?: (seat?: string) => void;
  hrefForSeat: (seat: string) => string;
  setTrail: (trail: readonly string[]) => void;
  /** The trusted door, or null in a browser — see `desktopHire`. */
  hire?: Hire;
  fetcher?: typeof fetch;
  every?: (callback: () => Promise<void>, delayMs: number) => number;
  cancel?: (id: number) => void;
  now?: () => number;
}) => {
  const doc = list.ownerDocument;
  list.textContent = "Reading the staff…";
  refusal.hidden = true;
  setTrail(["Staff"]);
  if (viewer === "") {
    refusal.textContent = "This page needs a seat in ?as= before it can read the staff.";
    refusal.hidden = false;
    return { render: () => {}, destroy: () => {} };
  }
  let disposed = false;
  let reading = false;
  let etag: string | null = null;
  let snapshot: StaffSnapshot | null = null;
  let activeDismissal: ReturnType<typeof bindDismissible> | null = null;
  const hireState = freshHireState();
  const confirm: Confirm = (kind, record, seat, trigger, regime) => {
    activeDismissal?.dismiss();
    const card = element(doc, "section", "staff-confirm");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "false");
    const title = element(doc, "h3", "staff-confirm-title",
      `${kind === "grant" ? "Grant" : "Revoke"} ${seat} on this document?`);
    title.id = `staff-confirm-${kind}`;
    card.setAttribute("aria-labelledby", title.id);
    const body = element(doc, "p", "staff-confirm-body", kind === "grant"
      ? `The grant is a signed act in this record, written under your seat. ${seat} can then read this document and answer here. You can revoke it later from the staff page.`
      : `The revocation is a signed act in this record, written under your seat. ${seat} can no longer answer here. ${regime === "sealed" ? "Past history stays readable; future sealed writes close to this seat — and" : "Reading is not revoked — and"} this seat name can never be granted on this document again.`);
    const actions = element(doc, "div", "staff-confirm-actions");
    const dismiss = element(doc, "button", "staff-confirm-cancel", "Cancel");
    dismiss.type = "button";
    const act = element(doc, "button", `staff-confirm-action is-${kind}`, kind === "grant" ? "Grant" : "Revoke");
    act.type = "button";
    const focusTrigger = () => {
      const current = [...list.querySelectorAll<HTMLButtonElement>(".staff-record-action")].find((button) =>
        button.dataset.confirmKind === kind
        && button.dataset.confirmRecord === record
        && button.dataset.confirmSeat === seat);
      const chooser = current?.closest("details");
      if (chooser) chooser.open = true;
      (current ?? trigger).focus();
    };
    const dismissal = bindDismissible(card, () => {
      card.remove();
      if (activeDismissal === dismissal) activeDismissal = null;
    }, focusTrigger);
    activeDismissal = dismissal;
    dismiss.addEventListener("click", dismissal.dismiss);
    act.addEventListener("click", async () => {
      act.disabled = true;
      try {
        await actAtDoor(fetcher, kind, {
          record,
          seat: viewer,
          [kind === "grant" ? "grantee" : "target"]: seat,
        });
        if (disposed) return;
        dismissal.destroy();
        if (activeDismissal === dismissal) activeDismissal = null;
        card.remove();
        etag = null;
        await read();
      } catch (err) {
        if (disposed) return;
        refusal.textContent = err instanceof Error ? err.message : String(err);
        refusal.hidden = false;
        act.disabled = false;
        act.focus();
      }
    });
    actions.append(dismiss, act);
    card.append(title, body, actions);
    trigger.closest(".staff-card")?.append(card);
    act.focus();
  };
  const paint = () => {
    if (disposed) return;
    if (!snapshot) { setTrail(["Staff"]); return; }
    const openDismissal = activeDismissal;
    const rows = staffRows(snapshot, now());
    const seat = selectedSeat();
    const runner = rows.find(row => row.seat === seat);
    setTrail(seat ? ["Staff", runner?.name ?? seat] : ["Staff"]);
    list.replaceChildren();
    refusal.hidden = true;
    if (seat && !runner) {
      const rows = availability?.();
      const state = rows?.find(row => row.seat === seat);
      list.append(element(doc, "h1", "", seat), element(doc, "p", "staff-availability",
        state?.available ? `${seat} is available.` : rows == null ? "No runner is configured for this seat."
          : `${absenceLabel(state)}. No runner is configured to answer for ${seat}.`));
      if (seat.includes("/")) list.append(hireDoor(doc, snapshot, hire, hireState, seat));
      if (askHere) {
        const ask = element(doc, "button", "staff-ask-here", "Ask someone who is here");
        ask.type = "button";
        ask.addEventListener("click", () => askHere());
        list.append(ask);
      }
    } else if (runner) {
      list.append(renderRunner(doc, runner, snapshot, viewer, confirm));
      if (askHere) {
        list.append(element(doc, "p", "staff-intro", "Ready for a new mention in this document."));
        const ask = element(doc, "button", "staff-ask-seat", `Ask ${seat}`);
        ask.type = "button";
        ask.addEventListener("click", () => askHere(seat));
        list.append(ask);
      }
    } else {
      const header = element(doc, "header", "staff-heading");
      header.append(element(doc, "h1", "", "Staff"));
      list.append(header, element(doc, "p", "staff-intro", "They answer when you name them in a document."));
      const roster = element(doc, "div", "staff-roster");
      for (const row of rows) {
        const link = element(doc, "a", "staff-row");
        link.href = hrefForSeat(row.seat);
        const label = element(doc, "span", "staff-row-label");
        label.append(element(doc, "span", "staff-name", row.name), element(doc, "span", "staff-activity", row.activity));
        // Said in the roster, not only in the card: which Claude a staff signs in as is the kind
        // of fact a person scanning the list is looking for when two colleagues share a name.
        if (row.account !== undefined) label.append(element(doc, "span", "staff-account", `answers from: ${row.account}`));
        const chevron = element(doc, "span", "staff-chevron", "›");
        chevron.setAttribute("aria-hidden", "true");
        link.append(disc(doc, row), label, chevron);
        roster.append(link);
      }
      list.append(roster);
      if (rows.length === 0) {
        // NOT "edit runners.json" ANY MORE. That sentence was the whole product for hiring: it
        // named a file, a path and an environment variable, and left the person to compose an
        // absolute command line by hand. The door below is the replacement; this line now says
        // only what is true, which is that nobody works here yet.
        list.append(element(doc, "p", "staff-empty", "Nobody works here yet."));
      }
      list.append(hireDoor(doc, snapshot, hire, hireState));
    }
    openDismissal?.dismiss();
  };
  const read = async () => {
    if (disposed || reading || doc.hidden) return;
    reading = true;
    try {
      const response = await fetcher("/.well-known/zettel/staff", {
        method: "GET",
        ...(etag === null ? {} : { headers: { "If-None-Match": etag } }),
      });
      if (disposed) return;
      const nextEtag = response.headers.get("etag");
      if (nextEtag !== null) etag = nextEtag;
      if (response.status === 304) return;
      if (!response.ok) throw new Error(`staff reader answered ${response.status}`);
      const body = await response.json();
      if (disposed) return;
      snapshot = snapshotOf(body);
      paint();
    } catch (err) {
      if (disposed) return;
      activeDismissal?.dismiss();
      snapshot = null;
      list.replaceChildren();
      refusal.textContent = err instanceof Error ? err.message : String(err);
      refusal.hidden = false;
    } finally { reading = false; }
  };
  const onVisibility = () => { if (!doc.hidden) void read(); };
  doc.addEventListener("visibilitychange", onVisibility);

  // THE TRUSTED DOOR ANSWERS ON THE WINDOW, and it is answered for ONCE PER VIEW rather than once
  // per render: the roster repaints whenever the reading changes, and a hire is one of the things
  // that changes it, so a listener added while drawing the panel would accumulate one copy per
  // repaint and fire the last hire's handler again on the next.
  //
  // Without this the panel would sit on "Hiring…" forever, because the repaint that follows a
  // successful hire renders from `hireState`, which still says `working`.
  const onHired = (event: Event) => {
    const detail = (event as CustomEvent<{ name?: string }>).detail;
    hireState.open = false;
    hireState.name = "";
    hireState.status = "idle";
    hireState.message = "";
    if (typeof detail?.name === "string") setTrail(["Staff"]);
    void read();
  };
  const onHireRefused = (event: Event) => {
    const detail = (event as CustomEvent<{ reason?: string }>).detail;
    hireState.status = "refused";
    // The CLI's refusal, verbatim — it is written for a person to act on. The native side also
    // shows it in an alert; this keeps it on the page after the alert is dismissed.
    hireState.message = typeof detail?.reason === "string" && detail.reason.trim() !== ""
      ? detail.reason : "The hire was refused.";
    paint();
  };
  const host = list.ownerDocument.defaultView;
  host?.addEventListener("colophon:hired", onHired);
  host?.addEventListener("colophon:hire-refused", onHireRefused);
  paint();
  void read();
  const timer = every(read, 5_000);
  return {
    render: paint,
    destroy: () => {
      disposed = true;
      cancel(timer);
      doc.removeEventListener("visibilitychange", onVisibility);
      host?.removeEventListener("colophon:hired", onHired);
      host?.removeEventListener("colophon:hire-refused", onHireRefused);
      activeDismissal?.destroy();
      activeDismissal = null;
      list.querySelector(".staff-confirm")?.remove();
    },
  };
};

if (typeof document !== "undefined" && document.documentElement.dataset.staffPage === "true") mountStaff();
