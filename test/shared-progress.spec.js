// The app and the mod with one shared file: two copies of js/shared-progress.js, each with a storage of its own. This
// needs no app. That the real one reads and writes the file is tested in linux.test.js.
const { expect, test } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setTimeout: wait } = require('node:timers/promises');

const script = fs.readFileSync(path.join(__dirname, '..', 'src', 'js', 'shared-progress.js'), 'utf8');
const KEY = 'verplent-mining-planner-v2';

function planner(file, { game = false, saved = {} } = {}) {
  const storage = new Map(Object.entries(saved));
  const copy = { reloads: 0, focused: false, timers: [] };
  class Storage {
    get length() { return storage.size; }
    key(i) { return [...storage.keys()][i] ?? null; }
    getItem(name) { return storage.get(String(name)) ?? null; }
    setItem(name, value) { storage.set(String(name), String(value)); }
    removeItem(name) { storage.delete(String(name)); }
  }
  const invoke = async (command, args) => {
    await wait(1);
    if (command === 'shared_changed') return file.changed;
    if (command === 'shared_read') return structuredClone({ changed: file.changed, data: file.data });
    if (args.after !== file.changed) throw 'newer';
    file.data = structuredClone(args.data);
    file.writes++;
    return ++file.changed;
  };
  copy.load = () => {
    for (const timer of copy.timers) clearInterval(timer);
    copy.timers = [];
    const events = {};
    const listen = (name, listener) => { events[name] = listener; };
    const window = {
      plannerStart: { shared: structuredClone({ changed: file.changed, data: file.data }) },
      plannerGame: game ? {} : undefined,
      __TAURI__: { core: { invoke }, event: { listen } },
    };
    class PageStorage extends Storage {}
    for (const name of ['setItem', 'removeItem']) PageStorage.prototype[name] = Storage.prototype[name];
    const context = {
      window, localStorage: new PageStorage(), Storage: PageStorage, console, clearTimeout,
      setTimeout: (action, ms) => { const timer = setTimeout(action, ms / 20); copy.timers.push(timer); return timer; },
      setInterval: (action, ms) => { const timer = setInterval(action, ms / 20); copy.timers.push(timer); return timer; },
      addEventListener: listen, Event, dispatchEvent: (event) => events[event.type]?.(event),
      document: { hidden: false, hasFocus: () => copy.focused, addEventListener: listen, getElementById: () => null },
      location: { reload: () => { copy.reloads++; setImmediate(copy.load); } },
    };
    vm.runInNewContext(script, context);
    copy.events = events;
    copy.storage = context.localStorage;
    copy.state = JSON.parse(copy.storage.getItem(KEY)) || { selected: 'A', pins: [], checks: {} }; // As the page does it.
  };
  copy.save = (change) => { change?.(copy.state); copy.storage.setItem(KEY, JSON.stringify(copy.state)); };
  copy.stop = () => copy.timers.forEach(clearInterval);
  copy.load();
  return copy;
}

const newFile = () => ({ changed: 0, data: null, writes: 0 });
const settle = () => wait(700);

test('changes go both ways, and those made at the same time are both kept', async () => {
  const file = newFile();
  const app = planner(file);
  const game = planner(file, { game: true });
  app.save((state) => { state.pins.push('Drill'); });
  await settle();
  expect(game.state.pins).toEqual(['Drill']);
  game.save((state) => { state.checks.Drill = { direct: { r: true } }; });
  app.save((state) => { state.pins.push('Hyperion'); });
  await settle();
  for (const { state } of [app, game]) expect([state.pins, state.checks]).toEqual([['Drill', 'Hyperion'], { Drill: { direct: { r: true } } }]);
  game.save((state) => { state.pins.shift(); });
  await settle();
  expect(app.state.pins).toEqual(['Hyperion']);
  app.stop();
  game.stop();
});

test('nothing is lost when one was closed, or when both had progress before', async () => {
  const file = newFile();
  const saved = (state, theme) => ({ [KEY]: JSON.stringify(state), theme });
  const app = planner(file, { saved: saved({ selected: 'A', pins: ['Drill'], diamond: true }, 'glass') });
  await settle();
  const game = planner(file, { game: true, saved: saved({ selected: 'B', pins: ['Terminator'], diamond: false, note: 'x' }, 'ember') });
  await settle();
  for (const { state, storage } of [app, game]) {
    expect([[...state.pins].sort(), state.diamond, state.note, storage.getItem('theme')]).toEqual([['Drill', 'Terminator'], true, 'x', 'glass']);
  }
  app.stop(); // Closed, with a change that never reached the file.
  app.save((state) => { state.pins = state.pins.filter((pin) => pin !== 'Drill'); });
  app.stop();
  game.save((state) => { state.note = 'y'; });
  await settle();
  app.load();
  await settle();
  for (const { state } of [app, game]) expect([state.pins, state.note]).toEqual([['Terminator'], 'y']);
  app.stop();
  game.stop();
});

