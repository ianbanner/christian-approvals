import { decryptPayload } from "./crypto.js";
import { buildDecisionRecord, decisionFileText, decisionPath, formatDecisionTime, noteForDecision } from "./decision.js";

const STORAGE_KEY = "christianApprovals.passcode";
const SECTIONS = [
  {
    id: "long_form",
    title: "Long-form writing",
    blurb: "Essays, articles, and other long drafts.",
  },
  {
    id: "short_form",
    title: "Short form",
    blurb: "Substack Notes, Facebook, LinkedIn.",
  },
  {
    id: "audiences",
    title: "Building audiences",
    blurb: "DMs, replies, comments.",
  },
];

const app = document.querySelector("#app");
const topActions = document.querySelector("#top-actions");
let session = null;
let lastError = "";

async function boot() {
  try {
    const saved = readSavedPasscode();
    if (!saved) {
      showGate("");
      return;
    }
    showBusy("Unlocking with the passcode saved on this device.");
    const ok = await unlock(saved);
    if (!ok) {
      writeSavedPasscode("");
      showGate("The saved passcode did not decrypt the data. Enter it again.");
    }
  } catch (error) {
    showGate("The dashboard could not be opened.");
  }
}

function showGate(message) {
  session = null;
  topActions.replaceChildren();
  const saved = readSavedPasscode();
  const form = el("form", { class: "gate", id: "gate" });
  form.append(
    el("h2", {}, ["Unlock"]),
    el("p", { class: "lede" }, ["Enter the passcode to decrypt the queue on this device."])
  );
  if (saved) {
    form.append(el("p", { class: "hint" }, ["A passcode is saved on this device. Leave the box blank to use it."]));
  }
  const password = el("input", {
    id: "passcode",
    type: "password",
    autocomplete: "off",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
    required: saved ? null : true,
  });
  const remember = el("input", { id: "remember", type: "checkbox" });
  remember.checked = Boolean(saved);
  const error = el("p", { class: "error", role: "alert", hidden: message ? null : true }, [message || ""]);
  const button = el("button", { class: "primary", type: "submit" }, ["Unlock"]);
  const forget = el("button", { class: "ghost", type: "button" }, ["Forget saved passcode"]);
  forget.hidden = !saved;
  form.append(
    el("label", { for: "passcode" }, ["Passcode"]),
    password,
    el("label", { class: "remember", for: "remember" }, [remember, "Remember on this device"]),
    button,
    forget,
    error
  );
  forget.addEventListener("click", () => {
    writeSavedPasscode("");
    showGate("Saved passcode removed from this device.");
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const typed = password.value;
    const passcode = typed || readSavedPasscode();
    if (!passcode) {
      showError(error, "Enter the passcode.");
      return;
    }
    button.disabled = true;
    button.textContent = "Unlocking...";
    await waitForPaint();
    const ok = await unlock(passcode);
    if (!ok) {
      button.disabled = false;
      button.textContent = "Unlock";
      showError(error, sessionError());
      return;
    }
    if (remember.checked) {
      if (!writeSavedPasscode(passcode)) {
        appendNote(app, "This browser did not store the passcode. It will be asked for next time.");
      }
    } else {
      writeSavedPasscode("");
    }
  });
  app.replaceChildren(form);
  password.focus();
}

function sessionError() {
  return lastError || "The dashboard could not be unlocked.";
}

async function unlock(passcode) {
  lastError = "";
  try {
    const response = await fetch(new URL("data.enc.json", import.meta.url), {
      cache: "no-store",
      signal: requestSignal(),
    });
    if (!response.ok) {
      throw new Error("The encrypted data file could not be loaded.");
    }
    const encrypted = await response.json();
    const payload = assertPayload(await decryptPayload(encrypted, passcode));
    const decisions = await loadDecisions(payload.ticks_token, payload.ticks_repo);
    session = { payload, decisions };
    renderDashboard();
    return true;
  } catch (error) {
    lastError = safeMessage(error, passcode);
    session = null;
    return false;
  }
}



function isTodoItem(item) {
  return String(item.card_role || "").toLowerCase() === "todo";
}

function savedDecision(item) {
  if (!session || !session.decisions || !session.decisions.byId) return null;
  return session.decisions.byId.get(item.id) || null;
}

// Missed slot indicator (Ian, 19 Dec 2026): any writing item (long form or short form)
// that is not published and whose scheduled UK post date and time has passed shows "Missed slot".
const MISSED_SLOT_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// Queue status still says scheduled, but these Friday articles are live on How to Hear God.
const LIVE_DESPITE_STATUS = new Set(["SS-ART2", "SS-ART3", "SS-ART4", "SS-ART5"]);
const MISSED_SLOT_DONE_STATUSES = new Set(["published", "rejected", "done", "dismissed", "sent_back", "sent back", "expired", "skipped"]);

function londonOffsetMs(utcMs) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t) => Number((parts.find((p) => p.type === t) || { value: "0" }).value);
  return Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second")) - Math.floor(utcMs / 1000) * 1000;
}

