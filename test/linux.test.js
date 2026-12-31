// Starts and uses the real app on Linux, where the pages run in WebKitGTK. Playwright can't talk to that one, so these
// tests use WebKit's own driver (the package webkit2gtk-driver) and check what depends on the system, not every page.
// Usage: xvfb-run npm run test:linux. PLANNER_EXE: test this program, such as an AppImage, instead of the one just built.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { setTimeout: wait } = require('node:timers/promises');
const { describe: describeFile, makeUpdate } = require('../scripts/make-update.js');
const { startServer } = require('./players-server.js');

const EXE = path.resolve(process.env.PLANNER_EXE || path.join(__dirname, '..', 'src-tauri', 'target', 'release', 'SkyBlock Planner'));
const NOTHING = 'http://127.0.0.1:9/'; // Nothing is there: test this version, not a published one.
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'planner-linux-'));
after(() => fs.rmSync(work, { recursive: true, force: true }));

async function until(what, check, ms = 20_000) {
  for (const end = Date.now() + ms; ;) {
    const found = await check().catch((error) => (Date.now() > end ? Promise.reject(error) : null));
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited in vain for: ${what}`);
    await wait(100);
  }
}

let nextPort = 4600 + (process.pid % 300);
async function launch(t, profile, env = {}, exe = EXE) {
  const port = nextPort++;
  const driver = spawn('WebKitWebDriver', [`--port=${port}`], {
    env: { ...process.env, TAURI_WEBVIEW_AUTOMATION: 'true', PLANNER_UPDATE_URL: NOTHING, ...env },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  t.after(() => driver.kill());
  const send = async (method, url, body) => {
    const answer = await fetch(`http://127.0.0.1:${port}${url}`, { method, body: body && JSON.stringify(body) });
    const { value } = await answer.json();
    if (value?.error) throw new Error(`${value.error}: ${value.message}`);
    return value;
  };
  await until('the driver', () => send('GET', '/status'));
  const capabilities = { alwaysMatch: { 'webkitgtk:browserOptions': { binary: exe, args: [`--user-data-dir=${profile}`] } } };
  const session = `/session/${(await send('POST', '/session', { capabilities })).sessionId}`;
  const app = {
    windows: () => send('GET', `${session}/window/handles`),
    use: (handle) => send('POST', `${session}/window`, { handle }),
    // Runs a function in the page and waits for what it returns.
    run: (code, ...args) => send('POST', `${session}/execute/sync`, { script: `return (${code})(...arguments)`, args }),
    until: (code, ...args) => until(String(code), () => app.run(code, ...args)),
    click: (selector, text = '') => app.until((selector, text) => {
      const found = [...document.querySelectorAll(selector)].find((one) => one.textContent.includes(text));
      found?.click();
      return Boolean(found);
    }, selector, text),
    // Real key presses, wherever the focus is. Keys given together are held down together.
    press: (...keys) => send('POST', `${session}/actions`, {
      actions: [{ type: 'key', id: 'keyboard', actions: [...keys.map((value) => ({ type: 'keyDown', value })), ...keys.reverse().map((value) => ({ type: 'keyUp', value }))] }],
    }),
    text: (selector, text) => app.until((selector, text) => document.querySelector(selector)?.textContent.includes(text), selector, text),
    // Closes it like its close button does, so that everything is saved.
    close: async () => {
      await app.run(() => { plannerWindow.close(); }).catch(() => {});
      await until('the app to close', async () => !(await app.windows().catch(() => [])).length);
      await send('DELETE', session).catch(() => {});
    },
  };
  await app.until(() => document.readyState === 'complete' && Boolean(window.plannerUpdates));
  return app;
}

// Without the driver, for a start that ends at once because a new version of the app takes over.
function start(exe, profile, env) {
  spawn(exe, [`--user-data-dir=${profile}`], { env: { ...process.env, ...env }, stdio: 'ignore', detached: true }).unref();
}

