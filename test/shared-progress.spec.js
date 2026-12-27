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
      addEventListener: listen,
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