function londonWallToMs(y, mo, d, h, mi, s) {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  return wall - londonOffsetMs(wall - londonOffsetMs(wall));
}

// Returns the scheduled UK slot in ms, or null when no slot is scheduled.
// A date with no time counts as missed once that UK day has ended.
function scheduledSlotMs(schedule) {
  const s = String(schedule || "").trim();
  if (!s) return null;
  if (/as soon as|when you approve|no date|not scheduled|nothing goes out/i.test(s)) return null;
  if (!/^(publishes|for)\b/i.test(s)) return null;
  const m = s.match(/\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{4})\b/i);
  if (!m) return null;
  const day = Number(m[1]);
  const month = MISSED_SLOT_MONTHS[m[2].toLowerCase()];
  const year = Number(m[3]);
  const rest = s.slice((m.index || 0) + m[0].length);
  const t = rest.match(/\b(\d{1,2}):(\d{2})\b/);
  if (t) return londonWallToMs(year, month, day, Number(t[1]), Number(t[2]), 0);
  if (/\bmorning\b/i.test(rest)) return londonWallToMs(year, month, day, 12, 0, 0);
  if (/\bafternoon\b/i.test(rest)) return londonWallToMs(year, month, day, 17, 0, 0);
  if (/\bevening\b/i.test(rest)) return londonWallToMs(year, month, day, 21, 0, 0);
  return londonWallToMs(year, month, day, 23, 59, 59);
}

function isWritingItem(item) {
  const section = String(item.section || "").toLowerCase();
  return section === "long_form" || section === "short_form";
}

function missedSlot(item, now, inAudit) {
  if (!item || inAudit) return false;
  if (!isWritingItem(item)) return false;
  const status = String(item.status || "").toLowerCase();
  if (MISSED_SLOT_DONE_STATUSES.has(status)) return false;
  if (item.published_at) return false;
  if (LIVE_DESPITE_STATUS.has(String(item.id || ""))) return false;
  const slot = scheduledSlotMs(item.publish_date_display);
  return slot !== null && slot < now;
}

function missedSlotBadge() {
  return el("span", { class: "missed-slot", role: "note" }, ["Missed slot"]);
}

function bucketOf(item, now) {
  const status = String(item.status || "").toLowerCase();
  const saved = savedDecision(item);
  const savedDec = saved ? String(saved.decision || "").toLowerCase() : "";
  if (status === "done" || savedDec === "done") {
    return "audit";
  }
  if (
    status === "published" ||
    status === "rejected" ||
    status === "dismissed" ||
    status === "sent_back" ||
    status === "sent back"
  ) {
    return "audit";
  }
  if (status === "approved" || status === "scheduled" || status === "approved_publishing") {
    return "waiting";
  }
  if (status === "expired" || isExpired(item, now)) {
    return "overdue";
  }
  if (isTodoItem(item)) {
    return "todo";
  }
  return "approve";
}


function happenedTime(item) {
  const keys = ["published_at", "decided_at", "approved_at", "planned_publish_iso", "deadline_iso"];
  for (const key of keys) {
    if (!item[key]) continue;
    const time = Date.parse(item[key]);
    if (!Number.isNaN(time)) return time;
  }
  return 0;
}

function compareNewest(a, b) {
  const right = happenedTime(b);
  const left = happenedTime(a);
  if (left !== right) return right - left;
  return String(b.id || "").localeCompare(String(a.id || ""));
}

function isInfoCard(item) {
  const kind = String(item.kind || item.type || "").toLowerCase();
  const plat = String(item.platform || "").toLowerCase();
  return kind === "info" || plat === "info";
}

function deadlineText(item) {
  const label = item.deadline_label ? String(item.deadline_label) : "No deadline";
  if (/^deadline\b/i.test(label)) return label;
  return `Deadline: ${label}`;
}

function renderDashboard() {
  const { payload, decisions } = session;
  const lock = el("button", { class: "lock", type: "button" }, ["Lock"]);
  lock.addEventListener("click", () => showGate(""));
  topActions.replaceChildren(lock);

  const now = Date.now();
  const items = Array.isArray(payload.items) ? payload.items.filter((item) => item && typeof item === "object") : [];
  const todo = items.filter((item) => bucketOf(item, now) === "todo").sort(compareDeadline);
  const approve = items.filter((item) => bucketOf(item, now) === "approve").sort(compareDeadline);
  const waiting = items.filter((item) => bucketOf(item, now) === "waiting").sort(compareDeadline);
  const overdue = items.filter((item) => bucketOf(item, now) === "overdue").sort(compareDeadline);
  const audit = items.filter((item) => bucketOf(item, now) === "audit").sort(compareNewest);
  const prepared = payload.generated_at ? `Prepared ${payload.generated_at}. ` : "";
  const root = el("div", { class: "dashboard" });
  root.append(el("p", { class: "todo-count", id: "todo-count" }, [
    `To do: ${todo.length}. Approve to go out: ${approve.length}.`,
  ]));
  root.append(el("p", { class: "prepared" }, [
    `${prepared}${todo.length} to do, ${approve.length} ready to approve, ${waiting.length} waiting to go out, ${audit.length} in the audit.`,
  ]));
  if (decisions.warning) {
    root.append(el("p", { class: "banner", role: "alert" }, [decisions.warning]));
  }

  root.append(renderListSection({
    id: "todo",
    className: "section section-todo",
    title: `To do (${todo.length})`,
    blurb: "Plans, decisions, questions, and drafts that still need something from you. These are not approvals to publish. Soonest deadline first, in UK time.",
    empty: "Nothing in To do right now.",
    items: todo,
    todoCards: true,
  }));

  root.append(renderListSection({
    id: "approve",
    className: "section section-approve",
    title: `Approve to go out (${approve.length})`,
    blurb: "Finished items that are ready to publish, soonest deadline first. Use Approve, Reject or Change.",
    empty: "Nothing is waiting for approval to go out.",
    items: approve,
    todoCards: false,
  }));

  if (waiting.length) {
    root.append(renderWaitingSection(waiting));
  }

  if (overdue.length) {
    root.append(renderOverdueSection(overdue));
  }

  root.append(renderAuditSection(audit, decisions));
  root.append(el("p", { class: "footnote" }, [
    'Answers and approvals are written to the private ticks repo. Nothing is posted to Substack, Facebook, LinkedIn, or anywhere else.',
  ]));
  app.replaceChildren(root);
}

