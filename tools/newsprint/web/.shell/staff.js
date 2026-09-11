import { bindDismissible } from "./transient.js";

const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const stringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === "string");

const snapshotOf = (value) => {
  if (!object(value) || !Array.isArray(value.runners) || !Array.isArray(value.running)
    || !Array.isArray(value.runs) || !Array.isArray(value.records)) throw new Error("the staff reading has the wrong shape");
  if (!value.runners.every((runner) => object(runner) && typeof runner.seat === "string"
    && typeof runner.hasResumeArgv === "boolean" && object(runner.machine)
    && stringArray(runner.machine.repos) && ["none", "internet"].includes(runner.machine.egress))) {
    throw new Error("the staff reading contains an invalid runner");
  }
  if (!value.running.every((run) => object(run) && typeof run.seat === "string"
    && (run.pid === null || typeof run.pid === "number") && typeof run.record === "string"
    && typeof run.started === "string" && Number.isFinite(Date.parse(run.started)))) {
    throw new Error("the staff reading contains an invalid live run");
  }
  if (!value.runs.every((run) => object(run) && typeof run.seat === "string"
    && ["cold", "resume"].includes(run.temperature) && typeof run.durationMs === "number"
    && (run.code === null || typeof run.code === "number") && (run.signal === null || typeof run.signal === "string")
    && typeof run.timedOut === "boolean" && typeof run.logDir === "string")) {
    throw new Error("the staff reading contains an invalid ledger row");
  }
  if (!value.records.every((record) => object(record) && typeof record.name === "string"
    && typeof record.signed === "boolean" && (record.signed === false
      || typeof record.error === "string"
      || (typeof record.founder === "string" && stringArray(record.granted) && stringArray(record.revoked))))) {
    throw new Error("the staff reading contains an invalid record grant");
  }
  return value;
};

