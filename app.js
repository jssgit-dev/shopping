// Recipe Planner phone checklist.
//
// The list arrives in the link after "#" (never sent to any server), packed by
// recipeplanner/phone.py: compact JSON, raw deflate, base64url. It is kept in this
// phone's storage with the ticks, so the page works offline at the store.
// The link may also hold the meal plan for the list's days, shown on the Meal plan tab.
// "Sync plan to phone" in Recipe Planner uploads plan.json next to this page: the meals from
// 2 days ago to 7 days ahead, locked with the recipe book's passphrase. The Meal plan tab
// shows whichever plan is newer, the synced one or the list's.
// "Sync list to phone" uploads list.json the same way: the shopping list, locked with the same
// passphrase. It replaces the phone's list like a scanned link; an older one asks first.
// The Recipes tab reads recipes.json, saved by Recipe Planner and uploaded next to this
// page. It is locked with a passphrase (recipeplanner/recipe_book.py); the page unlocks it
// here and keeps it on the phone. That file, plan.json and list.json are the page's only
// network calls besides its own files.
// Items typed in on the phone stay on the phone: they are never sent back to Recipe Planner.
"use strict";

const FORMAT_VERSION = 1;
const LIST_KEY = "rp.list";
const TICKS_KEY = "rp.ticks";
const TAB_KEY = "rp.tab";
const BOOK_KEY = "rp.book";      // the unlocked recipe book: {v, at, r: [recipe, ...], iv}
const PASS_KEY = "rp.bookpass";  // its passphrase, so a newer book unlocks by itself
const BOOK_FILE = "recipes.json";
const ADDED_KEY = "rp.added";    // items added on the phone: [{id, section, text, done}]
const AISLE_KEY = "rp.aisle";    // the section last picked for an added item
const PLAN_FILE = "plan.json";
const PLAN_KEY = "rp.plan";      // the synced meal plan, unlocked: {v, at, p, iv}
const LIST_FILE = "list.json";
const LIST_IV_KEY = "rp.listiv"; // the list.json last taken or turned down (its iv is new each upload)
// Recipe Planner's starting store sections, offered for added items besides the list's own.
const STORE_SECTIONS = ["Produce", "Meat and Seafood", "Dairy and Eggs", "Bakery", "Pantry", "Frozen", "Other"];
const TABS = [["tab-list", "list"], ["tab-meals", "meals"], ["tab-recipes", "recipes"]];

let tab = "list";      // the tab showing: "list", "meals" or "recipes"
let listCount = "";    // the header line for each tab
let mealsCount = "";
let anyTicked = false;
let listDays = "";     // "For Mon, Dec 14 – …" and "Sent from …" under the header, per tab
let listSent = "";
let planDays = "";
let planSent = "";
let planStatus = "";   // "" or "locked": plan.json is there, but this phone's passphrase doesn't open it
let planChecked = false;
let listStatus = "";   // "" or "locked": list.json is there, but this phone's passphrase doesn't open it
let listChecked = false;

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
  takeList(list);
  localStorage.removeItem(TAB_KEY);  // a new list opens on the shopping list
  return "";
}

// Keep a new list, scanned or synced. Ticks are kept for unchanged items when it's the same trip.
function takeList(list) {
  const old = load(LIST_KEY);
  const oldTicks = load(TICKS_KEY);
  let ticks = [];
  if (old && oldTicks && oldTicks.id === list.id) {
    const keep = new Set(itemKeys(list).flat());
    ticks = oldTicks.keys.filter((k) => keep.has(k));
  }
  if (!old || old.id !== list.id) {
    // A new trip: items added on the phone and already bought go; the rest carry over.
    save(ADDED_KEY, addedItems().filter((item) => !item.done));
  }
  save(LIST_KEY, list);
  save(TICKS_KEY, { id: list.id, keys: ticks });
}

