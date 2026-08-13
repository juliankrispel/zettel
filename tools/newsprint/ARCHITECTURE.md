# Newsprint UI ownership

Preact owns Newsprint's user-interface structure and UI-local interaction state. The document
editor remains an opaque imperative implementation.

## The seam

- `*-view.tsx` modules render chrome from snapshots and actions. They do not construct or mutate
  DOM with `createElement`, `innerHTML`, `replaceChildren`, or `textContent`.
- Small `render*`, `create*`, and `install*` adapters mount those views into durable hosts and
  translate between Preact and browser/editor APIs.
- Browser geometry, `Selection`/`Range`, scrolling, focus restoration, observers, native dialog
  lifecycle, Web Animations, and editor-owned DOM decoration remain imperative adapters.
- `#editor`, `.composer-input`, and `.turn-edit-host` are opaque editor hosts. Preact may create a
  host, but it never reconciles children after an editor mounts there.
- The Store remains the only transaction materializer. Preact receives derived view snapshots; a
  render never replays history or derives the document on the synchronous keypress path.

## Durable hosts

The following identities are behavioral contracts, not implementation details:

- `#editor` survives chrome updates and is owned by `@zettel/editor` while live.
- `#pane-composer` survives pane repaints and thread arrivals.
- An active `.turn-edit-host` survives peer replies and reactions until the edit closes.
- Composer surface registration and floating-toolbar attachment occur once per composer lifetime.

The focused pane, composer, rail, changes, and browser tests gate these contracts. `ui-ownership.test.ts`
prevents declarative view modules from drifting back to manual DOM construction.
