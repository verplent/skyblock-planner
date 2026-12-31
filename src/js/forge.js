// What is in the player's forge: the items, when each one is done, and a pop-up once it is.
// js/profile-sync.js reads the slots from the profile. Hypixel only says when an item was started, so the end comes
// from its forge time, the player's Quick Forge level and Cole's Molten Forge.
const forgeSlots = (() => {
  const { items: library } = window.GUIDES_DB;
  const MOST = 7; // Slots. Heart of the Mountain 2 gives two, and every tier up to 7 one more.
  const MOLTEN_KEY = 'skyblock-planner-molten-forge'; // Starts of the last terms with Molten Forge.
  const LATE = 90_000; // Still worth a pop-up this long after the end.

  // ---- Times ----

  // Molten Forge counts for what was started during the term, also after its end. Hypixel only names the current
  // mayor, so the terms with this perk are remembered.
  let molten = [];
  try {
    molten = JSON.parse(localStorage.getItem(MOLTEN_KEY)) || [];
  } catch {}
  const termStart = (now) => v7TermEnd(now) - v7Year;
  const mayorKnown = (now) => Number(mayorData?.lastUpdated) > termStart(now) + 5 * 60_000; // As in js/notifications.js.

  function checkMayor(now) {
    if (!mayorKnown(now)) {
      if (navigator.onLine && now - mayorLastAttempt > 5 * 60_000) mayorFetch();
      return;
    }
    const start = termStart(now);
    if (molten.includes(start) || !v7Perks().includes('molten forge')) return;
    molten = [start, ...molten].slice(0, 3);
    try {
      localStorage.setItem(MOLTEN_KEY, JSON.stringify(molten));
    } catch {}
  }

  const quickForge = (level) => (level ? Math.min(30, 10 + level * 0.5 + (level >= 20 ? 10 : 0)) : 0); // Percent.

  // When the item is done, or null if its forge time isn't known.
  function endOf({ id, start }, level) {
    const seconds = library[id]?.routes?.find(([type]) => type === 'forge')?.[3];
    if (!seconds) return null;
    const cheaper = molten.some((term) => start >= term && start < term + v7Year) ? 0.75 : 1;
    return start + seconds * 1000 * (1 - quickForge(level) / 100) * cheaper;
  }

  // The items in the forge, the first one to be done first.
  function list() {
    const { forge } = profileSync.current() || {};
    return (forge?.items || [])
      .map((item) => ({ ...item, name: library[item.id]?.n || item.id.replace(/;\d$/, '').replaceAll('_', ' ').toLowerCase(), end: endOf(item, forge.quickForge) }))
      .sort((a, b) => (a.end ?? Infinity) - (b.end ?? Infinity) || a.slot - b.slot);
  }

  function left(ms) {
    const seconds = Math.ceil(ms / 1000);
    if (seconds < 60) return `${seconds} s`;
    const minutes = Math.ceil(seconds / 60);
    return [[Math.floor(minutes / 1440), 'd'], [Math.floor(minutes / 60) % 24, 'h'], [minutes % 60, 'min']]
      .filter(([amount]) => amount).map(([amount, unit]) => `${amount} ${unit}`).join(' ');
  }

  function status({ end }, now) {
    if (end === null) return 'Forge time unknown';
    if (end <= now) return 'Ready to collect';
    return `${left(end - now)} left · ${new Date(end).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
  }

  // ---- The panel on the overview ----

  const panel = el('section', 'panel');
  panel.id = 'forgePanel';
  $('todo9').after(panel);
  let rows = [];

  function row(item) {
    const line = btn('', () => itemLibrary.open(item.id), 'forge-slot');
    line.disabled = !library[item.id];
    if (library[item.id]) line.dataset.libraryItem = item.id;
    line.title = `Slot ${item.slot} · started ${new Date(item.start).toLocaleString()}`;
    const text = el('span', 'forge-text');
    const when = el('span', 'small');
    const bar = el('div', 'bar');
    const part = bar.appendChild(el('div'));
    text.append(el('strong', '', item.name), when, bar);
    line.append(itemLibrary.pic(item.id), text);
    line.refresh = (now) => {
      const ready = item.end !== null && item.end <= now;
      const text = status(item, now);
      if (when.textContent !== text) when.textContent = text; // Any change makes the page look through itself again.
      line.classList.toggle('forge-ready', ready);
      bar.hidden = ready || item.end === null;
      part.style.width = `${Math.max(0, Math.min(100, ((now - item.start) / (item.end - item.start)) * 100))}%`;
    };
    return line;
  }

  function draw() {
    const { forge, at } = profileSync.current() || {};
    // Without the second tier of Heart of the Mountain there is no forge.
    panel.hidden = !forge || (!forge.items.length && forge.tier < 2);
    rows = [];
    if (panel.hidden) return;
    checkMayor(Date.now());
    rows = list().map(row);
    const slots = Math.max(Math.min(MOST, forge.tier), ...forge.items.map(({ slot }) => slot));
    const head = el('div', 'progresshead');
    head.append(el('h2', '', 'Forge'), el('span', 'small', `${rows.length} / ${slots} slots in use`));
    const note = el('p', 'small', rows.length ? '' : 'Nothing is in the forge.');
    note.append(rows.length ? `From your profile at ${new Date(at).toLocaleTimeString(undefined, { timeStyle: 'short' })}. Changes in the game show up after the next sync.` : '');
    panel.replaceChildren(head, ...rows, note);
    for (const line of rows) line.refresh(Date.now());
  }

  const drawHome = renderHome;
  renderHome = function () {
    drawHome();
    draw();
  };

  // ---- The pop-up ----

  const shown = new Set();
  const alertOn = () => state.notifications?.on !== false && state.notifications?.events?.Forge !== false;

  function check(now) {
    if (!window.plannerNotifications || !alertOn()) return;
    const due = list().filter(({ slot, start, end }) => end !== null && end <= now && end > now - LATE && !shown.has(`${slot} ${start}`));
    if (!due.length) return;
    for (const { slot, start } of due) shown.add(`${slot} ${start}`);
    window.plannerNotifications.show(due.map(({ name }) => ({ title: name, text: 'Ready to collect from the forge' })), state.notifications?.sound !== false);
  }

  let ticks = 0;
  setInterval(() => {
    const now = Date.now();
    if (page === 'home' && !document.hidden) for (const line of rows) line.refresh(now);
    if (++ticks % 10) return;
    // The mayor changes the times, so the rows are made again once a new one is known.
    const before = molten;
    if (list().length) checkMayor(now);
    if (molten !== before && page === 'home') draw();
    check(now);
  }, 1000);

  return {
    // For the notification settings: when the next item is done, or null.
    next: (from) => list().find(({ end }) => end !== null && end > from)?.end ?? null,
    // For the pinned recipes: "2 h left" and the like, or null if this item isn't in the forge.
    of(id) {
      const item = list().find((one) => one.id === id);
      return item ? status(item, Date.now()) : null;
    },
  };
})();
