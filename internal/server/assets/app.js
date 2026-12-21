const state = { q:"", source:"", collection:"", topic:"", have:null, starred:false,
                unwatched:false, hidden:false, videos:[], ordered:false, sources:[],
                collections:[], sort:"default",
                all:false, pins:[], maxPins:5 };
const $ = s => document.querySelector(s);
// Downloads live on a computer, so they only show once the page finds this
// computer's agent and talks to it directly, with a ticket the server signs
// (findAgent, below). Otherwise everything streams.
let ON_DEVICE = false;
const AGENT_URL = "http://127.0.0.1:8421";
// The computer this page found, and its pass for that computer's agent.
const agent = { device: "", ticket: "", expires: 0, state: "looking" };
const fmtDur = s => { if(!s) return ""; s=Math.round(s);
  const h=Math.floor(s/3600), m=Math.floor(s%3600/60), x=s%60;
  return h ? `${h}:${String(m).padStart(2,"0")}:${String(x).padStart(2,"0")}`
           : `${m}:${String(x).padStart(2,"0")}`; };
const fmtDate = v => !v.date ? "" : (v.date_approx ? "~" + v.date.slice(0,7) : v.date);
const fmtSize = b => b ? (b/1e9 >= 1 ? (b/1e9).toFixed(1)+" GB" : Math.round(b/1e6)+" MB") : "";

async function api(path, opts) {
  // Tell the server which computer this page is on, so "on disk" means it.
  if (agent.device) opts = {...opts, headers: {...(opts && opts.headers), "X-Flamingo-Device": agent.device}};
  const r = await fetch(path, opts);
  if (r.status === 401) {
    // Signed out elsewhere, or the session ran out: back to the door.
    location.href = "/login?next=" + encodeURIComponent(location.pathname + location.search);
    throw new Error("sign in first");
  }
  if (!r.ok) {
    // The body rides along: some refusals say what to do next.
    const b = await r.json().catch(() => ({}));
    const e = new Error(b.error || r.statusText);
    e.status = r.status; e.body = b;
    throw e;
  }
  return r.json();
}
const post = (p, body) => api(p, {method:"POST", headers:{"Content-Type":"application/json"},
                                 body: JSON.stringify(body||{})});

/* ---- this computer's agent ----
   The server's page asks the agent at AGENT_URL "is anyone there?", then
   asks the server for a ticket for that computer. The ticket lasts fifteen
   minutes; it is renewed every ten, and once more if the agent refuses it. */
async function ticketNow(force) {
  if (!force && agent.ticket && agent.expires - Date.now() / 1000 > 120) return agent.ticket;
  const d = await api(`/api/devices/ticket?device=${encodeURIComponent(agent.device)}`);
  agent.ticket = d.ticket; agent.expires = d.expires;
  return agent.ticket;
}
async function findAgent() {
  let hello;
  try {
    // targetAddressSpace: Chrome's way for a page to ask before reaching
    // apps on this computer (Local network access); others ignore it.
    const r = await fetch(AGENT_URL + "/api/hello",
      {signal: AbortSignal.timeout(1500), targetAddressSpace: "loopback"});
    hello = await r.json();
  } catch (e) {
    agent.state = "none";
    // Chrome may be the one saying no: remember whether it was ever asked.
    try { agent.lna = (await navigator.permissions.query({name: "local-network-access"})).state; }
    catch (e2) { agent.lna = ""; }
    return;
  }
  agent.device = hello.device;
  try { await ticketNow(true); }
  catch (e) {
    // An agent answered, but for a computer this account did not pair.
    agent.state = "other"; agent.otherName = agent.device; agent.device = "";
    return;
  }
  agent.state = "found";
  ON_DEVICE = true;
  setInterval(() => ticketNow(true).catch(() => {}), 10 * 60 * 1000);
}
// local is api() for what lives on this computer: downloads, files, jobs.
async function local(path, opts) {
  if (agent.state !== "found") throw new Error("this computer has no Flamingo helper");
  for (let tries = 0; ; tries++) {
    const t = await ticketNow(tries > 0);
    const r = await fetch(AGENT_URL + path, {...opts, headers: {...(opts && opts.headers), "X-Flamingo-Ticket": t}});
    if (r.status === 401 && tries === 0) continue;
    if (!r.ok) throw new Error((await r.json().catch(()=>({}))).error || r.statusText);
    return r.json();
  }
}
const localPost = (p, body) => local(p, {method:"POST", headers:{"Content-Type":"application/json"},
                                         body: JSON.stringify(body||{})});
// localURL is a file's address for <video> and <track>, which cannot send
// a header: the ticket rides in the address.
const localURL = path => `${AGENT_URL}${path}?t=${encodeURIComponent(agent.ticket)}`;

function params() {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.source) p.set("source", state.source);
  if (state.collection) p.set("collection", state.collection);
  if (state.topic) p.set("topic", state.topic);
  if (state.have !== null) p.set("have", state.have ? "1" : "0");
  if (state.starred) p.set("starred", "1");
  if (state.unwatched) p.set("unwatched", "1");
  if (state.hidden) p.set("hidden", "1");
  if (state.all) p.set("all", "1");
  return p.toString();
}

let pickerKey = "", dashKey = "";
// Shuffle's seed: a new one each time you open a view, kept while you are
// on it, so background refreshes and paging do not reshuffle under you.
const newSeed = () => Math.random().toString(36).slice(2, 10);
let shuffleSeed = newSeed();
// The sidebar sits right under the header, whose height changes as it wraps.
new ResizeObserver(([e]) => document.documentElement.style
  .setProperty("--hh", `${e.target.offsetHeight}px`)).observe($("header"));
async function refresh(opts) {
  const qs = params();
  // The view lives in the address bar, so a refresh (or a bookmark) lands you
  // where you were rather than back on Everything. Picking a source is a
  // navigation and gets its own history entry; typing in the search box or
  // flipping a chip only rewrites the current one.
  const step = opts && opts.push ? "pushState" : "replaceState";
  history[step](null, "", qs ? "?" + qs : location.pathname);
  const d = await api("/api/state?" + (qs ? qs + "&" : "") + "seed=" + shuffleSeed);
  state.videos = d.videos;
  state.ordered = d.ordered;
  state.sources = d.sources;
  state.collections = d.collections;
  state.sort = d.sort;
  state.pins = d.pins || [];
  state.maxPins = d.max_pins || 5;
  buildPicker(d.sources, d.collections);
  buildSorts(d.sorts, d.sort);
  const s = d.stats;
  // Disk use only means something where downloads happen; empty parts drop
  // out so no stray separators are left behind.
  $("#stats").textContent = [
    ON_DEVICE && `${s.have}/${s.total} on disk`,
    ON_DEVICE && fmtSize(s.bytes),
    `${s.channels} channels`, `${s.playlists} playlists`,
    s.hidden && `${s.hidden} hidden`,
  ].filter(Boolean).join(" · ");
  render(d.videos);
  paintDash();
  paintCont();
  paintViewbar();
  paintViewProgress();
  renderJobs(d.jobs);
}

// One mark per kind of source, the same ones `yt sources` prints.
const GLYPHS = {channel:"▸", course:"◆", live:"●", playlist:"▤", picks:"✦"};
const glyph = s => GLYPHS[s.kind === "channel" ? "channel" : s.section || "playlist"];
// Focus's mark, a target; and the play triangle the Focus buttons share.
const TARGET = `<svg class="ico" viewBox="0 0 24 24" width="16" height="16" fill="none"
  stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/>
  <circle cx="12" cy="12" r="3.5"/></svg>`;
const PLAY = `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">
  <path d="M7 4l13 8-13 8z" fill="currentColor"/></svg>`;
const fmtDay = t => new Date(t * 1000).toLocaleDateString(undefined, {month: "short", day: "numeric"});

/* ---- sidebar: topics, then creators, then their channel and playlists ----
   A dropdown stops scaling past a dozen creators. Here every creator sits on
   a topic shelf you choose (Japanese, Unreal...), folds open to what you track
   from them, and the box at the top narrows the whole tree as you type. */
let sideOpen = new Set();
try { sideOpen = new Set(JSON.parse(localStorage.getItem("flamingo.side-open") || "[]")); }
catch (e) {}
const saveSideOpen = () => {
  try { localStorage.setItem("flamingo.side-open", JSON.stringify([...sideOpen])); } catch (e) {}
};
let sideFilter = "";
const NO_TOPIC = "No topic";

function buildPicker(sources, colls) {
  const known = state.source ? sources.some(s => s.id === state.source)
              : state.collection ? colls.some(c => String(c.id) === String(state.collection))
              : state.topic ? sources.some(s => s.topic === state.topic)
              : true;
  if (!known) {
    // A URL naming a source (or topic) that has since gone: back to Everything.
    state.source = state.collection = state.topic = "";
    refresh();
    return;
  }
  paintWho(sources, colls);
  paintShelve(sources);
  // The 1.2s job polling refreshes too; rebuilding under an open topic box
  // would throw away what you were typing.
  if ($("#side .tedit")) return;
  const key = JSON.stringify([sources.map(s => [s.id, s.group, s.topic, s.section,
                                                 s.creator, s.shelved, s.pinned, s.completed,
                                                 s.seen, s.total]),
                              colls.map(c => [c.id, c.name, c.seen, c.total, c.archived, c.on_hold]),
                              sideFilter, [...sideOpen], state.source, state.collection,
                              state.all, state.pins.map(p => p.id)]);
  if (key === pickerKey) return;
  pickerKey = key;
  paintSide(sources, colls);
}

function paintSide(sources, colls) {
  const tree = $("#sidetree");
  tree.replaceChildren();
  let out = tree;                       // the section rows go into
  const q = sideFilter.toLowerCase();
  const hit = (...xs) => !q || xs.some(x => x && x.toLowerCase().includes(q));
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const count = it => it.total ? `${it.seen}/${it.total}` : "";
  const row = (label, id, it, depth) => {
    const b = el("button", "sitem" + (id === activeId() ? " on" : ""));
    b.style.paddingLeft = `${8 + depth * 14}px`;
    b.append(el("span", "nm", label), el("span", "ct", count(it)));
    b.title = it.total ? `${label} — ${it.seen} watched, ${it.have} on disk, of ${it.total}` : label;
    b.onclick = () => pick(id);
    return b;
  };
  // A fold: its header toggles it open; searching opens everything it holds.
  const fold = (k, label, n, depth, extra) => {
    const open = !!q || sideOpen.has(k);
    const h = el("div", "sfold");
    h.style.paddingLeft = `${4 + depth * 14}px`;
    const t = el("button", "tw", open ? "▾" : "▸");
    const nm = el("button", "nm", label);
    const toggle = () => {
      sideOpen.has(k) ? sideOpen.delete(k) : sideOpen.add(k);
      saveSideOpen(); pickerKey = ""; buildPicker(state.sources, state.collections);
    };
    t.onclick = toggle;
    nm.onclick = extra && extra.onName ? extra.onName : toggle;
    h.append(t, nm);
    if (n != null) h.append(el("span", "ct", n));
    if (extra && extra.tail) h.append(extra.tail);
    if (extra && extra.cls) h.classList.add(extra.cls);
    out.append(h);
    return open;
  };

  // Focus: what you are working through, first and never folded, in the
  // order you added it. Its heading is the way home.
  const rank = new Map(state.pins.map((p, i) => [p.id, i]));
  const focus = sources.filter(s => s.pinned)
    .sort((a, b) => (rank.get(a.id) ?? 99) - (rank.get(b.id) ?? 99));
  if (focus.length) {
    const box = el("section", "sfocus");
    const h = el("button", "sfhead" + (activeId() === "" ? " on" : ""));
    h.innerHTML = `${TARGET}<span class="nm">Focus</span>
      <span class="ct">${focus.length} of ${state.maxPins}</span>`;
    h.title = "Your Focus dashboard";
    h.onclick = () => pick("");
    box.append(h);
    for (const s of focus) {
      const done = s.total > 0 && s.seen >= s.total;
      const pct = s.total ? Math.round(100 * s.seen / s.total) : 0;
      const b = el("button", "sfitem" + (activeId() === "s:" + s.id ? " on" : "") + (done ? " done" : ""));
      const top = el("span", "fl");
      top.append(el("span", "nm", s.kind === "channel" ? `${s.name} — all videos` : s.name),
                 el("span", "ct", done ? "Done ✓" : `${pct}%`));
      const bar = el("span", "fbar"), fill = el("i");
      fill.style.width = `${done ? 100 : pct}%`;
      bar.append(fill);
      b.append(top, bar);
      b.title = `${s.name} — ${s.seen} of ${s.total} watched`;
      b.onclick = () => pick("s:" + s.id);
      box.append(b);
    }
    tree.append(box);
  }

  // Collections you are still working through: second only to Focus,
  // open, each with how far along it is. None to finish: no section at all.
  const collDone = c => c.total > 0 && c.seen >= c.total;
  const pending = colls.filter(c => !c.archived && !c.on_hold && c.total > 0 && !collDone(c) && hit(c.name));
  if (pending.length) {
    const box = el("section", "scoll");
    const h = el("div", "schead");
    h.append(el("span", "nm", "✦ Collections"), el("span", "ct", `${pending.length} in progress`));
    box.append(h);
    for (const c of pending) {
      const pct = Math.round(100 * c.seen / c.total);
      const b = el("button", "sfitem" + (activeId() === "c:" + c.id ? " on" : ""));
      const top = el("span", "fl");
      top.append(el("span", "nm", c.name), el("span", "ct", `${c.seen}/${c.total}`));
      const bar = el("span", "fbar"), fill = el("i");
      fill.style.width = `${pct}%`;
      bar.append(fill);
      b.append(top, bar);
      b.title = `${c.name} — ${c.seen} of ${c.total} watched (${pct}%)`;
      b.onclick = () => pick("c:" + c.id);
      box.append(b);
    }
    tree.append(box);
  }

  // Backlog: everything tracked that is waiting its turn, collections on
  // hold among it.
  const waiting = sources.filter(s => !s.shelved && !s.pinned && !s.completed);
  const held = colls.filter(c => !c.archived && c.on_hold && !collDone(c));
  const back = el("section", "sback");
  const bh = el("div", "shead");
  bh.append(el("span", "nm", "Backlog"), el("span", "ct", `${waiting.length + held.length} waiting`));
  back.append(bh);
  tree.append(back);
  out = back;
  // With a Focus, home is its dashboard and Everything its own view.
  out.append(row("Everything", state.pins.length ? "all" : "", {}, 0));
  const heldShown = held.filter(c => hit(c.name));
  if (heldShown.length && fold("held", "✦ Collections on hold", held.length, 0))
    for (const c of heldShown) {
      const r = row(`⏸ ${c.name}`, "c:" + c.id, c, 1);
      r.title = `${c.name}: on hold, ${c.seen} of ${c.total} watched`;
      out.append(r);
    }

  // Group waiting sources by creator (the server sends them already
  // ordered), then creators by topic.
  const creators = new Map();
  for (const s of waiting) {
    if (!creators.has(s.group))
      creators.set(s.group, {key: s.group, name: s.creator || "unknown creator",
                             handle: s.handle, topic: s.topic || NO_TOPIC, items: []});
    creators.get(s.group).items.push(s);
  }
  const topics = new Map();
  for (const c of creators.values()) {
    if (!topics.has(c.topic)) topics.set(c.topic, []);
    topics.get(c.topic).push(c);
  }
  const names = [...topics.keys()].sort((a, b) =>
    (a === NO_TOPIC) - (b === NO_TOPIC) || a.localeCompare(b));
  // Everyone on one shelf needs no shelf at all.
  const flat = names.length === 1 && names[0] === NO_TOPIC;
  for (const t of names) {
    const all = topics.get(t);
    const topicHit = q && t !== NO_TOPIC && hit(t);
    const shown = all.map(c => {
      const whole = topicHit || hit(c.name, c.handle);
      const items = whole ? c.items : c.items.filter(s => hit(s.name));
      return items.length ? {...c, items} : null;
    }).filter(Boolean);
    if (!shown.length) continue;
    const depth = flat ? 0 : 1;
    if (!flat && !fold("t:" + t, t, all.length, 0)) continue;
    // A topic opens as one view too: every creator on it, searched at once.
    if (!flat && t !== NO_TOPIC)
      out.append(row(`◈ All of ${t}`, "topic:" + t, {}, depth));
    for (const c of shown) {
      const chan = c.items.find(s => s.kind === "channel");
      const edit = el("button", "tbtn", "⋯");
      edit.title = `Topic for ${c.name}`;
      edit.onclick = e => { e.stopPropagation(); editTopic(edit, c); };
      // With their channel tracked, the name opens all their videos.
      const open = fold("g:" + c.key, c.name, null, depth, {
        tail: edit,
        onName: chan ? () => pick("s:" + chan.id) : null});
      if (!open) continue;
      for (const s of c.items)
        out.append(row(s.kind === "channel" ? `${glyph(s)} All videos` : `${glyph(s)} ${s.name}`,
                       "s:" + s.id, s, depth + 1));
    }
  }
  out = tree;

  // Completed: finished, newest first, with the day you finished.
  const finished = sources.filter(s => s.completed && hit(s.name, s.creator))
    .sort((a, b) => b.completed - a.completed);
  if (finished.length && fold("completed", "✓ Completed", finished.length, 0, {cls: "green"}))
    for (const s of finished) {
      const r = row(s.kind === "channel" ? `${glyph(s)} ${s.name}` : `${glyph(s)} ${s.name}`,
                    "s:" + s.id, s, 1);
      r.querySelector(".ct").textContent = fmtDay(s.completed);
      r.title = `${s.name} — finished ${new Date(s.completed * 1000).toLocaleDateString()}`;
      tree.append(r);
    }

  // The rest of the collections, finished or still empty, stay reachable
  // down here.
  const rest = colls.filter(c => !c.archived && !pending.includes(c) && !held.includes(c) && hit(c.name));
  if (rest.length && fold("collections", pending.length ? "Other collections" : "Collections", rest.length, 0))
    for (const c of rest)
      tree.append(row(`${collDone(c) ? "✓ " : ""}${c.name}`, "c:" + c.id, c, 1));
  const archived = colls.filter(c => c.archived && hit(c.name));
  if (archived.length && fold("archived", "Archived collections", archived.length, 0))
    for (const c of archived) tree.append(row(c.name, "c:" + c.id, c, 1));
  const shelved = sources.filter(s => s.shelved && hit(s.name, s.creator));
  if (shelved.length && fold("shelved", "Shelved", shelved.length, 0))
    for (const s of shelved)
      tree.append(row(s.kind === "channel" ? `${glyph(s)} ${s.name}`
                                           : `${glyph(s)} ${s.name} — ${s.creator || "?"}`,
                      "s:" + s.id, s, 1));
  if (q && tree.querySelectorAll(".sitem").length <= 1)
    tree.append(el("div", "snone", "Nothing tracked matches."));
}

