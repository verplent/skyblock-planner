// Keeps the planner and the planner mod in Minecraft the same. Both keep what their pages save (localStorage) in one
// file in the app's folder: see src-tauri/src/shared.rs, and SharedProgress.java of the mod. Runs before the scripts
// that read anything. An app or a mod without that file leaves plannerStart.shared out, and then nothing is shared.
(() => {
  const start = window.plannerStart?.shared;
  if (!start) return;
  const { invoke } = window.__TAURI__.core;

  const PROGRESS = 'verplent-mining-planner-v2';
  const SALES = 'verplent-item-sales';
  const BASE = 'planner-shared-base'; // What this copy and the file last had in common, to see who changed what.
  const OLD_SEEN = 'planner-shared-seen'; // The first version of this kept these two instead.
  const OLD_DIRTY = 'planner-shared-dirty';
  // Only of use where it was saved. Both load the player and the mayor by themselves.
  const OWN = new Set([BASE, OLD_SEEN, OLD_DIRTY, 'verplent-mining-mayor-cache-v1', 'verplent-synced-profile', 'skyblock-planner-notified']);
  // Nothing on the page has to be drawn again for these.
  const QUIET = new Set([SALES, 'skyblock-planner-timer-seconds', 'skyblock-planner-molten-forge', 'mp.trails.open']);
  // With these inside, so that a pin made here and a check made there are both kept.
  const MERGED = new Set([PROGRESS, SALES]);

  // ---- Merging ----

  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const isList = (value) => Array.isArray(value) && value.every((one) => typeof one !== 'object');

  function hash(text) {
    let a = 5381;
    let b = 52711;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      a = (a * 33) ^ code;
      b = (b * 31) ^ code;
    }
    return `#${text.length}:${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
  }

  // The same value always gives the same text. Long texts, such as a background picture, only leave a short trace.
  function trace(value) {
    if (typeof value === 'string') return value.length > 200 ? hash(value) : value;
    if (Array.isArray(value)) return value.map(trace);
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map((name) => [name, trace(value[name])]));
  }
  const same = (a, b) => JSON.stringify(trace(a)) === JSON.stringify(trace(b));

  // What both have changed is only taken from one: mine, or theirs.
  function merge(base, mine, theirs, prefer) {
    if (same(mine, theirs) || same(theirs, base)) return mine;
    if (same(mine, base)) return theirs;
    if (isObject(mine) && isObject(theirs)) {
      const merged = {};
      for (const name of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
        const value = merge(isObject(base) ? base[name] : undefined, mine[name], theirs[name], prefer);
        if (value !== undefined) merged[name] = value;
      }
      return merged;
    }
    if (isList(mine) && isList(theirs)) {
      const before = Array.isArray(base) ? base : [];
      const kept = theirs.filter((one) => mine.includes(one) || !before.includes(one));
      return [...kept, ...mine.filter((one) => !before.includes(one) && !theirs.includes(one))];
    }
    return prefer === 'theirs' ? theirs : mine;
  }

  // ---- What is saved here ----

  function open(data) {
    const opened = {};
    for (const [name, value] of Object.entries(data)) {
      if (OWN.has(name)) continue;
      opened[name] = value;
      if (!MERGED.has(name)) continue;
      try {
        const inside = JSON.parse(value);
        if (isObject(inside)) opened[name] = inside;
      } catch {}
    }
    return opened;
  }
  const close = (data) =>
    Object.fromEntries(Object.entries(data).map(([name, value]) => [name, typeof value === 'string' ? value : JSON.stringify(value)]));

  const { setItem, removeItem } = Storage.prototype;
  const here = () => open(Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => {
    const name = localStorage.key(i);
    return [name, localStorage.getItem(name)];
  })));

  function readBase() {
    try {
      return JSON.parse(localStorage.getItem(BASE));
    } catch {
      return null;
    }
  }
  function saveBase(data) {
    try {
      setItem.call(localStorage, BASE, JSON.stringify(trace(data)));
    } catch {
      removeItem.call(localStorage, BASE); // No space. Then nothing is deleted on the other side, only added.
    }
  }

  function put(data, names) {
    const before = here();
    for (const name of names) {
      if (same(before[name], data[name])) continue;
      if (data[name] === undefined) removeItem.call(localStorage, name);
      else setItem.call(localStorage, name, close({ [name]: data[name] })[name]);
    }
  }
  const names = (...all) => new Set(all.flatMap(Object.keys));

  // What the page shows. Each side opens recipes of its own and reads the levels of the saved player by itself.
  function shows(data) {
    const shown = Object.fromEntries(Object.entries(data).filter(([name]) => !QUIET.has(name)));
    const progress = shown[PROGRESS];
    if (!isObject(progress)) return shown;
    shown[PROGRESS] = { ...progress, selected: undefined };
    if (progress.me && isObject(progress.atlas9)) {
      const levels = Object.entries(progress.atlas9.progress || {});
      shown[PROGRESS].atlas9 = {
        ...progress.atlas9,
        done: undefined,
        progress: Object.fromEntries(levels.map(([id, level]) => [id, { ...level, lv: undefined, partial: undefined, total: undefined }])),
      };
    }
    return shown;
  }

  // ---- At the start, before the page reads anything ----

  let seen = start.changed; // The save of the file that this page knows.
  let dirty = false; // Something may not be in the file yet.
  {
    const mine = here();
    let base = readBase();
    if (!base && Number(localStorage.getItem(OLD_SEEN)) && !localStorage.getItem(OLD_DIRTY)) base = mine;
    if (start.data) {
      const theirs = open(start.data);
      // The first time, both can have progress. Everything is kept, and what differs is taken from the desktop app.
      const merged = merge(base || {}, mine, theirs, !base && window.plannerGame ? 'theirs' : 'mine');
      put(merged, names(mine, merged));
      saveBase(theirs);
      dirty = !same(merged, theirs);
    } else {
      dirty = true;
    }
    removeItem.call(localStorage, OLD_SEEN);
    removeItem.call(localStorage, OLD_DIRTY);
  }

  // ---- While the planner is open ----

  let leaving = false; // The page is loaded again and must not save what it still remembers.
  let timer;
  let busy = false;
  let touched = 0; // When the user last did something here.

  function changed(name) {
    if (OWN.has(name)) return;
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(sync, 300);
  }
  Storage.prototype.setItem = function (name, value) {
    if (this !== localStorage) return setItem.call(this, name, value);
    if (leaving || localStorage.getItem(name) === String(value)) return;
    setItem.call(this, name, value);
    changed(String(name));
  };
  Storage.prototype.removeItem = function (name) {
    if (this !== localStorage) return removeItem.call(this, name);
    if (leaving || localStorage.getItem(name) === null) return;
    removeItem.call(this, name);
    changed(String(name));
  };
  addEventListener('storage', ({ key, storageArea }) => {
    if (storageArea === localStorage && key) changed(key); // The timer has its own page.
  });
  for (const event of ['pointerdown', 'keydown', 'wheel']) {
    addEventListener(event, () => { touched = Date.now(); }, { capture: true, passive: true });
  }

  // Never takes the page away from someone who is using it.
  function inUse() {
    if (document.hidden || !document.hasFocus()) return false;
    const typing = document.activeElement?.matches('input:not([type=checkbox]), textarea') && document.activeElement.value;
    return document.getElementById('settings')?.open || Date.now() - touched < (typing ? 20_000 : 3000);
  }

  async function sync() {
    if (busy || leaving) return;
    busy = true;
    clearTimeout(timer);
    try {
      if (!dirty && (await invoke('shared_changed')) === seen) return;
      const { changed: number, data } = await invoke('shared_read');
      dirty = false; // From here on, a new change has to be saved again.
      const mine = here();
      const theirs = data ? open(data) : {};
      const merged = data ? merge(readBase() || {}, mine, theirs, 'mine') : mine;
      let written = number;
      if (!data || !same(merged, theirs)) written = await invoke('shared_write', { data: close(merged), after: number });
      saveBase(mine); // The file has all of it now.
      seen = 0;
      if (dirty) return; // Changed in the meantime. The next one merges that with what was just written.
      if (same(shows(merged), shows(mine))) {
        put(merged, [...names(mine, merged)].filter((name) => QUIET.has(name)));
        saveBase(here());
        seen = written;
      } else if (!inUse()) {
        leaving = true;
        put(merged, names(mine, merged));
        saveBase(merged);
        window.plannerHistory?.keep();
        location.reload();
      }
    } catch (error) {
      dirty = true;
      if (error !== 'newer') console.error('Shared progress:', error); // The other one was faster: once more.
    } finally {
      busy = false;
      if (dirty) {
        clearTimeout(timer);
        timer = setTimeout(sync, 1000);
      }
    }
  }

  if (dirty) timer = setTimeout(sync, 300);
  setInterval(sync, 3000);
  addEventListener('focus', sync);
  document.addEventListener('visibilitychange', sync);
  window.__TAURI__.event.listen('shared-changed', sync); // The mod looks at the file itself, also while playing.
})();