// Look for a newer list.json. The phone's list stays as it is whatever happens here.
async function checkList() {
  if (listChecked) return;
  listChecked = true;
  let envelope;
  try {
    const response = await fetch(LIST_FILE, { cache: "no-store" });
    if (!response.ok) return;
    envelope = await response.json();
  } catch (e) {
    return;  // offline: keep the phone's list
  }
  if (!envelope || typeof envelope.v !== "number" || envelope.v > FORMAT_VERSION || !envelope.data) return;
  if (localStorage.getItem(LIST_IV_KEY) === envelope.iv && listStatus !== "locked") return;
  let list;
  try {
    const passphrase = localStorage.getItem(PASS_KEY);
    if (!passphrase) throw new Error("no passphrase yet");
    list = await unlockFile(envelope, passphrase);
  } catch (e) {
    listStatus = "locked";
    renderList();
    return;
  }
  const wasLocked = listStatus === "locked";
  listStatus = "";
  let taken = false;
  if (list && typeof list.v === "number" && list.v <= FORMAT_VERSION && Array.isArray(list.s)) {
    const old = load(LIST_KEY);
    const same = old && old.id === list.id && old.at === list.at;
    const older = old && old.at && list.at && list.at < old.at;
    taken = !same && (!older || confirm(`The synced list (${sentText(list.at).replace("Sent from Recipe Planner ", "")}) ` +
                                        "is older than the list on your phone. Replace it?"));
    if (taken) takeList({ ...list, synced: true });
    localStorage.setItem(LIST_IV_KEY, envelope.iv);  // don't ask again about this upload
  }
  // Redraw only when something changed, so a half-typed item isn't lost.
  if (taken) render();
  else if (wasLocked) renderList();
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

// The plan to show: the synced plan.json or the plan that came with the list, whichever was
// sent last. {days, synced, at, t}, or null when there's neither.
function currentPlan(list) {
  const synced = load(PLAN_KEY);
  const fromList = list && Array.isArray(list.p) ? list : null;
  const pick = synced && (!fromList || (synced.at || "") > (fromList.at || "")) ? synced : fromList;
  const days = pick && planOf(pick);
  if (!days) return null;
  return { days, synced: pick === synced, at: pick.at || "", t: pick === synced ? "" : pick.t || "" };
}

// Fills the Meal plan tab. Returns whether it has anything to show.
function renderPlan() {
  const plan = currentPlan(load(LIST_KEY));
  $("meals").textContent = "";
  mealsCount = "";
  if (planStatus === "locked") {
    $("meals").append(note("Your synced meal plan is locked. Open Recipes and unlock the recipe book with the " +
                           "passphrase you chose in Recipe Planner; the plan opens with it."));
  }
  if (plan) renderMeals(plan.days);
  planDays = plan && plan.t ? `For ${plan.t}` : "";
  planSent = !plan || !plan.at ? "" : plan.synced ? sentText(plan.at).replace("Sent from", "Synced from") : sentText(plan.at);
  const any = !!plan || planStatus === "locked";
  $("tab-meals").hidden = !any;
  return any;
}

// Look for a newer plan.json. The saved plan stays usable whatever happens here.
async function checkPlan() {
  if (planChecked) return;
  planChecked = true;
  let envelope;
  try {
    const response = await fetch(PLAN_FILE, { cache: "no-store" });
    if (!response.ok) return;
    envelope = await response.json();
  } catch (e) {
    return;  // offline: keep the saved plan
  }
  if (!envelope || typeof envelope.v !== "number" || envelope.v > FORMAT_VERSION || !envelope.data) return;
  const had = load(PLAN_KEY);
  if (had && had.iv === envelope.iv && planStatus !== "locked") return;
  const passphrase = localStorage.getItem(PASS_KEY);
  try {
    if (!passphrase) throw new Error("no passphrase yet");
    const plan = await unlockFile(envelope, passphrase);
    if (!plan || !Array.isArray(plan.p)) return;
    save(PLAN_KEY, { ...plan, iv: envelope.iv });
    planStatus = "";
  } catch (e) {
    planStatus = "locked";
  }
  if (!renderPlan() && tab === "meals") showTab("list");
  else updateHeader();
}

function updateHeader() {
  $("title").textContent = { list: "Shopping list", meals: "Meal plan", recipes: "Recipes" }[tab];
  $("count").textContent = { list: listCount, meals: mealsCount, recipes: recipesCount }[tab];
  $("clear").hidden = tab !== "list" || !anyTicked;
  // The days and sent time belong to the list or the plan, not the recipes.
  const days = { list: listDays, meals: planDays, recipes: "" }[tab];
  const sent = { list: listSent, meals: planSent, recipes: "" }[tab];
  $("days").textContent = days;
  $("days").hidden = !days;
  $("sent").textContent = sent;
  $("sent").hidden = !sent;
}

function showTab(name) {
  tab = name;
  for (const [button, panel] of TABS) {
    $(button).setAttribute("aria-selected", String(panel === name));
    $(panel).hidden = panel !== name;
  }
  if (name === "recipes") checkBook();
  holdScreen(name === "recipes" && openRecipe >= 0 && !!load(BOOK_KEY));
  updateHeader();
}

// ---- Items added on the phone

function addedItems() {
  const items = load(ADDED_KEY);
  return Array.isArray(items) ? items.filter((i) => i && typeof i.text === "string" && typeof i.section === "string") : [];
}

function changeAdded(change) {
  const items = addedItems();
  change(items);
  save(ADDED_KEY, items);
}

// The list's sections first, then the usual store sections it doesn't have.
function aisles(list) {
  const names = list ? list.s.map(([name]) => name) : [];
  return [...names, ...STORE_SECTIONS.filter((name) => !names.includes(name))];
}

function addForm(list) {
  const form = document.createElement("form");
  form.className = "add";
  const row = document.createElement("div");
  row.className = "add-row";
  const input = document.createElement("input");
  input.id = "add-text";
  input.type = "text";
  input.placeholder = "Add an item";
  input.setAttribute("aria-label", "Item to add");
  input.maxLength = 200;
  input.autocomplete = "off";
  input.enterKeyHint = "done";
  const button = document.createElement("button");
  button.type = "submit";
  button.textContent = "Add";
  row.append(input, button);
  const where = document.createElement("label");
  where.className = "add-where";
  const pick = document.createElement("select");
  pick.id = "add-section";
  const choices = aisles(list);
  for (const name of choices) pick.append(new Option(name, name));
  const last = localStorage.getItem(AISLE_KEY);
  pick.value = choices.includes(last) ? last : "Other";
  pick.addEventListener("change", () => localStorage.setItem(AISLE_KEY, pick.value));
  where.append("in ", pick);
  form.append(row, where);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = input.value.trim().replace(/\s+/g, " ");
    if (!text) return;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    changeAdded((items) => items.push({ id, section: pick.value, text, done: false }));
    renderList();
    $("add-text").focus();
  });
  return form;
}