const activeId = () => state.source ? "s:" + state.source
                     : state.collection ? "c:" + state.collection
                     : state.topic ? "topic:" + state.topic
                     : state.all && state.pins.length ? "all" : "";

function pick(id) {
  state.source     = id.startsWith("s:") ? id.slice(2) : "";
  state.collection = id.startsWith("c:") ? id.slice(2) : "";
  state.topic      = id.startsWith("topic:") ? id.slice(6) : "";
  state.all        = id === "all";
  document.body.classList.remove("side-on");          // phone: get out of the way
  shuffleSeed = newSeed();
  refresh({push: true});
}

// An inline box, suggesting the topics already in use; Enter keeps it,
// Escape or leaving it blank-and-unchanged walks away.
function editTopic(btn, c) {
  const inp = document.createElement("input");
  inp.className = "tedit";
  inp.value = c.topic === NO_TOPIC ? "" : c.topic;
  inp.placeholder = "Topic, e.g. Japanese";
  inp.setAttribute("list", "topiclist");
  $("#topiclist").replaceChildren(...[...new Set(state.sources.map(s => s.topic).filter(Boolean))]
    .sort().map(t => Object.assign(document.createElement("option"), {value: t})));
  btn.replaceWith(inp);
  inp.focus(); inp.select();
  let done = false;
  const finish = async save => {
    if (done) return;
    done = true;
    if (save) {
      const topic = inp.value.trim();
      await post("/api/topic", {creator: c.key, topic}).catch(e => alert(e.message));
      if (topic) sideOpen.add("t:" + topic);
      saveSideOpen();
    }
    inp.remove();
    pickerKey = "";
    refresh();
  };
  inp.onkeydown = e => {
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") { e.stopPropagation(); finish(false); }
  };
  inp.onblur = () => finish(true);
}

$("#sidefilter").addEventListener("input", e => {
  sideFilter = e.target.value.trim();
  pickerKey = ""; buildPicker(state.sources, state.collections);
});
$("#sidebtn").onclick = () => document.body.classList.toggle("side-on");

// The creator of the view you are in, kept beside the picker: a collapsed
// select shows the option text alone, and the option text is the bit that is
// ambiguous between two playlists called the same thing.
function paintWho(sources, colls) {
  const el = $("#whosrc");
  const src = state.source && sources.find(s => s.id === state.source);
  let text = "";
  if (src && src.kind === "playlist")
    text = glyph(src) + " " + (src.creator || "unknown creator");
  else if (src)
    text = glyph(src) + " " + (src.creator || src.name);
  else if (state.collection)
    text = "yours";
  else if (state.topic) {
    const n = new Set(sources.filter(s => s.topic === state.topic && !s.shelved).map(s => s.group)).size;
    text = `◈ topic · ${n} creator${n === 1 ? "" : "s"}`;
  }
  const handle = src && src.handle;
  if (handle) text += ` · ${handle} — more →`;
  el.textContent = text;
  el.classList.toggle("more", !!handle);
  el.dataset.handle = handle || "";
  el.title = handle ? `See ${handle}'s courses, live and playlists, and track more`
                    : text && src ? src.name : "";
  el.hidden = !text;
}
$("#whosrc").onclick = () => {
  const handle = $("#whosrc").dataset.handle;
  if (!handle) return;
  $("#newsrc").onclick();
  $("#snew").value = handle;
  browseSource();
};

// Only a source can be shelved; the button names what pressing it would do.
function paintShelve(sources) {
  const b = $("#shelve");
  const src = state.source && sources.find(s => s.id === state.source);
  b.hidden = $("#forget").hidden = $("#pin").hidden = $("#complete").hidden =
    $("#srcrefresh").hidden = !src;
  $("#srcedit").hidden = !(src && src.made);
  paintRefresh();
  if (!src) return;
  // The count is on the button, where the choice is made, so the limit
  // pushes back before you take on more than you can finish.
  const n = state.pins.length, max = state.maxPins;
  const pb = $("#pin"), full = !src.pinned && n >= max;
  pb.textContent = src.pinned ? `Remove from Focus · ${n} of ${max}`
                 : full ? `◎ Focus is full · ${n} of ${max}`
                 : `${src.completed ? "◎ Back to Focus" : "◎ Move to Focus"} · ${n} of ${max} used`;
  pb.classList.toggle("quiet", src.pinned);
  // Past three, adding one more is a stretch: the button says so in colour.
  pb.classList.toggle("strain", !src.pinned && n >= 3);
  pb.disabled = full;
  pb.title = src.pinned ? "Take it off your Focus; it goes back to the backlog"
           : full ? `${max} in Focus already — finish one first`
           : `Adding it makes ${n + 1}. ${LEVELS[Math.min(n + 1, LEVELS.length - 1)]}`;
  const cb = $("#complete");
  cb.textContent = src.completed ? `✓ Completed ${fmtDay(src.completed)}` : "✓ Mark complete";
  cb.classList.toggle("quiet", !src.pinned && !src.completed);
  cb.title = src.completed ? "Finished. Press to undo and send it back to the backlog"
           : "Finished with it: off your Focus and into Completed, with today's date";
  $("#forget").title = "Stop tracking it. Downloaded files, stars and " +
                       "collections stay; add it again any time.";
  b.textContent = src.shelved ? "Unshelve" : "Shelve";
  b.title = src.shelved
    ? "Bring it back into the picker, Everything and full syncs"
    : "Put it away for later: out of the picker, Everything and full syncs. " +
      "Still tracked, and still under Shelved in the picker.";
}
// The same job as adding it again, on the same cards; the view reloads when
// it settles, through pollJobs.
$("#srcrefresh").onclick = async () => {
  const src = state.sources.find(s => s.id === state.source);
  if (!src) return;
  const b = $("#srcrefresh");
  b.classList.add("busy"); b.disabled = true;   // spin at once, not after the round trip
  b.querySelector(".lbl").textContent = "Refreshing…";
  try { await post("/api/sources/refresh", {source: src.id}); }
  catch (e) { b.classList.remove("busy"); b.disabled = false; alert(e.message); return; }
  pollJobs();
};

// "3 h ago", "2 d ago": when it was last listed from YouTube.
function ago(sec) {
  const s = Math.max(0, Date.now() / 1000 - sec);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 60) return `${Math.round(s / 86400)} d ago`;
  return `${Math.round(s / (86400 * 30))} mo ago`;
}
// The refresh button tells its own story: when it last looked, spinning
// while it looks, then what it found, from this source's job card.
function paintRefresh() {
  const b = $("#srcrefresh");
  const src = state.source && state.sources.find(s => s.id === state.source);
  if (!src || b.hidden) return;
  const job = lastJobs.find(j => j.id === "src:refresh:" + src.id.toLowerCase());
  const lbl = b.querySelector(".lbl"), agoEl = b.querySelector(".ago");
  const live = job && (job.state === "queued" || job.state === "running");
  b.classList.remove("busy", "found", "failed");
  b.disabled = !!live;
  agoEl.textContent = "";
  const when = src.synced ? `Last checked ${new Date(src.synced * 1000).toLocaleString()}. ` : "";
  b.title = when + "List it again from YouTube: new videos come in, removed ones are marked";
  if (live) {
    b.classList.add("busy");
    lbl.textContent = job.detail && job.state === "running" ? "Refreshing…" : "Waiting…";
  } else if (job && job.state === "done" && !dismissed.has(job.id)) {
    const n = job.result?.new || 0;
    b.classList.add("found");
    lbl.textContent = n ? `${n} new` : "Up to date";
  } else if (job && job.state === "error" && !dismissed.has(job.id)) {
    b.classList.add("failed");
    lbl.textContent = "Couldn't refresh";
    b.title = (job.error || "") + " · Click to try again";
  } else {
    lbl.textContent = "Refresh";
    if (src.synced) agoEl.textContent = ago(src.synced);
  }
}
$("#shelve").onclick = async () => {
  const src = state.sources.find(s => s.id === state.source);
  if (!src) return;
  await post("/api/shelve", {source: src.id, value: !src.shelved});
  refresh();
};
$("#pin").onclick = async () => {
  const src = state.sources.find(s => s.id === state.source);
  if (!src) return;
  try { await post("/api/pin", {source: src.id, value: !src.pinned}); }
  catch (e) { alert(e.message); }
  refresh();
};
$("#complete").onclick = async () => {
  const src = state.sources.find(s => s.id === state.source);
  if (!src) return;
  try { await post("/api/complete", {source: src.id, value: !src.completed}); }
  catch (e) { alert(e.message); }
  refresh();
};
$("#forget").onclick = async () => {
  const src = state.sources.find(s => s.id === state.source);
  if (!src) return;
  const name = src.kind === "channel" ? `${src.name || src.url} (all videos)`
                                      : src.name || src.url;
  if (!confirm(`Stop tracking ${name}?\n\nDownloaded files, stars and ` +
               `collections stay.`)) return;
  await post("/api/forget", {source: src.id});
  pick("");
};

function buildSorts(sorts, current) {
  const sel = $("#sort");
  if (!sel.options.length) {
    for (const s of sorts) {
      const o = document.createElement("option");
      o.value = s.key; o.textContent = s.label;
      sel.appendChild(o);
    }
  }
  // The server decides which sort this view gets, so the dropdown follows it
  // rather than the other way round -- switching source shows that view's own.
  // Only when it actually differs: job polling refreshes every 1.2s and must
  // not reach into a dropdown the user has open.
  if (sel.value !== current) sel.value = current;
}

// How long a card is given to play itself out before the page is rebuilt
// around its absence.
const SINK_MS = 240;
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
let foldOpen = false;
try { foldOpen = localStorage.getItem("flamingo.watched-open") === "1"; } catch (e) {}

// A card in mid-flight between the grid and the fold must not be torn out from
// under its own animation, and job polling rebuilds the page every 1.2s.
let sinking = 0;
function moveOut(el, cls) {
  sinking++;
  el.classList.add(cls);
  setTimeout(() => { if (!--sinking) render(state.videos); },
             REDUCED ? 0 : SINK_MS);
}

function render(vs) {
  if (sinking) return;
  const grid = $("#grid"), empty = $("#empty"), fold = $("#fold");
  grid.innerHTML = "";
  fold.hidden = true;
  document.body.classList.remove("hasfold");
  empty.classList.remove("thin");
  empty.hidden = true;
  $("#gridbar").hidden = isHome() || !vs.length;
  $("#gridcount").textContent = `${vs.length}${vs.length >= 300 ? "+" : ""} video${vs.length === 1 ? "" : "s"}`;
  if (isHome()) return;
  empty.hidden = vs.length > 0;
  if (!vs.length) {
    empty.textContent = state.hidden
      ? "Nothing is hidden."
      : state.q || state.source || state.collection || state.topic || state.have !== null
      ? "Nothing matches those filters."
      : "Catalog is empty — press ＋ source above, or run  yt add @channel.";
    return;
  }
  // Under a playlist's or a collection's own order the position numbers are
  // the whole point, so nothing is allowed to move; everywhere else what you
  // have already seen drops below the fold.
  const split = !state.ordered;
  const live = split ? vs.filter(v => !v.watched) : vs;
  const seen = split ? vs.filter(v =>  v.watched) : [];
  // A playlist or collection groups by progress under any sort; numbers
  // only when it is in its own order.
  const src = state.source && state.sources.find(s => s.id === state.source);
  const groupable = !!state.collection || src?.kind === "playlist";
  $("#gsecwrap").hidden = !groupable;
  if (groupable && sectionsOn) {
    renderSections(grid, vs, state.ordered);
    return;
  }
  live.forEach((v, i) => grid.appendChild(card(v, state.ordered ? i + 1 : null)));

  if (!live.length && seen.length) {
    empty.hidden = false;
    empty.classList.add("thin");
    empty.textContent = "You have watched everything here.";
  }
  if (!seen.length) return;
  fold.hidden = false;
  document.body.classList.add("hasfold");
  $("#foldn").textContent = `Watched · ${seen.length}`;
  const list = $("#seenlist");
  list.innerHTML = "";
  seen.forEach(v => list.appendChild(seenRow(v)));
  paintFold();
}

/* A playlist's or collection's own order, in three parts: what you are in
   the middle of, then what is next (in the order it was set), then what
   you have watched. Each card keeps its number in the whole list, so it
   still matches the course. Off: the one flat list, as before. */
let sectionsOn = true;
try { sectionsOn = localStorage.getItem("flamingo.sections") !== "0"; } catch (e) {}
$("#gsections").checked = sectionsOn;
$("#gsections").onchange = e => {
  sectionsOn = e.target.checked;
  try { localStorage.setItem("flamingo.sections", sectionsOn ? "1" : "0"); } catch (err) {}
  render(state.videos);
};
function renderSections(grid, vs, numbered) {
  const seq = new Map(numbered ? vs.map((v, i) => [v.id, i + 1]) : []);
  const started = v => !v.watched && v.progress > 0;
  const parts = [
    ["now", "▶ In progress", vs.filter(started)],
    ["next", "Up next", vs.filter(v => !v.watched && !started(v))],
    ["done", "✓ Watched", vs.filter(v => v.watched)],
  ];
  for (const [key, label, list] of parts) {
    if (!list.length) continue;
    const h = document.createElement("div");
    h.className = `gsec ${key}`;
    h.innerHTML = '<span class="nm"></span><span class="ct"></span>';
    h.querySelector(".nm").textContent = label;
    h.querySelector(".ct").textContent = list.length;
    grid.appendChild(h);
    // The usual case, one video under way: its card stays its size, and
    // the rest of the row says where you are and what comes after.
    if (key === "now" && list.length === 1) {
      grid.appendChild(nowRow(list[0], seq, vs, parts[1][2]));
      continue;
    }
    for (const v of list) grid.appendChild(card(v, seq.get(v.id)));
  }
}

// Short "1 h 20 min" / "8 min" for time left.
const fmtLeft = s => {
  s = Math.max(0, Math.round(s / 60));
  if (s < 1) return "under a minute";
  const h = Math.floor(s / 60), m = s % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
};
function nowRow(v, seq, vs, next) {
  const row = document.createElement("div");
  row.className = "gnow";
  row.appendChild(card(v, seq.get(v.id)));
  const side = document.createElement("div");
  side.className = "nowside";
  const at = v.progress || 0, dur = v.duration || 0;
  const pct = dur ? Math.min(100, 100 * at / dur) : 0;
  // How much of the whole list is left, in time: what is unwatched, less
  // what you already saw of the one under way.
  const leftAll = vs.filter(x => !x.watched)
    .reduce((t, x) => t + Math.max(0, (x.duration || 0) - (x.progress || 0)), 0);
  const seen = vs.filter(x => x.watched).length;
  side.innerHTML = `
    <div class="nwhere"><span class="nk">Continue${seq.has(v.id) ? ` · ${seq.get(v.id)} of ${vs.length}` : ""}</span>
      <span class="nt"></span></div>
    <div class="nprog">
      <span class="ntrack"><i style="width:${pct}%"></i></span>
      <span class="nnum">${fmtDur(at)}${dur ? ` of ${fmtDur(dur)} · ${fmtLeft(dur - at)} left` : ""}</span>
    </div>
    <div class="nacts"><button class="act primary nresume">▶ Resume at ${fmtDur(at) || "0:00"}</button></div>
    <div class="nall">${seen} of ${vs.length} watched${leftAll ? ` · about ${fmtLeft(leftAll)} to go in all` : ""}</div>
    <div class="nnext"></div>`;
  side.querySelector(".nt").textContent = v.title;
  side.querySelector(".nresume").onclick = () => open_(v);
  const list = side.querySelector(".nnext");
  const after = next.slice(0, 3);
  if (after.length) {
    list.appendChild(Object.assign(document.createElement("div"),
      {className: "nk", textContent: "Then"}));
    for (const x of after) {
      const b = document.createElement("button");
      b.className = "nrow";
      b.innerHTML = `<img loading="lazy" src="/thumb/${x.id}" alt="">
        <span class="ns">${seq.get(x.id) ?? ""}</span><span class="nt"></span>
        <span class="nd">${fmtDur(x.duration)}</span>`;
      b.querySelector(".nt").textContent = x.title;
      b.title = `Play ${x.title}`;
      b.onclick = () => open_(x);
      list.appendChild(b);
    }
  }
  row.appendChild(side);
  return row;
}

