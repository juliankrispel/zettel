import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { expect, test } from "vitest";

const dir = resolve(process.cwd(), "tools/newsprint/web/.shell");
const tokens = readFileSync(resolve(dir, "tokens.css"), "utf8");
const shell = readFileSync(resolve(dir, "shell.css"), "utf8");
const documentPath = resolve(dir, "document.css");
const documentCss = existsSync(documentPath) ? readFileSync(documentPath, "utf8") : "";
const toolbarPath = resolve(dir, "toolbar.css");
const toolbarCss = existsSync(toolbarPath) ? readFileSync(toolbarPath, "utf8") : "";
const minimapPath = resolve(dir, "minimap.css");
const minimapCss = existsSync(minimapPath) ? readFileSync(minimapPath, "utf8") : "";
const marginPath = resolve(dir, "margin.css");
const marginCss = existsSync(marginPath) ? readFileSync(marginPath, "utf8") : "";
const changesPath = resolve(dir, "changes.css");
const changesCss = existsSync(changesPath) ? readFileSync(changesPath, "utf8") : "";
const suggestionsPath = resolve(dir, "suggestions.css");
const suggestionsCss = existsSync(suggestionsPath) ? readFileSync(suggestionsPath, "utf8") : "";
const zoomPath = resolve(dir, "zoom.css");
const zoomCss = existsSync(zoomPath) ? readFileSync(zoomPath, "utf8") : "";
const staffPath = resolve(dir, "staff.css");
const staffCss = existsSync(staffPath) ? readFileSync(staffPath, "utf8") : "";
const staffHtml = readFileSync(resolve(dir, "staff.html"), "utf8");
const ruledCss = `${shell}\n${documentCss}\n${toolbarCss}\n${minimapCss}\n${marginCss}\n${changesCss}\n${suggestionsCss}\n${staffCss}\n${zoomCss}`;
const html = readFileSync(resolve(dir, "index.html"), "utf8");
const styledHtml = (): string => html
  .replace(/<link rel="stylesheet" href="\.\/tokens\.css">/, `<style>${tokens}</style>`)
  .replace(/<link rel="stylesheet" href="\.\/shell\.css">/, `<style>${shell}</style>`)
  .replace(/<link rel="stylesheet" href="\.\/document\.css">/, `<style>${documentCss}</style>`)
  .replace(/<link rel="stylesheet" href="\.\/toolbar\.css">/, `<style>${toolbarCss}</style>`)
  .replace(/<link rel="stylesheet" href="\.\/minimap\.css">/, `<style>${minimapCss}</style>`)
  .replace(/<link rel="stylesheet" href="\.\/margin\.css">/, `<style>${marginCss}</style>`)
  .replace("</head>", `<style>${changesCss}</style></head>`)
  .replace("</head>", `<style>${suggestionsCss}</style></head>`)
  .replace(/<script type="module"[^>]*><\/script>/, "");

const CONTRACT = {
  "--ink": "#1A1712",
  "--ink-strong": "#0E0C09",
  "--ink-soft": "#4A4137",
  "--ink-muted": "#8D867A",
  "--paper": "#EFEBE0",
  "--paper-chrome": "#F4F0E6",
  "--paper-soft": "#F7F3E9",
  "--paper-raised": "#FFFDF8",
  "--hairline": "rgb(26 23 18 / 16%)",
  "--action": "#2E6152",
  "--action-ink": "#F2EFE7",
  "--identity": "#7A4A1F",
  "--obligation": "#9E4A0F",
  "--warning": "#8A5424",
  "--danger": "#8A3324",
  "--danger-deep": "#7A1F14",
  "--highlight": "rgb(241 188 38 / 30%)",
  "--font-document": "Literata, 'Iowan Old Style', Charter, Georgia, serif",
  "--font-talk": "Inter, system-ui, sans-serif",
  "--font-address": "'IBM Plex Mono', 'SF Mono', Menlo, monospace",
  "--size-kicker": "10.5px",
  "--size-meta": "11px",
  "--size-ui": "12.5px",
  "--size-masthead": "14.5px",
  "--size-body": "17px",
  "--size-h2": "24px",
  "--size-title": "38px",
  "--leading-body": "162%",
  "--leading-ui": "150%",
  "--masthead-h": "52px",
  "--measure-doc": "660px",
  "--measure-margin": "400px",
  "--gap-columns": "40px",
  "--pad-card": "14px",
  "--radius-paper": "0px",
  "--radius-sheet": "3px",
  "--radius-control": "5px",
  "--radius-pill": "999px",
} as const;

const rule = (selector: string, css = ruledCss): string =>
  new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "s").exec(css)?.[1] ?? "";
const valuesOf = (property: string, css = ruledCss): string[] =>
  [...css.matchAll(new RegExp(`${property}:\\s*([^;]+);`, "g"))].map((match) => match[1]!.trim());

test("tokens.css is the exact Paper contract", () => {
  const light = /:root\s*\{([^}]*)\}/s.exec(tokens)?.[1] ?? "";
  const declarations = Object.fromEntries(
    [...light.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]),
  );
  expect(declarations).toEqual(CONTRACT);
  expect(tokens).toMatch(/:root\[data-color-scheme="dark"\][^{]*\{[^}]*--paper:\s*#181613;[^}]*--ink:\s*#EEE8DC;[^}]*--danger:\s*#E18170;/s);

  for (const font of [
    "literata-italic-400-700-latin-ext.woff2", "literata-italic-400-700-latin.woff2",
    "literata-normal-400-700-latin-ext.woff2", "literata-normal-400-700-latin.woff2",
    "inter-normal-400-700-latin-ext.woff2", "inter-normal-400-700-latin.woff2",
    "plex-mono-normal-400-latin-ext.woff2", "plex-mono-normal-400-latin.woff2",
    "plex-mono-normal-600-latin-ext.woff2", "plex-mono-normal-600-latin.woff2",
  ]) expect(tokens).toContain(`url("/.app/fonts/${font}")`);
});