const element = (doc, tag, className, text) => {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

const elapsed = (started, now) => {
  const seconds = Math.max(0, Math.floor((now - Date.parse(started)) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes === 0 ? `${seconds}s` : `${minutes}m ${seconds % 60}s`;
};

const duration = (milliseconds) => {
  const seconds = milliseconds === 0 ? 0 : Math.max(1, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${hours}h ${minutes % 60}m`;
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
};

const ledgerLine = (row) =>
  `temperature=${String(row.temperature)} · durationMs=${String(row.durationMs)} · code=${String(row.code)} · `
  + `signal=${String(row.signal)} · timedOut=${String(row.timedOut)} · logDir=${String(row.logDir)}`;

const ledgerVoice = (row) => {
  const temperature = row.temperature === "resume" ? "resumed" : "cold";
  const ended = row.signal !== null ? `stopped by ${row.signal}`
    : row.code !== null ? `exit ${row.code}`
      : "exit unavailable";
  return `${temperature} · ${duration(row.durationMs)} · ${ended}${row.timedOut ? " at timeout" : ""}`;
};

const carryRawLedger = (node, row) => {
  node.dataset.temperature = String(row.temperature);
  node.dataset.durationMs = String(row.durationMs);
  node.dataset.code = String(row.code);
  node.dataset.signal = String(row.signal);
  node.dataset.timedOut = String(row.timedOut);
  node.dataset.logDir = String(row.logDir);
  node.title = ledgerLine(row);
  return node;
};

const fact = (doc, label, text, className = "") => {
  const node = element(doc, "p", `staff-fact ${className}`.trim());
  node.append(element(doc, "span", "staff-label", label), doc.createTextNode(text));
  return node;
};

const mayActOn = (record, viewer, target) => {
  const granted = new Set(record.granted);
  const revoked = new Set(record.revoked);
  const viewerLive = granted.has(viewer) && !revoked.has(viewer);
  const targetLive = granted.has(target) && !revoked.has(target);
  return { targetLive, revoked: revoked.has(target), mayAct: viewerLive && (viewer === record.founder || target < viewer) };
};

const recordsFact = (doc, runner, snapshot, viewer, confirm) => {
  const outer = element(doc, "div", "staff-fact staff-records");
  outer.append(element(doc, "span", "staff-label", "Records"), doc.createTextNode(" "));
  const list = element(doc, "span", "staff-record-list");
  for (const record of snapshot.records) {
    const row = element(doc, "span", "staff-record");
    if (record.signed === false) {
      row.textContent = `${record.name} — unsigned — runner entry alone governs`;
    } else if (typeof record.error === "string") {
      row.textContent = `${record.name} — ${record.error}`;
    } else {
      const state = mayActOn(record, viewer, runner.seat);
      if (!state.targetLive && !state.revoked && !state.mayAct) continue;
      row.append(doc.createTextNode(`${record.name} — `));
      if (state.revoked) {
        row.append(element(doc, "span", "staff-record-state is-revoked", "revoked"));
      } else if (state.targetLive) {
        row.append(element(doc, "span", "staff-record-state", "granted"));
        if (state.mayAct) {
          const revoke = element(doc, "button", "staff-record-action", "Revoke");
          revoke.type = "button";
          revoke.dataset.confirmKind = "revoke";
          revoke.dataset.confirmRecord = record.name;
          revoke.dataset.confirmSeat = runner.seat;
          revoke.addEventListener("click", () => confirm("revoke", record.name, runner.seat, revoke, record.regime));
          row.append(doc.createTextNode(" · "), revoke);
        }
      } else {
        const grant = element(doc, "button", "staff-record-action", "not granted");
        grant.type = "button";
        grant.dataset.confirmKind = "grant";
        grant.dataset.confirmRecord = record.name;
        grant.dataset.confirmSeat = runner.seat;
        grant.addEventListener("click", () => confirm("grant", record.name, runner.seat, grant));
        row.append(grant);
      }
    }
    list.append(row);
  }
  if (list.childElementCount === 0) list.textContent = "no grants in this reading";
  outer.append(list);
  return outer;
};

const renderRunner = (doc, runner, snapshot, viewer, now, confirm) => {
  const card = element(doc, "article", "staff-card");
  const row = element(doc, "header", "staff-row");
  const live = snapshot.running.find((run) => run.seat === runner.seat);
  row.append(
    element(doc, "h2", "", runner.seat),
    element(doc, "span", "staff-promise", runner.hasResumeArgv ? "answers in minutes" : "fresh mind each time"),
  );
  if (live) {
    const status = element(doc, "span", "staff-live");
    status.append(
      element(doc, "span", "staff-live-dot"),
      doc.createTextNode(`running now · ${live.record} · ${elapsed(live.started, now)}`),
    );
    row.append(status);
  }
  const summon = element(doc, "a", "staff-summon", "Summon");
  summon.href = `./?as=${encodeURIComponent(viewer)}#margin`;
  row.append(summon);

  const machine = `${runner.machine.egress === "none" ? "no internet" : "internet"} · ${
    runner.machine.repos.length === 0 ? "no declared repositories" : runner.machine.repos.join(" · ")}`;
  const runs = snapshot.runs.filter((run) => run.seat === runner.seat);
  const last = runs.at(-1);
  const facts = element(doc, "div", "staff-facts");
  facts.append(
    recordsFact(doc, runner, snapshot, viewer, confirm),
    fact(doc, "Machine", machine, "staff-machine"),
  );
  const lastRun = fact(doc, "Last run", last ? ledgerVoice(last) : "none in the recent ledger window", "staff-last-run");
  if (last) carryRawLedger(lastRun, last);
  facts.append(lastRun);
  card.append(row, facts);
  if (last) card.append(element(doc, "p", "staff-log-dir", last.logDir));
  if (runs.length > 0) {
    const history = element(doc, "details", "staff-history");
    history.append(element(doc, "summary", "", `History · ${runs.length} in the recent window`));
    const list = element(doc, "ol");
    for (const run of [...runs].reverse()) {
      const item = element(doc, "li");
      item.append(
        carryRawLedger(element(doc, "p", "staff-history-run", ledgerVoice(run)), run),
        element(doc, "p", "staff-log-dir", run.logDir),
      );
      list.append(item);
    }
    history.append(list);
    card.append(history);
  }
  return card;
};

let nextMcpId = 0;
const callMcpTool = async (fetcher, name, args) => {
  const response = await fetcher("/.well-known/zettel/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: ++nextMcpId,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (!response.ok) throw new Error(`signed write door answered ${response.status}`);
  const body = await response.json();
  if (!object(body)) throw new Error("signed write door returned an unreadable reply");
  if (body.error !== undefined) {
    throw new Error(object(body.error) && typeof body.error.message === "string"
      ? body.error.message : "signed write door refused the call");
  }
  if (!object(body.result) || typeof body.result.isError !== "boolean") {
    throw new Error("signed write door returned an unreadable result");
  }
  if (body.result.isError) {
    const first = Array.isArray(body.result.content) ? body.result.content[0] : undefined;
    throw new Error(object(first) && typeof first.text === "string"
      ? first.text : "signed write door refused the call");
  }
};

export const mountStaff = ({
  doc = document,
  location = window.location,
  fetcher = window.fetch.bind(window),
  every = window.setInterval.bind(window),
  cancel = window.clearInterval.bind(window),
  now = Date.now,
} = {}) => {
  const viewer = new URL(location.href).searchParams.get("as")?.trim() ?? "";
  const list = doc.getElementById("staff-list");
  const count = doc.getElementById("staff-count");
  const refusal = doc.getElementById("staff-refusal");
  const viewerNode = doc.getElementById("staff-viewer");
  if (!list || !count || !refusal || !viewerNode) throw new Error("staff page is incomplete");
  viewerNode.textContent = viewer;
  const back = doc.getElementById("staff-back");
  // BACK TO THE SURFACE THAT SENT YOU. The zoom page links here with `view=zoom`; without honouring
  // it, "Colophon" returned a zoom reader to the classic page. (Summon, above, still opens the
  // classic margin: the zoom page has no margin to summon into, so that is a design question rather
  // than a link to repoint.)
  const fromZoom = new URL(location.href).searchParams.get("view") === "zoom";
  const address = new URL(location.href);
  const record = address.searchParams.get("record");
  const segments = record?.split("/");
  const validRecord = segments?.every(part => part !== "" && part !== "." && part !== ".." && !part.includes("\\"));
  const base = address.pathname.startsWith("/.staff/")
    ? (validRecord ? `/${segments.map(encodeURIComponent).join("/")}/` : "/")
    : "./";
  if (back) back.href = `${base}${fromZoom && (base !== "/") ? "zoom/" : ""}?as=${encodeURIComponent(viewer)}`;
  if (viewer === "") {
    count.textContent = "Staff unavailable";
    refusal.textContent = "This page needs a seat in ?as= before it can read the staff.";
    refusal.hidden = false;
    return () => {};
  }

  let reading = false;
  let etag = null;
  let activeDismissal = null;
  const confirm = (kind, record, seat, trigger, regime) => {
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
      const current = [...list.querySelectorAll(".staff-record-action")].find((button) =>
        button.dataset.confirmKind === kind
        && button.dataset.confirmRecord === record
        && button.dataset.confirmSeat === seat);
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
        await callMcpTool(fetcher, kind === "grant" ? "zettel_grant" : "zettel_revoke", {
          record,
          seat: viewer,
          [kind === "grant" ? "grantee" : "target"]: seat,
        });
        dismissal.destroy();
        if (activeDismissal === dismissal) activeDismissal = null;
        card.remove();
        etag = null;
        await read();
      } catch (err) {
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
  const read = async () => {
    if (reading || doc.hidden) return;
    reading = true;
    try {
      const response = await fetcher("/.well-known/zettel/staff", {
        method: "GET",
        ...(etag === null ? {} : { headers: { "If-None-Match": etag } }),
      });
      const nextEtag = response.headers.get("etag");
      if (nextEtag !== null) etag = nextEtag;
      if (response.status === 304) return;
      if (!response.ok) throw new Error(`staff reader answered ${response.status}`);
      const snapshot = snapshotOf(await response.json());
      const openDismissal = activeDismissal;
      list.replaceChildren(...snapshot.runners.map((runner) => renderRunner(doc, runner, snapshot, viewer, now(), confirm)));
      if (snapshot.runners.length === 0) list.append(element(doc, "p", "staff-empty",
        "No runner is configured in $XDG_CONFIG_HOME/zettel/runners.json (or ~/.config/zettel/runners.json when XDG_CONFIG_HOME is unset)."));
      openDismissal?.dismiss();
      count.textContent = `${snapshot.runners.length} staff · ${snapshot.running.length} running now`;
      refusal.hidden = true;
    } catch (err) {
      list.replaceChildren();
      count.textContent = "Staff unavailable";
      refusal.textContent = err instanceof Error ? err.message : String(err);
      refusal.hidden = false;
    } finally { reading = false; }
  };
  const onVisibility = () => { if (!doc.hidden) void read(); };
  doc.addEventListener("visibilitychange", onVisibility);
  void read();
  const timer = every(read, 5_000);
  return () => {
    cancel(timer);
    doc.removeEventListener("visibilitychange", onVisibility);
    activeDismissal?.destroy();
    activeDismissal = null;
  };
};

if (typeof document !== "undefined" && document.documentElement.dataset.staffPage === "true") mountStaff();
