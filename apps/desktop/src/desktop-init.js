// WKWebView runs this before parsing: <html> and <body> may not exist yet.
(() => {
  if (location.protocol !== "http:" || location.hostname !== "127.0.0.1") return;
  const install = () => {
    const root = document.documentElement;
    root.dataset.host = "desktop";
    let complete = false;
    let started = Date.now();
    try {
      complete = sessionStorage.getItem("colophon:launch-complete") === "1";
      started = Number(sessionStorage.getItem("colophon:launch-start")) || started;
      if (!complete) sessionStorage.setItem("colophon:launch-start", String(started));
    } catch {}
    if (complete) return;

    // Keep the launch surface across the front-door redirect. The document lays out underneath
    // it, but neither the fallback register nor a half-mounted editor is painted.
    root.dataset.colophonLoading = "";
    const style = document.createElement("style");
    style.textContent = `
      html[data-colophon-loading] body { visibility: hidden !important; }
      #colophon-launch { visibility: visible !important; }
    `;
    root.append(style);
    const cover = document.createElement("div");
    cover.id = "colophon-launch";
    // Shadow styles isolate the mark from whichever reading is being opened.
    const shadow = cover.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host { position:fixed; inset:0; z-index:2147483647; display:grid; place-items:center;
          background:rgb(var(--paper-rgb,239 235 224)); color:rgb(var(--ink-rgb,26 23 18)); }
        :host { overflow:hidden; }
        .field { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
        .tile { position:absolute; width:144px; height:144px; margin:-72px;
          left:calc(50% + var(--x)); top:calc(50% + var(--y)); }
        .tile svg { transform:rotate(var(--turn)); }
        svg { display:block; width:144px; height:144px; overflow:visible; fill:currentColor; }
        .centre { position:relative; display:grid; place-items:center; }
        .centre svg { opacity:.72; }
        @media (prefers-reduced-motion:no-preference) {
          .field svg { animation:ink-tide 3600ms ease-in-out infinite; animation-delay:var(--phase); }
        }
        @keyframes ink-tide {
          0%,100% { opacity:.24; }
          50% { opacity:.68; }
        }
        @media (prefers-reduced-motion:reduce) {
          .field { display:none; }
          .centre svg { opacity:1; }
        }
        .message { position:absolute; top:100%; width:min(320px,80vw); text-align:center;
          font:14px/1.6 system-ui,sans-serif; margin-top:22px; }
        p { margin:0 0 12px; }
        button { font:inherit; color:inherit; background:transparent; border:1px solid currentColor;
          border-radius:4px; padding:7px 15px; cursor:pointer; }
        button:focus-visible { outline:2px solid currentColor; outline-offset:4px; }
        [hidden] { display:none; }
        .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
      </style>
      <div class="field" aria-hidden="true"></div>
      <div class="centre">
        <svg viewBox="0 0 512 512" aria-hidden="true">
          <path class="pen" d="M313 75C324 68 334 75 345 89C358 106 365 123 352 136C275 204 203 284 178 351C163 387 169 408 158 411C143 415 125 396 120 377C95 310 155 203 220 140C257 104 294 83 313 75Z"/>
          <path class="ink" d="M199 382C229 369 329 344 377 344C393 344 403 356 394 365C351 383 262 403 211 407C191 411 183 392 199 382Z"/>
        </svg>
        <span class="sr-only" role="status">Opening your document…</span>
        <div class="message" hidden><p role="status"></p><button type="button">Try again</button></div>
      </div>`;
    const centre = shadow.querySelector(".centre");
    const mark = centre.querySelector("svg");
    const field = shadow.querySelector(".field");
    // A staggered, alternating field, anchored to the same centre on both sides of navigation.
    // Clone the chosen glyph: the pattern and the two surviving strokes share one source.
    const drawField = () => {
      if (finishing) return;
      field.replaceChildren();
      const step = Math.max(144, innerWidth / 12, innerHeight / 9);
      const cols = Math.ceil(innerWidth / step / 2) + 1;
      const rows = Math.ceil(innerHeight / step / 2) + 1;
      const radius = Math.hypot(innerWidth / 2, innerHeight / 2);
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          if (row === 0 && col === 0) continue;
          const x = (col + (Math.abs(row % 2) ? .5 : 0)) * step;
          const y = row * step;
          const tile = document.createElement("div");
          tile.className = "tile";
          tile.style.setProperty("--x", `${x}px`);
          tile.style.setProperty("--y", `${y}px`);
          tile.style.setProperty("--turn", `${Math.abs(row % 2) ? 180 : 0}deg`);
          tile.style.setProperty("--phase", `${-((Date.now() - started + (row + col + rows + cols) * 180) % 3600)}ms`);
          tile.dataset.delay = String(Math.max(0, 1 - Math.hypot(x, y) / radius) * 300);
          tile.append(mark.cloneNode(true));
          field.append(tile);
        }
      }
    };
    const message = shadow.querySelector(".message");
    const slow = setTimeout(() => showMessage("Still opening your document…"), 15000);
    let finishing = false;
    drawField();
    window.addEventListener("resize", drawField);
    function showMessage(text) {
      message.hidden = false;
      message.querySelector("p").textContent = text;
    }
    shadow.querySelector("button").addEventListener("click", () => location.reload());
    const cleanup = () => {
      delete root.dataset.colophonLoading;
      cover.remove();
      style.remove();
      window.removeEventListener("resize", drawField);
      window.removeEventListener("colophon:ready", ready);
      window.removeEventListener("colophon:load-error", failed);
    };
    const ready = async () => {
      if (finishing) return;
      finishing = true;
      clearTimeout(slow);
      try { sessionStorage.setItem("colophon:launch-complete", "1"); } catch {}
      message.hidden = true;
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        // The edges clear first, drawing attention inward without moving the final mark.
        const clearing = [...field.children].map((tile) => {
          const glyph = tile.querySelector("svg");
          const opacity = getComputedStyle(glyph).opacity;
          glyph.style.animation = "none";
          glyph.style.opacity = opacity;
          return tile.animate([{ opacity:1 }, { opacity:0 }], {
            delay:Number(tile.dataset.delay), duration:380, easing:"ease-in", fill:"forwards",
          }).finished.catch(() => {});
        });
        clearing.push(mark.animate([{ opacity:.72 }, { opacity:1, offset:.77 }, { opacity:1 }], {
          duration:780, easing:"ease-out", fill:"forwards",
        }).finished.catch(() => {}));
        await Promise.all(clearing);
        // Reveal only after mounting, then crossfade the cover over the laid-out reading.
        delete root.dataset.colophonLoading;
        await cover.animate([{ opacity:1 }, { opacity:0 }], { duration:260, easing:"ease-out" })
          .finished.catch(() => {});
      }
      cleanup();
    };
    const failed = (event) => {
      clearTimeout(slow);
      field.hidden = true;
      mark.style.opacity = "1";
      showMessage(event.detail?.message || "Your document could not be opened.");
    };
    window.addEventListener("colophon:ready", ready);
    window.addEventListener("colophon:load-error", failed);
    // The cover lives outside <body> so its visibility is independent of the hidden reading.
    root.append(cover);
  };
  if (document.documentElement) install();
  else {
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return;
      observer.disconnect();
      install();
    });
    observer.observe(document, { childList:true });
  }
})();