test('takes over the progress of the old app, and keeps its own', async (t) => {
  const profile = path.join(work, 'import');
  const old = { PLANNER_OLD_DATA: path.join(__dirname, 'electron-profile') };
  let app = await launch(t, profile, old);
  assert.deepEqual(await app.run(() => [state.pins, state.note, document.documentElement.dataset.mpTheme]), [['Titanium Drill DR-X555'], 'Größe ✓', 'burgundy']);
  const pins = await app.run(() => { state.pins = [Object.keys(D)[0]]; save(); return state.pins; });
  await app.close();
  app = await launch(t, profile, old);
  assert.deepEqual(await app.run(() => state.pins), pins);
  await app.close();
});

test('the next election is always open', async (t) => {
  const app = await launch(t, path.join(work, 'election'));
  await app.until(() => document.getElementById('mayorNext').getBoundingClientRect().height > 0);
  assert.equal(await app.run(() => Boolean(document.getElementById('mayorNext').closest('details'))), false);
  await app.close();
});

test('the Catacombs page lists the level every floor needs', async (t) => {
  const app = await launch(t, path.join(work, 'floors'));
  await app.click('#skills9 [data-skill="CATACOMBS"]');
  await app.until(() => document.querySelectorAll('.floors9 td').length === 60);
  assert.deepEqual(await app.run(() => [...document.querySelectorAll('.floors9 tr')].at(-1).textContent), 'M7Wither KingCatacombs 3636 levels to go');
  await app.close();
});

test('nothing moves while the user is in another program', async (t) => {
  const app = await launch(t, path.join(work, 'rest'));
  await app.run(() => { page = 'recipe'; state.selected = "Divan's Drill"; render(); });
  const focus = async (on) => { // As window.rs tells it.
    await app.run((on) => { __TAURI__.event.emit('window-focused', on); }, on);
    await app.until((on) => plannerRest.on() === !on, on);
  };
  const glint = () => app.run(() => document.getAnimations().find((one) => one.animationName === 'shine26')?.currentTime);
  const moves = async () => {
    const before = await glint();
    await wait(500);
    return (await glint()) !== before;
  };
  await focus(true);
  // The drill in the sidebar is an animated picture. It only loads once it can be seen.
  await app.until(() => {
    const picture = document.querySelector('#sidebar img[src$=".gif"]');
    for (let list = picture; (list = list?.parentElement?.closest('details')); ) list.open = true;
    picture?.scrollIntoView({ block: 'center' });
    return picture?.complete && picture.naturalWidth > 0;
  });
  assert.equal(await moves(), true);
  await focus(false);
  assert.equal(await moves(), false);
  await app.until(() => !document.querySelector('#sidebar img[src$=".gif"]'));
  await focus(true);
  await app.until(() => Boolean(document.querySelector('#sidebar img[src$=".gif"]')));
  await app.close();
});

test('the dye planner draws real armor and dyes it', async (t) => {
  const app = await launch(t, path.join(work, 'dye'));
  await app.run(() => { v7Go('dye'); });
  await app.click('.dp-set', 'Wise Dragon Armor');
  await app.click('.dp-choose button', 'Dyes');
  await app.click('.dp-dye', 'Sangria Dye');
  await app.text('.dp-slot:last-child', 'Wise Dragon BootsSangria Dye');
  // The boots are at the bottom of the picture, in the middle.
  await app.until(() => {
    const canvas = document.querySelector('.dp-canvas');
    if (canvas.width < 400) return false;
    const [red, green, blue] = canvas.getContext('2d').getImageData(canvas.width / 2, Math.round(canvas.height * 0.88), 1, 1).data;
    return red > 90 && green < 40 && blue < 40;
  });
  await app.click('.dp-choose button', 'Helmet skins');
  await app.until(() => document.querySelectorAll('.dp-skin').length === 146);
  await app.click('.dp-skin', 'Hot Head Skin');
  await app.text('.dp-slot:nth-child(2)', 'Shadow Assassin HelmetHot Head Skin');
  await app.close();
});

