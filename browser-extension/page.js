// Functions run inside pages with chrome.scripting.executeScript, in the
// extension's isolated world (the page's own scripts never see them).
// Each must be self-contained: it is serialized and re-evaluated in the page.
// State shared between calls lives in `window.__hearth` (isolated world only).

/**
 * Builds an accessibility-like outline of the page. Interactive elements get a
 * `[ref=eN]` that stays the same for an element as long as it lives.
 * With `query`, returns only the lines matching every word of it.
 */
export function snapshotPage(opts) {
  const maxChars = opts?.maxChars ?? 12000;
  const terms = opts?.query ? String(opts.query).toLowerCase().split(/\s+/).filter(Boolean) : null;
  const H = (window.__hearth ??= { refs: new Map(), ids: new WeakMap(), labels: new Map(), next: 1 });
  for (const [ref, el] of H.refs) {
    if (!el.isConnected) {
      H.refs.delete(ref);
      H.labels.delete(ref);
    }
  }
  const refOf = (el) => {
    let ref = H.ids.get(el);
    if (!ref || H.refs.get(ref) !== el) {
      ref = `e${H.next++}`;
      H.ids.set(el, ref);
      H.refs.set(ref, el);
    }
    return ref;
  };

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "BASE", "TITLE", "PATH", "DEFS"]);
  const INTERACTIVE = new Set([
    "link", "button", "checkbox", "radio", "textbox", "searchbox", "combobox", "listbox", "option", "slider",
    "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem", "spinbutton", "clickable",
  ]);
  const CONTAINERS = new Set([
    "navigation", "main", "banner", "contentinfo", "complementary", "form", "dialog", "alertdialog", "region",
    "list", "table", "row", "group", "tablist", "menu", "menubar", "toolbar", "tree", "grid", "alert", "status",
    "listitem", "cell", "columnheader", "rowheader", "article", "search", "tabpanel", "radiogroup",
  ]);
  // Roles whose name is their text content: their children are not listed again.
  const NAME_FROM_CONTENT = new Set([
    "link", "button", "heading", "tab", "option", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem",
    "switch", "checkbox", "radio", "clickable",
  ]);
  const clean = (s, n = 100) => {
    s = String(s ?? "").replace(/\s+/g, " ").trim();
    return s.length > n ? `${s.slice(0, n - 1)}…` : s;
  };
  const quote = (s) => JSON.stringify(s);

  function implicitRole(el) {
    const tag = el.tagName;
    switch (tag) {
      case "A": return el.hasAttribute("href") ? "link" : null;
      case "BUTTON": case "SUMMARY": return "button";
      case "SELECT": return el.multiple || el.size > 1 ? "listbox" : "combobox";
      case "TEXTAREA": return "textbox";
      case "OPTION": return "option";
      case "IMG": return el.getAttribute("alt") === "" ? null : "img";
      case "H1": case "H2": case "H3": case "H4": case "H5": case "H6": return "heading";
      case "NAV": return "navigation";
      case "MAIN": return "main";
      case "ASIDE": return "complementary";
      case "FORM": return "form";
      case "DIALOG": return "dialog";
      case "HEADER": return el.closest("article, section, main") ? null : "banner";
      case "FOOTER": return el.closest("article, section, main") ? null : "contentinfo";
      case "SECTION": return el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : null;
      case "ARTICLE": return "article";
      case "UL": case "OL": case "MENU": return "list";
      case "LI": return "listitem";
      case "TABLE": return "table";
      case "TR": return "row";
      case "TD": return "cell";
      case "TH": return "columnheader";
      case "FIELDSET": case "DETAILS": return "group";
      case "IFRAME": case "FRAME": return "iframe";
      case "PROGRESS": return "progressbar";
      case "SVG": case "svg": return el.getAttribute("aria-label") || el.querySelector(":scope > title") ? "img" : null;
      case "INPUT": {
        const type = (el.getAttribute("type") || "text").toLowerCase();
        if (type === "hidden") return null;
        if (["button", "submit", "reset", "image", "file"].includes(type)) return "button";
        if (type === "checkbox") return "checkbox";
        if (type === "radio") return "radio";
        if (type === "range") return "slider";
        if (type === "number") return "spinbutton";
        if (type === "search") return "searchbox";
        return "textbox";
      }
    }
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return "textbox";
    return null;
  }

  function textOf(el) {
    const t = clean(el.innerText ?? el.textContent, 120);
    if (t) return t;
    const img = el.querySelector?.("img[alt], [aria-label], svg title");
    if (img) return clean(img.getAttribute?.("alt") || img.getAttribute?.("aria-label") || img.textContent, 120);
    return "";
  }

  /** A label's text without the text of the controls it contains (a select's options…). */
  function labelText(label) {
    if (!label.querySelector("select, textarea, input")) return label.innerText;
    const copy = label.cloneNode(true);
    copy.querySelectorAll("select, textarea, input").forEach((c) => c.remove());
    return copy.textContent;
  }

  function nameOf(el, role) {
    const doc = el.ownerDocument;
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const t = clean(labelledBy.split(/\s+/).map((id) => doc.getElementById(id)?.innerText ?? "").join(" "));
      if (t) return t;
    }
    const label = el.getAttribute("aria-label");
    if (label?.trim()) return clean(label);
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      const type = (el.getAttribute("type") || "").toLowerCase();
      if (["button", "submit", "reset"].includes(type)) return clean(el.value || type);
      if (type === "image") return clean(el.alt || "submit");
      const fromLabel = el.labels && [...el.labels].map(labelText).join(" ");
      if (clean(fromLabel)) return clean(fromLabel);
      if (el.placeholder) return clean(el.placeholder);
    }
    if (tag === "IMG") return clean(el.getAttribute("alt") || el.getAttribute("title"));
    if (role === "img" && el.querySelector?.(":scope > title")) return clean(el.querySelector(":scope > title").textContent);
    if (NAME_FROM_CONTENT.has(role)) {
      const t = textOf(el);
      if (t) return t;
    }
    return clean(el.getAttribute("title") || el.getAttribute("placeholder") || "");
  }

  function props(el, role) {
    const out = [];
    if (role === "heading") out.push(`level=${el.tagName.match(/H(\d)/)?.[1] ?? el.getAttribute("aria-level") ?? 2}`);
    const checked = el.getAttribute("aria-checked") ?? (el.type === "checkbox" || el.type === "radio" ? String(el.checked) : null);
    if (checked === "true") out.push("checked");
    if (el.disabled || el.getAttribute("aria-disabled") === "true") out.push("disabled");
    const expanded = el.getAttribute("aria-expanded");
    if (expanded) out.push(`expanded=${expanded}`);
    if (el.getAttribute("aria-selected") === "true" || (el.tagName === "OPTION" && el.selected)) out.push("selected");
    if (el.getAttribute("aria-pressed") === "true") out.push("pressed");
    if (el.required) out.push("required");
    let text = out.length ? ` [${out.join(", ")}]` : "";
    if (role === "textbox" || role === "searchbox" || role === "spinbutton" || role === "slider") {
      const value = el.isContentEditable && !("value" in el) ? clean(el.innerText, 200) : clean(el.value, 200);
      if (value) text += `: ${el.type === "password" ? "••••" : quote(value)}`;
    } else if (role === "combobox" && el.tagName === "SELECT") {
      const sel = [...el.selectedOptions].map((o) => clean(o.text, 60)).join(", ");
      const opts = [...el.options].slice(0, 25).map((o) => clean(o.text, 40));
      text += `: ${quote(sel)} (options: ${opts.map(quote).join(", ")}${el.options.length > 25 ? ", …" : ""})`;
    } else if (role === "link") {
      const href = el.getAttribute("href") || "";
      if (href && !href.startsWith("javascript:") && href !== "#") {
        try {
          const u = new URL(href, el.ownerDocument.baseURI);
          text += ` → ${clean(u.origin === location.origin ? u.pathname + u.search + u.hash : u.href, 80)}`;
        } catch {}
      }
    }
    return text;
  }

  const overlayHost = document.getElementById("__hearth-overlay-host");
  const pointerCache = new WeakMap();
  const isPointer = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (!pointerCache.has(el)) pointerCache.set(el, getComputedStyle(el).cursor === "pointer");
    return pointerCache.get(el);
  };
  function looksClickable(el) {
    if (el.hasAttribute("onclick")) return true;
    const tabindex = el.getAttribute("tabindex");
    if (tabindex !== null && Number(tabindex) >= 0 && !["BODY", "HTML"].includes(el.tagName)) return true;
    if (!["DIV", "SPAN", "LI", "IMG", "svg", "I", "P", "TD", "LABEL"].includes(el.tagName)) return false;
    return isPointer(el) && !isPointer(el.parentElement) && !el.closest("a, button, [role=button], [role=link], label");
  }

  const lines = [];
  let size = 0;
  let truncated = false;
  const STOP = {};
  const budget = terms ? Infinity : maxChars;
  const push = (depth, text) => {
    const line = `${"  ".repeat(depth)}- ${text}`;
    size += line.length + 1;
    if (size > budget) {
      truncated = true;
      throw STOP;
    }
    lines.push(line);
  };
  let pendingText = [];
  let pendingDepth = 0;
  const flushText = () => {
    if (!pendingText.length) return;
    const t = clean(pendingText.join(" "), 300);
    pendingText = [];
    if (t) push(pendingDepth, `text: ${t}`);
  };

  function children(node) {
    if (node.shadowRoot) return node.shadowRoot.childNodes;
    if (node.tagName === "SLOT") {
      const assigned = node.assignedNodes({ flatten: true });
      return assigned.length ? assigned : node.childNodes;
    }
    return node.childNodes;
  }

  function walk(node, depth, skipText = false) {
    for (const child of children(node)) {
      if (skipText && child.nodeType === 3) continue;
      visit(child, depth);
    }
  }

  function visit(node, depth) {
    if (node.nodeType === 3) {
      const t = node.data;
      if (t.trim()) {
        if (pendingText.length && pendingDepth !== depth) flushText();
        pendingDepth = depth;
        pendingText.push(t);
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node;
    if (SKIP.has(el.tagName) || el === overlayHost) return;
    if (el.getAttribute("aria-hidden") === "true" || el.hidden) return;
    if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) return;
    if (el.tagName === "INPUT" && el.type === "hidden") return;
    const isSvg = el.namespaceURI === "http://www.w3.org/2000/svg";
    if (isSvg && el.tagName.toLowerCase() !== "svg") return;

    let role = el.getAttribute("role")?.split(" ")[0] || implicitRole(el);
    if (role === "presentation" || role === "none" || role === "generic") role = null;
    if (!role && looksClickable(el)) role = "clickable";
    if (isSvg && role !== "img" && role !== "clickable") return;

    if (role === "iframe") {
      flushText();
      let doc = null;
      try { doc = el.contentDocument; } catch {}
      if (doc?.body) {
        const start = lines.length;
        push(depth, `iframe${el.title ? ` ${quote(clean(el.title))}` : ""}:`);
        walk(doc.body, depth + 1);
        flushText();
        if (lines.length === start + 1) lines.pop();
      } else {
        let host = "";
        try { host = new URL(el.src).host; } catch {}
        push(depth, `iframe ${quote(host || "embedded")} (cross-origin: not in this outline; use a screenshot and x/y coordinates)`);
      }
      return;
    }

    if (role && (INTERACTIVE.has(role) || role === "heading" || role === "img" || role === "progressbar")) {
      flushText();
      const name = nameOf(el, role);
      if (role === "img" && !name) return;
      const interactive = INTERACTIVE.has(role);
      const ref = interactive ? refOf(el) : null;
      const label = `${role}${name ? ` ${quote(name)}` : ""}`;
      if (ref) H.labels.set(ref, label);
      push(depth, `${label}${ref ? ` [ref=${ref}]` : ""}${props(el, role)}`);
      const hasInnerControls = el.querySelector?.("a[href], button, input, select, textarea, [role=button], [role=link], [role=checkbox]");
      const listChildren = role === "listbox" || (!NAME_FROM_CONTENT.has(role) && !["textbox", "searchbox", "combobox", "img", "slider", "spinbutton"].includes(role));
      if (listChildren || hasInnerControls) {
        walk(el, depth + 1);
        flushText();
      }
      return;
    }

    if (role && CONTAINERS.has(role)) {
      flushText();
      const name = ["listitem", "cell", "row", "columnheader", "rowheader", "list"].includes(role) ? "" : nameOf(el, role);
      const start = lines.length;
      push(depth, `${role}${name ? ` ${quote(name)}` : ""}:`);
      walk(el, depth + 1);
      flushText();
      if (lines.length === start + 1) {
        // Nothing inside: drop the empty container.
        lines.pop();
      }
      return;
    }

    // Generic element: transparent, but block elements separate text runs.
    const block = /^(DIV|P|BR|LI|TR|SECTION|ARTICLE|HEADER|FOOTER|H\d|BLOCKQUOTE|PRE|DD|DT|FIGCAPTION|LABEL)$/.test(el.tagName);
    if (block) flushText();
    // A label's text is already the name of its control.
    walk(el, depth, el.tagName === "LABEL" && !!el.control);
    if (block) flushText();
  }

  try {
    walk(document.body ?? document.documentElement, 0);
    flushText();
  } catch (e) {
    if (e !== STOP) throw e;
  }

  const maxScroll = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const header = [
    `Page: ${document.title || "(untitled)"}`,
    `URL: ${location.href}`,
    `Viewport ${innerWidth}x${innerHeight}, scrolled to y=${Math.round(scrollY)} of ${maxScroll}`,
  ];
  if (terms) {
    const matches = lines.filter((l) => terms.every((t) => l.toLowerCase().includes(t)));
    const shown = matches.slice(0, 40).map((l) => l.trim());
    return {
      url: location.href,
      title: document.title,
      text: [...header, matches.length ? `${matches.length} match(es) for ${quote(opts.query)}:` : `No element matches ${quote(opts.query)}.`, ...shown, matches.length > 40 ? "… more matches, refine the query" : ""].filter(Boolean).join("\n"),
    };
  }
  if (truncated) lines.push(`… (outline cut at ${maxChars} characters: scroll and snapshot again, or use browser_find to look for an element)`);
  if (!lines.length) lines.push("(the page has no visible content yet)");
  return { url: location.href, title: document.title, text: [...header, ...lines].join("\n") };
}

