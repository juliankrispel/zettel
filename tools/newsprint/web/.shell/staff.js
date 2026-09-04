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
      || stringArray(record.granted) || typeof record.error === "string"))) {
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

const renderRunner = (doc, runner, snapshot, viewer, now) => {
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

  const visibleRecords = snapshot.records.filter((record) => record.signed === false
    || record.granted?.includes(runner.seat) || typeof record.error === "string");
  const records = visibleRecords.length === 0 ? "no grants in this reading" : visibleRecords.map((record) => {
    if (record.signed === false) return `${record.name} — unsigned — runner entry alone governs`;
    return typeof record.error === "string" ? `${record.name} — ${record.error}` : `${record.name} — granted`;
  }).join(" · ");
  const machine = `${runner.machine.egress === "none" ? "no internet" : "internet"} · ${
    runner.machine.repos.length === 0 ? "no declared repositories" : runner.machine.repos.join(" · ")}`;
  const runs = snapshot.runs.filter((run) => run.seat === runner.seat);
  const last = runs.at(-1);
  const facts = element(doc, "div", "staff-facts");
  facts.append(
    fact(doc, "Records", records, "staff-records"),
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
  if (back) back.href = `./?as=${encodeURIComponent(viewer)}`;
  if (viewer === "") {
    count.textContent = "Staff unavailable";
    refusal.textContent = "This page needs a seat in ?as= before it can read the staff.";
    refusal.hidden = false;
    return () => {};
  }

  let reading = false;
  let etag = null;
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
      list.replaceChildren(...snapshot.runners.map((runner) => renderRunner(doc, runner, snapshot, viewer, now())));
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
  };
};

if (typeof document !== "undefined" && document.documentElement.dataset.staffPage === "true") mountStaff();