/* ---- home: your Focus ----
   A short list of what you are working through, in place of the whole
   library. One is ideal; each one more is a little less focus. The words
   guide, they don't scold. */
const LEVELS = [
  null,
  "One thing on your desk — the ideal amount.",
  "Two things on your desk — really good.",
  "Three things on your desk — a good number. Keep it here.",
  "Four things on your desk — finishing one will help the others.",
  "Five things on your desk — that's the limit. Finish one before adding more.",
];
const isHome = () => !state.source && !state.collection && !state.topic && !state.q && !state.all
  && state.have === null && !state.starred && !state.unwatched && !state.hidden
  && state.pins.length > 0;

function paintDash() {
  const box = $("#dash");
  box.hidden = !isHome();
  if (box.hidden) { box.replaceChildren(); dashKey = ""; return; }
  // Unchanged since last time: leave it be rather than redraw every card.
  const key = JSON.stringify([state.pins, state.pins.map(p =>
    state.sources.find(x => x.id === p.id))]);
  if (key === dashKey) return;
  dashKey = key;
  const n = state.pins.length, max = state.maxPins;
  const items = state.pins.map(p => ({p, s: state.sources.find(x => x.id === p.id)}))
                          .filter(x => x.s);
  let bars = "";
  for (let i = 0; i < max; i++) bars += `<i class="${i < n ? (n >= 4 ? "on warm" : "on") : ""}"></i>`;
  box.innerHTML = `
    <div class="fhead">
      <div class="ftitle"><h1>Your Focus</h1><p class="say"></p></div>
      <div class="fmeter" role="img" aria-label="${n} of ${max} Focus places used">${bars}</div>
      <button class="link" id="dall">All videos →</button>
    </div>
    <div class="fbody"></div>`;
  box.querySelector(".say").textContent = LEVELS[Math.min(n, LEVELS.length - 1)];
  $("#dall").onclick = () => pick("all");
  const body = box.querySelector(".fbody");
  // One card each, all alike: no Focus outranks the others.
  const g = document.createElement("div");
  g.className = "fcards";
  for (const x of items) g.append(focusCard(x.s, x.p));
  body.append(g);
}

const dropFocus = async s => { await post("/api/pin", {source: s.id, value: false}); refresh(); };
const markDone = async s => { await post("/api/complete", {source: s.id, value: true}); refresh(); };
const srcLabel = s => s.kind === "channel" ? `${s.name} — all videos` : s.name;

// One Focus. One you have finished turns green and offers to put itself
// away in Completed.
function focusCard(s, p) {
  const el = document.createElement("article");
  const v = p.next;
  const pct = s.total ? Math.round(100 * s.seen / s.total) : 0;
  if (!v) {
    el.className = "fcard done";
    el.innerHTML = `
      <div class="fthumb" aria-hidden="true"><svg viewBox="0 0 24 24" width="40" height="40" fill="none"
        stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/></svg></div>
      <div class="fc">
        <button class="nm"></button>
        <span class="nx">All ${s.total} watched — nicely done.</span>
        <span class="fbar"><i style="width:100%"></i></span>
        <div class="facts"><button class="fdone">✓ Mark complete</button>
          <button class="link fdrop" title="Take it off your Focus; it goes back to the backlog">Remove</button></div>
      </div>`;
    el.querySelector(".fdone").onclick = () => markDone(s);
  } else {
    el.className = "fcard";
    el.innerHTML = `
      <button class="fthumb" title="Play the next one">
        <img loading="lazy" src="/thumb/${v.id}" alt=""><span class="play">${PLAY}</span></button>
      <div class="fc">
        <button class="nm"></button>
        <span class="nx"></span>
        <span class="fbar"><i style="width:${pct}%"></i></span>
        <div class="facts"><span class="n">${s.seen} of ${s.total} · ${pct}%</span>
          <button class="link fdrop" title="Take it off your Focus; it goes back to the backlog">Remove</button></div>
      </div>`;
    el.querySelector(".nx").textContent = `Next: ${v.title}${v.duration ? " · " + fmtDur(v.duration) : ""}`;
    el.querySelector(".fthumb").onclick = () => open_(v, s.id);
  }
  el.querySelector(".nm").textContent = srcLabel(s);
  el.querySelector(".nm").onclick = () => pick("s:" + s.id);
  el.querySelector(".fdrop").onclick = () => dropFocus(s);
  return el;
}

// The header's way back: the next video of the oldest Focus, from anywhere.
function paintCont() {
  const b = $("#cont");
  const p = state.pins.find(p => p.next);
  b.hidden = !p;
  if (!p) return;
  const s = state.sources.find(x => x.id === p.id);
  $("#contt").textContent = p.next.title;
  b.title = `Play the next one in ${s ? s.name : "your Focus"}`;
  b.onclick = () => open_(p.next, p.id);
}

// The bar over the videos: what you are looking at and what you can do
// with it. Home has its own dashboard instead.
function paintViewbar() {
  paintSearchScope();
  const bar = $("#viewbar");
  bar.hidden = isHome();
  if (bar.hidden) return;
  const src = state.source && state.sources.find(s => s.id === state.source);
  const coll = !src && state.collection &&
    state.collections.find(c => String(c.id) === String(state.collection));
  $("#vbname").textContent = src ? `${glyph(src)} ${src.name}`
                           : coll ? `✦ ${coll.name}${coll.archived ? " · archived" : coll.on_hold ? " · on hold" : ""}`
                           : state.topic ? `◈ ${state.topic}` : "Everything";
  // A playlist's Flamingo name can differ from YouTube's; hovering tells.
  $("#vbname").title = src && src.youtube && src.youtube !== src.name
    ? `On YouTube: ${src.youtube}` : "";
  $("#collrename").hidden = !coll;
  // Archiving keeps a collection, out of the way; it comes back as it was.
  const ab = $("#collarchive");
  ab.hidden = !coll;
  if (coll) {
    ab.textContent = coll.archived ? "↺ Unarchive" : "Archive";
    ab.title = coll.archived ? "Bring it back to the sidebar and the add-to-collection lists"
      : "Put it away: out of the sidebar lists, its videos and ClickUp task kept";
  }
  // On hold: down to the backlog, out of the Collections box, until resumed.
  const hb = $("#collhold");
  hb.hidden = !coll || coll.archived;
  if (coll) {
    hb.textContent = coll.on_hold ? "▶ Resume" : "⏸ On hold";
    hb.title = coll.on_hold ? "Put it back in progress, in the Collections box"
      : "Not now: it waits in the backlog, out of the Collections box, until you resume it";
  }
  // A collection is tracked like a source, under its own task.
  paintVbTask(src || (coll && {...coll, id: collSource()}));
  const rn = $("#renamed");
  rn.hidden = !(src && src.renamed);
  if (rn.hidden) return;
  $("#rnnew").textContent = `“${src.youtube}”`;
  $("#rnkeep").textContent = `Keep “${src.name}”`;
}
// The search box says what it looks through: the open view, when one is.
function paintSearchScope() {
  const src = state.source && state.sources.find(s => s.id === state.source);
  const coll = state.collection &&
    state.collections.find(c => String(c.id) === String(state.collection));
  const where = src ? src.name : coll ? coll.name : state.topic;
  $("#q").placeholder = where ? `Search in ${where}…` : "Search titles and descriptions…";
}
// YouTube renamed a playlist: take its new name, or keep yours. Asked once
// per rename either way.
async function answerRename(take) {
  const src = state.sources.find(s => s.id === state.source);
  if (!src) return;
  try { await post("/api/rename", {source: src.id, take}); }
  catch (e) { alert(e.message); }
  refresh();
}
$("#rntake").onclick = () => answerRename(true);
$("#rnkeep").onclick = () => answerRename(false);

function paintViewProgress() {
  const it = state.source ? state.sources.find(s => s.id === state.source)
           : state.collection ? state.collections.find(c => String(c.id) === String(state.collection))
           : null;
  const box = $("#viewprog");
  box.hidden = !it || !it.total;
  if (box.hidden) return;
  box.querySelector("i").style.width = `${100 * it.seen / it.total}%`;
  box.lastChild.textContent = `✓ ${it.seen} of ${it.total} watched`;
}

// A tick or an undo changes the count without a full reload.
function bumpSeen(by) {
  const it = state.source ? state.sources.find(s => s.id === state.source)
           : state.collections.find(c => String(c.id) === String(state.collection));
  if (it) it.seen = Math.max(0, it.seen + by);
  paintViewProgress();
}

function paintFold() {
  $("#foldbar").setAttribute("aria-expanded", String(foldOpen));
  $("#foldhint").textContent = foldOpen ? "hide" : "show";
  $("#seenlist").hidden = !foldOpen;
}
$("#foldbar").onclick = () => {
  foldOpen = !foldOpen;
  try { localStorage.setItem("flamingo.watched-open", foldOpen ? "1" : "0"); }
  catch (e) {}
  paintFold();
};

// One line apiece down in the fold: enough to recognise a video and send it
// back up, without the full card's worth of buttons you are done with.
function seenRow(v) {
  const el = document.createElement("div");
  el.className = "srow" + (selPicks.has(v.id) ? " picked" : "");
  el.dataset.vid = v.id;
  el.innerHTML = `<img loading="lazy" src="/thumb/${v.id}" alt="">
                  <span class="t"></span>
                  <span class="d">${v.duration ? fmtDur(v.duration) : ""}</span>`;
  el.querySelector(".t").textContent =
    v.unavailable ? "Private or deleted video" : v.title;
  el.title = v.unavailable ? v.id : v.title;
  if (v.have || !v.unavailable) el.onclick = () => open_(v);
  else el.style.cursor = "default";

  if (ON_DEVICE && !v.have && !v.unavailable) {
    const get = document.createElement("button");
    get.className = "act icon"; get.textContent = "↓";
    get.title = "Download";
    get.onclick = e => { e.stopPropagation(); grab(v, get); };
    el.appendChild(get);
  }
  // Not a tick: every row down here is already watched, so a checkmark would
  // read as "mark this done" when the only thing it does is undo that.
  const back = document.createElement("button");
  back.className = "act icon"; back.textContent = "↺";
  back.title = "Put back in the queue — marks it not watched";
  back.onclick = async e => {
    e.stopPropagation();
    const r = await post(`/api/watched/${v.id}`);
    v.watched = r.watched;
    bumpSeen(r.watched ? 1 : -1);
    moveOut(el, "rising");
  };
  el.appendChild(back);
  return el;
}

function card(v, seq) {
  const el = document.createElement("div");
  el.className = "card" + (v.watched ? " watched" : "")
                        + (v.unavailable ? " gone" : "")
                        + (selPicks.has(v.id) ? " picked" : "");
  el.dataset.vid = v.id;
  // Streamed videos keep their place too, so any video can show a bar.
  const pct = v.watched ? 100 : v.duration && v.progress
              ? Math.min(100, 100 * v.progress / v.duration) : 0;
  el.innerHTML = `
    <div class="thumbwrap">
      <img loading="lazy" src="/thumb/${v.id}" alt="">
      ${seq ? `<span class="seq">${seq}</span>` : ''}
      ${v.have ? `<span class="flag have" style="${seq ? 'left:auto;right:6px' : ''}">${v.audio ? "audio ♪" : "on disk"}</span>` : ''}
      ${v.starred ? '<span class="flag" style="left:auto;right:6px;top:6px">★</span>' : ''}
      ${v.duration ? `<span class="badge">${fmtDur(v.duration)}</span>` : ''}
      ${v.marks ? `<span class="flag" style="top:auto;bottom:6px" title="${v.marks} marked spot${v.marks > 1 ? "s" : ""}">🔖 ${v.marks}</span>` : ''}
      <span class="flag seen" title="Watched" ${v.watched ? '' : 'hidden'}>✓</span>
    </div>
    ${pct ? `<div class="bar" title="${Math.round(pct)}% watched"><i style="width:${pct}%"></i></div>` : ''}
    <div class="meta">
      <div class="title"></div>
      <div class="sub"></div>
      <div class="row"></div>
    </div>`;
  // An unavailable entry has no title of its own -- the id stood in for one.
  el.querySelector(".title").textContent =
    v.unavailable ? "Private or deleted video" : v.title;
  el.querySelector(".sub").textContent = v.unavailable
    ? `${v.id} · nothing to play`
    : [v.channel, fmtDate(v), v.have ? fmtSize(v.size) : null].filter(Boolean).join(" · ");

  const row = el.querySelector(".row");
  // Watch is always the main button: it plays the file on disk when there
  // is one and streams otherwise. Downloading is in the ⋯ menu.
  const main = document.createElement("button");
  main.className = "act primary";
  main.textContent = "▶ Watch";
  main.title = v.have ? "Play the copy on this computer" : "Stream it — nothing is saved to disk";
  main.onclick = () => open_(v);
  main.disabled = v.unavailable && !v.have;
  row.appendChild(main);
  // A file that is only sound already plays in the mini player: say so.
  // Anything else can be listened to as well: its file without the
  // picture, or its sound alone streamed.
  if (v.have && v.audio) {
    main.textContent = "♪ Listen";
    main.title = "Play the sound file on this computer";
  } else if (!v.unavailable) {
    const ear = document.createElement("button");
    ear.className = "act listen";
    ear.textContent = "♪ Listen";
    ear.title = v.have ? "Play just the sound of the copy on this computer, and keep browsing"
                       : "Stream just the sound, and keep browsing";
    ear.onclick = () => open_(v, undefined, true);
    row.appendChild(ear);
  }

  // Everything else lives behind one ⋯ button, so the card stays calm.
  const more = document.createElement("button");
  more.className = "act icon more"; more.textContent = "⋯";
  more.title = "More: download, star, watched, collections, hide";
  more.onclick = e => { e.stopPropagation(); cardMenu(v, el, more); };
  row.appendChild(more);

  // Looking costs nothing now: a click on something not on disk streams it.
  const openThumb = () => v.unavailable && !v.have ? null : open_(v);
  el.querySelector(".thumbwrap").onclick = openThumb;
  el.querySelector(".title").onclick = openThumb;
  return el;
}

async function grab(v, btn, audio, height) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = btn.classList.contains("icon") ? "…" : "Queued…";
  dismissed.delete(v.id);
  const body = {audio: !!audio, title: v.title};
  if (height != null) body.height = height;
  try { await localPost(`/api/get/${v.id}`, body); pollJobs(); }
  catch (e) { btn.disabled = false; btn.textContent = label; alert(e.message); }
}

// Each height is a ceiling: a video without 1440p comes down at the next
// size below. Above 1080p the file is VP9 or AV1 -- sharper text in screen
// recordings, heavier to play on an old machine.
const DL_QUALITIES = [["Best available", 0], ["4K (2160p)", 2160], ["1440p", 1440],
                      ["1080p", 1080], ["720p", 720], ["480p", 480]];
