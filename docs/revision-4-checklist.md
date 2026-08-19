# Revision 4 — the homepage's retirement checklist

> **Superseded 2026-08-19.** The homepage retired by deleting the bespoke `tools/homepage/`
> editor/extract/render/publish package. `site/homepage.zettel/` and `site/index.html` remain
> frozen historical artifacts. Revision 4 was not published by this change; the pending publish
> ceremony was replaced by retirement, so instructions below that require the deleted pipeline
> are retained as history, not runnable work.

> **This checklist was referenced in rulings before it existed. It exists now so the references have
> a referent.**
>
> Items below were each ruled onto "the Revision 4 checklist" at different moments, by different
> sessions, into a document nobody had created — so the rulings pointed at nothing and each new pass
> re-derived them. Created 2026-08-04 during a branch-disposition pass, which turned up the third
> such reference in a week.

**What Revision 4 is.** The homepage (`site/homepage.zettel/` + `tools/homepage/`) retires as a
**finished artifact** once Julian publishes Revision 4. It is not deleted: the record stays as the
first collaboration's memory. No further slices target it — see
[`docs/editor-lane.md`](editor-lane.md) § Appendix and the task board's mothball footer.

**Whose hands.** Items 1–3 are preparatory and can be done by any session. **Item 4 is Julian's
alone** — publishing is an outward-facing act and the dateline is reserved for his hand.

---

## 1. The multi-seat caveat retires with the surface

**Today:** no multi-seat live sessions on the homepage surface. The homepage editor
(`tools/homepage/web/`) still folds peer transactions in **arrival order**, so under concurrent live
editing the screen can transiently diverge from canonical materialization — two seats typing at the
same spot see different text, and a reload changes it.

**The record was never at risk: this is a view bug, not a write bug.**

Newsprint was migrated to derive from the Store ([ADR 023](decisions/023-editor-derives-from-store.md));
the homepage deliberately was not, precisely because it retires here. Pinned by
`packages/view-dom/src/mount.sibling-order.test.ts` and
`tools/collab-proto/test/sibling-order-live.test.ts` — **if those go red, the homepage was migrated
after all and this caveat is spent.**

- [x] On retirement, strike the caveat from `CLAUDE.md` — it is scoped to a live surface that no
      longer accepts live sessions.

## 2. `claude/conversation-pane` — review the idea, then delete the branch

The branch holds an **unlanded** selection-consolidation affordance: `#createAffordance`, one element
holding *Comment | Gloss* hairline-divided, replacing the old `#commentBtn`/`#glossBtn` pair.
Verified absent from `main`'s `tools/homepage/web/index.html`. Its spec and plan were recovered to
`docs/superpowers/` (`e2fa1c7`); the branch is kept **only** for this review.

**Review the idea, not the code.** Unlanded work on a scheduled corpse is not a debt, it is a
bequest — the question is whether the **Margin** slice wants a single consolidated selection
affordance, not whether this implementation should be salvaged.

- [ ] Decide: does the Margin want the concept?
- [ ] Then delete the branch (record its SHA first — `git branch -D` after reading the check, never
      chained to it).

## 3. Retirement closes the last surface with the old divergence behaviour

Worth stating as what it is: **the fix lands by retirement, not by migration.**

Newsprint already derives from the Store, so the arrival-order fold survives on exactly one live
surface — this one. When the homepage stops accepting live sessions, the transient-divergence class
has no remaining home in a shipping editor.

- [x] On retirement, note in the war stories / ADR 023's record that the class closed here, and by
      which mechanism. A defect that ends because its last host retires should say so plainly; it is
      not the same as a defect that was fixed, and a later reader deserves to know which happened.

## 4. Owner's records review, and the publish ceremony — Julian only

- [ ] Records review: [`docs/homepage-record-followups.md`](homepage-record-followups.md).
- [superseded] Publish Revision 4 via the bespoke pipeline. The pipeline retired on 2026-08-19;
      Revision 4 was not published by the retirement change.
- [ ] The dateline ("Revision N") is **reserved for Julian's hand** — never touched by a session, not
      in edits, not in tests, not in fixtures.

**Standing freeze, unchanged by this checklist:** do **not** compact or re-serialize `base.json`, and
the gloss→island migration stays retired-not-unblocked — it will not be run against the live record.
See [`docs/mark-lww-atemporality-finding.md`](mark-lww-atemporality-finding.md) § Freeze and
[ADR 019](decisions/019-retirement-by-name.md).
