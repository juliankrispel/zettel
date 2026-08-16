# Zettel agent-interaction evaluation

This AutoContext scenario evaluates collaboration designs against the failure observed in a real
Codex Desktop sitting: Zettel delivered a wake, but the host did not schedule another agent turn,
and one wake concealed several outstanding threads.

The target is sustained document interaction through an explicit settled state. Watcher uptime and
roster presence are routing signals, not the score.

Run from this directory:

```sh
autoctx scenario create --from-spec zettel-agent-interaction.json
autoctx run zettel-agent-interaction --provider openai --iterations 3 --json
```

Generated `knowledge/` and `runs/` artifacts are local evidence and are intentionally ignored.

## First run

On 2026-08-16, OpenAI run `run-1786865433725` reached the configured quality threshold in its
first round with score `0.96` (so the requested three-iteration ceiling stopped after one). Its
recommended boundary was:

- Zettel owns a record-derived, machine-readable settlement check and makes it the visible next
  action after replies.
- The host adapter owns wake-to-turn scheduling and must not accept a stopped turn while the check
  says work remains.
- Acknowledgement proves pickup; presence proves routing; neither proves completed interaction.

The implementation deliberately narrows the generated proposal's claim: a conversational zero
cannot infer whether assigned work was performed. `zettel settle` is therefore an explicit agent
declaration, accepted only after the record-derived unanswered count reaches zero.