// The ⋯ menu on a card. Download sizes sit in one compact row; the rest
// are plain lines. Each line says what it will do, not what the video is.
function cardMenu(v, el, anchor) {
  if ($("#qmenu")?.dataset.vid === v.id) { closeQualityMenu(); return; }
  closeQualityMenu();
  const m = document.createElement("div");
  m.id = "qmenu"; m.dataset.vid = v.id;
  const item = (label, title, fn, cls) => {
    const b = document.createElement("button");
    b.textContent = label; b.title = title || "";
    if (cls) b.className = cls;
    b.onclick = e => { e.stopPropagation(); closeQualityMenu(); fn(); };
    m.appendChild(b);
    return b;
  };
  const head = text => {
    const h = document.createElement("div");
    h.className = "qh"; h.textContent = text; m.appendChild(h);
  };

  if (ON_DEVICE && !v.unavailable) {
    if (!v.have) item("↓ Download", "Best quality up to this computer's limit",
                      () => grab(v, anchor), "get");
    head(v.have ? "Download again at… (replaces the file)" : "…or at a size");
    const sizes = document.createElement("div");
    sizes.className = "qsizes";
    for (const [label, h] of DL_QUALITIES) {
      const b = document.createElement("button");
      b.textContent = label.replace(" available", "").replace(/ \(2160p\)/, "");
      b.title = label;
      b.onclick = e => { e.stopPropagation(); closeQualityMenu(); grab(v, anchor, false, h); };
      sizes.appendChild(b);
    }
    m.appendChild(sizes);
    if (!v.have) item("♪ Audio only (m4a)", "A fraction of the size", () => grab(v, anchor, true));
    m.appendChild(document.createElement("hr"));
  }

  item(v.starred ? "★ Unstar" : "☆ Star", "", async () => {
    const r = await post(`/api/star/${v.id}`);
    v.starred = r.starred;
    refresh();
  });
  // Start over: not watched, and back to the first second, so it is
  // pending again (Up next), not "in progress".
  if (v.watched || v.progress > 0) item("↺ Reset to unwatched", "Clears the tick and where you stopped", async () => {
    await post(`/api/progress/${v.id}`, {value: 0});
    if (v.watched) {
      await post(`/api/watched/${v.id}`, {value: 0});
      bumpSeen(-1);
    }
    v.watched = false; v.progress = 0;
    refresh();
  });
  if (!v.watched) item("✓ Mark as watched", "", async () => {
    const r = await post(`/api/watched/${v.id}`);
    v.watched = r.watched;
    bumpSeen(r.watched ? 1 : -1);
    el.classList.toggle("watched", !!v.watched);
    el.querySelector(".flag.seen").hidden = !v.watched;
    // The Unwatched filter is showing a list this video may have just left.
    if (state.unwatched) { refresh(); return; }
    // Otherwise it sinks out of the grid and into the fold at the bottom.
    if (!state.ordered) moveOut(el, "sinking");
  });
  item("＋ Add to a collection", "", () => openModal(v));
  item(v.hidden ? "◉ Unhide" : "⊘ Hide from every view", "", async () => {
    const r = await post(`/api/hidden/${v.id}`);
    v.hidden = r.hidden;
    // Either way it no longer belongs in the list it is sitting in.
    refresh();
  });
  if (v.have) item("✕ Delete the file", "The catalog entry stays, so you can download it again", async () => {
    if (!confirm(`Delete the downloaded file for:\n\n${v.title}\n\n` +
                 `The catalog entry stays, so you can re-download later.`)) return;
    await localPost(`/api/remove/${v.id}`); refresh();
  }, "bad");

  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))}px`;
  m.style.top = r.bottom + m.offsetHeight + 8 > innerHeight
    ? `${Math.max(8, r.top - m.offsetHeight - 4)}px` : `${r.bottom + 4}px`;
}
function closeQualityMenu() { $("#qmenu")?.remove(); }
document.addEventListener("click", e => { if (!e.target.closest("#qmenu")) closeQualityMenu(); });
addEventListener("scroll", closeQualityMenu, {passive: true});

/* ---- player ---- */
// The author's description: its links open in a new tab and its timestamps
// (1:23, 1:02:03) jump the player there. Built from text nodes, never HTML,
// so nothing in a description can run on the page.
const DESC_RE = /(https?:\/\/[^\s<>"]*[^\s<>"'.,;:!?)\]])|(\b(?:\d{1,2}:)?\d{1,2}:\d{2}\b)/g;
function showDesc(text) {
  const box = $("#pdesc");
  box.replaceChildren();
  $("#pdescbox").hidden = !text;
  let last = 0;
  for (const m of text.matchAll(DESC_RE)) {
    box.append(text.slice(last, m.index));
    if (m[1]) {
      const a = document.createElement("a");
      a.href = m[1]; a.target = "_blank"; a.rel = "noopener noreferrer";
      a.textContent = m[1];
      box.append(a);
    } else {
      const b = document.createElement("button");
      b.className = "ts";
      b.textContent = m[2];
      const at = m[2].split(":").reduce((t, x) => t * 60 + Number(x), 0);
      b.title = "Jump here";
      b.onclick = () => { const vid = $("#pvideo"); vid.currentTime = at; vid.play().catch(()=>{}); };
      box.append(b);
    }
    last = m.index + m[0].length;
  }
  box.append(text.slice(last));
}
let current = null, saveTimer = null;
// Share of a video past which it counts as finished.
const FINISHED = 0.92;
// listen: sound only, in the mini player. A file on disk plays as it is
// (its picture just stays hidden); otherwise only the audio is streamed.
// paused: load it and wait for a press (a reload brings the player back
// this way: browsers refuse sound nobody asked for).
function open_(v, from, listen = false, paused = false) {
  // Resuming a finished video lands on its last frame, which fires "ended"
  // and shuts the player straight away, so start those over instead.
  const at = v.duration && v.progress / v.duration >= FINISHED ? 0 : v.progress || 0;
  const vid = $("#pvideo");
  // Silence what was playing now, keeping its place: a stream can take a
  // while to find, and until it replaces the source the old one would play
  // on under the new title.
  if (current && current.id !== v.id && vid.currentTime)
    post(`/api/progress/${current.id}`, {value: vid.currentTime}).catch(()=>{});
  current = v;
  vid.querySelectorAll("track").forEach(t => t.remove());
  stopStream();
  vid.pause(); vid.removeAttribute("src"); vid.load();
  $("#ptitle").textContent = v.title;
  $("#psub").textContent = [v.channel, fmtDate(v), fmtDur(v.duration)]
                             .filter(Boolean).join(" · ");
  showDesc(v.description || "");
  // Quick syncs list videos without one: ask for it the first time.
  if (!v.description)
    api(`/api/description/${v.id}`).then(d => {
      if (current?.id !== v.id || !d.description) return;
      v.description = d.description;
      showDesc(d.description);
    }).catch(() => {});
  showChapters([], v.id);
  showMarks([], v.id);
  api(`/api/marks/${v.id}`).then(d => showMarks(d.marks, v.id)).catch(() => {});
  clickupMount(v, from);
  // Audio plays in the bar at the foot of the page; video gets the stage.
  const audio = !!(v.have && v.audio) || listen;
  if (audio) vid.poster = `/thumb/${v.id}`; else vid.removeAttribute("poster");
  $("#pshrink").hidden = !audio;
  $("#mthumb").src = `/thumb/${v.id}`;
  $("#mtitle").textContent = v.title;
  $("#msub").textContent = v.channel || "";
  setMini(audio);
  rememberPlaying(audio ? {v, from, listen, t: at} : null);
  $("#player").classList.add("on");
  vid.onerror = null;
  if (v.have) {
    // The file can be gone from the folder since the list was made: then
    // say so and offer to fetch it again, or to stream it.
    let renewed = false;
    vid.onerror = async () => {
      if (current?.id !== v.id) return;
      // A ticket that ran out mid-film looks the same as a missing file:
      // renew it once and carry on from the same second.
      if (!renewed) {
        renewed = true;
        const t = vid.currentTime;
        try { await ticketNow(true); } catch (e) { fileMissing(v); return; }
        if (current?.id !== v.id) return;
        vid.src = localURL(`/media/${v.id}`);
        vid.currentTime = t; vid.play().catch(()=>{});
        return;
      }
      fileMissing(v);
    };
    // Subtitles from another address need the video to ask politely (CORS).
    vid.crossOrigin = "anonymous";
    vid.src = localURL(`/media/${v.id}`);
    vid.currentTime = at;
    if (!paused) vid.play().catch(()=>{});
    attachSubs(v.id, vid);
    api(`/api/chapters/${v.id}`).then(d => showChapters(d.chapters, v.id))
                                .catch(() => {});
  } else {
    startStream({...v, progress: at}, vid, paused, listen).catch(e => {
      if (current?.id === v.id) streamStatus(`Couldn't stream: ${e.message}`);
    });
  }
  clearInterval(saveTimer);
  saveTimer = setInterval(() => {
    if (!current || vid.paused) return;
    post(`/api/progress/${current.id}`, {value: vid.currentTime}).catch(()=>{});
    notePlace(vid.currentTime);
    markIfFinished(vid);
  }, 5000);
}
// Time is tracked in ClickUp, on one task per source (the playlist or
// channel a video was opened from), set up from that source's sheet. The
// timer is started in ClickUp itself: here you get the way to the task.
let cuReady = false;

async function cuPoll() {
  try { cuReady = (await api("/api/clickup/account")).connected; }
  catch (e) { cuReady = false; }
  paintClickup();
  paintViewbar();
}

function clickupMount(v, from) {
  clickupUnmount();
  const el = document.createElement("div");
  el.id = "pclickup";
  el.hidden = true;
  el.innerHTML = '<a id="cuopen" class="cubtn" target="_blank" rel="noopener"></a>' +
                 '<button id="cubtn" class="cubtn"></button><span id="cuwhat"></span>';
  el.dataset.source = from || state.source || collSource() || "";
  $("#psub").after(el);
  $("#cubtn").onclick = clickupClick;
  // Which source and task this video's time goes to: the server decides.
  const q = new URLSearchParams({video: v.id, source: el.dataset.source});
  api(`/api/clickup/for?${q}`).then(d => {
    if ($("#pclickup") !== el) return;
    el.cu = d;
    paintClickup();
  }).catch(() => {});
  paintClickup();
}

function clickupUnmount() {
  const el = $("#pclickup");
  if (el) el.remove();
}

function paintClickup() {
  const el = $("#pclickup");
  if (!el) return;
  const cu = el.cu, task = cu && cu.task;
  const open = $("#cuopen"), btn = $("#cubtn"), what = $("#cuwhat");
  open.hidden = true;
  btn.hidden = false;
  // Not connected yet: the button is still here, so you know it exists,
  // and it leads to where the token goes.
  if (!cuReady) {
    el.hidden = false;
    btn.textContent = "⏱ Connect ClickUp";
    what.textContent = "track the time you spend watching";
    return;
  }
  // A video in none of your sources has nowhere to put its time.
  el.hidden = !cu || !cu.source;
  if (el.hidden) return;
  if (task) {
    open.hidden = false;
    btn.hidden = true;
    open.href = task.url;
    open.textContent = "▶ Track in ClickUp ↗";
    open.title = "Start the timer on this task in ClickUp";
    what.textContent = `#${task.id} · ${task.name}`;
  } else {
    btn.textContent = "＋ Set up ClickUp task";
    what.textContent = `none yet for “${cu.source.title}”`;
  }
}

function clickupClick() {
  const el = $("#pclickup"), cu = el.cu;
  if (!cuReady) return openAccount();
  if (cu && cu.source) openCuTask(cu.source.id, task => {
    if ($("#pclickup") === el) { cu.task = task; paintClickup(); }
  });
}

/* ---- streaming: watch without downloading ----
   YouTube sends picture and sound as two separate files. Each opens with a
   small index (the `sidx` box) that says where every few seconds of it start,
   like a book's table of contents. The page reads that, then asks this server
   for only the pieces around where you are watching and hands them to the
   <video> through MediaSource. Every byte still goes through this server. */
const AHEAD = 60, BEHIND = 30;
let stream = null;

function fileMissing(v) {
  $("#pvideo").onerror = null;
  const st = $("#pstatus");
  st.hidden = false;
  st.textContent = "This file is not in this computer's download folder any more. ";
  const again = document.createElement("button");
  again.className = "act get"; again.textContent = "↓ Download again";
  again.onclick = () => grab({...v, have: false}, again);
  const stream = document.createElement("button");
  stream.className = "act primary"; stream.textContent = "▶ Stream it";
  stream.onclick = () => open_({...v, have: false});
  st.append(again, " ", stream);
  refresh();
}

function streamStatus(msg) {
  $("#pstatus").hidden = !msg;
  $("#pstatus").textContent = msg || "";
  // The mini bar has room for trouble, not for the steady "Streaming" note.
  const say = msg && !msg.startsWith("Streaming") ? msg : "";
  $("#mstatus").hidden = !say;
  $("#mstatus").textContent = say;
}

async function rangeOnce(url, lo, hi) {
  // A piece is a few seconds of video; one that takes this long is stuck,
  // not slow, and asking again is quicker than waiting.
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 30000);
  try {
    const r = await fetch(url, {headers: {Range: `bytes=${lo}-${hi}`}, signal: stop.signal});
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
    return new Uint8Array(await r.arrayBuffer());
  } catch (e) {
    throw e.name === "AbortError" ? new Error("YouTube stopped answering") : e;
  } finally { clearTimeout(timer); }
}
// One dropped piece should not end a film: try again a couple of times,
// waiting a little longer each time.
async function rangeBytes(url, lo, hi) {
  for (let i = 0; ; i++) {
    try { return await rangeOnce(url, lo, hi); }
    catch (e) {
      if (i >= 2) throw e;
      await new Promise(r => setTimeout(r, 1000 * 3 ** i));
    }
  }
}

// A YouTube DASH file is ftyp, moov, sidx, then the media itself. The first
// two are the "init segment" the decoder needs before any piece of media.
async function readIndex(url) {
  let head = new Uint8Array(0), off = 0;
  const need = async n => { if (head.length < n) head = await rangeBytes(url, 0, n + 8191); };
  for (;;) {
    await need(off + 8);
    const dv = new DataView(head.buffer);
    const size = dv.getUint32(off);
    const type = String.fromCharCode(...head.subarray(off + 4, off + 8));
    if (!size) throw new Error("stream has no index");
    if (type !== "sidx") { off += size; continue; }
    await need(off + size);
    const d = new DataView(head.buffer);
    const ver = head[off + 8];
    let p = off + 16;                       // skip version/flags and reference id
    const scale = d.getUint32(p); p += 4;
    let t, first;
    if (ver === 0) { t = d.getUint32(p); first = d.getUint32(p + 4); p += 8; }
    else { t = Number(d.getBigUint64(p)); first = Number(d.getBigUint64(p + 8)); p += 16; }
    const count = d.getUint16(p + 2); p += 4;
    let byte = off + size + first;
    const segs = [];
    for (let i = 0; i < count; i++, p += 12) {
      const len = d.getUint32(p) & 0x7fffffff, dur = d.getUint32(p + 4);
      segs.push({lo: byte, hi: byte + len - 1, start: t / scale, end: (t + dur) / scale});
      byte += len; t += dur;
    }
    return {init: head.slice(0, off), segs};
  }
}

// SourceBuffer work is asynchronous; this turns one call into a promise.
const sbDo = (sb, fn) => new Promise((ok, bad) => {
  const done = () => { sb.removeEventListener("updateend", done);
                       sb.removeEventListener("error", fail); ok(); };
  const fail = e => { sb.removeEventListener("updateend", done);
                      sb.removeEventListener("error", fail); bad(e); };
  sb.addEventListener("updateend", done);
  sb.addEventListener("error", fail);
  try { fn(); } catch (e) { fail(e); }
});
// Seconds already held past `at`, in the stretch that holds `at`.
const heldAhead = (sb, at) => {
  const b = sb.buffered;
  for (let i = 0; i < b.length; i++)
    if (b.start(i) <= at + 0.5 && at < b.end(i)) return b.end(i) - at;
  return 0;
};
// The browser caps each buffer (Chrome: about 150 MB of picture). At 1440p
// and up, a minute ahead plus half a minute behind does not fit. When it is
// full, let go of what is behind, then of anything held past this piece that
// is not the stretch being played: jumping back leaves the stretch you came
// from ahead of you, filling the buffer, and without this the piece you
// jumped to never fits and the video sits loading for good. After that, keep
// less behind and look less far ahead from then on, and wait for playback to
// use some up. Says whether the piece went in.
async function append(t, bytes, now, seg) {
  for (let tries = 0; ; tries++) {
    try { await sbDo(t.sb, () => t.sb.appendBuffer(bytes)); return true; }
    catch (e) {
      if (e.name !== "QuotaExceededError") throw e;
      t.behind = 5;
      if (tries === 0 && now > 5) {
        await sbDo(t.sb, () => t.sb.remove(0, now - 5));
        continue;
      }
      const b = t.sb.buffered, from = Math.max(seg.end, now + heldAhead(t.sb, now));
      if (tries <= 1 && b.length && b.end(b.length - 1) > from + 0.5) {
        await sbDo(t.sb, () => t.sb.remove(from, b.end(b.length - 1)));
        tries = 1;
        continue;
      }
      const ahead = heldAhead(t.sb, now);
      if (ahead < 5) throw e;              // nothing to play through: truly stuck
      t.ahead = Math.max(10, ahead * 0.8);
      return false;
    }
  }
}
const buffered = (sb, s) => {
  const mid = (s.start + s.end) / 2, b = sb.buffered;
  for (let i = 0; i < b.length; i++) if (b.start(i) <= mid && mid < b.end(i)) return true;
  return false;
};

// The quality you last picked, as a ceiling: a video without that height
// plays at the tallest one below it. Nothing picked means config's max_height.
let quality = null;
try { quality = parseInt(localStorage.getItem("flamingo.quality")) || null; } catch (e) {}

function paintQuality(v, heights, h) {
  const box = $("#pquality");
  box.replaceChildren(...heights.map(x => {
    const b = document.createElement("button");
    b.textContent = x + "p";
    b.classList.toggle("on", x === h);
    b.onclick = () => {
      quality = x;
      try { localStorage.setItem("flamingo.quality", x); } catch (e) {}
      if (x !== h) switchQuality(v);
    };
    return b;
  }));
  box.hidden = false;
}

// Start over at the same moment, keeping play/pause as it was.
function switchQuality(v) {
  const vid = $("#pvideo"), paused = vid.paused;
  stopStream();
  startStream({...v, progress: vid.currentTime}, vid, paused).catch(e => {
    if (current?.id === v.id) streamStatus(`Couldn't stream: ${e.message}`);
  });
}

async function startStream(v, vid, paused = false, audioOnly = false) {
  const me = stream = {alive: true, tracks: []};
  streamStatus("Finding the stream…");
  const meta = await api(`/api/stream/${v.id}`);
  if (audioOnly) return startAudioStream(me, v, vid, meta, paused);
  if (me.alive) attachStreamCaptions(v.id, vid, meta.captions || []);
  // Above 1080p the picture is AV1, which some browsers cannot decode;
  // those heights are simply not offered.
  const heights = Object.keys(meta.videos).map(Number).sort((a, b) => a - b)
                        .filter(x => MediaSource.isTypeSupported(meta.videos[x]));
  if (!heights.length) throw new Error("this browser cannot play any of its video");
  if (!MediaSource.isTypeSupported(meta.audio))
    throw new Error(`this browser cannot play ${meta.audio}`);
  return playTracks(me, v, vid, meta, paused, heights);
}