function isSettledStatus(item) {
  const status = String(item.status || "").toLowerCase();
  return status === "approved" || status === "published" || status === "scheduled" || status === "approved_publishing";
}

function settledStatusWord(status) {
  const value = String(status || "").toLowerCase();
  if (value === "published") return "Published";
  if (value === "approved") return "Approved";
  if (value === "scheduled") return "Scheduled";
  if (value === "approved_publishing") return "Approved, being published";
  if (value === "done") return "Done";
  return status || "Approved";
}

function renderSettledLine(item, inAudit) {
  const row = el("article", { class: "card settled" });
  if (item.id) row.id = `item-${cssId(item.id)}`;
  const status = String(item.status || "approved").toLowerCase();
  const title = text(item.title) || text(item.id) || "Untitled";
  const href = safeUrl(item.permalink || item.published_url || (status === "published" ? item.url : ""));
  const titleNode = href
    ? el("a", { href, target: "_blank", rel: "noopener noreferrer" }, [title])
    : document.createTextNode(title);
  const line = el("p", { class: "settled-line" }, [
    el("span", { class: "settled-status" }, [settledStatusWord(status)]),
    " ",
    el("span", { class: "settled-title" }, [titleNode]),
  ]);
  const metaBits = [];
  if (item.publish_date_display) metaBits.push(String(item.publish_date_display));
  if (item.id) metaBits.push(String(item.id));
  if (item.deadline_label) metaBits.push(String(item.deadline_label));
  if (href && status === "published") metaBits.push("Open the published Note");
  if (metaBits.length) {
    const meta = el("span", { class: "settled-meta" }, [" " + metaBits.join(". ")]);
    line.append(meta);
  }
  if (missedSlot(item, Date.now(), inAudit === true)) line.append(missedSlotBadge());
  if (inAudit !== true) line.dataset.missedId = String(item.id || "");
  row.append(line);
  return row;
}

// Keep the Missed slot badges accurate as time passes, without redrawing the page
// (a redraw would lose typed notes or close opened sections).
function refreshMissedSlotBadges() {
  if (!session || !session.payload) return;
  const items = Array.isArray(session.payload.items) ? session.payload.items : [];
  const byId = new Map(items.map((item) => [String(item && item.id), item]));
  const now = Date.now();
  for (const node of document.querySelectorAll("[data-missed-id]")) {
    const item = byId.get(node.dataset.missedId);
    const want = Boolean(item) && missedSlot(item, now, false);
    const badge = node.querySelector(":scope > .missed-slot");
    if (want && !badge) node.append(missedSlotBadge());
    if (!want && badge) badge.remove();
  }
}
setInterval(refreshMissedSlotBadges, 60000);


function renderListSection(section) {
  const block = el("section", { class: section.className || "section", id: `section-${section.id}` });
  block.append(
    el("header", { class: "section-head" }, [
      el("h2", {}, [section.title]),
      el("p", {}, [section.blurb]),
    ])
  );
  if (!section.items.length) {
    block.append(el("p", { class: "empty" }, [section.empty || "Nothing here."]));
    return block;
  }
  const list = el("div", { class: "cards" });
  for (const item of section.items) list.append(renderItem(item));
  block.append(list);
  return block;
}


function renderOverdueSection(items) {
  const details = el("details", { class: "expired", id: "section-overdue" });
  details.append(el("summary", {}, [`Past deadline, still open (${items.length})`]));
  details.append(el("p", { class: "section-note" }, [
    "These items have passed their deadline and are still waiting. They are not marked done.",
  ]));
  const list = el("div", { class: "cards" });
  for (const item of items) list.append(renderItem(item));
  details.append(list);
  return details;
}