test("rendered shell hosts resolve the Paper contract", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(styledHtml());
    const resolved = await page.evaluate((names) => {
      const root = getComputedStyle(document.documentElement);
      const masthead = getComputedStyle(document.getElementById("masthead")!);
      const title = getComputedStyle(document.getElementById("record-name")!);
      const documentRegionElement = document.getElementById("document-region")!;
      const editorElement = document.getElementById("editor")!;
      const documentRegion = getComputedStyle(documentRegionElement);
      const editor = getComputedStyle(editorElement);
      const marginElement = document.getElementById("margin")!;
      const margin = getComputedStyle(marginElement);
      const connectionElement = document.getElementById("connection")!;
      const connectionSummary = connectionElement.querySelector("summary")!;
      const seat = getComputedStyle(document.getElementById("seat")!);
      const seatElement = document.getElementById("seat")!;
      const resolveColor = (name: string): string => {
        const probe = document.createElement("span");
        probe.style.color = `var(${name})`;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      connectionElement.dataset["state"] = "connecting";
      const connecting = getComputedStyle(connectionSummary).color;
      connectionElement.dataset["state"] = "degraded";
      const degraded = getComputedStyle(connectionSummary).color;
      connectionElement.dataset["state"] = "connected";
      const documentsIcon = document.querySelector<SVGElement>("#documents > svg")!;
      const settingsIcon = document.querySelector<SVGElement>("#settings > summary > svg")!;
      editorElement.innerHTML = '<details data-z="details"><summary><button class="z-details-toggle" type="button"></button>Next step</summary><p>First content line</p></details>';
      const details = editorElement.querySelector("details")!;
      const detailsSummary = details.querySelector("summary")!;
      const detailsBody = details.querySelector("p")!;
      const toggle = detailsSummary.querySelector("button")!;
      const summaryStyle = getComputedStyle(detailsSummary);
      const triangleClosed = getComputedStyle(toggle, "::before");
      const triangleClosedTransform = triangleClosed.transform;
      const closedDetailsStyle = getComputedStyle(details);
      const closedDetails = {
        borderWidth: closedDetailsStyle.borderLeftWidth,
        borderColor: closedDetailsStyle.borderLeftColor,
        paddingLeft: closedDetailsStyle.paddingLeft,
        paddingBottom: closedDetailsStyle.paddingBottom,
        summaryBorderWidth: summaryStyle.borderLeftWidth,
      };
      const ink20 = document.createElement("span");
      ink20.style.color = "color-mix(in srgb, var(--ink) 20%, transparent)";
      document.body.append(ink20);
      const ink20Color = getComputedStyle(ink20).color;
      ink20.remove();
      const identityHalf = document.createElement("span");
      identityHalf.style.color = "color-mix(in srgb, var(--identity) 50%, transparent)";
      document.body.append(identityHalf);
      const identityHalfColor = getComputedStyle(identityHalf).color;
      identityHalf.remove();
      details.open = true;
      const triangleOpenTransform = getComputedStyle(toggle, "::before").transform;
      const openDetailsStyle = getComputedStyle(details);
      const bodyStyle = getComputedStyle(detailsBody);
      const textRange = document.createRange();
      textRange.selectNodeContents(detailsBody);
      const detailsRect = details.getBoundingClientRect();
      const summaryRect = detailsSummary.getBoundingClientRect();
      const bodyRect = detailsBody.getBoundingClientRect();
      return {
        tokens: Object.fromEntries(names.map((name) => [name, root.getPropertyValue(name).trim()])),
        masthead: {
          background: masthead.backgroundColor,
          border: masthead.borderBottomColor,
          height: masthead.height,
        },
        title: {
          family: title.fontFamily,
          size: title.fontSize,
          weight: title.fontWeight,
          underline: title.textDecorationLine,
        },
        connection: {
          connecting,
          warning: resolveColor("--warning"),
          degraded,
          danger: resolveColor("--danger"),
          healthyDisplay: getComputedStyle(connectionElement).display,
        },
        seat: {
          width: seat.width,
          height: seat.height,
          ring: seat.borderTopColor,
          identity: resolveColor("--identity"),
          identityHalf: identityHalfColor,
          family: seat.fontFamily,
          size: seat.fontSize,
          leading: seat.lineHeight,
        },
        mastheadRhythm: {
          documentsGlyph: {
            width: documentsIcon.getBoundingClientRect().width,
            height: documentsIcon.getBoundingClientRect().height,
          },
          leftGap: document.getElementById("record-name")!.getBoundingClientRect().left
            - documentsIcon.getBoundingClientRect().right,
          settingsGlyph: {
            width: settingsIcon.getBoundingClientRect().width,
            height: settingsIcon.getBoundingClientRect().height,
          },
          rightGap: settingsIcon.getBoundingClientRect().left - seatElement.getBoundingClientRect().right,
        },
        disclosure: {
          display: summaryStyle.display,
          align: summaryStyle.alignItems,
          height: summaryStyle.height,
          paddingLeft: summaryStyle.paddingLeft,
          gap: summaryStyle.columnGap,
          borderWidth: summaryStyle.borderLeftWidth,
          ink20: ink20Color,
          family: summaryStyle.fontFamily,
          size: summaryStyle.fontSize,
          leading: summaryStyle.lineHeight,
          weight: summaryStyle.fontWeight,
          color: summaryStyle.color,
          ink: resolveColor("--ink"),
          triangle: {
            width: triangleClosed.width,
            height: triangleClosed.height,
            fill: triangleClosed.backgroundColor,
            clipPath: triangleClosed.clipPath,
            closedTransform: triangleClosedTransform,
            openTransform: triangleOpenTransform,
          },
          closed: closedDetails,
          open: {
            borderWidth: openDetailsStyle.borderLeftWidth,
            borderColor: openDetailsStyle.borderLeftColor,
            paddingLeft: openDetailsStyle.paddingLeft,
            paddingBottom: openDetailsStyle.paddingBottom,
            contentPaddingLeft: bodyStyle.paddingLeft,
            contentOffset: textRange.getBoundingClientRect().left - detailsRect.left
              - Number.parseFloat(openDetailsStyle.borderLeftWidth),
            contentGap: bodyRect.top - summaryRect.bottom,
            bodySize: bodyStyle.fontSize,
            bodyLeading: bodyStyle.lineHeight,
          },
        },
        document: {
          width: documentRegion.width,
          left: documentRegionElement.getBoundingClientRect().left,
          editorWidth: editor.width,
          editorLeft: editorElement.getBoundingClientRect().left,
          columns: documentRegion.gridTemplateColumns,
          gap: documentRegion.columnGap,
          marginWidth: margin.width,
          marginLeft: marginElement.getBoundingClientRect().left,
          marginFamily: margin.fontFamily,
        },
      };
    }, Object.keys(CONTRACT));
    expect(resolved.tokens).toEqual(CONTRACT);
    expect(resolved.masthead).toEqual({
      background: "rgb(244, 240, 230)",
      border: "rgba(26, 23, 18, 0.16)",
      height: "52px",
    });
    expect(resolved.title).toEqual({
      family: 'Literata, "Iowan Old Style", Charter, Georgia, serif',
      size: "14.5px",
      weight: "600",
      underline: "none",
    });
    expect(resolved.connection).toEqual({
      connecting: resolved.connection.warning,
      warning: "rgb(138, 84, 36)",
      degraded: resolved.connection.danger,
      danger: "rgb(138, 51, 36)",
      healthyDisplay: "none",
    });
    expect(resolved.seat).toEqual({
      width: "26px",
      height: "26px",
      ring: resolved.seat.identityHalf,
      identity: "rgb(122, 74, 31)",
      identityHalf: resolved.seat.identityHalf,
      family: '"IBM Plex Mono", "SF Mono", Menlo, monospace',
      size: "11px",
      leading: "14px",
    });
    expect(resolved.seat.identityHalf).not.toBe(resolved.seat.identity);
    expect(resolved.mastheadRhythm).toEqual({
      documentsGlyph: { width: 18, height: 18 },
      leftGap: 16,
      settingsGlyph: { width: 17, height: 17 },
      rightGap: 16,
    });
    expect(resolved.disclosure).toEqual({
      display: "flex",
      align: "center",
      height: "24px",
      paddingLeft: "0px",
      gap: "12px",
      borderWidth: "0px",
      ink20: resolved.disclosure.ink20,
      family: 'Literata, "Iowan Old Style", Charter, Georgia, serif',
      size: "19px",
      leading: "24px",
      weight: "600",
      color: resolved.disclosure.ink,
      ink: "rgb(26, 23, 18)",
      triangle: {
        width: "10px",
        height: "10px",
        fill: resolved.disclosure.ink,
        clipPath: expect.stringContaining("M 2 1 L 8 5 L 2 9 Z"),
        closedTransform: "none",
        openTransform: "matrix(0, 1, -1, 0, 0, 0)",
      },
      closed: {
        borderWidth: "2px",
        borderColor: resolved.disclosure.ink20,
        paddingLeft: "16px",
        paddingBottom: "0px",
        summaryBorderWidth: "0px",
      },
      open: {
        borderWidth: "2px",
        borderColor: resolved.disclosure.ink20,
        paddingLeft: "16px",
        paddingBottom: "14px",
        contentPaddingLeft: "22px",
        contentOffset: 38,
        contentGap: 10,
        bodySize: "17px",
        bodyLeading: "27.54px",
      },
    });
    expect(resolved.document).toEqual({
      width: "1100px",
      left: 170,
      editorWidth: "660px",
      editorLeft: 170,
      columns: "660px 400px",
      gap: "40px",
      marginWidth: "400px",
      marginLeft: 870,
      marginFamily: 'Inter, system-ui, sans-serif',
    });
  } finally {
    await browser.close();
  }
});