// Sound only: the same pipeline, with the audio track alone.
async function startAudioStream(me, v, vid, meta, paused) {
  if (!MediaSource.isTypeSupported(meta.audio))
    throw new Error(`this browser cannot play ${meta.audio}`);
  me.audioOnly = true;
  return playTracks(me, v, vid, meta, paused, null);
}

// heights: the picture sizes on offer, or null for sound only.
async function playTracks(me, v, vid, meta, paused, heights) {
  const kinds = heights ? ["video", "audio"] : ["audio"];
  let h = 0;
  if (heights) {
    const fit = heights.filter(x => x <= (quality || meta.default));
    h = fit.length ? fit[fit.length - 1] : heights[0];
    meta.video = meta.videos[h];
  }
  if (!me.alive) return;
  if (heights) paintQuality(v, heights, h);
  showChapters(meta.chapters, v.id);
  const ms = me.ms = new MediaSource();
  me.objectUrl = URL.createObjectURL(ms);
  vid.src = me.objectUrl;
  await new Promise(r => ms.addEventListener("sourceopen", r, {once: true}));
  const idx = await Promise.all(kinds.map(async kind => {
    const url = kind === "video" ? `/stream/${v.id}/video/${h}` : `/stream/${v.id}/audio`;
    return {url, kind, ...(await readIndex(url))};
  }));
  if (!me.alive) return;
  // Both buffers must exist before either gets data: once the first one
  // has its init segment, Chrome will not accept a second.
  me.tracks = idx.map(i => ({url: i.url, sb: ms.addSourceBuffer(meta[i.kind]),
                             segs: i.segs, init: i.init, busy: false,
                             ahead: AHEAD, behind: BEHIND, held: null}));
  await Promise.all(me.tracks.map(t => sbDo(t.sb, () => t.sb.appendBuffer(t.init))));
  if (!me.alive) return;
  if (meta.duration) ms.duration = meta.duration;
  streamStatus("Streaming — nothing is saved to disk.");

  const pump = async t => {
    if (t.busy || !me.alive) return;
    t.busy = true;
    try {
      while (me.alive) {
        const now = vid.currentTime;
        // Let go of what is well behind, so an hour-long video does not
        // pile up in memory.
        const b = t.sb.buffered;
        if (b.length && b.start(0) < now - t.behind - 10)
          await sbDo(t.sb, () => t.sb.remove(0, now - t.behind));
        // And of a stretch left far ahead by jumping back: it is fetched
        // again when playback gets there.
        for (let i = 0; i < b.length; i++)
          if (b.start(i) > now + t.ahead + 30) {
            const from = b.start(i), to = b.end(b.length - 1);
            await sbDo(t.sb, () => t.sb.remove(from, to));
            break;
          }
        const seg = t.segs.find(s => s.end > now && s.start < now + t.ahead
                                     && !buffered(t.sb, s));
        if (!seg) break;
        // A piece that did not fit last time is kept, not fetched again.
        const bytes = t.held?.seg === seg ? t.held.bytes
                                          : await rangeBytes(t.url, seg.lo, seg.hi);
        t.held = null;
        if (!me.alive) return;
        if (!(await append(t, bytes, now, seg))) { t.held = {seg, bytes}; break; }
        if (me.stalled) { me.stalled = false; streamStatus("Streaming — nothing is saved to disk."); }
      }
      // Tell the player there is no more once both tracks hold their last piece.
      const done = me.tracks.every(x => buffered(x.sb, x.segs[x.segs.length - 1]));
      if (done && ms.readyState === "open" && me.tracks.every(x => !x.sb.updating))
        ms.endOfStream();
    } catch (e) {
      // A media error is me.fail's to handle; this is everything else.
      // Not the end: the heartbeat below tries again in a few seconds.
      if (me.alive && !vid.error) {
        me.stalled = true;
        streamStatus(`Reconnecting — ${e.message}`);
      }
    } finally { t.busy = false; }
  };
  // Kept as it goes, because a media error pauses the element on its own.
  me.kick = () => { me.paused = vid.paused; me.tracks.forEach(pump); };
  vid.addEventListener("timeupdate", me.kick);
  vid.addEventListener("seeking", me.kick);
  vid.addEventListener("waiting", me.kick);
  // A heartbeat as well: once the buffer runs dry the video stops sending
  // timeupdate, so a fetch that failed then would never be tried again.
  me.beat = setInterval(me.kick, 4000);
  // A decoder can trip on a stretch it played fine before, and after that
  // the element takes no more data. Start over from the same moment, a few
  // times at most, so one hiccup does not end the video.
  const began = Date.now();
  me.fail = () => {
    if (!me.alive || !vid.error) return;
    const why = vid.error.message || `media error ${vid.error.code}`;
    const tries = Date.now() - began > 60000 ? 1 : (v.tries || 0) + 1;
    if (tries > 3) return streamStatus(`Stream stopped: ${why}`);
    const at = vid.currentTime, wasPaused = me.paused;
    stopStream();
    startStream({...v, progress: at, tries}, vid, wasPaused, me.audioOnly).catch(e => {
      if (current?.id === v.id) streamStatus(`Couldn't stream: ${e.message}`);
    });
  };
  vid.addEventListener("error", me.fail);
  vid.currentTime = v.progress || 0;
  me.kick();
  me.paused = paused;
  if (!paused) vid.play().catch(() => {});
}

function stopStream() {
  streamStatus("");
  $("#pquality").hidden = true;
  if (!stream) return;
  const vid = $("#pvideo");
  stream.alive = false;
  if (stream.kick) {
    vid.removeEventListener("timeupdate", stream.kick);
    vid.removeEventListener("seeking", stream.kick);
    vid.removeEventListener("waiting", stream.kick);
    clearInterval(stream.beat);
    vid.removeEventListener("error", stream.fail);
  }
  if (stream.objectUrl) URL.revokeObjectURL(stream.objectUrl);
  stream = null;
}

/* ---- speed ---- */
// A new src resets playbackRate to defaultPlaybackRate, so keeping both in
// step is what makes the chosen speed survive from one video to the next.
const SPEEDS = [1, 1.25, 1.5, 1.75, 2];
let speed = 1;
try { speed = parseFloat(localStorage.getItem("flamingo.speed")) || 1; } catch (e) {}
function paintSpeed() {
  for (const b of $("#pspeed").children)
    b.classList.toggle("on", parseFloat(b.dataset.r) === speed);
  $("#mspeed").textContent = speed + "×";
}
function setSpeed(r) {
  speed = Math.min(4, Math.max(0.25, Math.round(r * 100) / 100));
  const vid = $("#pvideo");
  vid.defaultPlaybackRate = speed;
  if (vid.playbackRate !== speed) vid.playbackRate = speed;
  try { localStorage.setItem("flamingo.speed", speed); } catch (e) {}
  paintSpeed();
}
for (const r of SPEEDS) {
  const b = document.createElement("button");
  b.dataset.r = r; b.textContent = r + "×";
  b.onclick = () => setSpeed(r);
  $("#pspeed").append(b);
}
// Changes from the browser's own ⋮ menu count too.
$("#pvideo").addEventListener("ratechange", e => {
  if (e.target.playbackRate !== speed) setSpeed(e.target.playbackRate);
});
$("#pvideo").addEventListener("loadedmetadata", () => setSpeed(speed));
document.addEventListener("keydown", e => {
  if (!playerFull() || e.target.matches?.("input, textarea")) return;
  if (e.key === ">") setSpeed(speed + 0.25);
  else if (e.key === "<") setSpeed(speed - 0.25);
});
setSpeed(speed);

/* ---- marks: "I got this far", as many as you like per video ---- */
let marks = [];
const markJump = t => { const vid = $("#pvideo"); vid.currentTime = t; vid.play().catch(()=>{}); };
function showMarks(list, id, focusId) {
  if (current?.id !== id) return;
  marks = list || [];
  const ol = $("#pmarks");
  ol.replaceChildren();
  for (const m of marks) {
    const li = document.createElement("li");
    const ts = document.createElement("button");
    ts.className = "ts"; ts.textContent = fmtDur(m.t) || "0:00";
    ts.onclick = () => markJump(m.t);
    const note = document.createElement("input");
    note.className = "note"; note.value = m.note; note.placeholder = "add a note…";
    const save = () => { if (note.value.trim() !== m.note)
      markPost({id: m.id, note: note.value}); };
    note.onkeydown = e => { if (e.key === "Enter") note.blur();
                            if (e.key === "Escape") { e.stopPropagation(); note.value = m.note; note.blur(); } };
    note.onblur = save;
    const x = document.createElement("button");
    x.className = "x"; x.textContent = "×"; x.title = "Remove this mark";
    x.onclick = () => markPost({drop: m.id});
    li.append(ts, note, x);
    ol.appendChild(li);
    if (m.id === focusId) setTimeout(() => note.focus(), 0);
  }
  paintMarkStrip();
}
function paintMarkStrip() {
  const strip = $("#pmstrip"), d = $("#pvideo").duration || current?.duration;
  strip.replaceChildren();
  if (!d || !isFinite(d)) return;
  for (const m of marks) {
    const b = document.createElement("button");
    b.style.left = `${Math.min(100, 100 * m.t / d)}%`;
    b.title = `${fmtDur(m.t) || "0:00"}${m.note ? " · " + m.note : ""}`;
    b.onclick = () => markJump(m.t);
    strip.appendChild(b);
  }
}
async function markPost(body) {
  if (!current) return;
  const id = current.id;
  try {
    const r = await post(`/api/marks/${id}`, body);
    const before = new Set(marks.map(m => m.id));
    // A new mark gets its note box focused, ready to say what this spot is.
    const fresh = r.marks.find(m => !before.has(m.id));
    showMarks(r.marks, id, fresh?.id);
  } catch (e) { alert(e.message); }
}
function addMark() {
  if (!current) return;
  markPost({t: Math.floor($("#pvideo").currentTime)});
}
$("#pmarkadd").onclick = addMark;
$("#pvideo").addEventListener("durationchange", paintMarkStrip);
document.addEventListener("keydown", e => {
  if (!playerFull() || e.target.matches?.("input, textarea")) return;
  if (e.key === "m" || e.key === "M") addMark();
});

/* ---- chapters ---- */
let chapters = [];
function showChapters(list, id) {
  if (current?.id !== id) return;           // player moved on while we waited
  chapters = list || [];
  const strip = $("#pchap"), ol = $("#pchlist");
  strip.replaceChildren(); ol.replaceChildren();
  strip.hidden = ol.hidden = !chapters.length;
  const jump = t => { const vid = $("#pvideo"); vid.currentTime = t; vid.play().catch(()=>{}); };
  chapters.forEach(c => {
    const ts = fmtDur(c.start) || "0:00";
    const seg = document.createElement("button");
    seg.style.flexGrow = Math.max(c.end - c.start, 1);
    seg.title = `${ts} · ${c.title}`;
    seg.onclick = () => jump(c.start);
    strip.appendChild(seg);
    const li = document.createElement("li"), b = document.createElement("button");
    b.innerHTML = `<span class="ts"></span><span></span>`;
    b.children[0].textContent = ts;
    b.children[1].textContent = c.title;
    b.onclick = () => jump(c.start);
    li.appendChild(b);
    ol.appendChild(li);
  });
  paintChapter();
}
function paintChapter() {
  if (!chapters.length) return;
  const t = $("#pvideo").currentTime, segs = $("#pchap").children,
        items = $("#pchlist").children;
  chapters.forEach((c, i) => {
    const p = Math.min(100, Math.max(0, 100 * (t - c.start) / (c.end - c.start)));
    segs[i].style.setProperty("--p", p + "%");
    const on = c.start <= t && t < c.end;
    if (items[i].classList.contains("on") !== on) {
      items[i].classList.toggle("on", on);
      if (on) items[i].scrollIntoView({block: "nearest"});
    }
  });
}
$("#pvideo").addEventListener("timeupdate", paintChapter);
$("#pvideo").addEventListener("seeked", paintChapter);

async function attachSubs(id, vid) {
  let langs = [];
  try { langs = (await local(`/api/subs/${id}`)).langs || []; } catch (e) { return; }
  if (current?.id !== id) return;           // player moved on while we waited
  // Attached but off: no `default` track, so the subtitles sit in the player's
  // CC menu until you pick one rather than covering the picture uninvited.
  langs.forEach(lang => {
    const t = document.createElement("track");
    t.kind = "subtitles"; t.label = lang; t.srclang = lang.split("-")[0];
    t.src = localURL(`/subs/${id}/${encodeURIComponent(lang)}`);
    vid.appendChild(t);
  });
  for (const track of vid.textTracks) track.mode = "disabled";
}

// A stream's captions come through the server, like its picture. Same rule
// as downloaded subtitles: in the CC menu, off until picked.
function attachStreamCaptions(id, vid, caps) {
  vid.querySelectorAll("track").forEach(t => t.remove());
  for (const c of caps) {
    const t = document.createElement("track");
    t.kind = "subtitles"; t.label = c.label; t.srclang = c.lang;
    t.src = `/stream/${id}/captions/${encodeURIComponent(c.key)}`;
    vid.appendChild(t);
  }
  for (const track of vid.textTracks) track.mode = "disabled";
}

// Credits, an outro, a tab closed on the last thirty seconds: near enough the
// end counts as watched, since "ended" only fires on the very last frame.
function markIfFinished(vid) {
  if (!current || current.watched || !vid.duration) return;
  if (vid.currentTime / vid.duration < FINISHED) return;
  current.watched = true;
  post(`/api/watched/${current.id}`, {value: 1}).catch(()=>{});
}

function close_() {
  const vid = $("#pvideo");
  if (current) post(`/api/progress/${current.id}`, {value: vid.currentTime}).catch(()=>{});
  markIfFinished(vid);
  clearInterval(saveTimer);
  stopStream();
  vid.pause(); vid.removeAttribute("src"); vid.load();
  $("#player").classList.remove("on");
  setMini(false);
  rememberPlaying(null);
  vid.removeAttribute("poster");
  clickupUnmount();
  showChapters([], current?.id);
  current = null; refresh();
}
$("#pclose").onclick = close_;

/* ---- mini player ----
   Like a music app's bar at the foot of the window: the same <video>
   element keeps playing (hidden; it is only sound), while you go on
   browsing. Progress, marks and "watched" all work as in the full view. */
const playerFull = () => $("#player").classList.contains("on") &&
                         !$("#player").classList.contains("mini");
function setMini(on) {
  $("#player").classList.toggle("mini", on);
  document.body.classList.toggle("mini-on", on);
}
const PAUSE = `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">
  <path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor"/></svg>`;
function paintMini() {
  const vid = $("#pvideo");
  $("#mplay").innerHTML = vid.paused ? PLAY : PAUSE;
  $("#mplay").title = vid.paused ? "Play" : "Pause";
  const d = isFinite(vid.duration) ? vid.duration : 0;
  const seek = $("#mseek");
  seek.max = Math.floor(d);
  if (!seek.matches(":active")) seek.value = Math.floor(vid.currentTime);
  seek.style.setProperty("--p", d ? `${100 * vid.currentTime / d}%` : "0%");
  $("#mcur").textContent = fmtDur(vid.currentTime) || "0:00";
  $("#mdur").textContent = fmtDur(d) || "0:00";
}
for (const ev of ["play", "pause", "timeupdate", "durationchange", "emptied"])
  $("#pvideo").addEventListener(ev, paintMini);
$("#mplay").onclick = () => { const v = $("#pvideo"); v.paused ? v.play().catch(()=>{}) : v.pause(); };
$("#mback").onclick = () => { $("#pvideo").currentTime -= 15; };
$("#mfwd").onclick = () => { $("#pvideo").currentTime += 15; };
$("#mseek").oninput = e => { $("#pvideo").currentTime = +e.target.value; };
$("#mspeed").onclick = () => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]);
$("#mopen").onclick = $("#mfull").onclick = () => setMini(false);
$("#pshrink").onclick = () => setMini(true);
$("#mclose").onclick = close_;

/* Volume, shared with the full player's own controls and remembered in
   this browser. Muting keeps the level, so unmuting goes back to it. */
const SPEAKER = w => `<svg viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true">
  <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/>${w}</svg>`;
const WAVES = ['', '<path d="M16 9.5a3.5 3.5 0 0 1 0 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/>',
  '<path d="M16 9.5a3.5 3.5 0 0 1 0 5M18.5 7a7 7 0 0 1 0 10" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"/>'];
const MUTED = '<path d="M16 9l5 6M21 9l-5 6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>';
function paintVolume() {
  const v = $("#pvideo"), off = v.muted || v.volume === 0;
  $("#mmute").innerHTML = SPEAKER(off ? MUTED : WAVES[v.volume < .5 ? 1 : 2]);
  $("#mmute").title = off ? "Unmute" : "Mute";
  const shown = v.muted ? 0 : v.volume;
  if (!$("#mvol").matches(":active")) $("#mvol").value = shown;
  $("#mvol").style.setProperty("--v", `${100 * shown}%`);
  try { localStorage.setItem("flamingo.volume", JSON.stringify({vol: v.volume, muted: v.muted})); }
  catch (e) {}
}
try {
  const s = JSON.parse(localStorage.getItem("flamingo.volume") || "null");
  if (s) { $("#pvideo").volume = Math.min(1, Math.max(0, +s.vol || 0)); $("#pvideo").muted = !!s.muted; }
} catch (e) {}
$("#pvideo").addEventListener("volumechange", paintVolume);
$("#mvol").oninput = e => {
  const v = $("#pvideo"); v.volume = +e.target.value; v.muted = v.volume === 0;
};
$("#mmute").onclick = () => {
  const v = $("#pvideo");
  if (v.muted || v.volume === 0) { v.muted = false; if (v.volume === 0) v.volume = .5; }
  else v.muted = true;
};
paintVolume();