test('someone who uses the planner is not interrupted, and still loses nothing', async () => {
  const file = newFile();
  const app = planner(file);
  const game = planner(file, { game: true });
  await settle();
  app.focused = true;
  app.events.keydown();
  const { reloads } = app;
  game.save((state) => { state.pins.push('Drill'); });
  await settle();
  app.save((state) => { state.pins.push('Hyperion'); });
  await settle();
  expect(app.reloads).toBe(reloads);
  expect([...game.state.pins].sort()).toEqual(['Drill', 'Hyperion']);
  app.focused = false;
  await settle();
  expect([...app.state.pins].sort()).toEqual(['Drill', 'Hyperion']);
  app.stop();
  game.stop();
});

test('looking at another recipe does not load the other planner again, and it goes quiet', async () => {
  const file = newFile();
  const app = planner(file);
  const game = planner(file, { game: true });
  app.save();
  await settle();
  const { reloads } = game;
  app.save((state) => { state.selected = 'B'; });
  await settle();
  const { writes } = file;
  await settle();
  expect([game.reloads, game.state.selected, file.writes]).toEqual([reloads, 'A', writes]);
  app.stop();
  game.stop();
});

const pair = async (run) => {
  const file = newFile();
  const app = planner(file);
  const game = planner(file, { game: true });
  app.save();
  await settle();
  await run(app, game, file);
  app.stop();
  game.stop();
};

test('the newest change wins, whichever planner loads last', () => pair(async (app, game) => {
  app.stop();
  game.stop();
  app.save((state) => { state.note = 'old'; });
  await wait(20);
  game.save((state) => { state.note = 'new'; });
  app.stop();
  game.stop();
  game.load(); // The older change reaches the file last.
  await settle();
  app.load();
  await settle();
  for (const { state } of [app, game]) expect(state.note).toBe('new');
  app.stop();
  game.stop();
  game.save((state) => { state.note = 'older'; });
  await wait(20);
  app.save((state) => { state.note = 'newest'; });
  app.stop();
  game.stop();
  app.load();
  await settle();
  game.load();
  await settle();
  for (const { state } of [app, game]) expect(state.note).toBe('newest');
}));

test('the first time, the side with more in it wins, and nothing empty replaces something', async () => {
  for (const fullGame of [true, false]) {
    const full = { selected: 'A', pins: ['Drill', 'Terminator'], checks: { Drill: { direct: { r: true } } }, diamond: true, note: 'full', background: 'x', loadouts: [{ levels: { a: 5, b: 2 } }, { levels: {} }] };
    const little = { selected: 'B', pins: [], checks: {}, diamond: false, note: 'little', background: '', loadouts: [{ levels: { c: 1 } }, { levels: { d: 1 } }] };
    const file = newFile();
    const saved = (state) => ({ saved: { [KEY]: JSON.stringify(state) } });
    const app = planner(file, saved(fullGame ? little : full));
    await settle();
    const game = planner(file, { game: true, ...saved(fullGame ? full : little) });
    await settle();
    for (const { state } of [app, game]) {
      expect(state).toMatchObject({ ...full, selected: expect.anything(), loadouts: [{ levels: { a: 5, b: 2 } }, { levels: { d: 1 } }] });
      expect(state.loadouts[0].levels.c).toBeUndefined();
    }
    app.stop();
    game.stop();
  }
});

test('tasks and players added on both sides are all kept, and removed ones stay away', () => pair(async (app, game) => {
  app.save((state) => { state.tasks = [{ text: 'one', done: false }]; state.players = [{ uuid: '1', name: 'A' }]; });
  await settle();
  app.save((state) => { state.tasks.push({ text: 'two', done: false }); state.players.push({ uuid: '2', name: 'B' }); });
  game.save((state) => { state.tasks[0].done = true; state.tasks.push({ text: 'three', done: false }); state.players.push({ uuid: '3', name: 'C' }); });
  await settle();
  for (const { state } of [app, game]) {
    expect(Object.fromEntries(state.tasks.map(({ text, done }) => [text, done]))).toEqual({ one: true, two: false, three: false });
    expect(state.players.map(({ uuid }) => uuid).sort()).toEqual(['1', '2', '3']);
  }
  game.save((state) => { state.tasks.shift(); });
  await settle();
  expect(app.state.tasks.map(({ text }) => text).sort()).toEqual(['three', 'two']);
}));