test("a rendered margin mention is one plain inline address without colliding with its prose", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(styledHtml());
    const result = await page.locator("#margin").evaluate((margin) => {
      margin.innerHTML = `<article class="margin-turn"><div class="margin-turn-body"><p>`
        + `<span>Ask this deliberately long address: </span>`
        + `<span class="mention" data-seat="advisor/claude-with-a-deliberately-long-seat">@advisor/claude-with-a-deliberately-long-seat</span>`
        + `<span class="after-mention"> then continue reading.</span></p></div></article>`;
      const mention = margin.querySelector<HTMLElement>(".mention")!;
      const after = margin.querySelector<HTMLElement>(".after-mention")!;
      const style = getComputedStyle(mention);
      const mentionRects = [...mention.getClientRects()].map((rect) => ({
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      }));
      const afterRects = [...after.getClientRects()].map((rect) => ({
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
      }));
      const overlaps = mentionRects.some((a) => afterRects.some((b) =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top));
      return {
        display: style.display,
        color: style.color,
        family: style.fontFamily,
        background: style.backgroundColor,
        border: style.borderTopWidth,
        radius: style.borderRadius,
        width: style.width,
        minWidth: style.minWidth,
        maxWidth: style.maxWidth,
        whiteSpace: style.whiteSpace,
        overflowWrap: style.overflowWrap,
        fragments: mentionRects.length,
        overlaps,
      };
    });
    expect(result).toEqual({
      display: "inline",
      color: "rgb(122, 74, 31)",
      family: '"IBM Plex Mono", "SF Mono", Menlo, monospace',
      background: "rgba(0, 0, 0, 0)",
      border: "0px",
      radius: "0px",
      width: "auto",
      minWidth: "0px",
      maxWidth: "none",
      whiteSpace: "nowrap",
      overflowWrap: "normal",
      fragments: 1,
      overlaps: false,
    });
  } finally {
    await browser.close();
  }
});

