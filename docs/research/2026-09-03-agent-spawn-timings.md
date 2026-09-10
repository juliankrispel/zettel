# Agent spawn timings: cold, then resumed

Measured 2026-09-02 on this machine for Track B item 1 of the agents kickoff.

## Conclusion

**Do not build the warm hold yet. Spawn-per-turn is cold enough.** A fresh first summon reached a
landed useful write in a median **7.016 s** for the small record and **8.580 s** for the large
record. Continuing the conversation with `--resume` reduced those medians to **4.530 s** and
**5.175 s**. The fresh large-record start fits the product's “answers in minutes” promise, while
the resumed large-record path is already conversational. A held process has no measured need to
pay for its extra lifecycle yet; revisit only if user testing rejects the observed resumed tail
(the slowest of these three large resumed writes landed at 5.530 s).

## Median milestones

Times are cumulative from process start. “Write called” is the first useful
`zettel_append` tool-use event; “write landed” is its matching successful tool-result receipt.

| Record | Session | First MCP call | Read done | Write called | Write landed | Process exit |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| small | cold | 5.233 s | 5.240 s | 6.993 s | **7.016 s** | 8.544 s |
| small | resumed | 2.614 s | 2.629 s | 4.496 s | **4.530 s** | 6.237 s |
| large | cold | 5.913 s | 6.661 s | 8.536 s | **8.580 s** | 10.128 s |
| large | resumed | 2.722 s | 3.344 s | 5.136 s | **5.175 s** | 7.134 s |

Resume saved 2.485 s (35%) on the small record and 3.405 s (40%) on the large record at the
landed-write milestone. The MCP read itself was not the long pole: its median call-to-result time
was about 0.01 s small and 0.59 s large. Resume's large-record saving was almost entirely before
the first MCP call (5.913 s cold versus 2.722 s resumed); read-result to append-call time was
effectively unchanged (1.783 s cold versus 1.779 s resumed).

## Raw runs

All values are cumulative seconds from process start. Runs were sequential. Each resumed run
continued the cold session with the same UUID.

| Run | First MCP call | Read done | Write called | Write landed | Process exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| small cold 1 | 5.233 | 5.240 | 6.993 | 7.016 | 8.519 |
| small cold 2 | 5.229 | 5.240 | 6.967 | 6.985 | 8.544 |
| small cold 3 | 6.853 | 6.867 | 8.848 | 8.877 | 10.441 |
| small resumed 1 | 2.369 | 2.378 | 4.014 | 4.037 | 5.579 |
| small resumed 2 | 2.765 | 2.781 | 4.496 | 4.530 | 6.237 |
| small resumed 3 | 2.614 | 2.629 | 4.501 | 4.531 | 6.455 |
| large cold 1 | 5.913 | 6.661 | 8.536 | 8.580 | 10.128 |
| large cold 2 | 8.261 | 8.835 | 10.618 | 10.662 | 12.295 |
| large cold 3 | 5.813 | 6.397 | 8.166 | 8.211 | 10.028 |
| large resumed 1 | 2.722 | 3.344 | 5.136 | 5.175 | 7.134 |
| large resumed 2 | 2.507 | 3.086 | 4.776 | 4.820 | 6.309 |
| large resumed 3 | 3.112 | 3.698 | 5.477 | 5.530 | 7.343 |

## Method

- Machine: MacBook Pro `Mac15,9`, Apple M3 Max (16 cores), 64 GB RAM, arm64, macOS 26.3
  (25D125).
- Claude Code: the current native executable `/Users/juliankrispel/.local/bin/claude`, version
  2.1.258, `claude -p --model sonnet` (resolved model: `claude-sonnet-5`). Output was
  `stream-json --verbose`.
- MCP: `--strict-mcp-config` with one HTTP server named `colophon`, pointing to
  `http://127.0.0.1:9388/.well-known/zettel/mcp`. The butler was build `792a7645`, protocol 5,
  and remained the same process for every valid run.
- Tools: the task allowed `mcp__colophon__zettel_read` (small),
  `mcp__colophon__zettel_find` (large), and `mcp__colophon__zettel_append`. Shell, file-editing,
  filesystem search, web, notebook and subagent tools were disallowed.
- Small source and sole write target: the purpose-created signed held record
  `SCRATCH agent spawn probe 2026-09-03`. Its initial MCP HTTP read response was 448 bytes; it
  grew only by the probe observations during the runs.
- Large source: the live `newsprint-lifetime` record, read only. It was 4.8 MB on disk with 598
  transaction files. `zettel_find` loaded/replayed that record and searched for its known opening
  heading, `One window, many documents`, returning a brief-sized 158-byte MCP HTTP response (68
  bytes of tool text). Every large-run append went to the scratch record, never to
  `newsprint-lifetime`.
- Task shape: perform one brief-sized read of the assigned record (`zettel_read` body for small,
  `zettel_find` for large), then append one concise observation naming the heading actually read.
  Three independent cold sessions were run for each size; each was immediately followed by one
  process started with `--resume <cold-session-uuid>` and the same task shape.
- Timing: a Node standard-library wrapper took a monotonic timestamp immediately before spawning
  the process and timestamped each stdout JSON line on receipt. The first MCP milestone is the
  first tool-use whose name begins `mcp__` (not Claude's deferred `ToolSearch`). Read and write
  completion are the matching tool-result events by tool-use ID. Medians are the middle of the
  three unrounded observations shown above.
- Raw JSONL logs were kept in `/private/tmp/agent-spawn-probe-runs/` for this sitting rather than
  committed because the large tool-result events contain the full record reading. The complete
  extracted raw timings are in the table above.

A preliminary full-body large-record task returned 98,181 HTTP bytes and crossed Claude Code's
96,576-character tool-output limit on one cold/resumed pair. Those exploratory runs are excluded;
the valid large sample above uses the brief-sized retrieval the kickoff asks for.

## Machine caveat found before measurement

Bare `claude` on this shell resolves to a stale Homebrew Claude Code 1.0.67, while the current
native 2.1.258 install is later on PATH. Two setup pilots through 1.0.67 failed before any model or
MCP tool call: the user setting contains the invalid model string `claude-fable-5-1[1m]`, and that
old client's `sonnet` alias resolves to the retired `claude-sonnet-4-20250514`. Those pilots are
excluded from the three-by-three samples. A future runner entry on this machine should use the
current executable's absolute argv path rather than inherit this PATH ordering.

No product code or configuration changed.