/** Center of a ref'd element in top-level viewport CSS pixels, scrolled into view. */
export function resolveRef(ref) {
  const H = window.__hearth;
  const el = H?.refs.get(ref);
  if (!el || !el.isConnected) {
    return { error: `No element with ref ${ref} on the current page (the page changed or reloaded). Take a new browser_snapshot to get fresh refs.` };
  }
  const label = H.labels.get(ref) ?? el.tagName.toLowerCase();
  const win = el.ownerDocument.defaultView;
  let r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) {
    return { error: `${label} [ref=${ref}] is not visible (zero size). It may be inside a collapsed menu: open it first.`, label };
  }
  const inView = r.top >= 0 && r.left >= 0 && r.bottom <= win.innerHeight && r.right <= win.innerWidth;
  if (!inView) {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    r = el.getBoundingClientRect();
  }
  // Visible part of the element, then its center.
  const left = Math.max(r.left, 0), top = Math.max(r.top, 0);
  const right = Math.min(r.right, win.innerWidth), bottom = Math.min(r.bottom, win.innerHeight);
  let x = right > left ? (left + right) / 2 : r.left + r.width / 2;
  let y = bottom > top ? (top + bottom) / 2 : r.top + r.height / 2;

  const doc = el.ownerDocument;
  const related = (hit) =>
    hit && (hit === el || el.contains(hit) || hit.contains(el) ||
      (hit.tagName === "LABEL" && hit.control === el) ||
      (el.labels && [...el.labels].some((l) => l.contains(hit))) ||
      (hit.getRootNode?.() instanceof ShadowRoot && el.contains(hit.getRootNode().host)));
  let hit = doc.elementFromPoint(x, y);
  if (!related(hit)) {
    // Try other points of the element before calling it covered.
    for (const [fx, fy] of [[0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75], [0.15, 0.15]]) {
      const px = r.left + r.width * fx, py = r.top + r.height * fy;
      if (px < 0 || py < 0 || px > win.innerWidth || py > win.innerHeight) continue;
      const h = doc.elementFromPoint(px, py);
      if (related(h)) {
        x = px; y = py; hit = h;
        break;
      }
    }
  }
  let covered = null;
  if (hit && !related(hit)) {
    const t = (hit.innerText || hit.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 60);
    covered = `<${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ""}>${t ? ` "${t}"` : ""}`;
  }
  // Into top-level viewport coordinates when inside same-origin iframes.
  let w = win;
  while (w !== w.top && w.frameElement) {
    const fr = w.frameElement.getBoundingClientRect();
    x += fr.left + w.frameElement.clientLeft;
    y += fr.top + w.frameElement.clientTop;
    w = w.parent;
  }
  const editable = el.isContentEditable || ["INPUT", "TEXTAREA"].includes(el.tagName);
  return { x, y, width: r.width, height: r.height, label, covered, editable, tag: el.tagName };
}