function addedRow(item) {
  const row = document.createElement("div");
  row.className = "item added";
  row.classList.toggle("done", item.done);
  const label = document.createElement("label");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = item.done;
  const span = document.createElement("span");
  span.textContent = item.text;
  box.addEventListener("change", () => {
    changeAdded((items) => items.forEach((i) => { if (i.id === item.id) i.done = box.checked; }));
    row.classList.toggle("done", box.checked);
    updateCounts();
  });
  label.append(box, span);
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "remove";
  remove.textContent = "×";
  remove.setAttribute("aria-label", `Remove ${item.text}`);
  remove.addEventListener("click", () => {
    changeAdded((items) => { const at = items.findIndex((i) => i.id === item.id); if (at >= 0) items.splice(at, 1); });
    renderList();
  });
  row.append(label, remove);
  return row;
}

function sectionBox(name) {
  const box = document.createElement("section");
  box.className = "section";
  const head = document.createElement("h2");
  const title = document.createElement("span");
  title.textContent = name;
  const left = document.createElement("span");
  left.className = "left";
  head.append(title, left);
  box.append(head);
  return box;
}

// The shopping list panel: the add box, then each section with the list's items and the phone's.
function renderList() {
  const list = load(LIST_KEY);
  const root = $("list");
  root.textContent = "";
  const added = addedItems();
  if (!list && !added.length) {
    const none = document.createElement("p");
    none.className = "message";
    none.textContent = "No list yet. In Recipe Planner, open the Shopping List tab and click “Sync list to " +
                       "phone”, then open this page again. You can also add items here yourself.";
    root.append(none);
  }
  if (listStatus === "locked") {
    root.append(note("A synced shopping list is waiting, locked. Open Recipes and unlock the recipe book with " +
                     "the passphrase you chose in Recipe Planner; the list opens with it."));
  }
  root.append(addForm(list));

  const stored = list && load(TICKS_KEY);
  const ticks = new Set(stored && stored.id === list.id ? stored.keys : []);
  const keys = list ? itemKeys(list) : [];
  const sections = list ? list.s.map(([name, items], si) => [name, items, keys[si]]) : [];
  const order = aisles(list);
  for (const item of added) {
    if (!sections.some(([name]) => name === item.section)) sections.push([item.section, [], []]);
  }
  const rank = (name) => (order.includes(name) ? order.indexOf(name) : order.length);
  sections.sort((a, b) => rank(a[0]) - rank(b[0]));

  for (const [name, items, itemKeysHere] of sections) {
    const box = sectionBox(name);
    items.forEach((text, ii) => {
      const key = itemKeysHere[ii];
      const label = document.createElement("label");
      label.className = "item";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = ticks.has(key);
      const span = document.createElement("span");
      span.textContent = text;
      label.classList.toggle("done", check.checked);
      check.addEventListener("change", () => {
        const now = load(TICKS_KEY) || { id: list.id, keys: [] };
        const set = new Set(now.id === list.id ? now.keys : []);
        if (check.checked) set.add(key);
        else set.delete(key);
        save(TICKS_KEY, { id: list.id, keys: [...set] });
        label.classList.toggle("done", check.checked);
        updateCounts();
      });
      label.append(check, span);
      box.append(label);
    });
    for (const item of added) if (item.section === name) box.append(addedRow(item));
    root.append(box);
  }
  updateCounts();
}

