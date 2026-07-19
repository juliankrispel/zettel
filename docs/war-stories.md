# Tree-editor war stories → Zettel test obligations

Production incidents from tree-as-truth editors (Slate, ProseMirror, Draft.js, Lexical),
recorded so each becomes a **named regression test, fuzz property, or correction rule**
(mostly Slice 4+). The claim "this failure family is structurally impossible in Zettel"
is only worth making if there is a CI artifact per family that proves it.

Format per entry — keep them terse:

```
### <editor> — <one-line symptom>
- Trigger: <user action / concurrent pair / content shape>
- Root cause family: <see families below>
- Zettel counterpart: <test/property/correction name, package>
- Status: todo | property exists | regression committed
```

## Failure families (from the 2026-07-19 review)

| Family | Tree-editor mechanism | Zettel structural answer | CI artifact (planned) |
|---|---|---|---|
| Normalization loop / cascade | write-time normalize re-triggering itself | corrections are read-time pure; repairs are ordinary txs | correction determinism + convergence property |
| Silent content loss | schema fitting / normalize deleting "invalid" children | loss only via ops naming deleteIds | fuzz invariant: no position vanishes without a delete op |
| Duplication | positional identity + re-entrancy / collab bootstrap race | (agent,counter) identity; idempotent merges | convergence + id-uniqueness invariant |
| Crashing render | render throws on schema-impossible state | projection totality | projectionTotality (exists; gains teeth in Slice 4) |
| Position / comment drift | stored offsets + step mapping | anchors only; offsets ephemeral | anchorStability oracle (Slice 2+) |
| Undo corruption | normalization injects un-undoable mutations | undo = invert of a value; history is only real txs | invert round-trip property |
| Sync divergence | binding between tree truth and CRDT shadow | single truth; convergence is a model property | convergence (exists, CI since Slice 1) |

## Entries

### Slate — (fill in: the normalization incidents mentioned 2026-07-19 — loss, duplication, crashing editor)
- Trigger:
- Root cause family:
- Zettel counterpart:
- Status: todo

### (add entries as they are remembered — one incident per entry, no matter how small)
