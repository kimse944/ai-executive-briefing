// Renders the briefing from editions/index.json (the list) and editions/<date>.json (each edition).
// All text goes in via textContent and links are restricted to http(s), so edition content can never inject markup.
(function () {
  "use strict";
  const TAGS = ["frontier", "practice", "enterprise", "security", "policy", "analytics", "economics"];
  const SVG_NS = "http://www.w3.org/2000/svg";
  // One small line icon per category, drawn in the tag's own colour.
  const ICONS = {
    frontier: "M8 1.5l1.6 4.4L14 7.5l-4.4 1.6L8 13.5 6.4 9.1 2 7.5l4.4-1.6z",
    practice: "M8 1.8a4.2 4.2 0 0 0-2.4 7.7v1.8h4.8V9.5A4.2 4.2 0 0 0 8 1.8zM6 13.8h4",
    enterprise: "M2 5.5h12v8H2zM6 5.5V3.5h4v2M2 9h12",
    security: "M8 1.5l5.5 2v4c0 3.4-2.3 5.8-5.5 7-3.2-1.2-5.5-3.6-5.5-7v-4z",
    policy: "M8 2v12M3 4.5h10M3 4.5l-1.5 4h3zM13 4.5l-1.5 4h3zM5.5 14h5",
    economics: "M1.5 12.5l4-4 3 3 6-6M10.5 5.5h4v4",
    analytics: "M2.5 14V9M6.5 14V5M10.5 14V7.5M14 14V2.5"
  };
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const listEl = document.getElementById("ed-list");
  const pickerEl = document.getElementById("ed-picker");
  const sheetEl = document.getElementById("sheet");
  const cache = new Map();
  let manifest = [];
  let currentId = null;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function safeUrl(u) {
    try { const p = new URL(u); return p.protocol === "https:" || p.protocol === "http:" ? p.href : null; } catch (e) { return null; }
  }
  function svg(tag, attrs) {
    const n = document.createElementNS(SVG_NS, tag);
    Object.keys(attrs || {}).forEach((k) => n.setAttribute(k, String(attrs[k])));
    return n;
  }
  function icon(type) {
    const s = svg("svg", { viewBox: "0 0 16 16", width: 14, height: 14, "aria-hidden": "true", class: "ico" });
    s.append(svg("path", { d: ICONS[type] || ICONS.economics, fill: "none", stroke: "currentColor", "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round" }));
    return s;
  }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : null; }
  // Small horizontal bar chart drawn as SVG from an item's "chart" field. Values only, no external data.
  function chart(c) {
    const bars = (c.bars || []).filter((b) => b && num(b.value) !== null && b.value >= 0).slice(0, 6);
    if (bars.length < 2) return null;
    const unit = typeof c.unit === "string" ? c.unit.slice(0, 6) : "";
    const max = Math.max(...bars.map((b) => b.value), unit === "%" ? 100 : 0) || 1;
    const fig = el("figure", "chart");
    if (c.title) fig.append(el("figcaption", null, c.title));
    const rowH = 30, labelW = 150, barW = 300, valW = 70, W = labelW + barW + valW;
    const s = svg("svg", { viewBox: "0 0 " + W + " " + (bars.length * rowH), role: "img", "aria-label": c.title || "Chart" });
    bars.forEach((b, i) => {
      const y = i * rowH;
      const t1 = svg("text", { x: 0, y: y + 19, class: "c-lbl" }); t1.textContent = String(b.label || "").slice(0, 28); s.append(t1);
      s.append(svg("rect", { x: labelW, y: y + 6, width: barW, height: 16, rx: 2, class: "c-track" }));
      s.append(svg("rect", { x: labelW, y: y + 6, width: Math.max(2, (b.value / max) * barW), height: 16, rx: 2, class: i === bars.length - 1 ? "c-bar hi" : "c-bar" }));
      const t2 = svg("text", { x: labelW + barW + 8, y: y + 19, class: "c-val" }); t2.textContent = b.value + unit; s.append(t2);
    });
    fig.append(s);
    if (c.note) fig.append(el("p", "c-note", c.note));
    return fig;
  }
  function fmt(iso, long) {
    const d = new Date(iso + "T12:00:00Z");
    const opts = long
      ? { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
      : { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" };
    return d.toLocaleDateString("en-GB", opts);
  }

  function renderIndex() {
    listEl.replaceChildren();
    pickerEl.replaceChildren();
    manifest.forEach((ed, i) => {
      const li = el("li");
      const a = el("a");
      a.href = "#ed-" + ed.date;
      a.setAttribute("aria-current", ed.date === currentId ? "true" : "false");
      const dl = el("span", "ed-date");
      dl.append(el("span", null, fmt(ed.date)));
      if (i === 0) dl.append(el("span", "latest", "Latest"));
      a.append(dl, el("span", "ed-title", ed.title || "Untitled edition"));
      a.addEventListener("click", (e) => { e.preventDefault(); select(ed.date, true); });
      li.append(a);
      listEl.append(li);

      const opt = el("option", null, fmt(ed.date) + " · " + (ed.title || ""));
      opt.value = ed.date;
      if (ed.date === currentId) opt.selected = true;
      pickerEl.append(opt);
    });
  }

  function renderEdition(ed) {
    const art = el("article");
    const head = el("header", "ed-head");
    const dateline = el("div", "dateline");
    if (ed.number) dateline.append(el("span", "no", "No. " + ed.number));
    dateline.append(el("span", null, fmt(ed.date, true)));
    head.append(dateline, el("h1", null, ed.title || ""));
    if (ed.subtitle) head.append(el("p", "dek", ed.subtitle));
    art.append(head);
    if (ed.intro) art.append(el("p", "intro", ed.intro));

    const tldr = (ed.tldr || []).filter((t) => typeof t === "string");
    if (tldr.length || (ed.stat && ed.stat.value)) {
      const box = el("section", "glance");
      if (tldr.length) {
        const w = el("div", "glance-list");
        w.append(el("span", "eyebrow", "In 30 seconds"));
        const ul = el("ul");
        tldr.forEach((t) => ul.append(el("li", null, t)));
        w.append(ul);
        box.append(w);
      }
      if (ed.stat && ed.stat.value) {
        const st = el("div", "stat");
        st.append(el("span", "eyebrow", "Number of the edition"), el("span", "stat-value", ed.stat.value));
        if (ed.stat.text) st.append(el("span", "stat-text", ed.stat.text));
        box.append(st);
      }
      art.append(box);
    }

    const items = el("section", "items");
    (ed.items || []).forEach((it, i) => {
      const row = el("div", "item");
      row.append(el("div", "item-no", String(i + 1).padStart(2, "0")));
      const body = el("div", "item-body");
      const tagType = TAGS.includes(it.tagType) ? it.tagType : "economics";
      if (it.tag) { const tg = el("span", "tag " + tagType); tg.append(icon(tagType), document.createTextNode(it.tag)); body.append(tg); }
      body.append(el("h2", null, it.title || ""));
      if (it.news) { const p = el("p"); p.append(el("span", "lbl", "The news"), document.createTextNode(it.news)); body.append(p); }
      if (it.why) { const p = el("p"); p.append(el("span", "lbl", "Why it matters"), document.createTextNode(it.why)); body.append(p); }
      if (it.chart) { const c = chart(it.chart); if (c) body.append(c); }
      if (it.caveat) body.append(el("p", "caveat", it.caveat));
      const srcs = (it.sources || []).filter((s) => safeUrl(s.url));
      if (srcs.length) {
        const sw = el("div", "sources");
        sw.append(el("span", null, "Sources"));
        srcs.forEach((s) => {
          const a = el("a", null, s.label || "Source");
          a.href = safeUrl(s.url); a.target = "_blank"; a.rel = "noopener noreferrer";
          sw.append(a);
        });
        body.append(sw);
      }
      row.append(body);
      items.append(row);
    });
    art.append(items);

    if (ed.reflection) {
      const r = el("section", "reflection");
      r.append(el("span", "eyebrow", ed.tldr ? "What it means" : "Reflection"), el("h2", null, ed.reflection.title || ""));
      (ed.reflection.paragraphs || []).forEach((t) => r.append(el("p", null, t)));
      if ((ed.reflection.takeaways || []).length) {
        const ul = el("ul", "takeaways");
        ed.reflection.takeaways.forEach((t) => {
          const li = el("li");
          if (t.label) li.append(el("strong", null, t.label + ". "));
          li.append(document.createTextNode(t.text || ""));
          ul.append(li);
        });
        r.append(ul);
      }
      art.append(r);
    }

    if ((ed.term && ed.term.word) || (ed.tryThis && ed.tryThis.title)) {
      const pair = el("section", "pair");
      if (ed.tryThis && ed.tryThis.title) {
        const t = el("div", "card try");
        t.append(el("span", "eyebrow", "Try this"), el("h3", null, ed.tryThis.title));
        const ol = el("ol");
        (ed.tryThis.steps || []).forEach((x) => ol.append(el("li", null, x)));
        t.append(ol);
        pair.append(t);
      }
      if (ed.term && ed.term.word) {
        const t = el("div", "card term");
        t.append(el("span", "eyebrow", "Term of the edition"), el("h3", null, ed.term.word), el("p", null, ed.term.text || ""));
        pair.append(t);
      }
      art.append(pair);
    }

    if ((ed.questions || []).length) {
      const q = el("section", "questions");
      q.append(el("h3", null, "Something to think about"));
      ed.questions.forEach((x, i) => {
        const row = el("div", "q");
        row.append(el("b", null, "Q" + (i + 1)));
        const p = el("p");
        if (x.label) p.append(el("strong", null, x.label + ": "));
        p.append(document.createTextNode(x.text || ""));
        row.append(p);
        q.append(row);
      });
      art.append(q);
    }

    if (ed.colophon) art.append(el("p", "colophon", ed.colophon));
    sheetEl.replaceChildren(art);
    document.title = (ed.title ? ed.title + " · " : "") + "AI Executive Briefing";
  }

  function showMessage(title, text) {
    const box = el("div", "empty");
    box.append(el("span", "eyebrow", "Briefing"), el("h1", null, title), el("p", null, text));
    sheetEl.replaceChildren(box);
  }

  async function loadEdition(date) {
    if (cache.has(date)) return cache.get(date);
    if (!DATE_RE.test(date)) throw new Error("bad date");
    const res = await fetch("editions/" + date + ".json", { cache: "no-cache" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const ed = await res.json();
    cache.set(date, ed);
    return ed;
  }

  async function select(date, userAction) {
    const entry = manifest.find((e) => e.date === date) || manifest[0];
    if (!entry) return;
    currentId = entry.date;
    renderIndex();
    try {
      renderEdition(await loadEdition(entry.date));
    } catch (e) {
      showMessage("This edition could not load", "Reload the page, or pick another edition from the list.");
      return;
    }
    if (userAction) {
      try { history.replaceState(null, "", "#ed-" + entry.date); } catch (e) { /* ignore */ }
      sheetEl.scrollIntoView({ block: "start" });
    }
  }

  pickerEl.addEventListener("change", () => select(pickerEl.value, true));

  (async function boot() {
    try {
      const res = await fetch("editions/index.json", { cache: "no-cache" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      manifest = (await res.json()).filter((e) => e && DATE_RE.test(e.date));
    } catch (e) {
      showMessage("The briefing could not load", "Reload the page in a moment.");
      return;
    }
    if (!manifest.length) { showMessage("The first edition is on its way", "New briefings arrive every Monday and Thursday."); return; }
    const want = (location.hash || "").replace(/^#ed-/, "");
    select(manifest.some((e) => e.date === want) ? want : manifest[0].date, false);
  })();
})();
