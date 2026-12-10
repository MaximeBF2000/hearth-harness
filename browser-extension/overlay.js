// In-page overlay shown on tabs Hearth controls: an animated cursor that moves
// to each target, click ripples, a glowing frame while the agent acts, and a
// status pill with a Stop button. Injected into the extension's isolated world
// (invisible to the page's scripts), rendered in a closed shadow root that
// ignores the mouse except for the Stop button.
(() => {
  if (window.__hearthOverlay) return;

  const host = document.createElement("div");
  host.id = "__hearth-overlay-host";
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; }
  .frame {
    position: fixed; inset: 0; pointer-events: none; opacity: 0;
    transition: opacity .35s ease;
    box-shadow: inset 0 0 0 2px rgba(240,177,60,.95), inset 0 0 24px 4px rgba(240,177,60,.38);
    animation: breathe 2.4s ease-in-out infinite;
  }
  .frame.on { opacity: 1; }
  @keyframes breathe {
    0%,100% { box-shadow: inset 0 0 0 2px rgba(240,177,60,.95), inset 0 0 22px 3px rgba(240,177,60,.30); }
    50%     { box-shadow: inset 0 0 0 2px rgba(255,200,95,1),   inset 0 0 38px 8px rgba(240,177,60,.48); }
  }
  .cursor {
    position: fixed; left: 0; top: 0; pointer-events: none; opacity: 0;
    transform: translate(-100px,-100px);
    transition-property: transform, opacity; transition-timing-function: cubic-bezier(.22,.8,.3,1), ease;
    transition-duration: 0ms, .25s;
    filter: drop-shadow(0 2px 4px rgba(0,0,0,.35));
    will-change: transform;
  }
  .cursor.on { opacity: 1; }
  .cursor svg { display: block; transform-origin: 3px 2px; transition: transform .12s ease; }
  .cursor.down svg { transform: scale(.86); }
  .tag {
    position: absolute; left: 18px; top: 20px; white-space: nowrap;
    font: 600 11px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    color: #1d1606; background: #f0b13c; padding: 4px 7px; border-radius: 7px;
    box-shadow: 0 1px 0 rgba(255,255,255,.35) inset;
  }
  .ripple {
    position: fixed; width: 34px; height: 34px; margin: -17px 0 0 -17px; border-radius: 50%;
    border: 2px solid rgba(240,177,60,.95); background: rgba(240,177,60,.22); pointer-events: none;
    animation: ripple .55s ease-out forwards;
  }
  @keyframes ripple { from { transform: scale(.3); opacity: 1; } to { transform: scale(1.6); opacity: 0; } }
  .pill {
    position: fixed; left: 50%; bottom: 18px; transform: translate(-50%, 12px); opacity: 0;
    transition: opacity .25s ease, transform .25s ease;
    display: flex; align-items: center; gap: 10px; max-width: min(560px, calc(100vw - 32px));
    padding: 6px 6px 6px 12px; border-radius: 999px;
    background: rgba(17,19,26,.92); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
    border: 1px solid rgba(255,255,255,.09); box-shadow: 0 10px 30px -8px rgba(0,0,0,.55);
    font: 500 12.5px/1.2 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; color: #e8e8ec;
    pointer-events: none;
  }
  .pill.on { opacity: 1; transform: translate(-50%, 0); }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #f0b13c; flex: none; box-shadow: 0 0 0 0 rgba(240,177,60,.6); }
  .pill.working .dot { animation: pulse 1.4s ease-out infinite; }
  .pill:not(.working) .dot { background: #6d7382; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 rgba(240,177,60,.6); } 100% { box-shadow: 0 0 0 9px rgba(240,177,60,0); } }
  .brand { font-weight: 700; color: #f0b13c; flex: none; }
  .label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #c9ccd6; min-width: 0; }
  button {
    pointer-events: auto; flex: none; cursor: pointer; border: 0; border-radius: 999px; padding: 6px 11px;
    font: 600 12px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    color: #e8e8ec; background: rgba(255,255,255,.10); transition: background .15s ease, color .15s ease;
  }
  button:hover { background: #d0453a; color: white; }
  .hidden { display: none !important; }
</style>
<div class="frame"></div>
<div class="pill"><span class="dot"></span><span class="brand">Hearth</span><span class="label"></span><button type="button" title="Stop Hearth and take over this tab">Stop</button></div>
<div class="cursor"><svg width="22" height="24" viewBox="0 0 22 24"><path d="M3 2 L3 19.5 L7.6 15.3 L10.6 22 L13.6 20.7 L10.7 14.1 L17 14.1 Z" fill="#f0b13c" stroke="#1d1606" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="tag">Hearth</span></div>
`;
  const frame = root.querySelector(".frame");
  const pill = root.querySelector(".pill");
  const label = root.querySelector(".label");
  const cursor = root.querySelector(".cursor");
  root.querySelector("button").addEventListener("click", (e) => {
    e.stopPropagation();
    try { chrome.runtime.sendMessage({ type: "hearth-stop" }); } catch {}
    label.textContent = "Stopping…";
  });

  const mount = () => {
    if (!host.isConnected) (document.documentElement ?? document).appendChild(host);
  };
  mount();
  // Pages that rewrite <html> or <body> would drop the overlay: put it back.
  const observer = new MutationObserver(mount);
  observer.observe(document.documentElement ?? document, { childList: true });

  let pos = null;
  // Survives remove(), so an update sent before a release cannot bring the overlay back.
  let lastSeq = window.__hearthOverlaySeq ?? 0;

  function place(x, y, duration) {
    cursor.style.transitionDuration = `${duration}ms, .25s`;
    cursor.style.transform = `translate(${x - 3}px, ${y - 2}px)`;
    pos = { x, y };
  }

  const api = {
    /** state: { visible, working, label, cursor: {x,y} } */
    state(s) {
      if (s.seq) {
        if (s.seq < lastSeq) return false; // an older update that arrived late
        lastSeq = window.__hearthOverlaySeq = s.seq;
      }
      mount();
      if (s.cursor && !pos) place(s.cursor.x, s.cursor.y, 0);
      frame.classList.toggle("on", !!(s.visible && s.working));
      pill.classList.toggle("on", !!s.visible);
      pill.classList.toggle("working", !!s.working);
      cursor.classList.toggle("on", !!(s.visible && pos));
      label.textContent = s.label || (s.working ? "Working…" : "Controlling this tab");
      return true;
    },
    /** Starts gliding the cursor to (x, y); returns how long it takes (the caller waits). */
    move(x, y) {
      mount();
      cursor.classList.add("on");
      const from = pos ?? { x: innerWidth / 2, y: innerHeight / 2 };
      if (!pos) {
        place(from.x, from.y, 0);
        cursor.getBoundingClientRect(); // commit the start position before transitioning
      }
      const dist = Math.hypot(x - from.x, y - from.y);
      const duration = Math.round(Math.min(650, Math.max(180, 160 + dist * 0.45)));
      place(x, y, duration);
      return duration;
    },
    click(x, y) {
      cursor.classList.add("down");
      const ripple = document.createElement("div");
      ripple.className = "ripple";
      ripple.style.left = `${x}px`;
      ripple.style.top = `${y}px`;
      root.appendChild(ripple);
      setTimeout(() => ripple.remove(), 600);
      setTimeout(() => cursor.classList.remove("down"), 140);
      return true;
    },
    /** Hides everything for a screenshot the model will see, then shows it again. */
    capture(hidden) {
      host.style.visibility = hidden ? "hidden" : "visible";
      return true;
    },
    position() {
      return pos;
    },
    remove(seq) {
      if (seq) window.__hearthOverlaySeq = Math.max(lastSeq, seq);
      observer.disconnect();
      host.remove();
      delete window.__hearthOverlay;
      return true;
    },
  };
  window.__hearthOverlay = api;
})();