/* What the mini player was playing survives a reload: kept in this
   browser only (another computer has its own), with the second it was at.
   Closing the player forgets it. */
const PLAYING = "flamingo.playing";
function rememberPlaying(rec) {
  try {
    if (!rec) return localStorage.removeItem(PLAYING);
    const {description, ...v} = rec.v;   // the description is fetched again
    localStorage.setItem(PLAYING, JSON.stringify({...rec, v}));
  } catch (e) {}
}
function notePlace(t) {
  try {
    const rec = JSON.parse(localStorage.getItem(PLAYING) || "null");
    if (!rec || rec.v.id !== current?.id) return;
    rec.t = Math.floor(t);
    localStorage.setItem(PLAYING, JSON.stringify(rec));
  } catch (e) {}
}
$("#pvideo").addEventListener("pause", e => notePlace(e.target.currentTime));
addEventListener("pagehide", () => {
  if (!current || !document.body.classList.contains("mini-on")) return;
  const t = $("#pvideo").currentTime;
  notePlace(t);
  // The server keeps its place too, even if the page is gone by the time
  // this lands.
  fetch(`/api/progress/${current.id}`, {method: "POST", keepalive: true,
    headers: {"Content-Type": "application/json"}, body: JSON.stringify({value: t})})
    .catch(() => {});
});
// Back in the bar, paused where it was. A file on disk needs this
// computer's helper; without one, the sound is streamed instead.
function resumePlaying() {
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(PLAYING) || "null"); } catch (e) {}
  if (!rec?.v?.id || current) return;
  const v = {...rec.v, progress: rec.t || 0};
  let listen = !!rec.listen;
  if (v.have && agent.state !== "found") { v.have = false; listen = true; }
  open_(v, rec.from, listen, true);
}
$("#pvideo").addEventListener("ended", async () => {
  if (current && !current.watched) {
    current.watched = true;
    await post(`/api/watched/${current.id}`, {value: 1});
  }
  close_();
});
document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if ($("#acctmodal").classList.contains("on")) closeAccount();
  else if ($("#dlmodal").classList.contains("on")) closeDownloads();
  else if ($("#cumodal").classList.contains("on")) closeCuTask();
  else if ($("#srcmodal").classList.contains("on")) closeSrc();
  else if ($("#modal").classList.contains("on")) closeModal();
  else if ($("#renmodal").classList.contains("on")) closeRename();
  else if (playerFull()) close_();
  else if (selecting) setSelecting(false);
  else dismissAllJobs();
});

/* ---- downloads sheet ----
   Each system (Linux, macOS, Windows) has one default folder, kept on the
   server; a computer may use its own instead. The agent on each computer
   reads the answer from there, and finds files by the [id] in their names. */
function dlError(msg) { $("#dlerr").hidden = !msg; $("#dlerr").textContent = msg || ""; }
function closeDownloads() { $("#dlmodal").classList.remove("on"); }

async function openDownloads() {
  dlError("");
  let d;
  try { d = await api("/api/downloads"); } catch (e) { alert(e.message); return; }
  const dev = d.device;
  $("#dlthis").hidden = !dev;
  $("#dlhint").textContent = dev
    ? "Files are found by the [video id] in their names, anywhere inside the " +
      "folder. Point this computer somewhere else and it looks there instead: " +
      "anything left in the old folder shows as not downloaded."
    : agent.state === "other"
    ? `This computer's helper (${agent.otherName}) is paired to another ` +
      "account. Pair it to yours with a code below."
    : agent.lna === "denied"
    ? "No helper answered. Already set it up? Then the browser is blocking this " +
      "page from reaching apps on this computer: click the icon left of the " +
      "address → Site settings → Local network access → Allow, then reload. " +
      "Otherwise, set it up below."
    : "This computer has no Flamingo helper yet, so it can only stream.";
  $("#dlsetup").hidden = !!dev;
  if (!dev) setupSheet();
  if (dev) {
    const plat = d.platforms.find(p => p.code === dev.platform);
    $("#dlname").textContent = dev.device + (plat ? ` (${plat.name})` : "");
    $("#dldir").value = dev.own ? dev.media_dir : "";
    $("#dldir").placeholder = plat ? `${plat.media_dir} — the ${plat.name} default` : dev.media_dir;
    $("#dlnote").textContent = dev.own
      ? "Its own folder. Empty it and save to go back to the default."
      : "Using the default for its system. Type a folder to give it its own.";
  }
  const box = $("#dlplats");
  box.replaceChildren();
  for (const p of d.platforms) {
    const row = document.createElement("div");
    row.className = "mk dlrow";
    row.innerHTML = `<span class="dlplat"></span><input spellcheck="false" autocomplete="off">
      <button class="act">Save</button>`;
    row.querySelector(".dlplat").textContent = p.name;
    const inp = row.querySelector("input"), btn = row.querySelector("button");
    inp.value = p.media_dir;
    inp.disabled = btn.disabled = !d.admin;
    if (!d.admin) btn.title = inp.title = "Only an admin can change the defaults";
    btn.onclick = async () => {
      dlError("");
      btn.disabled = true;
      try {
        await post("/api/downloads/platform", {code: p.code, media_dir: inp.value});
        if (agent.state === "found") await localPost("/api/sync").catch(() => {});
        btn.textContent = "Saved";
      }
      catch (e) { dlError(e.message); }
      finally { btn.disabled = false; setTimeout(() => btn.textContent = "Save", 1500); }
      refresh();
    };
    box.appendChild(row);
  }
  $("#dlmodal").classList.add("on");
}

$("#dlsave").onclick = async () => {
  dlError("");
  const btn = $("#dlsave");
  btn.disabled = true;
  try {
    await post("/api/downloads/device", {media_dir: $("#dldir").value});
    // Have the agent look in the new place before the list comes back.
    await localPost("/api/sync").catch(() => {});
    await openDownloads();
    refresh();
  } catch (e) { dlError(e.message); }
  finally { btn.disabled = false; }
};
/* Setting a computer up from the page: pick its system, download the
   helper, install yt-dlp and ffmpeg once, then one command with a one-time
   code. The sheet keeps asking for the helper and reloads once it answers. */
const SETUP = {
  linux: {
    name: "Linux",
    files: ["flamingo-linux-amd64"],
    download: "It goes to your Downloads folder.",
    tools: ["In a terminal (Ctrl+Alt+T). Skip whatever you already have:",
      {code: "sudo apt install -y ffmpeg && mkdir -p ~/.local/bin && curl -L " +
             "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp " +
             "-o ~/.local/bin/yt-dlp && chmod +x ~/.local/bin/yt-dlp"},
      "On Fedora, ffmpeg comes from: sudo dnf install ffmpeg"],
    pair: "Paste the command in the terminal and press Enter. It keeps the " +
          "helper in ~/.local/bin and starts it at every login.",
  },
  macos: {
    name: "macOS",
    files: ["flamingo-macos-arm64", "flamingo-macos-amd64"],
    download: "Apple silicon for M1 and later, Intel for older Macs " +
              "(Apple menu → About This Mac → Chip).",
    tools: ["With Homebrew (brew.sh), in Terminal (⌘ Space, type Terminal):",
      {code: "brew install yt-dlp ffmpeg"}],
    pair: "Paste the command in Terminal and press Enter. It also lifts " +
          "macOS's “unidentified developer” block for this one file, keeps " +
          "the helper in Application Support and starts it at every login.",
  },
  windows: {
    name: "Windows",
    files: ["flamingo-windows-amd64.exe"],
    download: "If the browser says the file isn't commonly downloaded, choose Keep.",
    tools: ["In PowerShell (Start, type PowerShell):",
      {code: "winget install yt-dlp.yt-dlp Gyan.FFmpeg"},
      "Then close PowerShell and open it again, so it finds them."],
    pair: "Paste the command in PowerShell and press Enter. If SmartScreen " +
          "appears, choose More info → Run anyway. It keeps the helper in " +
          "your AppData folder and starts it with Windows, without a window.",
  },
};
function myOS() {
  const p = (navigator.userAgentData?.platform || navigator.platform || navigator.userAgent).toLowerCase();
  if (p.includes("win")) return "windows";
  if (p.includes("mac")) return "macos";
  return "linux";
}
function setupCommand(file, code) {
  const server = location.origin;
  if (file.endsWith(".exe"))
    return `& "$env:USERPROFILE\\Downloads\\${file}" agent install --server ${server} --code ${code}`;
  const mac = file.startsWith("flamingo-macos")
    ? ` && (xattr -d com.apple.quarantine "$f" 2>/dev/null; true)` : "";
  return `f=~/Downloads/${file}; chmod +x "$f"${mac} && "$f" agent install --server ${server} --code ${code}`;
}
// cmdBox is a command to copy: the text and a Copy button.
function cmdBox(text) {
  const box = document.createElement("div");
  box.className = "cmd";
  const pre = document.createElement("pre");
  pre.textContent = text;
  const b = document.createElement("button");
  b.className = "act"; b.textContent = "Copy";
  b.onclick = async () => {
    try { await navigator.clipboard.writeText(pre.textContent); b.textContent = "Copied"; }
    catch (e) { b.textContent = "Select and copy"; }
    setTimeout(() => b.textContent = "Copy", 1500);
  };
  box.append(pre, b);
  return box;
}
const setup = { os: "", file: "", code: "", agents: [], watch: null };
function paintSetup() {
  const os = SETUP[setup.os];
  for (const b of $("#dlos").children) b.setAttribute("aria-selected", String(b.dataset.os === setup.os));
  const mine = setup.agents.filter(a => os.files.includes(a.file));
  if (!os.files.includes(setup.file)) setup.file = (mine[0] || {}).file || os.files[0];

  const step = (title, ...parts) => {
    const li = document.createElement("li");
    const b = document.createElement("b"); b.textContent = title; li.appendChild(b);
    for (const p of parts) {
      if (typeof p === "string") {
        const h = document.createElement("span"); h.className = "hint"; h.textContent = p; li.appendChild(h);
      } else if (p.code) li.appendChild(cmdBox(p.code));
      else li.appendChild(p);
    }
    return li;
  };
  const links = document.createElement("span");
  links.id = "dlagents";
  if (!mine.length) links.textContent = "This server has no helper build for " + os.name +
    " yet (they come with the Docker image).";
  for (const a of mine) {
    const l = document.createElement("a");
    l.href = `/download/agent/${a.file}`; l.download = a.file;
    l.textContent = `${a.name} · ${fmtSize(a.size)}`;
    l.classList.toggle("mine", a.file === setup.file);
    l.onclick = () => { setup.file = a.file; paintSetup(); };
    links.appendChild(l);
  }
  $("#dlcodenote").textContent = setup.code
    ? `Code ${setup.code} works once, for 5 minutes.` : "";
  $("#dlrun").hidden = !setup.code;
  if (setup.code) $("#dlcmd").textContent = setupCommand(setup.file, setup.code);
  $("#dlsteps").replaceChildren(
    step("Download the helper", links, os.download),
    step("Install yt-dlp and ffmpeg, once", "Flamingo uses them to download.", ...os.tools),
    step("Pair and install", "Get a code, then run the command it shows. " + os.pair, $("#dlpair")),
    step("Done", "This page turns downloads on by itself once the helper answers. " +
         "Saved the file somewhere other than Downloads? Change that path in the command."));
}
async function setupSheet() {
  try { setup.agents = (await api("/api/devices/agents")).agents; } catch (e) { setup.agents = []; }
  setup.os = setup.os || myOS();
  const tabs = $("#dlos");
  tabs.replaceChildren();
  for (const [key, os] of Object.entries(SETUP)) {
    const b = document.createElement("button");
    b.role = "tab"; b.dataset.os = key; b.textContent = os.name;
    b.onclick = () => { setup.os = key; paintSetup(); };
    tabs.appendChild(b);
  }
  paintSetup();
  // Watch for the helper while the sheet is open.
  clearInterval(setup.watch);
  setup.watch = setInterval(async () => {
    if (!$("#dlmodal").classList.contains("on")) { clearInterval(setup.watch); return; }
    agent.state = "looking";
    await findAgent();
    if (agent.state === "found") { clearInterval(setup.watch); location.reload(); }
  }, 3000);
}
$("#dlcode").onclick = async () => {
  dlError("");
  try { setup.code = (await post("/api/devices/pair-code")).code; }
  catch (e) { dlError(e.message); return; }
  paintSetup();
};
// The pairing command's Copy button.
$("#dlcopy").onclick = async () => {
  try { await navigator.clipboard.writeText($("#dlcmd").textContent); $("#dlcopy").textContent = "Copied"; }
  catch (e) { $("#dlcopy").textContent = "Select and copy"; }
  setTimeout(() => $("#dlcopy").textContent = "Copy", 1500);
};
$("#dlcfg").onclick = openDownloads;
$("#dldone").onclick = closeDownloads;
$("#dlmodal").onclick = e => { if (e.target.id === "dlmodal") closeDownloads(); };

/* ---- your account ----
   Opened from your name in the header: who you are, and your own keys. */
function openAccount() {
  $("#cutoken").value = ""; cuErr("");
  $("#cuteam").hidden = true;
  $("#acctmodal").classList.add("on");
  api("/api/clickup/account").then(paintCuAccount, e => cuErr(e.message));
  $("#cutoken").focus();
}
function closeAccount() { $("#acctmodal").classList.remove("on"); cuPoll(); }
$("#mebtn").onclick = openAccount;
$("#acctdone").onclick = closeAccount;
$("#acctmodal").onclick = e => { if (e.target.id === "acctmodal") closeAccount(); };

/* The person's own ClickUp token. It goes in, never comes back out: the
   page only learns whether one is stored. */
function paintCuAccount(a) {
  $("#custate").textContent = a.connected ? "· connected" : "· not connected";
  $("#custate").className = "custate" + (a.connected ? " on" : "");
  $("#cutoken").placeholder = a.connected ? "New API token (replaces the stored one)" : "API token (pk_…)";
  $("#cusave").textContent = a.connected ? "Replace" : "Connect";
  $("#cuclear").hidden = !a.connected;
  $("#cuform").hidden = !a.can_store;
  if (!a.can_store) cuErr("This server has no secret key, so it cannot keep ClickUp tokens. Ask an admin.");
  cuReady = a.connected;
}
function cuErr(msg) { $("#cuerr").textContent = msg; $("#cuerr").hidden = !msg; }

async function cuSend(method, payload) {
  cuErr("");
  $("#cusave").disabled = $("#cuclear").disabled = true;
  try {
    const d = await api("/api/clickup/account", {method,
      headers: {"Content-Type": "application/json"},
      body: payload ? JSON.stringify(payload) : undefined});
    $("#cutoken").value = "";
    $("#cuteam").hidden = true;
    paintCuAccount(d);
    cuPoll();
  } catch (e) {
    // The token reaches several workspaces: say which one.
    if (e.body && e.body.teams) {
      const sel = $("#cuteam");
      sel.replaceChildren(new Option("Pick a workspace…", ""),
        ...e.body.teams.map(t => new Option(t.name, t.id)));
      sel.hidden = false;
      cuErr("That token reaches more than one workspace: pick one, then Connect.");
    } else cuErr(e.message);
  }
  finally { $("#cusave").disabled = $("#cuclear").disabled = false; }
}
$("#cuform").onsubmit = e => {
  e.preventDefault();
  const token = $("#cutoken").value.trim();
  if (!token) { cuErr("Paste your ClickUp API token first."); return; }
  const team = $("#cuteam").hidden ? "" : $("#cuteam").value;
  cuSend("PUT", team ? {token, team} : {token});
};
$("#cuclear").onclick = () => cuSend("DELETE");

/* ---- a source's ClickUp task ----
   Each playlist (or channel) is set up on its own: what its task is
   called, which list it goes in, and its tags. flamingo and youtube are
   always on it. Once made, the sheet shows the task's id and keeps its
   tags in step with ClickUp: they are read from there on opening, and
   saving makes ClickUp's match. done(task) runs after a save. */