function render() {
  const list = load(LIST_KEY);
  renderRecipes();
  renderList();
  listDays = list && list.t ? `For ${list.t}` : "";
  listSent = !list || !list.at ? "" : list.synced ? sentText(list.at).replace("Sent from", "Synced from") : sentText(list.at);
  const plan = renderPlan();
  const saved = localStorage.getItem(TAB_KEY);
  showTab(saved === "recipes" || (saved === "meals" && plan) ? saved : "list");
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

// ---- Recipes tab

let recipesCount = "";
let bookStatus = "";     // "", "checking", "missing", "offline", "locked", "newer" or "broken"
let bookChecked = false; // recipes.json is looked for once each time the page opens
let lockedBook = null;   // the envelope waiting for its passphrase
let openRecipe = history.state && Number.isInteger(history.state.recipe) ? history.state.recipe : -1;
let searchText = "";
let listScroll = 0;
let wakeLock = null;

const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

// The reverse of recipe_book.lock: PBKDF2-SHA256 key, AES-256-GCM, raw deflate, JSON.
// Used for recipes.json and plan.json.
async function unlockFile(envelope, passphrase) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: bytes(envelope.salt), iterations: envelope.iter },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const packed = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(envelope.iv) }, key, bytes(envelope.data));
  const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return JSON.parse(await new Response(stream).text());
}

async function unlockBook(envelope, passphrase) {
  const book = await unlockFile(envelope, passphrase);
  if (!book || !Array.isArray(book.r)) throw new Error("not a recipe book");
  return book;
}

// iv is new with every save in Recipe Planner, so it tells whether recipes.json changed.
function keepBook(book, envelope, passphrase) {
  try {
    save(BOOK_KEY, { ...book, iv: envelope.iv });
    localStorage.setItem(PASS_KEY, passphrase);
  } catch (e) {
    bookStatus = "broken";
    return;
  }
  bookStatus = "";
  lockedBook = null;
  renderRecipes();
  if (planStatus === "locked") {  // the plan and the list are locked with the same passphrase
    planChecked = false;
    checkPlan();
  }
  if (listStatus === "locked") {
    listChecked = false;
    checkList();
  }
}

// Look for a newer recipes.json. The saved book stays usable whatever happens here.
async function checkBook() {
  if (bookChecked) return;
  bookChecked = true;
  const had = load(BOOK_KEY);
  bookStatus = "checking";
  if (!had) renderRecipes();
  let envelope;
  try {
    const response = await fetch(BOOK_FILE, { cache: "no-store" });
    if (response.status === 404) {
      bookStatus = had ? "" : "missing";
      renderRecipes();
      return;
    }
    envelope = await response.json();
  } catch (e) {
    bookStatus = had ? "" : "offline";
    renderRecipes();
    return;
  }
  if (!envelope || typeof envelope.v !== "number" || !envelope.data) {
    bookStatus = had ? "" : "broken";
  } else if (envelope.v > FORMAT_VERSION) {
    bookStatus = "newer";
  } else if (had && had.iv === envelope.iv) {
    bookStatus = "";
  } else {
    const passphrase = localStorage.getItem(PASS_KEY);
    if (passphrase) {
      try {
        keepBook(await unlockBook(envelope, passphrase), envelope, passphrase);
        return;
      } catch (e) {
        // locked with a new passphrase: ask for it
      }
    }
    lockedBook = envelope;
    bookStatus = "locked";
  }
  renderRecipes();
}