test('what was ticked by hand shows up on the other side while a player is saved', () => pair(async (app, game) => {
  app.save((state) => { state.me = { name: 'x' }; state.atlas9 = { progress: {}, done: {} }; });
  await settle();
  app.save((state) => { state.atlas9.done.quest = true; });
  await settle();
  expect(game.state.atlas9.done.quest).toBe(true);
}));

test('a save that the other planner replaced in the same moment is not lost', () => pair(async (app, game, file) => {
  game.stop();
  const before = structuredClone(file.data);
  const { writes } = file;
  app.save((state) => { state.pins.push('Drill'); });
  while (file.writes === writes) await wait(1);
  Object.assign(file, { data: before, changed: file.changed + 1 }); // The other one had read the file just before.
  await settle();
  expect(app.state.pins).toEqual(['Drill']);
  expect(JSON.parse(file.data[KEY]).pins).toEqual(['Drill']);
}));

test('an app from before the sync keeps its progress, although the nearly empty planner in the game saved last', async () => {
  const list = (count, make) => Array.from({ length: count }, (_, i) => make(i));
  const many = (count, name) => Object.fromEntries(list(count, (i) => [`${name}${i}`, true]));
  const levels = (own) => list(5, (i) => ({ levels: i ? {} : own, coreBill: false }));
  const inApp = {
    selected: 'A', pins: ['P1', 'P2', 'P3'], pinOrder: list(7, (i) => `o${i}`), checks: many(12, 'c'), finished: { F: true },
    players: list(6, (i) => ({ uuid: `u${i}`, name: `n${i}` })), v7: many(13, 'v'), v78Gear: many(9, 'g'), dyePlanner: { parts: ['x'] },
    values: ['V1', 'V2'], hotmLoadouts: levels({ mole: 5 }), hotmActive: 1, atlas9: { pins: [], progress: { MINING: { lv: 40 } }, done: { quest: true } },
  };
  const inGame = { selected: 'B', pins: [], checks: {}, finished: {}, values: ['V2', 'V3', 'V4'], hotmLoadouts: levels({}), hotmActive: 0, atlas9: { pins: [], progress: { MINING: { lv: 0 } }, done: {} } };
  const SALES = 'verplent-item-sales';
  const saved = (state, sales) => ({ [KEY]: JSON.stringify(state), [SALES]: JSON.stringify(sales) });
  const file = newFile();
  const game = planner(file, { game: true, saved: saved(inGame, { S3: [[3, 3]], S4: [[4, 4]], S5: [[5, 5]] }) });
  game.save();
  await settle();
  expect(file.data[KEY]).toBeTruthy();
  const app = planner(file, { saved: saved(inApp, { S1: [[1, 1]], S2: [[2, 2]] }) });
  await settle();
  for (const { state } of [app, game]) {
    const { selected, values, ...rest } = inApp;
    expect(state).toMatchObject(rest);
    expect([...state.values].sort()).toEqual(['V1', 'V2', 'V3', 'V4']);
  }
  expect(Object.keys(JSON.parse(file.data[SALES])).sort()).toEqual(['S1', 'S2', 'S3', 'S4', 'S5']);
  app.stop();
  game.stop();
});

test('the synced player is shared without loading the page again, and no donation is lost', () => pair(async (app, game, file) => {
  const PROFILE = 'verplent-synced-profile';
  const profile = (at, museum) => JSON.stringify({ uuid: 'u', profile: { id: 'p' }, at, museum, donated: [], stock: { COINS: at } });
  app.save((state) => { state.me = { uuid: 'u' }; });
  await settle();
  const { reloads } = game;
  let told = 0;
  game.events['planner-profile'] = () => { told++; };
  app.storage.setItem(PROFILE, profile(2, ['A']));
  await settle();
  expect([told, game.reloads]).toEqual([1, reloads]);
  game.storage.setItem(PROFILE, profile(1, ['B'])); // An older answer that came later.
  await settle();
  for (const { storage } of [app, game]) expect(JSON.parse(storage.getItem(PROFILE))).toMatchObject({ at: 2, stock: { COINS: 2 }, museum: ['A', 'B'] });
  const old = structuredClone(file.data); // Versions before this one leave it out.
  delete old[PROFILE];
  Object.assign(file, { data: old, changed: file.changed + 1 });
  await settle();
  expect(app.storage.getItem(PROFILE)).toBeTruthy();
  app.save((state) => { delete state.me; });
  await settle();
  for (const { storage } of [app, game]) expect(storage.getItem(PROFILE)).toBeNull();
}));