test("the page is the only scroller when an open margin card is taller than the viewport", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 500 } });
    await page.setContent(styledHtml());
    const before = await page.locator("#margin").evaluate((margin) => {
      margin.innerHTML = `<article class="margin-card">${"<p>A full turn in the thread.</p>".repeat(45)}`
        + `<form class="margin-reply-form"><textarea class="margin-reply-input" placeholder="Reply…"></textarea></form></article>`;
      const style = getComputedStyle(margin);
      return {
        position: style.position,
        overflowY: style.overflowY,
        maxHeight: style.maxHeight,
        cardTallerThanViewport: margin.getBoundingClientRect().height > innerHeight,
      };
    });
    await page.locator(".margin-reply-input").scrollIntoViewIfNeeded();
    const after = await page.locator("#margin").evaluate((margin) => {
      const control = margin.querySelector(".margin-reply-input")!.getBoundingClientRect();
      return {
        pageScroll: scrollY,
        marginScroll: margin.scrollTop,
        controlReachable: control.top >= 0 && control.bottom <= innerHeight,
      };
    });
    expect(before).toEqual({
      position: "static",
      overflowY: "visible",
      maxHeight: "none",
      cardTallerThanViewport: true,
    });
    expect(after.pageScroll).toBeGreaterThan(0);
    expect(after.marginScroll).toBe(0);
    expect(after.controlReachable).toBe(true);
  } finally {
    await browser.close();
  }
});

test("the reply door keeps the quiet field dress", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(styledHtml());
    const resolved = await page.locator("#margin").evaluate((margin) => {
      margin.innerHTML = `<button class="margin-reply-input margin-reply-door" aria-label="Reply to this conversation">Reply…</button>`
        + `<textarea class="margin-reply-input" placeholder="Reply…"></textarea>`;
      const door = margin.querySelector<HTMLElement>(".margin-reply-door")!;
      const field = margin.querySelector<HTMLElement>("textarea")!;
      const properties = [
        "display", "width", "border-top-width", "border-right-width", "border-bottom-width",
        "border-left-width", "border-radius", "padding-top", "padding-right", "padding-bottom",
        "padding-left", "background-color", "font-family", "font-size", "line-height",
      ];
      const read = (element: HTMLElement): Record<string, string> => {
        const style = getComputedStyle(element);
        return Object.fromEntries(properties.map((property) => [property, style.getPropertyValue(property)]));
      };
      return {
        door: read(door),
        field: read(field),
        doorColor: getComputedStyle(door).color,
        placeholderColor: getComputedStyle(field, "::placeholder").color,
        name: door.getAttribute("aria-label"),
      };
    });
    expect(resolved.door).toEqual(resolved.field);
    expect(resolved.doorColor).toBe(resolved.placeholderColor);
    expect(resolved.name).toBe("Reply to this conversation");
  } finally {
    await browser.close();
  }
});

test("the focused minimap paints wholly inside its 44px lane in both themes", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(styledHtml());
    await page.locator("#minimap").evaluate((host: HTMLElement) => {
      host.hidden = false;
      host.innerHTML = `<div class="minimap-rail"><div class="minimap-headings">`
        + `<button class="minimap-mark minimap-heading" data-level="1"></button></div>`
        + `<div class="minimap-threads"><button class="minimap-mark minimap-thread"></button></div>`
        + `<div class="minimap-ink"><button class="minimap-mark minimap-tick"></button></div>`
        + `<div class="minimap-viewport"></div></div>`;
    });
    for (const theme of ["light", "dark"]) {
      await page.locator("html").evaluate((root, value) => root.setAttribute("data-color-scheme", value), theme);
      await page.locator("#minimap").focus();
      const geometry = await page.locator("#minimap").evaluate((host) => {
        const rail = host.querySelector<HTMLElement>(".minimap-rail")!;
        const railRect = rail.getBoundingClientRect();
        const editorLeft = document.getElementById("editor")!.getBoundingClientRect().left;
        const style = getComputedStyle(rail);
        const outline = Number.parseFloat(style.outlineWidth);
        const offset = Number.parseFloat(style.outlineOffset);
        const outside = Math.max(0, outline + offset);
        return {
          width: railRect.width,
          outline,
          left: railRect.left - outside,
          right: railRect.right + outside,
          editorLeft,
          children: [...rail.querySelectorAll<HTMLElement>(".minimap-mark, .minimap-viewport")]
            .map((element) => {
              const rect = element.getBoundingClientRect();
              return { left: rect.left, right: rect.right };
            }),
        };
      });
      expect(geometry.width).toBe(44);
      expect(geometry.outline).toBe(2);
      expect(geometry.right).toBeLessThanOrEqual(geometry.editorLeft);
      for (const child of geometry.children) {
        expect(child.left).toBeGreaterThanOrEqual(geometry.left);
        expect(child.right).toBeLessThanOrEqual(geometry.right);
      }
    }
  } finally {
    await browser.close();
  }
});

test("anchored text resolves to the ruled rest, owed, and live-association states", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(styledHtml());
    const states = await page.locator("#editor").evaluate((editor) => {
      editor.innerHTML = `<p><span class="zthread">rest</span> `
        + `<span class="zthread" data-margin-owed>owed</span> `
        + `<span class="zthread zthread-active">open</span> `
        + `<span class="zthread is-margin-associated">associated</span></p>`;
      const expected = (color: string): string => {
        const probe = document.createElement("span");
        probe.style.color = color;
        document.body.append(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      };
      const read = (selector: string) => {
        const style = getComputedStyle(editor.querySelector(selector)!);
        return {
          line: style.textDecorationLine,
          style: style.textDecorationStyle,
          thickness: style.textDecorationThickness,
          offset: style.textUnderlineOffset,
          color: style.textDecorationColor,
          background: style.backgroundColor,
        };
      };
      return {
        rest: read(".zthread"),
        owed: read("[data-margin-owed]"),
        open: read(".zthread-active"),
        associated: read(".is-margin-associated"),
        restColor: expected("color-mix(in srgb, var(--ink) 40%, transparent)"),
        owedColor: expected("color-mix(in srgb, var(--obligation) 70%, transparent)"),
        highlight: expected("var(--highlight)"),
      };
    });
    expect(states.rest).toEqual({
      line: "underline", style: "dotted", thickness: "1px", offset: "3px",
      color: states.restColor, background: "rgba(0, 0, 0, 0)",
    });
    expect(states.owed).toEqual({ ...states.rest, color: states.owedColor });
    expect(states.open).toEqual({ ...states.rest, background: states.highlight });
    expect(states.associated).toEqual({ ...states.rest, background: states.highlight });
  } finally {
    await browser.close();
  }
});

