const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function host(url) {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

async function render() {
  const st = await send({ type: "status" });
  if (!st) return;
  const state = st.paused ? "paused" : st.state;
  $("state").className = `state ${state}`;
  $("state-text").textContent = st.paused ? "Paused" : st.state === "connected" ? "Connected" : st.state === "connecting" ? "Connecting…" : "Offline";
  $("disconnected").classList.toggle("hidden", st.state === "connected");
  $("allow").checked = !st.paused;
  if (document.activeElement !== $("port")) $("port").value = st.port;

  const list = $("sessions");
  list.replaceChildren();
  for (const s of st.sessions) {
    const stop = el("button", { className: "stop", type: "button", textContent: "Stop", title: "Stop the agent and release these tabs" });
    stop.onclick = async () => {
      await send({ type: "hearth-stop", session: s.id });
      void render();
    };
    const card = el(
      "div",
      { className: "session" },
      el(
        "div",
        { className: "session-head" },
        el("span", { className: "name", textContent: s.title || "Hearth chat" }),
        el("span", { className: `badge ${s.working ? "" : "idle"}`, textContent: s.working ? "Working" : "Idle" }),
        s.working ? stop : null,
      ),
      s.working && s.label ? el("div", { className: "activity", textContent: s.label }) : null,
    );
    for (const t of s.tabs) {
      const icon = t.favIconUrl && !t.favIconUrl.startsWith("chrome") ? el("img", { src: t.favIconUrl, alt: "" }) : el("span", { className: "ph" });
      const row = el(
        "button",
        { className: "tab", type: "button", title: "Show this tab" },
        icon,
        el("span", { className: "t" }, el("div", { textContent: t.title || host(t.url) || "New tab" }), el("div", { className: "u", textContent: host(t.url) })),
        t.current ? el("span", { className: "cur", textContent: "current" }) : null,
      );
      row.onclick = () => send({ type: "focus-tab", tabId: t.id });
      card.append(row);
    }
    list.append(card);
  }
  $("empty").classList.toggle("hidden", st.sessions.length > 0 || st.state !== "connected");
}

$("retry").onclick = () => send({ type: "reconnect" }).then(() => setTimeout(render, 600));
$("allow").onchange = (e) => send({ type: "set-paused", paused: !e.target.checked }).then(render);
$("save-port").onclick = () => send({ type: "set-port", port: $("port").value }).then(() => setTimeout(render, 600));
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "status-changed") void render();
});

void render();
setInterval(render, 1500);
