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
        .centre { position:relative; display:grid; place-items:center; }
        svg { width:128px; height:128px; overflow:visible; fill:currentColor; }
        .pen { transform-origin:158px 400px; }
        .ink { transform-origin:199px 382px; }
        @media (prefers-reduced-motion:no-preference) {
          .writing .pen { animation:pen-writing 1800ms ease-in-out infinite; animation-delay:var(--phase); }
          .writing .ink { animation:ink-writing 1800ms ease-in-out infinite; animation-delay:var(--phase); }
          .settling .ink { animation:ink-finish 280ms ease-out both; }
        }
        @keyframes pen-writing {
          0%,100% { transform:translate(-38px,18px) rotate(-9deg); }
          40% { transform:translate(105px,-18px) rotate(8deg); }
          65% { transform:translate(30px,-42px) rotate(-4deg); }
        }
        @keyframes ink-writing {
          0% { opacity:0; transform:scaleX(.1); }
          40%,60% { opacity:.45; transform:scaleX(1); }
          100% { opacity:0; transform:scaleX(.1); }
        }
        @keyframes ink-finish { from { clip-path:inset(0 100% 0 0); } to { clip-path:inset(0); } }
        .message { position:absolute; top:100%; width:min(320px,80vw); text-align:center;
          font:14px/1.6 system-ui,sans-serif; margin-top:22px; }
        p { margin:0 0 12px; }
        button { font:inherit; color:inherit; background:transparent; border:1px solid currentColor;
          border-radius:4px; padding:7px 15px; cursor:pointer; }
        button:focus-visible { outline:2px solid currentColor; outline-offset:4px; }
        [hidden] { display:none; }
        .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
      </style>
      <div class="centre writing">
        <svg viewBox="0 0 512 512" aria-hidden="true">
          <path class="pen" d="M313 75C324 68 334 75 345 89C358 106 365 123 352 136C275 204 203 284 178 351C163 387 169 408 158 411C143 415 125 396 120 377C95 310 155 203 220 140C257 104 294 83 313 75Z"/>
          <path class="ink" d="M199 382C229 369 329 344 377 344C393 344 403 356 394 365C351 383 262 403 211 407C191 411 183 392 199 382Z"/>
        </svg>
        <span class="sr-only" role="status">Opening your document…</span>
        <div class="message" hidden><p role="status"></p><button type="button">Try again</button></div>
      </div>`;
    cover.style.setProperty("--phase", `${-(Date.now() - started) % 1800}ms`);
    const centre = shadow.querySelector(".centre");
    const pen = shadow.querySelector(".pen");
    const message = shadow.querySelector(".message");
    const slow = setTimeout(() => showMessage("Still opening your document…"), 15000);
    let finishing = false;
    function showMessage(text) {
      message.hidden = false;
      message.querySelector("p").textContent = text;
    }
    shadow.querySelector("button").addEventListener("click", () => location.reload());
    const cleanup = () => {
      delete root.dataset.colophonLoading;
      cover.remove();
      style.remove();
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
        const from = getComputedStyle(pen).transform;
        centre.className = "centre settling";
        await pen.animate([{ transform:from }, { transform:"none" }], {
          duration:280, easing:"ease-out",
        }).finished.catch(() => {});
        // Reveal only after mounting, then crossfade the cover over the laid-out reading.
        delete root.dataset.colophonLoading;
        await cover.animate([{ opacity:1 }, { opacity:0 }], { duration:220, easing:"ease-out" })
          .finished.catch(() => {});
      }
      cleanup();
    };
    const failed = (event) => {
      clearTimeout(slow);
      centre.className = "centre";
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
