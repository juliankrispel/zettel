# The shell's design tokens — exported from Paper, the one named set

*2026-09-03, advisor/claude. Source of truth: the design-token registry in the Paper file
"Colophon quiet" (38 tokens). This file is that registry's CSS export plus the application
rules. `tools/newsprint/web/.shell/tokens.css` MUST resolve to these values, and the shell's
css-contract gate asserts them literally. A change starts in Paper, lands here, then in code —
never the other way.*

## The export (verbatim from Paper)

```css
:root {
  --ink: #1A1712;            /* body ink */
  --ink-strong: #0E0C09;     /* titles, headings */
  --ink-soft: #4A4137;       /* secondary text, UI copy */
  --ink-muted: #8D867A;      /* timestamps, hints, counts */
  --paper: #EFEBE0;          /* the page ground */
  --paper-chrome: #F4F0E6;   /* masthead and chrome bands — NEVER white */
  --paper-soft: #F7F3E9;     /* inset wells: reply nests, composers */
  --paper-raised: #FFFDF8;   /* cards and sheets on the paper */
  --hairline: rgb(26 23 18 / 16%);   /* rules; 10–13% for inner dividers */
  --action: #2E6152;         /* THE interactive color: links, fills, focus, agent seats */
  --action-ink: #F2EFE7;     /* text on an action fill */
  --identity: #7A4A1F;       /* human seat names; identity, never “clickable” */
  --obligation: #9E4A0F;     /* waiting-on-you only: dots, counts, newness */
  --warning: #8A5424;        /* stale, grant-needed, concurrent-decision */
  --danger: #8A3324;         /* Stop, refusal accents */
  --danger-deep: #7A1F14;    /* refusal banner fill */
  --highlight: rgb(241 188 38 / 30%);  /* passage wash */
  --font-document: Literata, 'Iowan Old Style', Charter, Georgia, serif;
  --font-talk: Inter, system-ui, sans-serif;
  --font-address: 'IBM Plex Mono', 'SF Mono', Menlo, monospace;
  --size-kicker: 10.5px;     /* mono kickers, ls .07–.14em, weight 600 */
  --size-meta: 11px;
  --size-ui: 12.5px;
  --size-masthead: 14.5px;   /* Literata 600 */
  --size-body: 17px;         /* leading 1.62 */
  --size-h2: 24px;           /* Literata 700 */
  --size-title: 38px;        /* Literata 700, leading 1.12 */
  --leading-body: 162%;
  --leading-ui: 150%;
  --masthead-h: 52px;
  --measure-doc: 660px;
  --measure-margin: 400px;
  --gap-columns: 40px;
  --pad-card: 14px;
  --radius-paper: 0px;       /* paper is sharp */
  --radius-sheet: 3px;       /* large sheets, banners */
  --radius-control: 5px;     /* buttons, cards, inputs, rows */
  --radius-pill: 999px;      /* status pills and dots only */
}
```

## Application laws (what the values cannot say alone)

1. **One meaning per hue.** `--action` is the only color that means "interactive". `--identity`
   never styles a control; `--obligation` never styles a link. A component needing a second
   interactive color is a design question, not a token pick.
2. **The masthead is `--paper-chrome` on `--paper`, split by `--hairline`.** Never white, never
   a shadow band. Its title is `--font-document` at `--size-masthead`, weight 600, no underline.
3. **The document column is `--measure-doc`, centered in the space left of the margin**; the
   margin is `--measure-margin`; `--gap-columns` between. Fonts are vendored from
   `/.app/fonts/` exactly as legacy — never a CDN.
4. **Dark mode derives, it does not fork**: the shipped dark ramp maps role-for-role
   (`newsprint.css`'s dark block is the reference); `--action` may deepen for contrast but stays
   one hue. Until the dark pass is done, light-only is honest; a wrong dark theme is not.
5. **Every gate that asserts these asserts the RESOLVED value** (getComputedStyle), not the
   declaration — unstyled hosts pass declaration checks.

## Sync rule

The Paper registry is the design's home; this file is its committed shadow; `tokens.css` is its
consumer. The css-contract test pins code to this file. When a board disagrees with the
registry, the board is wrong or the registry is stale — fix in Paper first, re-export, recommit.