test("the shell styles can consume ruled roles but cannot mint a hue, radius or face", () => {
  expect(documentCss, "document.css must be a separate shipped stylesheet").not.toBe("");
  expect(toolbarCss, "toolbar.css must be a separate shipped stylesheet").not.toBe("");
  expect(minimapCss, "minimap.css must be a separate shipped stylesheet").not.toBe("");
  expect(marginCss, "margin.css must be a separate shipped stylesheet").not.toBe("");
  expect(changesCss, "changes.css must be a separate shipped stylesheet").not.toBe("");
  expect(suggestionsCss, "suggestions.css must be a separate shipped stylesheet").not.toBe("");
  expect(staffCss, "staff.css must be a separate shipped stylesheet").not.toBe("");
  expect(ruledCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  expect(valuesOf("border-radius", ruledCss.replace(marginCss, "").replace(suggestionsCss, "")).every((value) => value.startsWith("var("))).toBe(true);
  expect(valuesOf("border-radius", suggestionsCss).every((value) => ["0", "2px", "3px"].includes(value))).toBe(true);
  // The margin's measured dress explicitly rules a 2px field/rail radius and bare text controls.
  expect(valuesOf("border-radius", marginCss).every((value) => value.startsWith("var(") || value === "2px" || value === "0")).toBe(true);
  expect(valuesOf("font-family").every((value) => value.startsWith("var("))).toBe(true);
  expect(rule("[data-seat]")).toContain("var(--identity)");
  expect(rule(".obligation")).toContain("var(--obligation)");
  expect(rule(".refusal")).toMatch(/background:\s*var\(--danger-deep\).*color:\s*var\(--action-ink\)/s);
});

test("staff resolves the shared dark paper and ink tokens", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(staffHtml
      .replace(/<link rel="stylesheet" href="\.\/tokens\.css">/, `<style>${tokens}</style>`)
      .replace(/<link rel="stylesheet" href="\.\/staff\.css">/, `<style>${staffCss}</style>`)
      .replace(/<script type="module"[^>]*><\/script>/, ""));
    await page.evaluate(() => { document.documentElement.dataset.colorScheme = "dark"; });
    expect(await page.locator("body").evaluate((body) => {
      const style = getComputedStyle(body);
      return { background: style.backgroundColor, color: style.color };
    })).toEqual({ background: "rgb(24, 22, 19)", color: "rgb(238, 232, 220)" });
  } finally {
    await browser.close();
  }
});

test("suggestions.css keeps identity, alternate readings and vanished decisions inside the ruled meanings", async () => {
  expect(rule(".suggestion-card", suggestionsCss)).toContain("border-left: 2px solid color-mix(in srgb, var(--identity) 25%, transparent)");
  expect(rule("#editor .suggestion-pending-insert", suggestionsCss)).toContain("display: none");
  expect(suggestionsCss).toContain(".suggestion-decision.is-vanished");
  expect(suggestionsCss).not.toMatch(/--obligation|waiting on you/i);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(styledHtml());
    const styles = await page.evaluate(() => {
      const read = (treatment: "accept" | "reject") => {
        const button = document.createElement("button");
        button.className = `suggestion-action${treatment === "reject" ? " is-reject" : ""}`;
        button.dataset["toolbarTreatment"] = treatment;
        document.body.append(button);
        const style = getComputedStyle(button);
        return { border: style.borderColor, background: style.backgroundColor, color: style.color };
      };
      const root = getComputedStyle(document.documentElement);
      const token = (name: string) => root.getPropertyValue(name).trim();
      const probe = (value: string) => {
        const element = document.createElement("span");
        element.style.color = value;
        document.body.append(element);
        const color = getComputedStyle(element).color;
        element.remove();
        return color;
      };
      return {
        accept: read("accept"),
        reject: read("reject"),
        action: probe(token("--action")),
        actionInk: probe(token("--action-ink")),
        hairline: probe(token("--hairline")),
        inkSoft: probe(token("--ink-soft")),
        transparent: "rgba(0, 0, 0, 0)",
      };
    });
    expect(styles.accept).toEqual({ border: styles.action, background: styles.action, color: styles.actionInk });
    expect(styles.reject).toEqual({ border: styles.hairline, background: styles.transparent, color: styles.inkSoft });
  } finally {
    await browser.close();
  }
});

test("changes.css keeps the byline, arrival reading and card inside the ruled meanings", () => {
  expect(rule(".changes-byline", changesCss)).toMatch(/grid-area:\s*byline.*border-bottom:\s*1px solid var\(--hairline\).*font-family:\s*var\(--font-address\).*font-size:\s*var\(--size-kicker\)/s);
  expect(rule(".changes-seat", changesCss)).toMatch(/color:\s*var\(--identity\).*font-family:\s*var\(--font-address\)/s);
  expect(rule(".changes-card", changesCss)).toMatch(/width:\s*min\(624px,.*border:\s*1px solid var\(--hairline\).*border-radius:\s*var\(--radius-sheet\).*background:\s*var\(--paper-raised\)/s);
  expect(rule(".changes-arrival-passage", changesCss)).toContain("border-left: 3px solid var(--ink-soft)");
  expect(changesCss).not.toMatch(/\.changes-seat[^}]*var\(--action\)/s);
  expect(changesCss).not.toMatch(/--obligation|waiting on you/i);
});