test('every page opens without errors, and the icons load', async (t) => {
  const app = await launch(t, path.join(work, 'pages'));
  await app.run(() => {
    window.errors = [];
    addEventListener('error', (event) => errors.push(event.message));
    addEventListener('unhandledrejection', (event) => errors.push(String(event.reason)));
  });
  const count = await app.run(() => document.querySelectorAll('#v7nav button').length);
  assert.ok(count > 5);
  for (let i = 0; i < count; i++) {
    await app.run((i) => { document.querySelectorAll('#v7nav button')[i].click(); }, i);
    await app.until(() => document.getElementById('v7View').getBoundingClientRect().height > 100);
  }
  await app.run(() => {
    const query = document.getElementById('v7query');
    query.focus(); // The list is only open while the search is in use.
    query.value = 'hyperion';
    query.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await app.text('#v7matches', 'Hyperion');
  await app.until(() => [...document.querySelectorAll('#v7matches img')].some((image) => image.complete && image.naturalWidth));
  assert.deepEqual(await app.run(() => errors), []);
  await app.close();
});

test('typing anywhere and Ctrl + F open the search', async (t) => {
  const app = await launch(t, path.join(work, 'typing'));
  const query = () => app.run(() => [document.activeElement.id, document.getElementById('v7query').value]);
  await app.run(() => document.activeElement.blur());
  for (const key of 'hyp') await app.press(key);
  await app.text('#v7matches', 'Hyperion');
  assert.deepEqual(await query(), ['v7query', 'hyp']);

  // A new word replaces the old one, and the settings make room for it.
  await app.run(() => { document.activeElement.blur(); document.getElementById('settings').open = true; });
  for (const key of 'dr') await app.press(key);
  assert.deepEqual(await query(), ['v7query', 'dr']);
  assert.equal(await app.run(() => document.getElementById('settings').open), false);

  await app.run(() => document.activeElement.blur());
  await app.press('\uE009', 'f');
  assert.deepEqual(await query(), ['v7query', 'dr']);
  await app.press('a');
  assert.deepEqual(await query(), ['v7query', 'a']);

  // Other text boxes keep what is typed into them.
  await app.run(() => { document.getElementById('v7query').value = ''; document.getElementById('settings').open = true; document.querySelector('#settings input[type=text], #settings input:not([type])').focus(); });
  await app.press('b');
  assert.equal(await app.run(() => document.getElementById('v7query').value), '');
  assert.equal(await app.run(() => document.activeElement.value), 'b');
  await app.close();
});

test('it shares the progress with the planner mod in Minecraft, in both directions', async (t) => {
  const profile = path.join(work, 'shared');
  const file = path.join(profile, 'shared-progress.json');
  const KEY = 'verplent-mining-planner-v2';
  const read = () => {
    const { changed, by, data } = JSON.parse(fs.readFileSync(file));
    return { changed, by, data, state: JSON.parse(data[KEY]) };
  };
  // What the mod does, see its SharedProgress.java.
  const saveInGame = (change) => {
    const { changed, data, state } = read();
    change(state, data);
    fs.writeFileSync(`${file}.game`, JSON.stringify({ changed: changed + 1, by: 'game', data: { ...data, [KEY]: JSON.stringify(state) } }));
    fs.renameSync(`${file}.game`, file);
  };
  let app = await launch(t, profile);
  await app.run(() => { state.pins = ['Titanium Drill DR-X555']; save(); });
  await until('the pin in the file', async () => read().by === 'app' && read().state.pins.length === 1);
  await app.run(() => { v7Go('mobs'); });
  saveInGame((state) => { state.pins.push("Divan's Drill"); });
  await app.until(() => state.pins.length === 2);
  assert.deepEqual(await app.run(() => [page, v7Page]), ['v7', 'mobs']); // Still where the user was.
  await app.run(() => { state.pins.shift(); save(); });
  await until('the removed pin', async () => read().state.pins.join() === "Divan's Drill");
  await app.close();

  saveInGame((state, data) => {
    state.pins.push('Titanium Drill DR-X555');
    data['verplent-mining-planner-theme-desktop'] = 'burgundy';
  });
  app = await launch(t, profile);
  assert.deepEqual(await app.run(() => [state.pins, document.documentElement.dataset.mpTheme]), [["Divan's Drill", 'Titanium Drill DR-X555'], 'burgundy']);
  assert.equal(await app.run(() => document.getElementById('openKeySettings').hidden), true); // Only in the game.
  assert.equal(await app.run(() => document.getElementById('pinsOverlaySettings').hidden), true);
  await app.close();
});

test('Glass, the timer and the pop-ups work', async (t) => {
  const profile = path.join(work, 'windows');
  const app = await launch(t, profile);
  await app.run(() => { state.notifications = { on: false }; save(); });
  await app.click('[data-theme=glass]');
  await app.until(() => !document.getElementById('windowButtons').hidden && getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)');
  await until('the saved window', async () => JSON.parse(fs.readFileSync(path.join(profile, 'window-settings.json'))).glass);

  const [planner] = await app.windows();
  const opened = (page) => until(page, async () => {
    for (const handle of await app.windows()) {
      if (handle === planner) continue;
      await app.use(handle);
      if (await app.run((page) => location.pathname === page && document.readyState === 'complete', page)) return true;
    }
    await app.use(planner);
    return false;
  });
  await app.click('#timerButton');
  await opened('/timer.html');
  await app.click('#toggle');
  await app.until(() => Number(document.querySelector('.time').textContent.replace(/\D/g, '')) < 500);
  assert.equal(await app.run(() => document.documentElement.dataset.mpTheme), 'glass');
  await app.use(planner);
  await app.click('#timerButton');
  await until('the timer to close', async () => (await app.windows()).length === 1);

  await app.run(() => { plannerNotifications.show([{ title: 'Dark Auction', text: 'in 5 minutes' }], false); });
  await opened('/notification.html');
  await app.text('body', 'Dark Auction');
  await app.use(planner);
  await app.close();
});

test('a price alert pops up when an item reaches its value', async (t) => {
  const app = await launch(t, path.join(work, 'alerts'));
  await app.run(() => {
    // Prices from the test in place of Hypixel's. The prices worker itself is tested in values.spec.js.
    window.Worker = class { constructor() { window.prices = this; } postMessage() {} };
    window.send = (price) => prices.onmessage({ data: { type: 'bazaar', at: Date.now(), prices: { ENCHANTED_DIAMOND: [price, price + 100] } } });
    state.notifications = { on: true, sound: false, events: Object.fromEntries([...v7Schedule, ...v7MayorSchedule].map(([name]) => [name, false])) };
    itemValues.toggle('ENCHANTED_DIAMOND');
    v7Go('values');
    send(1200);
  });
  await app.run(() => { document.querySelector('.value-alert input').value = '1.25k'; });
  await app.click('.value-alert button', 'Set');
  await app.text('.value-alert', 'insta-buy falls to 1,250');
  const [planner] = await app.windows();
  assert.equal((await app.windows()).length, 1);
  await app.run(() => { v7Go('mobs'); send(1140); });
  await until('the pop-up', async () => {
    for (const handle of await app.windows()) {
      if (handle === planner) continue;
      await app.use(handle);
      if (await app.run(() => document.body.textContent.includes('Insta-buy is 1,240'))) return true;
    }
    return false;
  });
  await app.use(planner);
  await app.run(() => { v7Go('values'); });
  await app.text('.value-alert', 'Reached 1,240');
  await app.close();
});

test('a player and their networth load', async (t) => {
  const server = await startServer();
  t.after(server.close);
  const app = await launch(t, path.join(work, 'players'), { PLANNER_PLAYERS_URL: server.url, PLANNER_PLAYER_SERVER: '', PLANNER_PROXY_WAIT: '50' });
  await app.click('[data-skill="player"]');
  await app.until(() => {
    const input = [...document.querySelectorAll('#v7View input')].find((one) => /Minecraft name/.test(one.getAttribute('aria-label') || one.labels?.[0]?.textContent));
    if (input) input.value = 'Tester';
    return Boolean(input);
  });
  await app.click('#v7View button', 'Show player');
  await app.text('.player-head h2', 'Tester');
  const networth = await app.until(() => [...document.querySelectorAll('.player-tiles .panel')].find((tile) => tile.textContent.includes('Networth'))?.title);
  assert.ok(Number(networth.replace(/\D/g, '')) > 1_556_000_000, networth);
  await app.close();
});

test('the overview shows what is in the forge', async (t) => {
  const server = await startServer();
  t.after(server.close);
  const app = await launch(t, path.join(work, 'forge'), { PLANNER_PLAYERS_URL: server.url, PLANNER_PLAYER_SERVER: '', PLANNER_PROXY_WAIT: '50' });
  assert.equal(await app.run(() => document.getElementById('forgePanel').hidden), true);
  await app.run(() => { profileSync.sync({ who: 'Tester' }); });
  await app.until(() => document.querySelectorAll('.forge-slot').length === 2);
  const slots = await app.run(() => [...document.querySelectorAll('.forge-slot')].map((slot) => slot.textContent));
  assert.match(slots[0], /^Refined DiamondReady to collect$/);
  assert.match(slots[1], /^Refined Titanium\d+ h.* left · /);
  await app.close();
});

test('the next start runs new pages, and also a new version of the app itself', async (t) => {
  const appimage = EXE.endsWith('.AppImage');
  const NEW = '99.0.0';
  const feed = path.join(work, 'feed');
  const own = path.join(work, 'SkyBlock Planner.AppImage');
  let changes = {};
  fs.mkdirSync(feed);
  await new Promise((done) => spawn(EXE, [`--export-pages=${path.join(work, 'pages.zip')}`]).once('exit', done));
  makeUpdate(path.join(work, 'pages.zip'), NEW, feed);
  const server = http.createServer((request, response) => {
    const name = path.basename(request.url);
    if (name === 'update.json') return response.end(JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(feed, name))), ...changes }));
    fs.createReadStream(path.join(feed, name)).on('error', () => response.writeHead(404).end()).pipe(response);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const env = { PLANNER_UPDATE_URL: `http://127.0.0.1:${server.address().port}/` };

  let app = await launch(t, path.join(work, 'update'), env);
  await app.text('#updateStatus', `The next start runs version ${NEW}.`);
  await app.close();
  app = await launch(t, path.join(work, 'update'), env);
  await app.text('#updateStatus', `Version ${NEW} is the newest.`);
  await app.close();

  changes = { native: 999 };
  if (!appimage) {
    app = await launch(t, path.join(work, 'native'), env);
    await app.text('#updateStatus', `Version ${NEW} could not be installed by itself.`);
    return app.close();
  }
  // An AppImage replaces itself. The new one has one more byte at its end, so that it can be told apart.
  fs.copyFileSync(EXE, own);
  fs.chmodSync(own, 0o755);
  const next = Buffer.concat([fs.readFileSync(EXE), Buffer.from('!')]);
  fs.writeFileSync(path.join(feed, 'new.AppImage'), next);
  changes.appimage = describeFile('new.AppImage', next);
  const profile = path.join(work, 'native');
  app = await launch(t, profile, env, own);
  await app.text('#updateStatus', `The next start runs version ${NEW}.`);
  assert.equal(fs.statSync(own).size, next.length - 1, 'The app was replaced while it was open');
  await app.close();
  start(own, profile, env);
  await until('the new AppImage', async () => fs.statSync(own).size === next.length, 60_000);
  // The new one starts by itself, with the same profile.
  const running = () => fs.readdirSync('/proc').filter((id) => /^\d+$/.test(id)).filter((id) => {
    try {
      return fs.readFileSync(`/proc/${id}/environ`, 'utf8').includes(`APPIMAGE=${own}`) && fs.readFileSync(`/proc/${id}/cmdline`, 'utf8').includes(`--user-data-dir=${profile}`);
    } catch {
      return false;
    }
  });
  await until('the new app', async () => running().length);
  await wait(3000);
  assert.ok(running().length, 'The new app did not stay open');
  for (const id of running()) process.kill(Number(id));
});