/** Focuses an element (a ref, or the focused one) and optionally selects its content so typing replaces it. */
export function prepareTyping(ref, clear) {
  const H = window.__hearth;
  const el = ref ? H?.refs.get(ref) : document.activeElement;
  if (!el || !el.isConnected) return { error: ref ? `No element with ref ${ref}: take a new browser_snapshot.` : "No element has focus: pass a ref." };
  el.focus?.();
  if (clear) {
    if ("select" in el && typeof el.select === "function") {
      try { el.select(); } catch {}
      if (el.value && el.selectionStart === el.selectionEnd) {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
        setter?.call(el, "");
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else if (el.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  return { label: ref ? H.labels.get(ref) ?? el.tagName.toLowerCase() : "the focused element", editable: el.isContentEditable || ["INPUT", "TEXTAREA"].includes(el.tagName) };
}

export function readValue(ref) {
  const el = window.__hearth?.refs.get(ref);
  if (!el) return null;
  return "value" in el ? String(el.value) : el.innerText;
}

export function selectOptions(ref, values) {
  const H = window.__hearth;
  const el = H?.refs.get(ref);
  if (!el || !el.isConnected) return { error: `No element with ref ${ref}: take a new browser_snapshot.` };
  if (el.tagName !== "SELECT") return { error: `${H.labels.get(ref)} is not a <select>: click it to open it, then click the option.` };
  const wanted = values.map((v) => String(v).trim().toLowerCase());
  const picked = [];
  for (const opt of el.options) {
    const match = wanted.includes(opt.value.toLowerCase()) || wanted.includes(opt.text.trim().toLowerCase());
    if (el.multiple) opt.selected = match;
    if (match) {
      if (!el.multiple) el.value = opt.value;
      picked.push(opt.text.trim());
      if (!el.multiple) break;
    }
  }
  if (!picked.length) {
    return { error: `No option matches ${JSON.stringify(values)}. Options: ${[...el.options].map((o) => JSON.stringify(o.text.trim())).join(", ")}` };
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { selected: picked };
}

export function scrollRefIntoView(ref) {
  const H = window.__hearth;
  const el = H?.refs.get(ref);
  if (!el || !el.isConnected) return { error: `No element with ref ${ref}: take a new browser_snapshot.` };
  el.scrollIntoView({ block: "center", behavior: "instant" });
  return { label: H.labels.get(ref) };
}

export function scrollState() {
  const el = document.scrollingElement ?? document.documentElement;
  return { scrollY: Math.round(el.scrollTop), scrollHeight: el.scrollHeight, viewportHeight: innerHeight, viewportWidth: innerWidth, dpr: devicePixelRatio };
}

/** Readable text of the page. */
export function readPage(maxChars) {
  const text = (document.body?.innerText ?? "")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    url: location.href,
    title: document.title,
    text: text.length > maxChars ? `${text.slice(0, maxChars)}\n… (${text.length - maxChars} more characters)` : text,
  };
}

export function pageHasText(text) {
  return (document.body?.innerText ?? "").toLowerCase().includes(String(text).toLowerCase());
}