test("margin.css owns the two-column measure and one-meaning color roles", () => {
  expect(rule("#document-region", marginCss)).toMatch(/grid-template-columns:\s*minmax\(0, var\(--measure-doc\)\) minmax\(0, var\(--measure-margin\)\);.*column-gap:\s*var\(--gap-columns\)/s);
  expect(rule("#margin", marginCss)).toMatch(/width:\s*var\(--measure-margin\).*font-family:\s*var\(--font-talk\)/s);
  expect(rule(".margin-card", marginCss)).toMatch(/padding:\s*13px 15px.*border:\s*1px solid var\(--hairline\).*border-radius:\s*var\(--radius-sheet\).*background:\s*var\(--paper-raised\)/s);
  expect(rule(".margin-seat,\n#margin .mention", marginCss)).toMatch(/color:\s*var\(--identity\).*font-family:\s*var\(--font-address\)/s);
  expect(rule(".margin-waiting", marginCss)).toContain("color: var(--obligation)");
  expect(rule(".margin-send,\n.margin-cancel,\n.margin-reply,\n.margin-resolve,\n.margin-turns-disclose", marginCss))
    .toMatch(/border:\s*0.*background:\s*transparent.*color:\s*var\(--identity\)/s);
  expect(rule(".has-pending-grant .margin-send,\n.has-pending-grant .margin-reply", marginCss))
    .toMatch(/background:\s*var\(--action\).*color:\s*var\(--action-ink\)/s);
  expect(marginCss).not.toMatch(/overflow:\s*(?:auto|scroll)/);
  expect(marginCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
});

test("thread exits match Paper 1GQ-0 and expose exactly one Resolve text action", () => {
  const view = readFileSync(resolve(dir, "margin/view.tsx"), "utf8");
  expect(view.match(/className: "margin-resolve"/g)).toHaveLength(1);
  expect(rule(".margin-exit", marginCss)).toMatch(/display: flex;.*flex-direction: column;.*padding-top: 2px;.*gap: 8px/s);
  expect(rule(".margin-exit-row", marginCss)).toMatch(/display: flex;.*align-items: center;.*gap: 12px/s);
  expect(rule(".margin-exit-row > .margin-reply-form,\n.margin-exit-row > .margin-reply-door", marginCss)).toMatch(/flex: 1;.*min-width: 0/s);
  expect(rule(".margin-owed-line", marginCss)).toMatch(/align-items: baseline;.*gap: 6px;.*font-size: 11px;.*line-height: 14px/s);
  expect(rule(".margin-owed-exits", marginCss)).toContain("color: var(--ink-muted)");
  expect(rule(".margin-resolve", marginCss)).toMatch(/font-size: 12.5px;.*line-height: 16px/s);
  expect(rule("\n\n.margin-reply-input", marginCss)).toMatch(/padding: 7px 11px;.*background: var\(--paper-soft\);.*font-size: 12.5px;.*line-height: 16px/s);
});

test("margin motion keeps the Paper timings and an instant reduced-motion path", () => {
  expect(rule("#margin", marginCss)).toMatch(/--motion-reveal:\s*140ms;.*--motion-state:\s*180ms;.*--motion-reflow:\s*220ms;.*--motion-ease:\s*cubic-bezier\(\.2, \.8, \.2, 1\)/s);
  expect(marginCss).toMatch(/prefers-reduced-motion:\s*no-preference[\s\S]*\.suggestion-original::details-content[\s\S]*var\(--motion-reveal\) var\(--motion-ease\)/);
  expect(marginCss).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.suggestion-original::details-content[\s\S]*transition:\s*none/);
  expect(rule("#editor .suggestion-landed", suggestionsCss)).toContain("background-color: color-mix(in srgb, var(--highlight) 73%, transparent)");
});

