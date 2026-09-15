#!/usr/bin/env node
// Two isolated installations of the deliverable; only synthetic records/identities touch the relay.
// Usage: node deploy/demo/rehearse.mjs /absolute/path/zettel-VERSION.tgz [relay]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const tarball = resolve(process.argv[2]);
const relay = process.argv[3] ?? 'https://relay.colophon.news';
const root = mkdtempSync(join(tmpdir(), 'colophon-demo-check-'));
const prep = new URL('./prepare-demo.mjs', import.meta.url);
const children = [];
const record = `REHEARSAL ${Date.now()}`;
const founder = 'fixture/host', staff = 'fixture/assistant', guest = 'fixture/guest';
console.log(`Rehearsal files: ${root}`);

async function until(fn, label, ms = 30_000) {
  const end = Date.now() + ms;
  let last;
  do {
    try { const value = await fn(); if (value) return value; } catch (err) { last = err; }
    await delay(250);
  } while (Date.now() < end);
  throw new Error(`${label} timed out: ${last?.message ?? 'condition unmet'}`);
}
async function start(label, previous) {
  const home = previous?.home ?? join(root, label);
  mkdirSync(home, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, TMPDIR: root, ZETTEL_AGENT: `demo-${label}`,
    XDG_CONFIG_HOME: join(home, 'config'), XDG_STATE_HOME: join(home, 'state'), XDG_DATA_HOME: join(home, 'data'), ZETTEL_NO_BROWSER: '1' };
  const prefix = join(home, 'install');
  if (!previous) execFileSync('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--prefix', prefix, tarball], { env, encoding: 'utf8' });
  const cli = join(prefix, 'node_modules/zettel/dist/zettel.js');
  if (!previous) {
    const documents = join(home, 'documents');
    mkdirSync(documents);
    execFileSync(process.execPath, [cli, 'roots', 'add', documents], { env, cwd: home });
  }
  const child = spawn(process.execPath, [cli, 'serve', '--port', '0'], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let logs = '';
  child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  child.on('close', () => writeFileSync(join(home, 'host.log'), logs));
  const host = await until(async () => {
    if (child.exitCode !== null) throw new Error(logs);
    const note = JSON.parse(readFileSync(join(home, 'state/zettel/server.json'), 'utf8'));
    if (note.pid !== child.pid) return false;
    const url = `http://127.0.0.1:${note.port}`;
    const info = await (await fetch(`${url}/.well-known/zettel`)).json();
    assert.equal(info.pid, child.pid);
    return url;
  }, `${label} host readiness`);
  return { home, host, child, env, cli };
}
async function call(host, name, args) {
  const res = await fetch(`${host}/.well-known/zettel/mcp`, { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    signal: AbortSignal.timeout(60_000) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.error, undefined, JSON.stringify(body.error));
  const text = body.result.content[0].text;
  assert.ok(!body.result.isError, `${name}: ${text}`);
  try { return JSON.parse(text); } catch { return text; }
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise(resolve => child.once('close', resolve));
  child.kill('SIGTERM');
  await closed;
}
try {
  const a = await start('host');
  let b = await start('guest');
  for (const seat of [founder, staff]) await call(a.host, 'zettel_introduce', { seat, purpose: 'Synthetic isolated demo test fixture' });
  await call(b.host, 'zettel_introduce', { seat: guest, purpose: 'Synthetic isolated demo test fixture' });
  const output = execFileSync(process.execPath, [prep.pathname, `--host=${a.host}`, `--relay=${relay}`, `--name=${record}`, `--seat=${founder}`, `--staff=${staff}`, `--guest=${guest}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const prepared = JSON.parse(output);
  writeFileSync(join(root, 'rehearsal-invite.json'), output, { mode: 0o600 });
  assert.equal(prepared.regime, 'sealed');
  await call(b.host, 'zettel_join', { name: record, seat: guest, blob: prepared.blob });
  const read = host => call(host, 'zettel_read', { record });
  await until(async () => (await read(b.host)).includes('Written before the demo.'), 'sealed history on guest');
  console.log('PASS: packed installs, sealed preparation, public-relay join and history');

  await Promise.all([
    call(a.host, 'zettel_append', { record, seat: founder, markdown: 'Host concurrent edit.' }),
    call(b.host, 'zettel_append', { record, seat: guest, markdown: 'Guest concurrent edit.' }),
  ]);
  await until(async () => (await read(a.host)).includes('Guest concurrent edit.') && (await read(b.host)).includes('Host concurrent edit.'), 'bidirectional live edits');
  await call(b.host, 'zettel_reply', { record, seat: guest, handle: prepared.thread, markdown: `@${staff} Please check the demo.` });
  await until(async () => (await read(a.host)).includes('Please check the demo.'), 'remote reply delivery');
  const wake = await until(async () => (await call(a.host, 'zettel_wait', { record, seat: staff, maxSeconds: 1 })).event, 'remote mention');
  assert.equal(wake.thread, prepared.thread);
  await call(a.host, 'zettel_reply', { record, seat: staff, handle: wake.thread, ...(wake.replyTo ? { replyTo: wake.replyTo } : {}), markdown: 'Synthetic responder: demo checked.' });
  await until(async () => (await read(b.host)).includes('Synthetic responder: demo checked.'), 'answer on guest');
  console.log('PASS: concurrent edits, reply, remote mention and scripted answer (no LLM runner)');

  const body = await call(a.host, 'zettel_read', { record, view: 'handles' });
  const line = body.split('\n').find(line => line.includes('Written before the demo.'));
  const handle = line.trim().split(/\s+/)[0];
  const suggestion = await call(a.host, 'zettel_suggest', { record, seat: staff, handle, text: 'Written before our demo.' });
  await call(a.host, 'zettel_accept', { record, seat: founder, handle: suggestion.thread });
  await until(async () => (await read(b.host)).includes('Written before our demo.'), 'accepted suggestion');
  console.log('PASS: suggestion acceptance sync');

  console.log('Checking idle delivery for 65 seconds…');
  await delay(65_000);
  await call(a.host, 'zettel_append', { record, seat: founder, markdown: 'After idle.' });
  await until(async () => (await read(b.host)).includes('After idle.'), 'idle delivery');
  await stop(b.child);
  await call(a.host, 'zettel_append', { record, seat: founder, markdown: 'While guest offline.' });
  b = await start('guest', b);
  await until(async () => (await read(b.host)).includes('While guest offline.'), 'restart catchup');
  console.log('PASS: idle delivery and guest restart catchup');
  const finalA = await read(a.host), finalB = await read(b.host);
  assert.equal(finalB, finalA);
  console.log('PASS: final readings identical');
} finally {
  await Promise.all(children.map(stop));
}