function renderWaitingSection(items) {
  const block = el("section", { class: "section section-waiting", id: "section-waiting" });
  block.append(
    el("header", { class: "section-head" }, [
      el("h2", {}, [`Approved, waiting to go out (${items.length})`]),
      el("p", {}, ["Already approved or scheduled, with the planned UK time. No further action is needed on these cards."]),
    ])
  );
  const list = el("div", { class: "cards settled-list" });
  for (const item of items) list.append(renderSettledLine(item, false));
  block.append(list);
  return block;
}

function renderAuditSection(items, decisions) {
  const details = el("details", { class: "audit-done", id: "section-audit" });
  details.append(el("summary", {}, [`Audit: done (${items.length})`]));
  details.append(el("p", { class: "section-note" }, [
    "Published, rejected, sent back, or dismissed items, newest first. Published links and times are shown where they exist.",
  ]));
  if (!items.length) {
    details.append(el("p", { class: "empty" }, ["Nothing in the audit yet."]));
  } else {
    const list = el("div", { class: "cards settled-list" });
    for (const item of items) list.append(renderSettledLine(item, true));
    details.append(list);
  }
  
  return details;
}

function safeImageSrc(value) {
  if (typeof value !== "string") return "";
  if (value.length > 1800000) return "";
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/.test(value)) return "";
  return value;
}

function renderFigure(image, role) {
  const src = safeImageSrc(image && image.src);
  if (!src) return null;
  const caption = text(image && image.caption);
  const figure = el("figure", { class: `draft-figure ${role || "inline"}` });
  figure.append(
    el("img", {
      src,
      alt: caption || "Article illustration",
      loading: "lazy",
    })
  );
  if (caption) figure.append(el("figcaption", {}, [caption]));
  return figure;
}

function renderDraft(item) {
  const wrap = el("div", { class: "draft" });
  const images = Array.isArray(item.images) ? item.images.filter((image) => image && typeof image === "object") : [];
  const header = images.find((image) => image.role === "header");
  const inlines = images.filter((image) => image.role !== "header");
  const headerNode = header ? renderFigure(header, "header") : null;
  if (headerNode) wrap.append(headerNode);

  const draft = text(item.draft);
  if (!draft && !inlines.length) {
    wrap.append(el("div", { class: "draft-text" }, ["No draft text."]));
    return wrap;
  }
  if (!draft || !inlines.length) {
    if (draft) wrap.append(el("div", { class: "draft-text" }, [draft]));
    for (const image of inlines) {
      const node = renderFigure(image, "inline");
      if (node) wrap.append(node);
    }
    return wrap;
  }

  const placements = inlines.map((image, index) => {
    const after = text(image.after);
    const found = after ? draft.indexOf(after) : -1;
    const end = found === -1 ? Number.POSITIVE_INFINITY : found + after.length;
    return { image, index, end };
  });
  placements.sort((left, right) => left.end - right.end || left.index - right.index);

  let cursor = 0;
  const placed = new Set();
  for (const place of placements) {
    if (!Number.isFinite(place.end)) continue;
    let insertAt = place.end;
    const newline = draft.indexOf("\n", insertAt);
    const paragraph = draft.indexOf("\n\n", insertAt);
    if (paragraph !== -1) insertAt = paragraph;
    else if (newline !== -1) insertAt = newline;
    if (insertAt > cursor) {
      wrap.append(el("div", { class: "draft-text" }, [draft.slice(cursor, insertAt).replace(/^\n+/, "").replace(/\n+$/, "")]));
    } else if (insertAt === cursor && cursor === 0) {
      // Image sits at the very start of a following section; no preceding text.
    }
    const node = renderFigure(place.image, "inline");
    if (node) wrap.append(node);
    placed.add(place.index);
    cursor = insertAt;
    while (draft[cursor] === "\n") cursor += 1;
  }
  if (cursor < draft.length) {
    const rest = draft.slice(cursor).replace(/^\n+/, "");
    if (rest) wrap.append(el("div", { class: "draft-text" }, [rest]));
  }
  for (const place of placements) {
    if (placed.has(place.index)) continue;
    const node = renderFigure(place.image, "inline");
    if (node) wrap.append(node);
  }
  return wrap;
}

function renderLinks(item) {
  const row = el("p", { class: "original" });
  const visuals = safeUrl(item.visuals_url);
  const doc = safeUrl(item.doc_url);
  const original = safeUrl(item.url);
  const links = [];
  if (doc || visuals) {
    const docHref = doc || original;
    if (docHref) links.push(el("a", { href: docHref, target: "_blank", rel: "noopener noreferrer" }, ["Open the Google Doc"]));
    if (visuals) links.push(el("a", { href: visuals, target: "_blank", rel: "noopener noreferrer" }, ["Open the Drive visuals"]));
  } else if (original) {
    links.push(el("a", { href: original, target: "_blank", rel: "noopener noreferrer" }, ["Open original"]));
  }
  if (!links.length) {
    row.append("No original link.");
    return row;
  }
  links.forEach((link, index) => {
    if (index) row.append(" ");
    row.append(link);
  });
  return row;
}