let cuSheet = null;
async function openCuTask(sourceId, done) {
  if (!cuReady) return openAccount();
  cuSheet = {source: sourceId, done, d: null};
  $("#cutaskerr").hidden = true;
  $("#cubody").hidden = true;
  $("#culoading").hidden = false;
  $("#cumodal").classList.add("on");
  try {
    const d = await api(`/api/clickup/setup?source=${encodeURIComponent(sourceId)}`);
    if (!cuSheet || cuSheet.source !== sourceId) return;
    cuSheet.d = d;
    paintCuSheet(d);
    if (!d.task) loadCuLists(d.list_id);
  } catch (e) { cuSheetErr(e.message); }
}
function cuSheetErr(msg) {
  $("#cutaskerr").textContent = msg;
  $("#cutaskerr").hidden = !msg;
}
function paintCuSheet(d) {
  const task = d.task;
  $("#culoading").hidden = true;
  $("#cubody").hidden = false;
  $("#cusrc").textContent = `· ${d.source.title}`;
  $("#cunewbits").hidden = !!task;
  $("#cuhave").hidden = !task;
  $("#cuauto").replaceChildren(...d.auto_tags.map(t => {
    const c = document.createElement("span");
    c.className = "cutag";
    c.textContent = t;
    c.title = "Every task from Flamingo has this tag";
    return c;
  }));
  const auto = new Set(d.auto_tags);
  if (task) {
    $("#cuid").textContent = `#${task.id}`;
    $("#culink").href = task.url;
    $("#culink").textContent = task.name;
    // Tags as ClickUp has them now; when it could not be asked, leave the
    // field alone rather than offer to wipe what is there.
    $("#cutags").value = task.tags ? task.tags.filter(t => !auto.has(t)).join(", ") : "";
    $("#cutags").disabled = !task.tags;
    $("#cusavebtn").textContent = "Save";
    // The field already holding this link wins, then the one used last.
    const fields = task.link_fields || [];
    const has = fields.find(f => f.value === d.link) || fields.find(f => f.id === d.link_field);
    paintCuFields(fields, has ? has.id : "");
  } else {
    $("#cuname").value = d.name;
    $("#cutags").value = "";
    $("#cutags").disabled = false;
    $("#cusavebtn").textContent = "Create task";
    paintCuFields(null);
  }
  $("#culinkto").textContent = d.link;
  cuSheetErr(d.error || "");
}
// The URL custom fields the link can go in. null: still being asked.
function paintCuFields(fields, chosen) {
  const sel = $("#cufield");
  if (!fields) {
    sel.replaceChildren(new Option($("#culist").value ? "Loading fields…" : "Pick a list first", ""));
    sel.disabled = true;
    $("#cufieldnow").textContent = "";
    return;
  }
  sel.replaceChildren(new Option("Don't save the link in a field", ""),
    ...fields.map(f => new Option(f.name, f.id, false, f.id === chosen)));
  sel.disabled = false;
  sel.cuFields = fields;
  paintCuFieldNow();
  if (!fields.length)
    $("#cufieldnow").textContent = "This list has no link (URL) field; add one in ClickUp to use it.";
}
function paintCuFieldNow() {
  const f = ($("#cufield").cuFields || []).find(x => x.id === $("#cufield").value);
  const d = cuSheet && cuSheet.d;
  $("#cufieldnow").textContent = !f || !d || !d.task ? ""
    : !f.value ? "Empty in ClickUp now."
    : f.value === d.link ? "Already holds this link."
    : `Holds ${f.value} now; saving replaces it.`;
}
$("#cufield").onchange = paintCuFieldNow;
// A new task's fields come from the list it will be made in.
async function loadCuFields(chosen) {
  const list = $("#culist").value;
  paintCuFields(null);
  if (!list) return;
  try {
    const {fields} = await api(`/api/clickup/fields?list=${encodeURIComponent(list)}`);
    if ($("#culist").value === list) paintCuFields(fields, chosen ?? cuSheet?.d?.link_field);
  } catch (e) { cuSheetErr(e.message); }
}
$("#culist").onchange = () => loadCuFields();
// Where the task goes: every list in the workspace, by space and folder.
async function loadCuLists(chosen) {
  const sel = $("#culist");
  sel.replaceChildren(new Option("Loading lists…", ""));
  sel.disabled = true;
  try {
    const {lists} = await api("/api/clickup/lists");
    sel.replaceChildren(new Option("Pick a list…", ""));
    const groups = new Map();
    for (const l of lists) {
      if (!groups.has(l.path)) {
        const g = document.createElement("optgroup");
        g.label = l.path;
        groups.set(l.path, g);
        sel.append(g);
      }
      groups.get(l.path).append(new Option(l.name, l.id, false, l.id === chosen));
    }
  } catch (e) { cuSheetErr(e.message); }
  sel.disabled = false;
  loadCuFields();
}
function closeCuTask() { $("#cumodal").classList.remove("on"); cuSheet = null; }
$("#cucancel").onclick = closeCuTask;
$("#cumodal").onclick = e => { if (e.target.id === "cumodal") closeCuTask(); };
$("#cutaskform").onsubmit = async e => {
  e.preventDefault();
  if (!cuSheet || !cuSheet.d) return;
  const {source, done, d} = cuSheet;
  const tags = $("#cutags").value.split(",").map(t => t.trim()).filter(Boolean);
  if (!d.task && !$("#culist").value) return cuSheetErr("Pick the list the task goes in.");
  $("#cusavebtn").disabled = true;
  cuSheetErr("");
  try {
    const link_field = $("#cufield").value;
    const r = d.task
      ? await api("/api/clickup/task", {method: "PUT", headers: {"Content-Type": "application/json"},
                                        body: JSON.stringify({source, tags, link_field})})
      : await post("/api/clickup/task", {source, tags, link_field, list: $("#culist").value,
                                         name: $("#cuname").value.trim()});
    const src = source.startsWith("COLL:")
      ? state.collections.find(c => `COLL:${c.id}` === source)
      : state.sources.find(s => s.id === source);
    if (src) src.task = {id: r.task.id, name: r.task.name, url: r.task.url};
    paintViewbar();
    if (done) done(r.task);
    // The task exists even if its tags failed: show it, with the error.
    if (r.error) { cuSheet.d = {...d, ...r}; paintCuSheet(cuSheet.d); }
    else closeCuTask();
  } catch (err) { cuSheetErr(err.message); }
  $("#cusavebtn").disabled = false;
};

// The open source's task, in its view bar: its id, or a way to set it up.
function paintVbTask(src) {
  const b = $("#cunew"), go = $("#cugo");
  b.hidden = !src;
  // With a task, the first thing on offer is going to it to start the
  // timer; the sheet (tags, link field) sits beside it, quieter.
  go.hidden = !(cuReady && src && src.task);
  if (!src) return;
  if (!go.hidden) {
    go.href = src.task.url;
    go.textContent = "▶ Track in ClickUp ↗";
    go.title = `Open #${src.task.id} · ${src.task.name} in ClickUp to start its timer`;
  }
  b.textContent = !cuReady ? "⏱ Connect ClickUp"
                : src.task ? `⚙ #${src.task.id}` : "＋ ClickUp task";
  b.title = !cuReady ? "Connect ClickUp to track the time you spend watching"
          : src.task ? `${src.task.name}: its tags and link field`
          : "Set up the ClickUp task time on this source is tracked against";
}
$("#cunew").onclick = () => {
  if (!cuReady) return openAccount();
  const id = state.source || collSource();
  if (id) openCuTask(id);
};
// The open collection's id as ClickUp tasks know it ("" when none is open).
function collSource() { return state.collection ? `COLL:${state.collection}` : ""; }

/* ---- collection modal ---- */
let modalVideo = null;
async function openModal(v) {
  modalVideo = v;
  $("#mwho").textContent = v.title;
  $("#mnew").value = "";
  modalNote("");
  await paintModal();
  $("#modal").classList.add("on");
  $("#mnew").focus();
}
// What the last tick did, said under the list: "Added to …" in green.
function modalNote(msg, kind = "") {
  const n = $("#mnote");
  n.textContent = msg;
  n.className = `mnote ${kind}`;
}
async function paintModal() {
  const list = $("#mlist");
  if (bulk) return paintBulk();
  if (!modalVideo) { list.innerHTML = ""; return; }
  const mine = new Set((await api(`/api/collections/${modalVideo.id}`))
                        .collections.map(c => c.id));
  list.innerHTML = state.collections.some(c => !c.archived) ? "" :
    '<div class="sub">No collections yet — make one below.</div>';
  for (const c of state.collections.filter(c => !c.archived)) {
    const lab = document.createElement("label");
    lab.className = "mrow";
    lab.innerHTML = '<input type="checkbox"><span class="mbox" aria-hidden="true"></span>' +
                    '<span class="mname"></span><span class="mcount"></span>';
    const cb = lab.querySelector("input");
    const count = () => lab.querySelector(".mcount").textContent =
      `${c.total} video${c.total === 1 ? "" : "s"}`;
    lab.querySelector(".mname").textContent = c.name;
    cb.checked = mine.has(c.id);
    lab.classList.toggle("in", cb.checked);
    count();
    cb.onchange = async () => {
      const add = cb.checked;
      lab.classList.toggle("in", add);
      lab.classList.remove("flash"); void lab.offsetWidth; lab.classList.add("flash");
      try {
        await post(`/api/collect/${modalVideo.id}`, {collection: c.id, remove: !add});
        c.total = Math.max(0, c.total + (add ? 1 : -1));
        count();
        modalNote(add ? `✓ Added to “${c.name}”` : `Removed from “${c.name}”`, add ? "" : "off");
        refresh();
      } catch (e) {
        cb.checked = !add;
        lab.classList.toggle("in", !add);
        modalNote(e.message, "bad");
      }
    };
    list.appendChild(lab);
  }
}
$("#madd").onclick = async () => {
  const name = $("#mnew").value.trim();
  if (!name) return;
  try {
    const c = await post("/api/collections", {name});
    $("#mnew").value = "";
    let added = null;
    if (bulk) added = await bulkAdd(c);
    else if (modalVideo) await post(`/api/collect/${modalVideo.id}`, {collection: c.id});
    const d = await api("/api/state?" + params());
    state.collections = d.collections;
    pickerKey = "";                       // force the picker to pick up the new one
    await paintModal();
    modalNote(bulk ? `✓ Made “${c.name}” and added ${added.added} video${added.added === 1 ? "" : "s"} to it`
              : modalVideo ? `✓ Made “${c.name}” and added this video to it` : `✓ Made “${c.name}”`);
    refresh();
  } catch (e) { modalNote(e.message, "bad"); }
};
$("#mnew").addEventListener("keydown", e => { if (e.key === "Enter") $("#madd").click(); });
$("#modal").onclick = e => { if (e.target.id === "modal") closeModal(); };
function closeModal() {
  $("#modal").classList.remove("on");
  modalVideo = null;
  // Once a selection has gone somewhere, selecting is done with.
  const done = bulk && bulk.added;
  bulk = null;
  if (done) setSelecting(false);
}
$("#mdone").onclick = () => closeModal();

// Every sheet has a ✕ in its corner too: clicking outside it or pressing
// Escape also closes it, but neither is obvious.
for (const [id, close] of Object.entries({
  modal: () => closeModal(), acctmodal: () => closeAccount(), dlmodal: () => closeDownloads(),
  cumodal: () => closeCuTask(), srcmodal: () => closeSrc(), renmodal: () => closeRename() })) {
  const x = document.createElement("button");
  x.type = "button"; x.className = "xclose"; x.textContent = "✕";
  x.title = "Close (Esc)"; x.setAttribute("aria-label", "Close");
  x.onclick = close;
  $(`#${id} > .box`).prepend(x);
}
$("#newcoll").onclick = async () => {
  modalVideo = null; bulk = null;
  $("#mwho").textContent = "Create a new collection";
  $("#mlist").innerHTML = "";
  $("#mnew").value = "";
  modalNote("");
  $("#modal").classList.add("on");
  $("#mnew").focus();
};

/* ---- renaming a collection ----
   Its ClickUp task, when it has one, can take the new name in the same
   save: ticked by default, so the two stay in step unless you say not. */
function openRename() {
  const coll = state.collections.find(c => String(c.id) === String(state.collection));
  if (!coll) return;
  $("#renname").value = coll.name;
  const task = cuReady && coll.task;
  $("#rencu").hidden = !task;
  $("#rencucb").checked = true;
  $("#rencuwhat").textContent = task ? `· #${task.id}, now “${task.name}”` : "";
  renErr("");
  $("#renmodal").classList.add("on");
  $("#renname").select();
}
function closeRename() { $("#renmodal").classList.remove("on"); }
function renErr(msg) { $("#renerr").textContent = msg; $("#renerr").hidden = !msg; }
$("#collrename").onclick = openRename;
$("#collarchive").onclick = async () => {
  const coll = state.collections.find(c => String(c.id) === String(state.collection));
  if (!coll) return;
  try {
    await post("/api/collections/archive", {collection: coll.id, value: !coll.archived});
    coll.archived = !coll.archived;
    if (coll.archived) { sideOpen.add("archived"); saveSideOpen(); }
    pickerKey = "";
    refresh();
  } catch (e) { alert(e.message); }
};
$("#collhold").onclick = async () => {
  const coll = state.collections.find(c => String(c.id) === String(state.collection));
  if (!coll) return;
  try {
    await post("/api/collections/hold", {collection: coll.id, value: !coll.on_hold});
    coll.on_hold = !coll.on_hold;
    if (coll.on_hold) { sideOpen.add("held"); saveSideOpen(); }
    refresh();
  } catch (e) { alert(e.message); }
};
$("#rencancel").onclick = closeRename;
$("#renmodal").onclick = e => { if (e.target.id === "renmodal") closeRename(); };
$("#renform").onsubmit = async e => {
  e.preventDefault();
  const coll = state.collections.find(c => String(c.id) === String(state.collection));
  const name = $("#renname").value.trim();
  if (!coll || !name) return;
  $("#rensave").disabled = true;
  renErr("");
  try {
    const r = await post("/api/collections/rename", {collection: coll.id, name});
    coll.name = r.name;
    if (!$("#rencu").hidden && $("#rencucb").checked) {
      try {
        const t = await post("/api/clickup/rename", {source: collSource()});
        coll.task = {id: t.task.id, name: t.task.name, url: t.task.url};
      } catch (err) {
        // The rename in Flamingo stands; saving again retries ClickUp.
        renErr(`Renamed here, but ClickUp did not take it: ${err.message}. Save again to retry.`);
        $("#rencuwhat").textContent = `· #${coll.task.id}, still “${coll.task.name}”`;
        return;
      } finally { pickerKey = ""; refresh(); }
    }
    pickerKey = "";
    refresh();
    closeRename();
  } catch (err) { renErr(err.message); }
  finally { $("#rensave").disabled = false; }
};

/* ---- selecting several videos ----
   Select turns a click on a card into picking it (shift-click picks a run);
   the bar at the foot then adds every pick to a collection at once. Picks
   stay while you search and switch views, so one selection can gather
   videos from several places. */
const selPicks = new Set();
let selecting = false, lastPick = null;
// The sheet in bulk mode: {ids, added} while adding a selection.
let bulk = null;
function setSelecting(on) {
  selecting = on;
  if (!on) { selPicks.clear(); lastPick = null; }
  document.body.classList.toggle("selecting", on);
  $("#selbtn").setAttribute("aria-pressed", String(on));
  $("#selbtn").textContent = on ? "☑ Selecting — click videos" : "☐ Select videos";
  paintPicks();
}
function paintPicks() {
  for (const c of document.querySelectorAll("#grid [data-vid], #seenlist [data-vid]"))
    c.classList.toggle("picked", selPicks.has(c.dataset.vid));
  $("#selbar").hidden = !selecting;
  const n = selPicks.size;
  $("#selcount").textContent = n ? `${n} selected` : "Click videos to select them";
  $("#seladd").disabled = $("#selnone").disabled = !n;
}
$("#selbtn").onclick = () => setSelecting(!selecting);
$("#selquit").onclick = () => setSelecting(false);
$("#selnone").onclick = () => { selPicks.clear(); lastPick = null; paintPicks(); };
$("#selall").onclick = () => {
  for (const v of state.videos) if (!v.unavailable) selPicks.add(v.id);
  paintPicks();
};
// While selecting, a click anywhere on a card picks it instead of playing.
function pickClick(e) {
  if (!selecting) return;
  const c = e.target.closest("[data-vid]");
  if (!c) return;
  e.preventDefault(); e.stopPropagation();
  const id = c.dataset.vid;
  const order = [...document.querySelectorAll("#grid [data-vid], #seenlist [data-vid]")]
    .map(x => x.dataset.vid);
  if (e.shiftKey && lastPick && order.includes(lastPick)) {
    const [a, b] = [order.indexOf(lastPick), order.indexOf(id)].sort((x, y) => x - y);
    for (const x of order.slice(a, b + 1)) selPicks.add(x);
  } else if (selPicks.has(id)) selPicks.delete(id);
  else selPicks.add(id);
  lastPick = id;
  paintPicks();
}
$("#grid").addEventListener("click", pickClick, true);
$("#seenlist").addEventListener("click", pickClick, true);

