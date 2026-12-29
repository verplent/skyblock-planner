const { test, expect } = require('@playwright/test');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { EXE, connect, launch } = require('./app.js');
const { makeUpdate } = require('../scripts/make-update.js');

const NEW = '99.0.0';
const ACTIONS = '99.0.1'; // The newest Actions build, which is not released yet.
let feeds, server, url, app;

// Real updates with the pages of this app, only with higher versions, on a local update server.
test.beforeAll(async ({}, info) => {
  const work = info.outputPath('update');
  fs.mkdirSync(work, { recursive: true });
  execFileSync(EXE, [`--export-pages=${path.join(work, 'pages')}`]);
  feeds = { [NEW]: path.join(work, 'releases'), [ACTIONS]: path.join(work, 'actions') };
  for (const [version, feed] of Object.entries(feeds)) makeUpdate(path.join(work, 'pages'), version, feed);

  server = http.createServer((request, response) => {
    const [, folder, name] = /^\/(latest\/download|download\/actions-build)\/([^/]+)$/.exec(request.url) ?? [];
    if (!name) return response.writeHead(404).end();
    const feed = feeds[folder === 'latest/download' ? NEW : ACTIONS];
    if (name === 'update.json') {
      const manifest = JSON.parse(fs.readFileSync(path.join(feed, name)));
      return response.end(JSON.stringify(feed === feeds[NEW] ? { ...manifest, ...changes } : manifest));
    }
    fs.createReadStream(path.join(feed, name)).on('error', () => response.writeHead(404).end()).pipe(response);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  url = `http://127.0.0.1:${server.address().port}/`;
});
test.afterAll(() => server.close());

let changes = {};
test.beforeEach(() => { changes = {}; });
test.afterEach(() => app.close());

async function start(profile, env = {}) {
  app = await launch(profile, { PLANNER_UPDATE_URL: url, ...env });
  const page = await app.firstWindow();
  await page.waitForLoadState('load');
  return page;
}

const status = (page) => page.locator('#updateStatus');
const actionsBuilds = (page) => page.locator('#actionsBuilds');
const installed = async (page) => (await page.evaluate(() => window.plannerUpdates.state())).current;
const nextStart = (version) => `The next start runs version ${version}.`;

// The settings menu has to be open to use what is in it.
async function chooseActions(page, on) {
  await page.locator('#settings summary').click();
  // The page starts with the box empty and ticks it once it knows the setting.
  await expect(actionsBuilds(page)).toBeChecked({ checked: !on });
  await expect(actionsBuilds(page)).toBeEnabled({ timeout: 60_000 });
  await actionsBuilds(page).setChecked(on);
}

test('the next start runs the new version without a click, and keeps the progress', async ({}, info) => {
  const profile = info.outputPath('profile');
  let page = await start(profile);
  const first = await installed(page);
  expect(first).not.toBe(NEW);
  const pins = await page.evaluate(() => { state.pins = [Object.keys(D)[0]]; save(); return state.pins; });
  await expect(status(page)).toHaveText(nextStart(NEW), { timeout: 60_000 });
  await expect(page.locator('#updateButton')).toHaveCount(0);
  expect(await installed(page)).toBe(first); // Nothing changes under the user's hands.
  await app.close();
  page = await start(profile);
  expect(await installed(page)).toBe(NEW);
  await expect(page.locator('#homeView')).toBeVisible();
  expect(await page.evaluate(() => state.pins)).toEqual(pins);
  await expect(status(page)).toHaveText(`Version ${NEW} is the newest.`, { timeout: 60_000 });
});

test('a damaged download is refused, and a later start updates once it is fixed', async ({}, info) => {
  changes = { sha512: 'wrong' };
  const profile = info.outputPath('profile');
  let page = await start(profile);
  await expect(status(page)).toContainText('did not work', { timeout: 60_000 });
  expect(fs.existsSync(path.join(profile, 'updates', `${NEW}.pages`))).toBe(false);
  changes = {};
  await app.close();
  page = await start(profile);
  await expect(status(page)).toHaveText(nextStart(NEW), { timeout: 60_000 });
});

test('a version that cannot start is dropped, and an app that cannot replace itself links to the download', async ({}, info) => {
  changes = { native: 999 };
  const profile = info.outputPath('profile');
  const broken = path.join(profile, 'updates', '98.0.0.pages');
  fs.mkdirSync(path.dirname(broken), { recursive: true });
  fs.writeFileSync(broken, 'not an update');
  const page = await start(profile);
  expect(await installed(page)).not.toBe('98.0.0');
  expect(fs.existsSync(broken)).toBe(false);
  await expect(status(page)).toContainText(`Version ${NEW} could not be installed by itself.`);
  await expect(status(page).locator('a')).toHaveAttribute('href', /\/releases\/latest$/);
});

test('the next start also installs a change of the app itself, and the planner comes back', async ({}, info) => {
  test.skip(!process.env.PLANNER_EXE, 'Installs the app on this PC');
  test.setTimeout(240_000);
  const bundle = path.join(__dirname, '..', 'src-tauri', 'target', 'release', 'bundle', 'nsis');
  const setup = path.join(bundle, fs.readdirSync(bundle).find((name) => name.endsWith('-setup.exe')));
  fs.copyFileSync(setup, path.join(feeds[NEW], 'setup.exe'));
  const { installer } = makeUpdate(path.join(feeds[NEW], `SkyBlock-Planner-Update-${NEW}.pages`), NEW, info.outputPath('made'), setup);
  changes = { native: 999, installer: { ...installer, file: 'setup.exe' } };

  const profile = info.outputPath('my profile');
  const page = await start(profile);
  const pins = await page.evaluate(() => { state.pins = [Object.keys(D)[0]]; save(); return state.pins; });
  const license = path.join(path.dirname(EXE), 'LICENSE');
  await expect(status(page)).toHaveText(nextStart(NEW), { timeout: 60_000 });
  await app.close();
  fs.rmSync(license); // Only the installer brings it back.
  // Not launch(): this one ends at once, and the installer starts the planner again with the same arguments.
  const first = spawn(EXE, [`--user-data-dir=${profile}`, `--remote-debugging-port=${app.port}`], {
    env: { ...process.env, PLANNER_UPDATE_URL: url }, stdio: ['ignore', 'inherit', 'inherit'],
  });
  await new Promise((done) => first.once('exit', done));

  await expect.poll(() => fs.existsSync(license), { timeout: 90_000 }).toBe(true);
  const browser = await connect(app.port);
  const planner = () => browser.contexts()[0].pages().find((one) => one.url().endsWith('/index.html'));
  await expect.poll(() => Boolean(planner()), { timeout: 30_000 }).toBe(true);
  await planner().waitForLoadState('load');
  expect(await planner().evaluate(() => state.pins)).toEqual(pins);
  const gone = new Promise((done) => browser.once('disconnected', done));
  await planner().evaluate(() => window.plannerWindow.close()).catch(() => {});
  await gone;

  // This is still the same version, as if the installer had been stopped. The next start must not run it again. The
  // installer starts the planner without PLANNER_UPDATE_URL, so that one may have downloaded something from GitHub.
  const updates = path.join(profile, 'updates');
  await expect(() => fs.rmSync(updates, { recursive: true, force: true })).toPass({ timeout: 20_000 }); // It can still be closing.
  fs.mkdirSync(updates);
  fs.copyFileSync(setup, path.join(updates, `${NEW}.exe`));
  await expect(status(await start(profile))).toContainText(`Version ${NEW} could not be installed by itself.`, { timeout: 60_000 });
});

test('the setting switches to the newest Actions build, and back to the latest release', async ({}, info) => {
  const profile = info.outputPath('profile');
  const restart = async () => {
    await app.close();
    return start(profile);
  };
  let page = await start(profile);
  await expect(status(page)).toHaveText(nextStart(NEW), { timeout: 60_000 });
  await chooseActions(page, true);
  await expect(status(page)).toHaveText(nextStart(ACTIONS), { timeout: 60_000 });
  page = await restart();
  expect(await installed(page)).toBe(ACTIONS);

  await chooseActions(page, false);
  await expect(status(page)).toHaveText(nextStart(NEW), { timeout: 60_000 });
  page = await restart();
  expect(await installed(page)).toBe(NEW);

  // It stays on the release, and can still change to the Actions build again.
  page = await restart();
  expect(await installed(page)).toBe(NEW);
  await chooseActions(page, true);
  await expect(status(page)).toHaveText(nextStart(ACTIONS), { timeout: 60_000 });
  page = await restart();
  expect(await installed(page)).toBe(ACTIONS);
});

test('going back works when the latest release is the installed version', async ({}, info) => {
  const profile = info.outputPath('profile');
  let page = await start(profile);
  const first = await installed(page);
  changes = { version: first };
  await expect(status(page)).toHaveText(nextStart(NEW), { timeout: 60_000 });
  await chooseActions(page, true);
  await expect(status(page)).toHaveText(nextStart(ACTIONS), { timeout: 60_000 });
  await app.close();
  page = await start(profile);
  expect(await installed(page)).toBe(ACTIONS);
  await chooseActions(page, false);
  await expect(status(page)).toHaveText(nextStart(first), { timeout: 60_000 });
  await app.close();
  page = await start(profile);
  expect(await installed(page)).toBe(first);
});

test('the first start takes over what the old app saved, and only that one', async ({}, info) => {
  const profile = info.outputPath('profile');
  const old = { PLANNER_OLD_DATA: path.join(__dirname, 'electron-profile') };
  let page = await start(profile, old);
  expect(await page.evaluate(() => [state.pins, state.note])).toEqual([['Titanium Drill DR-X555'], 'Größe ✓']);
  expect(await page.evaluate(() => document.documentElement.dataset.mpTheme)).toBe('burgundy');
  await expect(actionsBuilds(page)).toBeChecked();
  await page.evaluate(() => { state.pins = []; save(); localStorage.removeItem('verplent-mining-planner-theme-desktop'); });
  await app.close();
  page = await start(profile, old);
  expect(await page.evaluate(() => [state.pins, document.documentElement.dataset.mpTheme])).toEqual([[], undefined]);
});