function note(text) {
  const p = document.createElement("p");
  p.className = "message";
  p.textContent = text;
  return p;
}

function unlockForm(hadBook) {
  const form = document.createElement("form");
  form.className = "unlock";
  const label = document.createElement("label");
  label.htmlFor = "passphrase";
  label.textContent = hadBook
    ? "There's a newer recipe book, locked with a different passphrase. Enter the passphrase you chose in Recipe Planner."
    : "Your recipe book is locked. Enter the passphrase you chose in Recipe Planner (Recipes, “Phone recipe book”).";
  const input = document.createElement("input");
  input.id = "passphrase";
  input.type = "password";
  input.autocomplete = "current-password";
  input.required = true;
  const button = document.createElement("button");
  button.type = "submit";
  button.textContent = "Unlock";
  const error = document.createElement("p");
  error.className = "error";
  error.setAttribute("aria-live", "polite");
  form.append(label, input, button, error);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    button.textContent = "Unlocking…";
    error.textContent = "";
    try {
      keepBook(await unlockBook(lockedBook, input.value), lockedBook, input.value);
    } catch (e) {
      error.textContent = "That passphrase didn't open the recipe book. Check it in Recipe Planner and try again.";
      button.disabled = false;
      button.textContent = "Unlock";
      input.select();
    }
  });
  return form;
}

const fold = (text) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

function matches(recipe, words) {
  const text = fold([recipe.n, ...(recipe.t || []), ...(recipe.i || [])].join("\n"));
  return words.every((w) => text.includes(w));
}

function recipeLine(recipe, index) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "recipe-row";
  const name = document.createElement("span");
  name.className = "recipe-name";
  name.textContent = (recipe.f ? "★ " : "") + recipe.n;
  row.append(name);
  if (recipe.t && recipe.t.length) {
    const tags = document.createElement("span");
    tags.className = "recipe-tags";
    tags.textContent = recipe.t.join(" · ");
    row.append(tags);
  }
  row.addEventListener("click", () => {
    listScroll = window.scrollY;
    history.pushState({ recipe: index }, "");
    showRecipe(index);
  });
  return row;
}

function fillList(book, box) {
  const words = fold(searchText).split(/\s+/).filter(Boolean);
  box.textContent = "";
  let shown = 0;
  book.r.forEach((recipe, index) => {
    if (words.length && !matches(recipe, words)) return;
    box.append(recipeLine(recipe, index));
    shown += 1;
  });
  if (!shown) box.append(note(`No recipes match “${searchText.trim()}”.`));
  const n = book.r.length;
  recipesCount = words.length ? `${shown} of ${n} recipes` : `${n} recipe${n === 1 ? "" : "s"}`;
  updateHeader();
}

function section(title, list) {
  const box = document.createElement("section");
  const head = document.createElement("h3");
  head.textContent = title;
  box.append(head, list);
  return box;
}

function recipeView(recipe) {
  const box = document.createElement("article");
  box.className = "recipe";
  const back = document.createElement("button");
  back.type = "button";
  back.className = "back";
  back.textContent = "‹ All recipes";
  back.addEventListener("click", () => history.back());
  const title = document.createElement("h2");
  title.textContent = (recipe.f ? "★ " : "") + recipe.n;
  box.append(back, title);
  const meta = [recipe.y ? `Serves ${recipe.y}` : "", (recipe.t || []).join(" · ")].filter(Boolean).join("  ·  ");
  if (meta) {
    const p = document.createElement("p");
    p.className = "recipe-meta";
    p.textContent = meta;
    box.append(p);
  }
  if (recipe.i && recipe.i.length) {
    const ul = document.createElement("ul");
    for (const line of recipe.i) {
      const li = document.createElement("li");
      li.textContent = line;
      ul.append(li);
    }
    box.append(section("Ingredients", ul));
  }
  if (recipe.s && recipe.s.length) {
    const ol = document.createElement("ol");
    for (const step of recipe.s) {
      const li = document.createElement("li");
      li.textContent = step;
      ol.append(li);
    }
    box.append(section("Steps", ol));
  }
  if (recipe.no) {
    const p = document.createElement("p");
    p.className = "recipe-notes";
    p.textContent = recipe.no;
    box.append(section("Notes", p));
  }
  if (recipe.u) {
    const p = document.createElement("p");
    p.className = "recipe-source";
    const a = document.createElement("a");
    a.href = recipe.u;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    try {
      a.textContent = new URL(recipe.u).hostname.replace(/^www\./, "");
    } catch (e) {
      a.textContent = recipe.u;
    }
    p.append("From ", a);
    box.append(p);
  }
  return box;
}

