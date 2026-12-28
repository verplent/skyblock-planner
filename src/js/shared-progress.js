// Keeps the planner and the planner mod in Minecraft the same. Both keep what their pages save (localStorage) in one
// small database, a file in the app's folder: see src-tauri/src/shared.rs, and SharedProgress.java of the mod. Runs before the scripts
// that read anything. An app or a mod without that file leaves plannerStart.shared out, and then nothing is shared.
(() => {
  const start = window.plannerStart?.shared;
  if (!start) return;
  const { invoke } = window.__TAURI__.core;

  const PROGRESS = 'verplent-mining-planner-v2';
  const SALES = 'verplent-item-sales';
  const PROFILE = 'verplent-synced-profile'; // What js/profile-sync.js read of the saved player.
  const BASE = 'planner-shared-base'; // What this copy and the file last had in common, to see who changed what.
  const SAVED = 'planner-shared-saved'; // When something was last saved here.
  const TIMES = 'planner-shared-times'; // In the file: when each value was changed, so that the newest one is kept.
  const OLD_SEEN = 'planner-shared-seen'; // The first version of this kept these two instead.
  const OLD_DIRTY = 'planner-shared-dirty';
  // Only of use where it was saved.
  const OWN = new Set([BASE, SAVED, TIMES, OLD_SEEN, OLD_DIRTY, 'verplent-mining-mayor-cache-v1', 'skyblock-planner-notified']);
  // Nothing on the page has to be drawn again for these.
  const QUIET = new Set([SALES, PROFILE, 'skyblock-planner-timer-seconds', 'skyblock-planner-molten-forge', 'mp.trails.open']);
  // With these inside, so that a pin made here and a check made there are both kept.
  const MERGED = new Set([PROGRESS, SALES]);

  // ---- Merging ----

  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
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

  // How many things are saved in it. Zero for what is empty or switched off.
  function weight(value) {
    if (value === null || typeof value !== 'object') return value ? 1 : 0;
    return Object.values(value).reduce((sum, one) => sum + weight(one), 0);
  }

  // What tells the entries of a list apart: pins are names, sales are [price, time], players have an id and tasks a text.
  const keyOf = (one) => (isObject(one) ? one.uuid ?? one.text : JSON.stringify(one));
  const keyed = (list) => new Map(list.map((one) => [keyOf(one), one]));
  const hasKeys = (list) => list.every((one) => keyOf(one) !== undefined);

  // The newest answer of Hypixel. A donation to the museum is for good, so the known ones of both are kept.
  function mergeProfiles(mine, theirs) {
    try {
      const [a, b] = [JSON.parse(mine), JSON.parse(theirs)];
      const [text, newest, older] = a.at > b.at ? [mine, a, b] : [theirs, b, a];
      if (a.uuid !== b.uuid || a.profile.id !== b.profile.id) return text;
      const both = (name) => [...new Set([...(newest[name] || []), ...(older[name] || [])])];
      return JSON.stringify({ ...newest, museum: newest.museum || older.museum ? both('museum') : null, donated: both('donated') });
    } catch {
      return theirs;
    }
  }

  const KEPT = 30 * 24 * 60 * 60_000; // How long the times are kept.
  function readTimes(file) {
    try {
      const times = JSON.parse(file.data[TIMES]);
      if (isObject(times)) return times;
    } catch {}
    return null; // From a version without them.
  }

  // Combines what is saved here with the file. Each value comes from the side that changed it. If both did, the newest
  // change is kept, and nothing is deleted that the other side has just changed. Without a base nobody knows who changed
  // what: then everything is kept, and where the two differ, the side with more in it wins.
  function mergeFile(base, mine, file) {
    const theirs = open(file.data);
    const times = readTimes(file);
    const saved = Number(localStorage.getItem(SAVED));
    const first = !base && !saved;
    const more = weight(mine) - weight(theirs) || (window.plannerGame ? -1 : 1);
    const oldest = Date.now() - KEPT;
    const merged = Object.fromEntries(Object.entries(times || {}).filter(([, time]) => time > oldest));

    function changedAt(path) {
      if (!times) return file.changed;
      for (let end = path.length; end; end--) {
        const time = times[path.slice(0, end).join('\n')];
        if (time) return time;
      }
      return 0;
    }
    function mineWins(path, before, own, other) {
      if (first) return (weight(own) - weight(other) || more) > 0;
      if (same(other, before)) return true;
      if (same(own, before)) return false;
      if (own === undefined || other === undefined) return other === undefined;
      return (saved || Date.now()) >= changedAt(path);
    }
    function pick(path, before, own, other) {
      if (!mineWins(path, before, own, other)) return other;
      merged[path.join('\n')] = saved || Date.now();
      return own;
    }
    function mergeNames(path, before, own, other, names) {
      return Object.fromEntries(names
        .map((name) => [name, merge([...path, name], before?.[name], own[name], other[name])])
        .filter(([, value]) => value !== undefined));
    }
    function merge(path, before, own, other) {
      if (same(own, other)) return own;
      if (path.length === 1 && path[0] === PROFILE) return own && other ? mergeProfiles(own, other) : own ?? other;
      if (isObject(own) && isObject(other)) {
        return mergeNames(path, isObject(before) ? before : {}, own, other, [...new Set([...Object.keys(other), ...Object.keys(own)])]);
      }
      if (!Array.isArray(own) || !Array.isArray(other)) return pick(path, before, own, other);
      const old = Array.isArray(before) ? before : [];
      if (hasKeys(own) && hasKeys(other) && hasKeys(old)) {
        const [a, b, c] = [own, other, old].map(keyed);
        // In the order of the side that changed it last.
        const order = mineWins(path, before, own, other) ? [...a.keys(), ...b.keys()] : [...b.keys(), ...a.keys()];
        if (!same(own, before)) merged[path.join('\n')] = Math.max(saved || Date.now(), changedAt(path));
        const list = [...new Set(order)]
          .map((key) => merge([...path, key], c.get(key), a.get(key), b.get(key)))
          .filter((one) => one !== undefined);
        return list.length && list.every(Array.isArray) ? list.sort((x, y) => x[1] - y[1]) : list;
      }
      // A fixed number of places, such as the five HOTM loadouts. Two different trees are never mixed the first time.
      if (own.length === other.length) {
        return own.map((one, i) => (first ? pick : merge)([...path, String(i)], old[i], one, other[i]));
      }
      return pick(path, before, own, other);
    }

    const data = mergeNames([], base || {}, mine, theirs, [...new Set([...Object.keys(theirs), ...Object.keys(mine)])]);
    // Goes with the player, and not when a version that doesn't share it has written the file.
    if (!data[PROGRESS]?.me) delete data[PROFILE];
    return { data, theirs, file: { ...close(data), [TIMES]: JSON.stringify(merged) } };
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
        // The amounts and floors of the saved player. What was ticked by hand is in there too, and has to show up.
        done: Object.fromEntries(Object.entries(progress.atlas9.done || {}).filter(([id]) => !/^(collection|shard|floor)/.test(id))),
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
      const { data: merged, theirs } = mergeFile(base, mine, start);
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
  let again = false; // Asked to look once more while busy.
  let touched = 0; // When the user last did something here.

  function changed(name) {
    if (OWN.has(name)) return;
    dirty = true;
    try {
      setItem.call(localStorage, SAVED, String(Date.now()));
    } catch {}
    clearTimeout(timer);
    timer = setTimeout(sync, 100);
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
    if (busy) again = true;
    if (busy || leaving) return;
    busy = true;
    again = false;
    clearTimeout(timer);
    try {
      if (!dirty && (await invoke('shared_changed')) === seen) return;
      const file = await invoke('shared_read');
      dirty = false; // From here on, a new change has to be saved again.
      const mine = here();
      const { data: merged, theirs, file: next } = file.data
        ? mergeFile(readBase(), mine, file)
        : { data: mine, file: { ...close(mine), [TIMES]: '{}' } };
      let written = file.changed;
      if (!theirs || !same(merged, theirs)) {
        written = await invoke('shared_write', { data: next, after: file.changed });
        // Both can write in the same moment, and then one save is gone. The next try needs the old base to know what
        // was changed here.
        const before = localStorage.getItem(BASE);
        saveBase(mine);
        await new Promise((done) => setTimeout(done, 200));
        if ((await invoke('shared_changed')) !== written) {
          if (before) setItem.call(localStorage, BASE, before);
          else removeItem.call(localStorage, BASE);
          throw 'newer';
        }
      } else saveBase(mine); // The file has all of it.
      seen = 0;
      if (dirty) return; // Changed in the meantime. The next one merges that with what was just written.
      if (same(shows(merged), shows(mine))) {
        put(merged, [...names(mine, merged)].filter((name) => QUIET.has(name) && name !== SALES)); // The page remembers its own sales.
        saveBase(here());
        seen = written;
        if (!same(mine[PROFILE], merged[PROFILE])) dispatchEvent(new Event('planner-profile'));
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
      if (dirty || again) {
        clearTimeout(timer);
        timer = setTimeout(sync, again ? 100 : 1000);
      }
    }
  }

  if (dirty) timer = setTimeout(sync, 300);
  setInterval(sync, 3000);
  addEventListener('focus', sync);
  document.addEventListener('visibilitychange', sync);
  window.__TAURI__.event.listen('shared-changed', sync); // Both programs watch the file, so this comes right after a save.
})();