test('installed by install-linux.sh, it runs on the system WebKit, also after an update of the app itself', { skip: !EXE.endsWith('.AppImage') && 'needs an AppImage' }, async (t) => {
  const home = path.join(work, 'home');
  const apps = path.join(home, 'Applications');
  const appimage = path.join(apps, 'SkyBlock-Planner.AppImage');
  const program = path.join(apps, 'SkyBlock-Planner', 'sky-block-planner');
  const launcher = path.join(apps, 'SkyBlock-Planner', 'start');
  const NEW = '99.0.1';
  const feed = path.join(work, 'feed-system');
  const next = Buffer.concat([fs.readFileSync(EXE), Buffer.from('!')]); // One more byte, so that it can be told apart.
  fs.mkdirSync(feed);
  fs.writeFileSync(path.join(feed, 'new.AppImage'), next);
  await new Promise((done) => spawn(EXE, [`--export-pages=${path.join(feed, 'pages.zip')}`]).once('exit', done));
  makeUpdate(path.join(feed, 'pages.zip'), NEW, feed);
  // The release and this repository, as install-linux.sh and the app download from them.
  const files = {
    '/releases/latest/download/SkyBlock-Planner-x86_64.AppImage': EXE,
    '/raw/main/src-tauri/icons/icon.png': path.join(__dirname, '..', 'src-tauri', 'icons', 'icon.png'),
  };
  const server = http.createServer((request, response) => {
    const name = path.basename(request.url);
    if (name === 'update.json') {
      const update = JSON.parse(fs.readFileSync(path.join(feed, name)));
      return response.end(JSON.stringify({ ...update, native: 999, appimage: describeFile('new.AppImage', next) }));
    }
    const file = files[request.url] || path.join(feed, name);
    fs.createReadStream(file).on('error', () => response.writeHead(404).end()).pipe(response);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${server.address().port}`;

  const installer = spawn('sh', [path.join(__dirname, '..', 'scripts', 'install-linux.sh')], {
    env: { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), PLANNER_REPO: address },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  assert.equal(await new Promise((done) => installer.once('exit', done)), 0);
  const entry = fs.readFileSync(path.join(home, '.local', 'share', 'applications', 'skyblock-planner.desktop'), 'utf8');
  assert.ok(entry.includes(`Exec="${launcher}" %U`), entry);

  const profile = path.join(work, 'system');
  // The planner processes of this profile that run the program on the system's WebKit, and not on the AppImage's.
  const onSystem = () => fs.readdirSync('/proc').filter((id) => /^\d+$/.test(id)).filter((id) => {
    try {
      return fs.readlinkSync(`/proc/${id}/exe`) === program
        && fs.readFileSync(`/proc/${id}/cmdline`, 'utf8').includes(`--user-data-dir=${profile}`)
        && fs.readFileSync(`/proc/${id}/environ`, 'utf8').includes(`APPIMAGE=${appimage}`)
        && /\/usr\/\S*libwebkit2gtk-4\.1/.test(fs.readFileSync(`/proc/${id}/maps`, 'utf8'))
        && !fs.readFileSync(`/proc/${id}/maps`, 'utf8').includes('/.mount_');
    } catch {
      return false;
    }
  });
  // Also when it fails: an app that started again by itself would keep the tests from ending.
  t.after(() => {
    for (const id of fs.readdirSync('/proc').filter((id) => /^\d+$/.test(id))) {
      try {
        if (fs.readFileSync(`/proc/${id}/cmdline`, 'utf8').includes(`--user-data-dir=${profile}`)) process.kill(Number(id));
      } catch {}
    }
    server.closeAllConnections();
    server.close();
  });
  const app = await launch(t, profile, { PLANNER_UPDATE_URL: `${address}/` }, launcher);
  assert.ok(onSystem().length, 'The app does not run on the system WebKit');
  await app.text('#updateStatus', `The next start runs version ${NEW}.`);
  await app.close();
  start(launcher, profile, { PLANNER_UPDATE_URL: `${address}/` });
  await until('the new AppImage', async () => fs.statSync(appimage).size === next.length, 60_000);
  // The new one starts by itself through the start file, which takes the new program out of the AppImage.
  await until('the new app on the system WebKit', async () => onSystem().length, 60_000);
  await wait(3000);
  assert.ok(onSystem().length, 'The new app did not stay open');
});
