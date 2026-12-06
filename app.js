// Recipe Planner phone checklist.
//
// The list arrives in the link after "#" (never sent to any server), packed by
// recipeplanner/phone.py: compact JSON, raw deflate, base64url. It is kept in this
// phone's storage with the ticks, so the page works offline at the store.
// The link may also hold the meal plan for the list's days, shown on the Meal plan tab.
// This page makes no network calls of its own.
"use strict";

const FORMAT_VERSION = 1;
const LIST_KEY = "rp.list";
const TICKS_KEY = "rp.ticks";
const TAB_KEY = "rp.tab";

let tab = "list";      // the tab showing: "list" or "meals"
let listCount = "";    // the header line for each tab
let mealsCount = "";
let anyTicked = false;

const $ = (id) => document.getElementById(id);

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch (e) {
    return null;
  }
}

function save(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

async function decodeList(text) {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return JSON.parse(await new Response(stream).text());
}

// One key per item: its section, its text and which copy of that text it is.
function itemKeys(list) {
  const keys = [];
  for (const [section, items] of list.s) {
    const seen = {};
    const row = [];
    for (const text of items) {
      seen[text] = (seen[text] || 0) + 1;
      row.push(section + "\n" + text + "\n" + seen[text]);
    }
    keys.push(row);
  }
  return keys;
}

function sentText(at) {
  const d = new Date(at);
  if (isNaN(d)) return "";
  const day = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `Sent from Recipe Planner ${day} at ${time}`;
}

function showMessage(text) {
  const box = $("message");
  box.textContent = text;
  box.hidden = !text;
}

// A new list from the link. Ticks are kept for unchanged items when it's the same trip.
async function receive(hash) {
  let list;
  try {
    list = await decodeList(hash);
  } catch (e) {
    return "This link didn't contain a shopping list the page could read. Send the list again from Recipe Planner.";
  }
  if (!list || typeof list.v !== "number" || list.v > FORMAT_VERSION) {
    return "This list came from a newer Recipe Planner. Close this page and open it again to update it, then scan the code again.";
  }
  if (!Array.isArray(list.s)) {
    return "This link didn't contain a shopping list the page could read. Send the list again from Recipe Planner.";
  }
  const old = load(LIST_KEY);
  if (old && old.at && list.at && list.at < old.at && old.id !== list.id) {
    if (!confirm("This list is older than the one already on your phone. Replace it?")) return "";
  }
  const oldTicks = load(TICKS_KEY);
  let ticks = [];
  if (old && oldTicks && oldTicks.id === list.id) {
    const keep = new Set(itemKeys(list).flat());
    ticks = oldTicks.keys.filter((k) => keep.has(k));
  }
  save(LIST_KEY, list);
  save(TICKS_KEY, { id: list.id, keys: ticks });
  localStorage.removeItem(TAB_KEY);  // a new list opens on the shopping list
  return "";
}

// The meal plan from the link, [[YYYY-MM-DD, [[meal, [text, ...]], ...]], ...], as
// [{date, meals}], or null when the link had none (lists sent before it was added).
function planOf(list) {
  if (!Array.isArray(list.p)) return null;
  const days = [];
  for (const entry of list.p) {
    const parts = Array.isArray(entry) && typeof entry[0] === "string" ? entry[0].split("-").map(Number) : [];
    if (parts.length !== 3 || parts.some(isNaN)) continue;
    const meals = Array.isArray(entry[1]) ? entry[1].filter((m) => Array.isArray(m) && Array.isArray(m[1])) : [];
    days.push({ date: new Date(parts[0], parts[1] - 1, parts[2]), meals });  // local midnight, not UTC
  }
  return days.length ? days : null;
}

function renderMeals(plan) {
  const root = $("meals");
  const today = new Date().toDateString();
  let count = 0;
  for (const day of plan) {
    const box = document.createElement("section");
    box.className = "day";
    const head = document.createElement("h2");
    const name = document.createElement("span");
    name.textContent = day.date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
    head.append(name);
    if (day.date.toDateString() === today) {
      box.classList.add("today");
      const tag = document.createElement("span");
      tag.className = "tag";
      tag.textContent = "Today";
      head.append(tag);
    }
    box.append(head);
    for (const [meal, items] of day.meals) {
      if (!items.length) continue;
      count += 1;
      const row = document.createElement("div");
      row.className = "meal";
      const label = document.createElement("span");
      label.className = "meal-name";
      label.textContent = meal;
      const names = document.createElement("ul");
      for (const text of items) {
        const li = document.createElement("li");
        li.textContent = text;
        names.append(li);
      }
      row.append(label, names);
      box.append(row);
    }
    if (!box.querySelector(".meal")) {
      const none = document.createElement("p");
      none.className = "nothing";
      none.textContent = "Nothing planned";
      box.append(none);
    }
    root.append(box);
  }
  const n = plan.length;
  mealsCount = `${n} day${n === 1 ? "" : "s"} · ${count} meal${count === 1 ? "" : "s"}`;
}

function updateHeader() {
  const meals = tab === "meals";
  $("title").textContent = meals ? "Meal plan" : "Shopping list";
  $("count").textContent = meals ? mealsCount : listCount;
  $("clear").hidden = meals || !anyTicked;
}

function showTab(name) {
  tab = name;
  for (const [button, panel] of [["tab-list", "list"], ["tab-meals", "meals"]]) {
    $(button).setAttribute("aria-selected", String(panel === name));
    $(panel).hidden = panel !== name;
  }
  updateHeader();
}

function render() {
  const list = load(LIST_KEY);
  const root = $("list");
  root.textContent = "";
  $("meals").textContent = "";
  listCount = mealsCount = "";
  anyTicked = false;
  if (!list) {
    $("days").hidden = true;
    $("sent").hidden = true;
    $("tabs").hidden = true;
    showTab("list");
    if ($("message").hidden) {
      showMessage("No list yet. In Recipe Planner, open the Shopping List tab, click “Send to phone”, " +
                  "and point your phone's camera at the code.");
    }
    return;
  }
  const stored = load(TICKS_KEY);
  const ticks = new Set(stored && stored.id === list.id ? stored.keys : []);
  const keys = itemKeys(list);

  $("days").textContent = list.t ? `For ${list.t}` : "";
  $("days").hidden = !list.t;
  $("sent").textContent = sentText(list.at);
  $("sent").hidden = !list.at;

  list.s.forEach(([section, items], si) => {
    const box = document.createElement("section");
    box.className = "section";
    const head = document.createElement("h2");
    const name = document.createElement("span");
    name.textContent = section;
    const left = document.createElement("span");
    left.className = "left";
    head.append(name, left);
    box.append(head);
    items.forEach((text, ii) => {
      const key = keys[si][ii];
      const label = document.createElement("label");
      label.className = "item";
      const box2 = document.createElement("input");
      box2.type = "checkbox";
      box2.checked = ticks.has(key);
      const span = document.createElement("span");
      span.textContent = text;
      label.classList.toggle("done", box2.checked);
      box2.addEventListener("change", () => {
        const now = load(TICKS_KEY) || { id: list.id, keys: [] };
        const set = new Set(now.id === list.id ? now.keys : []);
        if (box2.checked) set.add(key);
        else set.delete(key);
        save(TICKS_KEY, { id: list.id, keys: [...set] });
        label.classList.toggle("done", box2.checked);
        updateCounts();
      });
      label.append(box2, span);
      box.append(label);
    });
    root.append(box);
  });
  updateCounts();

  const plan = planOf(list);
  if (plan) renderMeals(plan);
  $("tabs").hidden = !plan;
  showTab(plan && localStorage.getItem(TAB_KEY) === "meals" ? "meals" : "list");
}

function updateCounts() {
  let total = 0;
  let leftAll = 0;
  for (const box of document.querySelectorAll(".section")) {
    const boxes = box.querySelectorAll("input");
    const left = [...boxes].filter((b) => !b.checked).length;
    total += boxes.length;
    leftAll += left;
    box.querySelector(".left").textContent = left ? `${left} left` : "all done ✓";
    box.classList.toggle("all-done", left === 0);
  }
  listCount = total === 0 ? "The list is empty."
    : leftAll === 0 ? `All ${total} items done ✓`
    : `${leftAll} of ${total} item${total === 1 ? "" : "s"} left`;
  anyTicked = leftAll < total;
  updateHeader();
}

for (const [button, name] of [["tab-list", "list"], ["tab-meals", "meals"]]) {
  $(button).addEventListener("click", () => {
    if (tab === name) return;
    localStorage.setItem(TAB_KEY, name);
    showTab(name);
    window.scrollTo(0, 0);
  });
}

$("clear").addEventListener("click", () => {
  if (!confirm("Untick every item on the list?")) return;
  const list = load(LIST_KEY);
  save(TICKS_KEY, { id: list ? list.id : "", keys: [] });
  render();
});

async function start() {
  const hash = location.hash.slice(1);
  if (hash) {
    showMessage(await receive(hash));
    // Keep the address short, so reloading or adding to the home screen doesn't bring the link back.
    history.replaceState(null, "", location.pathname + location.search);
  }
  render();
}

window.addEventListener("hashchange", start);
window.addEventListener("storage", render);  // another tab changed the list or ticks
start();

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