// Standing rule from Ian, 19 Dec 2026: a card whose content still has an [IAN] marker
// (for example [IAN TO ADD: ...] or [IAN'S CHRISTMAS NOTE: ...]) must not show an
// Approve button until the marker is filled in and removed.
const IAN_MARKER_RE = /\[\s*IAN\b/i;
const IAN_CONTENT_FIELDS = ["draft", "first_comment", "suggested_story_fill", "title", "subtitle", "alt_title"];
const IAN_HOLD_NOTE = "Approve hidden until [IAN] item is filled in. Use Change to send the detail or Reject to drop.";

function hasIanMarker(item) {
  if (!item || typeof item !== "object") return false;
  if (item.has_ian_marker === true) return true;
  for (const key of IAN_CONTENT_FIELDS) {
    const value = item[key];
    if (typeof value === "string" && IAN_MARKER_RE.test(value)) return true;
  }
  if (Array.isArray(item.blocks)) {
    for (const block of item.blocks) {
      const value = typeof block === "string" ? block : block && typeof block === "object" ? text(block.text) : "";
      if (value && IAN_MARKER_RE.test(value)) return true;
    }
  }
  return false;
}

function renderItem(item) {
  return isTodoItem(item) ? renderTodoCard(item) : renderCard(item);
}

function draftLink(item) {
  return safeUrl(item.doc_url) || safeUrl(item.url) || safeUrl(item.visuals_url);
}

function renderTodoCard(item) {
  const saved = savedDecision(item);
  const card = el("article", { class: "card card-todo" });
  if (saved) card.dataset.decision = saved.decision;
  if (item.id) card.id = `item-${cssId(item.id)}`;

  const action = text(item.action_line) || text(item.title) || "This item needs an answer from you.";
  const heading = el("div", { class: "card-top" }, [
    el("p", { class: "meta" }, [
      el("span", { class: "platform" }, ["To do"]),
      el("span", { class: "kind" }, [text(item.kind) || "Item"]),
    ]),
    el("p", { class: "deadline" }, [deadlineText(item)]),
  ]);
  const publishDate = el("p", { class: "publish-date" }, [
    text(item.publish_date_display) || "No date yet",
  ]);
  publishDate.dataset.missedId = String(item.id || "");
  if (missedSlot(item, Date.now(), false)) publishDate.append(missedSlotBadge());

  const noteId = `answer-${cssId(item.id || "item")}`;
  const noteBox = el("textarea", { id: noteId, name: "answer", class: "todo-answer", rows: "4" });
  const status = el("div", { class: "save-status", role: "status", "aria-live": "polite", hidden: saved ? null : true });
  if (saved) fillSaved(status, saved);

  let idOk = true;
  try {
    decisionPath(String(item.id || ""));
  } catch (error) {
    idOk = false;
  }

  const done = el("button", { class: "done", type: "button" }, ["Done"]);
  const buttons = [done];
  if (!idOk || !session.payload.ticks_token) {
    for (const button of buttons) button.disabled = true;
  }
  const changeBox = el("textarea", { hidden: true });
  done.addEventListener("click", async () => {
    await submitCard(item, "done", noteBox, changeBox, status, card, buttons);
    if (savedDecision(item) && String(savedDecision(item).decision || "") === "done") {
      renderDashboard();
    }
  });

  const href = draftLink(item);
  const links = el("p", { class: "original" });
  if (href) {
    links.append(el("a", { href, target: "_blank", rel: "noopener noreferrer" }, ["Open draft"]));
  } else if (text(item.draft)) {
    links.append("The draft is on this card.");
  } else {
    links.append("No draft link.");
  }

  const body = [];
  body.push(heading, publishDate);
  body.push(el("h2", { class: "item-title todo-action" }, [action]));
  if (text(item.title) && text(item.title) !== action) {
    body.push(el("p", { class: "item-subtitle" }, [text(item.title)]));
  }
  body.push(el("p", { class: "item-id" }, [`Id: ${text(item.id) || "missing"}`]));
  if (text(item.summary)) body.push(el("p", { class: "summary" }, [text(item.summary)]));
  body.push(links);
  if (text(item.draft)) {
    const details = el("details", { class: "todo-draft" });
    details.append(el("summary", {}, ["Read the draft"]));
    details.append(renderDraft(item));
    body.push(details);
  }
  body.push(
    el("div", { class: "field" }, [
      el("label", { for: noteId }, ["Your answer"]),
      el("p", { class: "hint" }, ["This records your answer. Nothing is sent out from this card."]),
      noteBox,
    ]),
    el("div", { class: "actions" }, [done]),
    status
  );
  card.append(...body);
  if (!idOk) {
    status.hidden = false;
    status.className = "save-status error";
    status.replaceChildren(el("p", { class: "label" }, ["This item id cannot be saved as a decision file."]));
  } else if (!session.payload.ticks_token) {
    status.hidden = false;
    status.className = "save-status error";
    status.replaceChildren(el("p", { class: "label" }, ["No ticks token is available in this data file, so answers cannot be saved."]));
  }
  return card;
}

function renderCard(item) {
  const saved = session.decisions.byId.get(item.id) || null;
  const card = el("article", { class: "card" });
  if (saved) card.dataset.decision = saved.decision;
  if (item.id) card.id = `item-${cssId(item.id)}`;

  const deadline = el("p", { class: "deadline" }, [deadlineText(item)]);
  const heading = el("div", { class: "card-top" }, [
    el("p", { class: "meta" }, [
      el("span", { class: "platform" }, [text(item.platform) || "Platform"]),
      el("span", { class: "kind" }, [text(item.kind) || "Item"]),
    ]),
    deadline,
  ]);
  const publishDate = el("p", { class: "publish-date" }, [
    text(item.publish_date_display) || "Publishes: no date set yet, goes out as soon as you approve",
  ]);
  publishDate.dataset.missedId = String(item.id || "");
  if (missedSlot(item, Date.now(), false)) publishDate.append(missedSlotBadge());

  const confirmed = item.read_in_full === true;
  const flags = el("ul", { class: "flags" });
  const flagList = Array.isArray(item.flags) ? item.flags.filter((flag) => typeof flag === "string" && flag) : [];
  if (!flagList.length) {
    flags.append(el("li", { class: "flag quiet" }, ["No flags"]));
  } else {
    for (const flag of flagList) flags.append(el("li", { class: "flag" }, [flag]));
  }

  const noteId = `note-${cssId(item.id || "item")}`;
  const changeId = `change-${cssId(item.id || "item")}`;
  const noteBox = el("textarea", { id: noteId, name: "note" });
  const changeBox = el("textarea", {
    id: changeId,
    name: "edited_text",
    class: "draft-edit",
    rows: "12",
    spellcheck: "true",
  });
  const changePanel = el("div", { class: "change-panel", hidden: true });
  const saveChange = el("button", { class: "primary", type: "button" }, ["Save change"]);
  changePanel.append(
    el("label", { for: changeId }, ["Edit the draft text"]),
    el("p", { class: "hint" }, ["This is the draft from the card, including any notes in square brackets. Saving this does not publish it."]),
    changeBox,
    saveChange
  );
  changeBox.addEventListener("input", () => autosizeTextarea(changeBox));

  const status = el("div", { class: "save-status", role: "status", "aria-live": "polite", hidden: saved ? null : true });
  if (saved) fillSaved(status, saved);

  let idOk = true;
  try {
    decisionPath(String(item.id || ""));
  } catch (error) {
    idOk = false;
  }

  const approve = el("button", { class: "approve", type: "button" }, [isInfoCard(item) ? "Approve to dismiss" : "Approve"]);
  const reject = el("button", { class: "reject", type: "button" }, ["Reject"]);
  const change = el("button", { class: "change", type: "button" }, ["Change"]);
  const ianHold = hasIanMarker(item);
  const buttons = ianHold ? [reject, change, saveChange] : [approve, reject, change, saveChange];
  if (!idOk || !session.payload.ticks_token) {
    for (const button of buttons) button.disabled = true;
  }

  approve.addEventListener("click", () => submitCard(item, "approve", noteBox, changeBox, status, card, buttons));
  reject.addEventListener("click", () => submitCard(item, "reject", noteBox, changeBox, status, card, buttons));
  change.addEventListener("click", () => {
    changePanel.hidden = !changePanel.hidden;
    if (!changePanel.hidden) {
      if (changeBox.dataset.filled !== "1") {
        changeBox.value = text(item.draft);
        changeBox.dataset.filled = "1";
      }
      autosizeTextarea(changeBox);
      changeBox.focus();
    }
  });
  saveChange.addEventListener("click", () => submitCard(item, "change", noteBox, changeBox, status, card, buttons));

  const titleNodes = [];
  if (text(item.title)) titleNodes.push(el("h2", { class: "item-title" }, [text(item.title)]));
  if (text(item.subtitle)) titleNodes.push(el("p", { class: "item-subtitle" }, [text(item.subtitle)]));

  card.append(
    heading,
    publishDate,
    el("p", { class: "author" }, [text(item.author) || "Unknown author"]),
    ...titleNodes,
    el("p", { class: "meta-line" }, [metaLine(item)]),
    el("p", { class: "item-id" }, [`Id: ${text(item.id) || "missing"}`]),
    el("h3", {}, ["Summary"]),
    el("p", { class: "summary" }, [text(item.summary) || "No summary."]),
    el("p", { class: confirmed ? "confirm yes" : "confirm no" }, [
      confirmed ? "Read in full: confirmed" : "Read in full: not confirmed",
    ]),
    el("h3", {}, ["Flags"]),
    flags,
    el("h3", {}, ["Draft"]),
    renderDraft(item),
    renderLinks(item),
    el("div", { class: "field" }, [
      el("label", { for: noteId }, ["Optional note"]),
      noteBox,
    ]),
    ...(ianHold ? [el("p", { class: "ian-hold", role: "note" }, [IAN_HOLD_NOTE])] : []),
    el(
      "div",
      { class: "actions" },
      ianHold ? [reject, change] : isInfoCard(item) ? [approve] : [approve, reject, change]
    ),
    changePanel,
    status
  );
  if (!idOk) {
    status.hidden = false;
    status.className = "save-status error";
    status.replaceChildren(el("p", { class: "label" }, ["This item id cannot be saved as a decision file."]));
  } else if (!session.payload.ticks_token) {
    status.hidden = false;
    status.className = "save-status error";
    status.replaceChildren(el("p", { class: "label" }, ["No ticks token is available in this data file, so decisions cannot be saved."]));
  }
  return card;
}

async function submitCard(item, decision, noteBox, changeBox, status, card, buttons) {
  if (decision === "approve" && hasIanMarker(item)) {
    showStatusError(status, IAN_HOLD_NOTE);
    return;
  }
  let note = "";
  try {
    note = noteForDecision(decision, "", noteBox.value);
  } catch (error) {
    showStatusError(status, safeMessage(error, session.payload.ticks_token));
    return;
  }
  const decidedAt = new Date().toISOString();
  let record;
  try {
    const fields = {
      id: String(item.id),
      decision,
      note,
      decidedAt,
    };
    if (decision === "change") {
      fields.editedText = typeof changeBox.value === "string" ? changeBox.value : "";
    }
    record = buildDecisionRecord(fields);
  } catch (error) {
    showStatusError(status, safeMessage(error, session.payload.ticks_token));
    return;
  }

  for (const button of buttons) button.disabled = true;
  status.hidden = false;
  status.className = "save-status";
  status.replaceChildren(el("p", { class: "label" }, ["Saving..."]));
  try {
    const result = await putDecision(session.payload.ticks_token, session.payload.ticks_repo, record);
    record.sha = result && result.content && result.content.sha ? result.content.sha : "";
    session.decisions.byId.set(record.id, record);
    card.dataset.decision = record.decision;
    fillSaved(status, record);
  } catch (error) {
    showStatusError(status, `Could not save this decision. ${safeMessage(error, session.payload.ticks_token)}`);
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

function fillSaved(status, record) {
  status.hidden = false;
  status.className = `save-status ${record.decision}`;
  const label = decisionLabel(record.decision);
  const when = formatDecisionTime(record.decided_at);
  const line = el("p", {});
  line.append(el("span", { class: "label" }, [`Saved: ${label}`]));
  if (when) line.append(`, ${when}`);
  const children = [line];
  if (record.note) children.push(el("p", {}, [record.note]));
  if (Object.prototype.hasOwnProperty.call(record, "edited_text")) {
    children.push(el("p", { class: "label" }, ["Edited draft"]));
    children.push(el("div", { class: "draft-text" }, [record.edited_text || ""]));
  }
  status.replaceChildren(...children);
}

function showStatusError(status, message) {
  status.hidden = false;
  status.className = "save-status error";
  status.replaceChildren(el("p", { class: "label" }, [message]));
}

async function loadDecisions(token, ticksRepo) {
  const empty = new Map();
  if (!token) {
    return { byId: empty, warning: "No ticks token is available in this data file, so saved decisions were not loaded." };
  }
  try {
    await github(token, repoPath(ticksRepo), { method: "GET" });
  } catch (error) {
    return { byId: empty, warning: `Could not load saved decisions. ${safeMessage(error, token)}` };
  }
  let listing;
  try {
    listing = await github(token, contentsPath(ticksRepo, "decisions"), { method: "GET" });
  } catch (error) {
    if (error.status === 404) return { byId: empty, warning: "" };
    return { byId: empty, warning: `Could not load saved decisions. ${safeMessage(error, token)}` };
  }
  if (!Array.isArray(listing)) {
    return { byId: empty, warning: "Could not load saved decisions. decisions/ is not a directory." };
  }
  const files = listing.filter((entry) => entry && entry.type === "file" && String(entry.name || "").endsWith(".json"));
  const byId = new Map();
  let skipped = 0;
  await mapPool(files, 6, async (entry) => {
    try {
      const path = entry.path || `decisions/${entry.name}`;
      const document = await github(token, contentsPath(ticksRepo, path), { method: "GET" });
      const parsed = JSON.parse(base64ToUtf8(document.content || ""));
      const fields = {
        id: parsed.id,
        decision: parsed.decision,
        note: parsed.note,
        decidedAt: parsed.decided_at,
      };
      if (parsed && Object.prototype.hasOwnProperty.call(parsed, "edited_text")) {
        fields.editedText = parsed.edited_text;
      }
      const record = buildDecisionRecord(fields);
      record.sha = document.sha || "";
      byId.set(record.id, record);
    } catch (error) {
      skipped += 1;
    }
  });
  const warning = skipped ? `Some saved decisions could not be read (${skipped}).` : "";
  return { byId, warning };
}

const SHA_MISMATCH_RETRIES = 3;

async function putDecision(token, ticksRepo, record) {
  const path = contentsPath(ticksRepo, decisionPath(record.id));
  const content = utf8ToBase64(decisionFileText(record));
  let lastError = null;
  for (let attempt = 0; attempt <= SHA_MISMATCH_RETRIES; attempt += 1) {
    const sha = await currentDecisionSha(token, path);
    const body = {
      message: `Record decision ${record.id}`,
      content,
    };
    if (sha) body.sha = sha;
    try {
      return await github(token, path, { method: "PUT", body });
    } catch (error) {
      lastError = error;
      const mismatch = error.status === 409 || error.status === 422;
      if (!mismatch || attempt === SHA_MISMATCH_RETRIES) throw error;
    }
  }
  throw lastError;
}

async function currentDecisionSha(token, path) {
  try {
    const current = await github(token, path, { method: "GET" });
    return current && typeof current.sha === "string" ? current.sha : "";
  } catch (error) {
    if (error.status === 404) return "";
    throw error;
  }
}

async function github(token, path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`https://api.github.com${path}`, {
      method,
      cache: "no-store",
      signal: requestSignal(),
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (error) {
    const failure = new Error("The browser could not reach GitHub.");
    failure.status = 0;
    throw failure;
  }
  const text = await response.text();
  let parsed = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      parsed = null;
    }
  }
  if (!response.ok) {
    const message = parsed && typeof parsed.message === "string" ? parsed.message : `HTTP ${response.status}`;
    const failure = new Error(`GitHub returned ${response.status}: ${message}`);
    failure.status = response.status;
    throw failure;
  }
  return parsed;
}

function assertPayload(payload) {
  if (!payload || typeof payload !== "object") {
    throw new Error("Decrypted data was not an object.");
  }
  if (typeof payload.ticks_repo !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(payload.ticks_repo)) {
    throw new Error("Decrypted data is missing ticks_repo.");
  }
  if (typeof payload.ticks_token !== "string") {
    throw new Error("Decrypted data is missing ticks_token.");
  }
  if (!Array.isArray(payload.items)) {
    throw new Error("Decrypted data is missing items.");
  }
  return payload;
}

function repoPath(ticksRepo) {
  const { owner, repo } = repoParts(ticksRepo);
  return `/repos/${owner}/${repo}`;
}

function contentsPath(ticksRepo, filePath) {
  const { owner, repo } = repoParts(ticksRepo);
  const encoded = String(filePath).split("/").map((part) => encodeURIComponent(part)).join("/");
  return `/repos/${owner}/${repo}/contents/${encoded}`;
}

function repoParts(ticksRepo) {
  const match = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(ticksRepo);
  if (!match) throw new Error("ticks_repo is not an owner and name.");
  return { owner: match[1], repo: match[2] };
}

function compareDeadline(a, b) {
  const left = deadlineTime(a);
  const right = deadlineTime(b);
  if (left !== right) return left - right;
  return String(a.id || "").localeCompare(String(b.id || ""));
}

function deadlineTime(item) {
  if (!item.deadline_iso) return Number.POSITIVE_INFINITY;
  const time = Date.parse(item.deadline_iso);
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

function isExpired(item, now) {
  if (!item.deadline_iso) return false;
  const time = Date.parse(item.deadline_iso);
  return !Number.isNaN(time) && time < now;
}

function metaLine(item) {
  const parts = [];
  if (item.status) parts.push(String(item.status));
  if (item.source_bot) parts.push(`Source: ${item.source_bot}`);
  return parts.join(", ") || "No status";
}

function decisionLabel(decision) {
  if (decision === "approve") return "Approve";
  if (decision === "reject") return "Reject";
  if (decision === "change") return "Change";
  if (decision === "done") return "Done";
  return decision;
}

function safeUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch (error) {
    return "";
  }
  return "";
}

function text(value) {
  return typeof value === "string" ? value : "";
}

function autosizeTextarea(box) {
  if (!box) return;
  box.style.height = "auto";
  const min = 16 * 16;
  box.style.height = `${Math.max(box.scrollHeight, min)}px`;
}

function cssId(value) {
  return String(value).replace(/[^A-Za-z0-9_-]/g, "-");
}

function safeMessage(error, secret) {
  let message = error && error.message ? String(error.message) : "Something went wrong.";
  if (secret && message.includes(secret)) message = message.split(secret).join("[redacted]");
  return message;
}

function readSavedPasscode() {
  try {
    return localStorage.getItem(STORAGE_KEY) || "";
  } catch (error) {
    return "";
  }
}

function writeSavedPasscode(value) {
  try {
    if (value) localStorage.setItem(STORAGE_KEY, value);
    else localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch (error) {
    return false;
  }
}

function showBusy(message) {
  topActions.replaceChildren();
  app.replaceChildren(el("p", { class: "prepared" }, [message]));
}

function showError(node, message) {
  node.hidden = !message;
  node.textContent = message || "";
}

function appendNote(parent, message) {
  parent.append(el("p", { class: "hint" }, [message]));
}

function utf8ToBase64(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary);
}

function base64ToUtf8(value) {
  const binary = atob(String(value).replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new TextDecoder().decode(bytes);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "hidden" && value === true) node.hidden = true;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

async function mapPool(items, limit, task) {
  if (!items.length) return;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await task(items[index], index);
    }
  });
  await Promise.all(workers);
}

function requestSignal() {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(20000);
  }
  return undefined;
}

function waitForPaint() {
  return new Promise((resolve) => {
    setTimeout(resolve, 30);
  });
}

boot();