test("minimap.css owns three token-only ink layers and conditional scrollbar replacement", () => {
  expect(minimapCss).toMatch(/html\.has-minimap[^}]*scrollbar-width:\s*none/s);
  expect(minimapCss).not.toMatch(/html(?:::-webkit-scrollbar|\s*\{)[^{]*\{[^}]*scrollbar-width:\s*none/s);
  expect(minimapCss).toMatch(/\.minimap-headings/);
  expect(minimapCss).toMatch(/\.minimap-threads/);
  expect(minimapCss).toMatch(/\.minimap-ink/);
  expect(rule(".minimap-heading", minimapCss)).toContain("width: 26px");
  expect(rule('.minimap-heading[data-level="2"]', minimapCss)).toContain("width: 18px");
  expect(rule('.minimap-heading[data-level="3"]', minimapCss)).toContain("width: 18px");
  expect(minimapCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
});

test("document.css owns the Paper measure and editor interaction states", () => {
  expect(rule("#document-region", documentCss)).toMatch(/width:\s*min\([^;]*var\(--measure-doc\)[^;]*var\(--gap-columns\)[^;]*var\(--measure-margin\)\).*margin:\s*0 auto/s);
  expect(rule("#editor", documentCss)).toMatch(/width:\s*min\(100%,\s*var\(--measure-doc\)\)/);
  expect(rule("#editor details[data-z]", documentCss)).toMatch(/padding-left:\s*16px;.*border-left:\s*2px solid color-mix\(in srgb, var\(--ink\) 20%, transparent\)/s);
  expect(rule("#editor details[data-z][open]", documentCss)).toContain("padding-bottom: 14px");
  expect(rule("#editor details[data-z] > summary", documentCss)).toMatch(/display:\s*flex;.*height:\s*24px;.*gap:\s*12px/s);
  expect(rule("#editor details[data-z] > summary", documentCss)).toContain("outline: none");
  expect(rule("#editor details[data-z] > summary ~ *", documentCss)).toContain("padding-left: 22px");
  expect(rule("#editor details[data-z] > summary + *", documentCss)).toContain("margin-top: 10px");
  expect(rule("#editor .z-details-toggle", documentCss)).toContain("position: relative");
  expect(rule("#editor .z-details-toggle::after", documentCss)).toMatch(/position:\s*absolute;.*inset:\s*-7px/s);
  expect(rule("#editor .z-details-toggle::before", documentCss)).toMatch(/width:\s*10px;.*height:\s*10px;.*background:\s*var\(--ink\);.*clip-path:\s*path\("M2 1l6 4-6 4z"\)/s);
  expect(rule("#editor:focus", documentCss)).toContain("outline: none");
  expect(documentCss).toMatch(/#editor\s+(?:a|button|summary|input)[^}]*:focus-visible[^}]*\{[^}]*outline:\s*2px solid var\(--action\)/s);
  expect(rule("#editor ::selection", documentCss)).toContain("var(--action)");
  expect(rule("#editor .fig-media img", documentCss)).toMatch(/max-width:\s*100%.*height:\s*auto/s);
  expect(rule(".record-link:focus-visible", documentCss)).toContain("var(--identity)");
  expect(documentCss).toMatch(/#editor \.z-option-tap,\s*#editor \.z-question-other,\s*#editor \.z-question-other-slot\s*\{[^}]*display:\s*none/s);
  expect(documentCss).not.toMatch(/var\(--danger(?:-deep)?\)/);
});

test("every loud host has its ruled shell treatment", () => {
  expect(rule(".birth-receipt")).toMatch(/border:\s*1px solid var\(--action\).*background:\s*var\(--paper-raised\).*color:\s*var\(--ink\)/s);
  expect(shell).toMatch(/#record-link-offer,\s*\.named-absences\s*\{[^}]*border:\s*1px solid var\(--action\);[^}]*background:\s*var\(--paper\);[^}]*color:\s*var\(--ink\);/s);
  expect(shell).toMatch(/#birth-receipt button,\s*#theme-toggle\s*\{[^}]*border-color:\s*var\(--action\);/s);
});


test("only a pending grant gives composer Send its filled Paper dress", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(styledHtml());
    for (const kind of ["compose", "reply"]) {
      await page.locator("#margin").evaluate((host, kind) => {
        host.innerHTML = `<form class="margin-${kind}-form"><textarea></textarea><p class="margin-grant-note">runner/needed is not yet granted on this document.</p><div class="margin-form-actions"><a role="button" class="${kind === "compose" ? "margin-send" : "margin-reply"}">Send</a></div></form>`;
      }, kind);
      const action = page.locator(".margin-form-actions a");
      const read = () => action.evaluate((node) => {
        const s = getComputedStyle(node);
        return { background: s.backgroundColor, color: s.color, padding: s.padding,
          size: s.fontSize, leading: s.lineHeight, radius: s.borderRadius };
      });
      const quiet = await read();
      expect(quiet.background).toBe("rgba(0, 0, 0, 0)");
      expect(quiet.padding).toBe("0px");
      await page.locator("#margin form").evaluate((form) => form.classList.add("has-pending-grant"));
      expect(await read()).toEqual({ background: "rgb(46, 97, 82)", color: "rgb(242, 239, 231)",
        padding: "7px 16px", size: "12.5px", leading: "16px", radius: "5px" });
      expect(await page.locator(".margin-grant-note").evaluate((node) => {
        const s = getComputedStyle(node);
        return { color: s.color, size: s.fontSize, leading: s.lineHeight };
      })).toEqual({ color: "rgb(141, 134, 122)", size: "11px", leading: "14px" });
      await page.locator("#margin form").evaluate((form) => form.classList.remove("has-pending-grant"));
      expect(await read()).toEqual(quiet);
    }
  } finally { await browser.close(); }
});

// THE DOOR (passage-door design §3), AND THE TWO WAYS IT GOES WRONG.
//
// It lives in zoom.css and not document.css deliberately: document.css is linked by BOTH shells
// (zoom/index.html links ../document.css), and the classic page has a margin and needs no door.
test("the door is a pseudo-element on the mark, in identity, and looks the same owed or not", () => {
  const door = rule("#editor .zthread[data-door]::after", zoomCss);
  expect(door, "zoom.css must carry the door rule").not.toBe("");
  // ONE DOOR PER PASSAGE, AND THE SELECTOR IS HALF OF IT (defect found by looking, 2026-09-09).
  // A mark reaches the DOM as several `.zthread` wrappers, so an unqualified `.zthread::after`
  // paints a ring on every one of them -- mid-sentence included. `marks.ts`'s `paintDoors` writes
  // `data-door` on the last fragment of each thread's mark; this asserts the rule still reads it,
  // because a stylesheet that dropped the attribute would put the rings back with nothing else
  // failing.
  expect(rule("#editor .zthread::after", zoomCss), "the door must not paint on every fragment")
    .toBe("");
  expect(door).toMatch(/content:\s*""/);
  // 7px FILLED, not the 6px 1px ring this shipped as. Julian could not find the ring on a real
  // page (2026-09-09) and the comparison render agreed: against a dotted underline running eight
  // lines, a hairline outline is the faintest thing on the page -- and since a click on the mark's
  // text no longer navigates, this ring is the ONLY pointer affordance, so it has to be findable.
  // Filled is what the board drew in the first place; the outline came from reading PK-0's "no
  // colour fills at rest" as covering the door, which it does not: PK-0 governs the anchor.
  expect(door).toMatch(/width:\s*7px/);
  expect(door).toMatch(/height:\s*7px/);
  expect(door).toMatch(/margin-left:\s*5px/);
  expect(door).toMatch(/vertical-align:\s*middle/);
  // `display: inline-block` does two jobs and both are load-bearing: it gives the ring a box with
  // a width at all, and it makes the ring an ATOMIC inline, which the span's own
  // `text-decoration: underline` (document.css's `#editor .zthread`) does not paint through -- so
  // the 4px gap is a real gap and not four underlined pixels.
  expect(door).toMatch(/display:\s*inline-block/);
  expect(door).toMatch(/background:\s*var\(--identity\)/);
  // And it must NOT go back to an outline: that is the change being reversed, and a rule carrying
  // both a background and a border would satisfy a looser assertion while looking wrong again.
  expect(door, "the door is filled, not an outline").not.toMatch(/border:\s*\d/);
  expect(door).toMatch(/border-radius:\s*var\(--radius-sheet\)/);

  // ONE APPEARANCE, ALWAYS. Debt is said by the underline -- document.css's
  // `#editor .zthread[data-margin-owed]` -- and a door that also turned --obligation would give
  // debt a second home on the same mark, two characters from the first.
  expect(door, "the door must not wear the obligation hue").not.toContain("--obligation");
  expect(zoomCss, "no owed variant of the door may exist")
    .not.toMatch(/\[data-margin-owed\][^{}]*::after/);
  expect(zoomCss, "no owed variant of the door may exist")
    .not.toMatch(/::after[^{}]*\[data-margin-owed\]/);
});

// THE PINNED PASSAGE (passage-door design §4). The offset is derived from #zoom-topbar's own rule
// -- 14px padding, a 24px nav toggle, 14px padding, a 1px rule -- and Task 7's browser gate is
// what proves it, by asserting the two edges meet after a real scroll.
test("the passage header pins below the top bar, under it in the stack", () => {
  const header = rule("#zoom-passage", zoomCss);
  expect(header, "zoom.css must carry the pinned passage rule").not.toBe("");
  expect(header).toMatch(/position:\s*sticky/);
  expect(header).toMatch(/top:\s*53px/);
  expect(header).toMatch(/background:\s*var\(--paper\)/);
  // BELOW the top bar (z-index: 30) and ABOVE the turns, so scrolled text passes under it and the
  // bar is never occluded by chrome that is merely along for the scroll.
  const z = /z-index:\s*(\d+)/.exec(header)?.[1];
  expect(Number(z)).toBeGreaterThan(0);
  expect(Number(z)).toBeLessThan(30);
  // A sticky box with a transparent edge is a sticky box you can read the turns through. The
  // header's own top edge must reach the bar's bottom edge with paper behind it, which `top`
  // alone does not give: the head's text starts at the box's content edge.
  expect(header).toMatch(/padding-top:\s*\d/);
});

// LEVEL 1's ROWS. `.zoom-passage-*`, deliberately NOT `.zoom-turn-replies` -- fence.test.ts pins
// that no such rule exists, because the reply-count DOOR under a turn is Level 3 work and unbuilt.
// A row's own count is a fact inside a door, not a door of its own.
test("a passage row is dressed as a row, and only its owed dot wears the obligation hue", () => {
  const row = rule(".zoom-passage-row", zoomCss);
  expect(row, "zoom.css must carry the passage-row rule").not.toBe("");
  expect(row).toMatch(/display:\s*flex/);
  expect(row).toMatch(/align-items:\s*center/);
  expect(row).toMatch(/background:\s*none/);
  expect(row).toMatch(/border:\s*0/);
  expect(row, "a row must not wear the obligation hue -- only its dot may").not.toContain("--obligation");
  expect(rule(".zoom-passage-owed", zoomCss)).toMatch(/background:\s*var\(--obligation\)/);
  // Identity names WHO, never what is owed (spec §7).
  expect(rule(".zoom-passage-name", zoomCss)).toMatch(/color:\s*var\(--identity\)/);
  // A <button> stripped of its fill and its border has also lost the focus ring the browser gave
  // it for free -- and a row is the only keyboard route into a conversation this slice leaves
  // standing (plan F1), so an invisible focus state is not a cosmetic loss.
  expect(rule(".zoom-passage-row:focus-visible", zoomCss)).toMatch(/outline:\s*\S+\s+solid\s+var\(--action\)/);
});

// LEVEL 3's TWO NEW SHAPES (board 22W-0). Both live in zoom.css, and both are read here rather
// than only in jsdom, because the ruled-role checks above run over `ruledCss` as a whole: a
// literal hue or a bare radius in either rule fails there, and this says what each one must be.
test("the reply-count door is words in identity, not a control, and keeps a focus ring", () => {
  const door = rule(".zoom-turn-replies", zoomCss);
  expect(door, "zoom.css must dress the reply-count door").not.toBe("");
  // Spec §3: "the count in identity". Identity names WHO, and a reply summary counts whose turns.
  expect(door).toMatch(/color:\s*var\(--identity\)/);
  // Spec §5: "words after a turn, one line, 11px".
  expect(door).toMatch(/font:\s*11px\/14px var\(--font-talk\)/);
  // Dressed as words: no fill, no border, nothing that reads as a button at rest.
  expect(door).toMatch(/background:\s*none/);
  expect(door).toMatch(/border:\s*0/);
  // Debt is said by the underline on the mark and by nothing else on this page (spec §7); a door
  // that also turned --obligation would give it a second home.
  expect(door, "the door must not wear the obligation hue").not.toContain("--obligation");
  // A <button> stripped of its fill and border has lost the ring the browser gave it for free --
  // and this is the only keyboard route into Level 3.
  expect(rule(".zoom-turn-replies:focus-visible", zoomCss))
    .toMatch(/outline:\s*\S+\s+solid\s+var\(--action\)/);
});

test("the branch rule wears the day rule's dress, and the head carries no gap above it", () => {
  const branch = rule(".zoom-branch-rule", zoomCss);
  expect(branch, "zoom.css must carry the branch rule").not.toBe("");
  const day = rule(".zoom-day-rule", zoomCss);
  expect(day, "and the day rule it copies").not.toBe("");
  // "further day changes get their own rule as on the parent page" -- so the two must look alike,
  // asserted as the same declarations rather than as prose.
  for (const declaration of ["display:", "align-items:", "gap:", "margin:", "color:", "font:"]) {
    const of = (css: string): string =>
      new RegExp(`${declaration}\\s*([^;]+);`).exec(css)?.[1]?.trim() ?? "";
    expect(of(branch), `${declaration} must match the day rule's`).toBe(of(day));
    expect(of(branch), `${declaration} must be set at all`).not.toBe("");
  }
  // The hairline either side comes from one shared pseudo-element rule, so the two cannot drift.
  expect(zoomCss).toMatch(/\.zoom-branch-rule::before,\s*\n\s*\.zoom-branch-rule::after/);

  // "Nothing above it but the crumb": the head is built by the same builder as every turn, so it
  // arrives with `data-run="start"`'s 22px, and this is what takes it back off.
  expect(rule(".zoom-turn[data-head]", zoomCss)).toMatch(/margin-top:\s*0/);
  // AND IT MUST WIN. Equal specificity (0,2,0) with `.zoom-turn[data-run="start"]`, so source order
  // decides: the head's rule has to come after it, and this is the assertion that says so.
  expect(zoomCss.indexOf('.zoom-turn[data-head]'))
    .toBeGreaterThan(zoomCss.indexOf('.zoom-turn[data-run="start"]'));
});