$("#seladd").onclick = async () => {
  if (!selPicks.size) return;
  modalVideo = null;
  bulk = {ids: [...selPicks], added: 0};
  const n = bulk.ids.length;
  $("#mwho").textContent = `${n} selected video${n === 1 ? "" : "s"} — pick where they go`;
  $("#mnew").value = "";
  modalNote("");
  await paintModal();
  $("#modal").classList.add("on");
};
// Each collection a row to press: the whole selection goes in. Each says
// first how much of the selection it already holds; those are skipped, so
// nothing is ever in a collection twice.
async function paintBulk() {
  const list = $("#mlist");
  let have = {};
  try { have = (await post("/api/collections/overlap", {videos: bulk.ids})).have; }
  catch (e) {}
  list.innerHTML = state.collections.some(c => !c.archived) ? "" :
    '<div class="sub">No collections yet — make one below.</div>';
  for (const c of state.collections.filter(c => !c.archived)) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mrow bulk";
    b.innerHTML = '<span class="mbox plus" aria-hidden="true"></span>' +
                  '<span class="mname"></span><span class="mcount"></span>';
    b.querySelector(".mname").textContent = c.name;
    const n = bulk.ids.length;
    let in_ = have[c.id] || 0;
    const count = () => {
      b.querySelector(".mcount").textContent = in_ >= n ? "✓ all already here"
        : in_ ? `${in_} of ${n} already here` : `${c.total} video${c.total === 1 ? "" : "s"}`;
      b.classList.toggle("in", in_ >= n);
      b.classList.toggle("some", in_ > 0 && in_ < n);
      b.title = in_ >= n ? "Every selected video is already in it"
              : in_ ? `Adds the other ${n - in_}; the ${in_} already in it stay once`
              : `Adds all ${n}`;
    };
    count();
    b.onclick = async () => {
      b.disabled = true;
      try {
        await bulkAdd(c);
        in_ = n;
        count();
        b.classList.add("flash");
        refresh();
      } catch (e) { modalNote(e.message, "bad"); }
      b.disabled = false;
    };
    list.appendChild(b);
  }
}
// Adds the selection to a collection, and says how it went.
async function bulkAdd(c) {
  const r = await post("/api/collections/add", {collection: c.id, videos: bulk.ids});
  bulk.added += r.added;
  c.total += r.added;
  const had = bulk.ids.length - r.added;
  modalNote(!r.added
    ? `${had === 1 ? "It was" : `All ${had} were`} already in “${c.name}”`
    : `✓ Added ${r.added} video${r.added === 1 ? "" : "s"} to “${c.name}”` +
      (had ? ` · ${had} ${had === 1 ? "was" : "were"} already in it` : ""), r.added ? "" : "off");
  return r;
}

/* ---- track a channel or playlist ---- */
// The job this page is waiting on, so a source that finishes cataloguing can
// drop you straight into it -- the terminal's "next: yt list <name>", without
// the typing. Only ever one: a batch of playlists has no single view to land in.
let pendingSource = null;
function closeSrc() { $("#srcmodal").classList.remove("on"); askMode(); }
function srcError(msg) {
  // A rejected handle is worth reading next to the box that produced it, not
  // in an alert that throws away what you typed.
  const box = $("#serr");
  box.textContent = msg;
  box.hidden = false;
}
// Two modes in one sheet: ask for something to track, or pick from what a
// creator has. Browsing replaces the box rather than opening a second window.
function askMode() {
  $("#sask").hidden = false;
  $("#spick").hidden = true;
  $("#smake").hidden = true;
  makingId = null;
  $("#shint").innerHTML = SRC_HINT;
  $("#serr").hidden = true;
  $("#stitle").textContent = "Add a source";
  paintSrcChoices();
  $("#shint").hidden = false;
}
function pickMode(creator, playlists) {
  $("#sask").hidden = true;
  $("#smake").hidden = true;
  $("#spick").hidden = false;
  $("#serr").hidden = true;
  $("#shint").hidden = true;
  $("#stitle").textContent = creator;
  const n = playlists.filter(p => !p.tracked).length;
  $("#spickwho").textContent =
    `${playlists.length} to pick from · ${n} not tracked yet`;
  const list = $("#spicks");
  list.innerHTML = "";
  // Courses, live, playlists: the server sends them in that order, so a
  // heading goes in wherever the section changes.
  const heads = {course:"Courses", live:"Live", playlist:"Playlists"};
  let section = null;
  for (const pl of playlists) {
    if (pl.section !== section) {
      section = pl.section;
      const h = document.createElement("div");
      h.className = "sec";
      const count = playlists.filter(p => p.section === section).length;
      h.textContent = `${GLYPHS[section]} ${heads[section]} · ${count}`;
      list.appendChild(h);
    }
    const lab = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = pl.id;
    cb.dataset.section = pl.section;
    // One you already track is shown, but not on offer: re-adding it would
    // just be a sync, and the point of this list is what you are missing.
    cb.disabled = pl.tracked;
    cb.onchange = paintPickCount;
    const title = document.createElement("span");
    title.textContent = pl.title;
    if (pl.tracked) title.style.opacity = ".55";
    lab.appendChild(cb);
    lab.appendChild(title);
    if (pl.tracked) {
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "tracked";
      lab.appendChild(tag);
    }
    list.appendChild(lab);
  }
  paintPickCount();
}
const picked = () => [...$("#spicks").querySelectorAll("input:checked")]
                       .map(cb => ({ref: cb.value, section: cb.dataset.section}));
function paintPickCount() {
  const n = picked().length;
  const btn = $("#spickadd");
  btn.textContent = n ? `Track ${n} selected` : "Track selected";
  btn.disabled = !n;
}
function setAll(on) {
  for (const cb of $("#spicks").querySelectorAll("input:not(:disabled)"))
    cb.checked = on;
  paintPickCount();
}

$("#newsrc").onclick = () => {
  $("#snew").value = "";
  askMode();
  $("#srcmodal").classList.add("on");
  $("#snew").focus();
};
$("#srcmodal").onclick = e => { if (e.target.id === "srcmodal") closeSrc(); };

async function addSource() {
  const ref = $("#snew").value.trim();
  if (!ref) return;
  const btn = $("#sadd");
  btn.disabled = true;
  try {
    const r = await post("/api/sources", {ref});
    pendingSource = r.job.id;
    closeSrc();
    pollJobs();               // the card takes it from here
  } catch (e) {
    srcError(e.message);
    $("#snew").focus();
  } finally {
    btn.disabled = false;
  }
}
async function browseSource() {
  const creator = $("#snew").value.trim();
  if (!creator) { srcError("paste a channel handle (@name) or a channel URL"); return; }
  const btn = $("#sbrowse"), b = btn.querySelector("b"), label = b.textContent;
  // Listing a creator's tabs is a few seconds of yt-dlp, so say that plainly
  // rather than leaving a dead button.
  btn.disabled = true;
  b.textContent = "Listing their playlists…";
  $("#serr").hidden = true;
  try {
    const r = await post("/api/sources/browse", {creator});
    pickMode(r.creator, r.playlists);
  } catch (e) {
    srcError(e.message);
  } finally {
    btn.disabled = false;
    b.textContent = label;
  }
}
async function addPicked() {
  const refs = picked();
  if (!refs.length) return;
  const btn = $("#spickadd");
  btn.disabled = true;
  try {
    const r = await post("/api/sources", {refs});
    // One pick has a view to land in; a batch does not, so the cards report it.
    pendingSource = refs.length === 1 ? r.job.id : null;
    closeSrc();
    pollJobs();
  } catch (e) {
    srcError(e.message);
  } finally {
    paintPickCount();
  }
}
/* A playlist made here from video links, for a course that lives on its
   maker's own site with its videos unlisted on YouTube. The order pasted is
   the order to watch. It is then a playlist like any other: Focus, sorting,
   a ClickUp task. makingId is the one being changed; null makes a new one. */
const SRC_HINT = $("#shint").innerHTML;
let makingId = null;
function makeMode(d) {
  makingId = d ? d.source : null;
  $("#sask").hidden = $("#spick").hidden = true;
  $("#smake").hidden = false;
  $("#serr").hidden = true;
  $("#stitle").textContent = d ? `Edit “${d.name}”` : "Make a playlist";
  $("#shint").hidden = false;
  $("#shint").textContent = d
    ? "Add, remove or reorder the links: the playlist follows this list."
    : "Paste its videos' YouTube links, one per line, in the order to watch " +
      "them. Unlisted ones work: the link is enough.";
  $("#mkname").value = d ? d.name : "";
  $("#mksite").value = d ? d.site : "";
  $("#mklinks").value = d ? d.links.join("\n") + "\n" : "";
  $("#mkgo").textContent = d ? "Save" : "Make playlist";
  $("#mkback").hidden = !!d;
  paintMakeCount();
  (d ? $("#mklinks") : $("#mkname")).focus();
}
// How many videos the box holds, so a bad paste shows before it is sent.
function paintMakeCount() {
  const n = $("#mklinks").value.split(/[\s,]+/).filter(Boolean).length;
  $("#mkcount").textContent = n ? `${n} link${n === 1 ? "" : "s"}` : "";
}
$("#mklinks").addEventListener("input", paintMakeCount);
$("#smakego").onclick = () => makeMode(null);
$("#mkback").onclick = askMode;
$("#smake").onsubmit = async e => {
  e.preventDefault();
  const name = $("#mkname").value.trim(), links = $("#mklinks").value;
  if (!name) { srcError("Give the playlist a name."); $("#mkname").focus(); return; }
  if (!links.trim()) { srcError("Paste the links of its videos, one per line."); return; }
  const btn = $("#mkgo");
  btn.disabled = true;
  try {
    const body = {name, links, site: $("#mksite").value.trim()};
    if (makingId) body.source = makingId;
    const r = await post("/api/sources/made", body);
    pendingSource = r.job.id;  // lands in it once its videos are read
    closeSrc();
    pollJobs();
  } catch (err) { srcError(err.message); }
  finally { btn.disabled = false; }
};
$("#srcedit").onclick = async () => {
  const src = state.sources.find(s => s.id === state.source);
  if (!src || !src.made) return;
  try {
    const d = await api(`/api/sources/made?source=${encodeURIComponent(src.id)}`);
    $("#srcmodal").classList.add("on");
    makeMode(d);
  } catch (err) { alert(err.message); }
};

$("#sadd").onclick = addSource;
$("#sbrowse").onclick = browseSource;
$("#sall").onclick = () => setAll(true);
$("#snone").onclick = () => setAll(false);
$("#sback").onclick = askMode;
$("#spickadd").onclick = addPicked;
// What was pasted decides the choices: a playlist or a video is added as
// it is; anything else is taken for a creator, to browse or track whole.
function srcKind(ref) {
  if (/[?&]list=|\/playlist\b|^(PL|OL|UU|FL|RD)[\w-]{10,}$/.test(ref)) return "playlist";
  if (/watch\?|youtu\.be\/|\/shorts\/|\/live\/|^[\w-]{11}$/.test(ref)) return "video";
  return "creator";
}
function paintSrcChoices() {
  const kind = srcKind($("#snew").value.trim());
  const add = $("#sadd");
  $("#sbrowse").hidden = kind !== "creator";
  add.classList.toggle("primary", kind !== "creator");
  add.querySelector("b").textContent = kind === "playlist" ? "Add this playlist"
    : kind === "video" ? "Add this video" : "Track the whole channel";
  add.querySelector("span").textContent = kind === "playlist" ? "Every video in it, kept in sync"
    : kind === "video" ? "Just this one, under its channel" : "Every upload, now and later";
}
$("#snew").addEventListener("input", paintSrcChoices);
$("#snew").addEventListener("keydown", e => {
  if (e.key !== "Enter") return;
  if (srcKind($("#snew").value.trim()) === "creator") browseSource(); else addSource();
});

/* ---- jobs ---- */
let jobTimer = null, lastJobs = [];
// Cards the user closed. A finished job is dropped server-side too; a running
// one only loses its card, since the download itself keeps going.
const dismissed = new Set();
// Pending auto-dismiss timers for jobs that finished cleanly, keyed by id.
const fading = new Map();
const AUTO_DISMISS_MS = 4000;

// A finished card goes from the server's list and, for a download, from
// this computer's agent's.
function clearJob(id) {
  post("/api/jobs/clear", {id}).catch(() => {});
  if (agent.state === "found") localPost("/api/jobs/clear", {id}).catch(() => {});
}
function dismissJob(j) {
  dismissed.add(j.id);
  clearTimeout(fading.get(j.id));
  fading.delete(j.id);
  if (j.state !== "queued" && j.state !== "running") clearJob(j.id);
  renderJobs(lastJobs);
}
function renderJobs(jobs) {
  lastJobs = jobs;
  paintRefresh();
  // Forget ids the server no longer reports, so a re-download shows up again.
  const live = new Set(jobs.map(j => j.id));
  for (const id of [...dismissed]) if (!live.has(id)) dismissed.delete(id);
  for (const [id, t] of [...fading])
    if (!live.has(id)) { clearTimeout(t); fading.delete(id); }
  // A clean download announces itself and then gets out of the way on its own.
  // Failures stay put: they carry a message worth reading.
  for (const j of jobs)
    if (j.state === "done" && !dismissed.has(j.id) && !fading.has(j.id))
      fading.set(j.id, setTimeout(() => dismissJob(j), AUTO_DISMISS_MS));
  // A job dismissed while running is reaped once it settles.
  for (const j of jobs)
    if (dismissed.has(j.id) && j.state !== "queued" && j.state !== "running")
      clearJob(j.id);

  // A source that has just finished cataloguing is the view you asked for.
  const waited = pendingSource && jobs.find(j => j.id === pendingSource);
  if (waited && waited.state === "done" && waited.result) {
    pendingSource = null;
    state.source = waited.result.source_id;
    state.collection = state.topic = "";
    refresh({push: true});
  } else if (waited && waited.state === "error") {
    pendingSource = null;
  }

  const box = $("#jobs");
  box.innerHTML = "";
  const shown = jobs.filter(j => !dismissed.has(j.id));
  if (shown.length > 1) {
    const all = document.createElement("button");
    all.className = "clearall";
    all.textContent = `Dismiss all (${shown.length})`;
    all.title = "Close every card (downloads in progress keep running)";
    all.onclick = () => shown.forEach(dismissJob);
    box.appendChild(all);
  }
  for (const j of shown) {
    const el = document.createElement("div");
    el.className = "job" + (j.state === "error" ? " error" : "");
    const pct = Math.round(100 * (j.fraction || 0));
    el.innerHTML = `<button class="x" title="Dismiss">✕</button>
      <div class="t"></div><div class="d"></div>
      <div class="track"><i style="width:${pct}%"></i></div>`;
    el.querySelector(".t").textContent =
      j.kind === "source" ? `＋ ${j.title}` : j.kind === "refresh" ? `↻ ${j.title}` : j.title;
    el.querySelector(".d").textContent =
      j.state === "error" ? j.error : (j.state === "done" ? "done" : j.detail);
    el.querySelector(".x").onclick = e => { e.stopPropagation(); dismissJob(j); };
    box.appendChild(el);
  }
  const busy = jobs.some(j => j.state === "queued" || j.state === "running");
  clearInterval(jobTimer);
  if (busy) jobTimer = setInterval(pollJobs, 1200);
}
function dismissAllJobs() {
  lastJobs.filter(j => !dismissed.has(j.id)).forEach(dismissJob);
}
async function pollJobs() {
  const d = await api("/api/jobs");
  // The server's cards, plus this computer's downloads.
  if (agent.state === "found") {
    const mine = await local("/api/jobs").catch(() => ({jobs: []}));
    const seen = new Set(d.jobs.map(j => j.id));
    d.jobs = d.jobs.concat(mine.jobs.filter(j => !seen.has(j.id)));
  }
  const wasBusy = d.jobs.some(j => j.state === "queued" || j.state === "running");
  renderJobs(d.jobs);
  if (!wasBusy) refresh();
}

/* ---- filters ---- */
let debounce = null;
$("#q").addEventListener("input", e => {
  state.q = e.target.value.trim();
  clearTimeout(debounce); debounce = setTimeout(refresh, 220);
});
$("#sort").addEventListener("change", async e => {
  // Persisted against the view you were looking at when you chose it.
  if (e.target.value === "shuffle") shuffleSeed = newSeed();
  await post("/api/sort", {sort: e.target.value, source: state.source || null,
                           collection: state.collection || null});
  refresh();
});
function toggle(id, key) {
  const b = $(id);
  b.onclick = () => {
    const on = b.getAttribute("aria-pressed") === "true";
    b.setAttribute("aria-pressed", String(!on));
    if (key === "have") state.have = on ? null : true; else state[key] = !on;
    refresh();
  };
}
toggle("#f-have", "have");
$("#f-have").hidden = !ON_DEVICE;
toggle("#f-starred", "starred"); toggle("#f-unwatched", "unwatched");
toggle("#f-hidden", "hidden");

function restoreFromUrl() {
  const p = new URLSearchParams(location.search);
  state.q = p.get("q") || "";
  state.source = p.get("source") || "";
  state.collection = p.get("collection") || "";
  state.topic = p.get("topic") || "";
  state.have = ON_DEVICE && p.has("have") ? p.get("have") === "1" : null;
  state.starred = p.get("starred") === "1";
  state.unwatched = p.get("unwatched") === "1";
  state.hidden = p.get("hidden") === "1";
  state.all = p.get("all") === "1";
  $("#q").value = state.q;
  $("#f-have").setAttribute("aria-pressed", String(state.have === true));
  for (const [id, on] of [["#f-starred", state.starred],
                          ["#f-unwatched", state.unwatched],
                          ["#f-hidden", state.hidden]])
    $(id).setAttribute("aria-pressed", String(on));
}
restoreFromUrl();
cuPoll();
// Back and forward move between views rather than out of the library.
addEventListener("popstate", () => { restoreFromUrl(); refresh(); });

refresh();
// The page shows at once, streaming; once this computer's agent answers,
// it shows again with what is on disk and the download menus.
findAgent().then(() => {
  resumePlaying();
  if (agent.state !== "found") {
    $("#dlcfg").textContent = "⬇ set up downloads";
    $("#dlcfg").title = "This computer has no Flamingo helper yet: set it up to download";
    return;
  }
  $("#f-have").hidden = false;
  restoreFromUrl();
  refresh();
  pollJobs().catch(() => {});
});