// Keep the screen on while a recipe is open (where the phone allows it).
async function holdScreen(on) {
  try {
    if (on && !wakeLock && "wakeLock" in navigator && document.visibilityState === "visible") {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (e) {
    wakeLock = null;
  }
}

function showRecipe(index) {
  const going = index !== openRecipe;
  openRecipe = index;
  renderRecipes();
  if (going) window.scrollTo(0, index >= 0 ? 0 : listScroll);
}

function renderRecipes() {
  const root = $("recipes");
  root.textContent = "";
  const book = load(BOOK_KEY);
  if (bookStatus === "locked") root.append(unlockForm(!!book));
  if (bookStatus === "newer") {
    root.append(note("This recipe book came from a newer Recipe Planner. Close this page and open it again to update it."));
  }
  if (bookStatus === "broken") {
    root.append(note(book
      ? "The newer recipe book couldn't be saved on this phone. The one shown is the last one saved."
      : "The recipe book couldn't be read. Save it again from Recipe Planner and upload it next to this page."));
  }
  const recipe = book && openRecipe >= 0 ? book.r[openRecipe] : null;
  holdScreen(!!recipe && tab === "recipes");
  if (!book) {
    recipesCount = "";
    const text = {
      checking: "Looking for your recipe book…",
      missing: "No recipe book yet. In Recipe Planner, open Recipes, click “Phone recipe book”, save the file " +
               "and upload it next to this page on GitHub.",
      offline: "The recipe book hasn't been loaded on this phone yet, and the page can't reach the internet. " +
               "Try again when you have a signal.",
    }[bookStatus];
    if (text) root.append(note(text));
    updateHeader();
    return;
  }
  if (recipe) {
    root.append(recipeView(recipe));
    const n = book.r.length;
    recipesCount = `${n} recipe${n === 1 ? "" : "s"}`;
    updateHeader();
    return;
  }
  const search = document.createElement("input");
  search.type = "search";
  search.className = "search";
  search.placeholder = "Search titles, tags and ingredients";
  search.setAttribute("aria-label", "Search recipes");
  search.value = searchText;
  const box = document.createElement("div");
  box.className = "recipe-list";
  search.addEventListener("input", () => {
    searchText = search.value;
    fillList(book, box);
  });
  const foot = document.createElement("p");
  foot.className = "sent";
  foot.textContent = book.at ? sentText(book.at).replace("Sent from", "Saved in") + ". " : "";
  const forget = document.createElement("button");
  forget.type = "button";
  forget.className = "link";
  forget.textContent = "Remove from this phone";
  forget.addEventListener("click", () => {
    if (!confirm("Remove the recipe book and its passphrase from this phone? You can unlock it again later.")) return;
    localStorage.removeItem(BOOK_KEY);
    localStorage.removeItem(PASS_KEY);
    bookChecked = false;
    checkBook();
    renderRecipes();
  });
  foot.append(forget);
  root.append(search, box, foot);
  fillList(book, box);
}

window.addEventListener("popstate", (event) => {
  const index = event.state && Number.isInteger(event.state.recipe) ? event.state.recipe : -1;
  showRecipe(index);
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  holdScreen(tab === "recipes" && openRecipe >= 0);
  planChecked = false;  // coming back to the page: look for a newer synced plan and list
  listChecked = false;
  checkPlan();
  checkList();
});

for (const [button, name] of TABS) {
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
  changeAdded((items) => items.forEach((i) => { i.done = false; }));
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
  checkPlan();
  checkList();
}

window.addEventListener("hashchange", start);
window.addEventListener("storage", render);  // another tab changed the list or ticks
start();

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
