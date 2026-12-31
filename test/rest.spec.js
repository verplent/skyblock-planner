const { test, expect } = require('@playwright/test');
const { launch, native, showForm } = require('./app.js');

// Playwright makes every page believe that it has the focus and can be seen, which is what this test is about.
// So it lets go of the app and talks to the page itself.
async function withoutPlaywright(app) {
  await app.firstWindow();
  await app.context().browser().close();
  const pages = await (await fetch(`http://127.0.0.1:${app.port}/json`)).json();
  const socket = new WebSocket(pages.find(({ url }) => url.endsWith('/index.html')).webSocketDebuggerUrl);
  await new Promise((done, failed) => { socket.onopen = done; socket.onerror = failed; });
  const waiting = new Map();
  let calls = 0;
  socket.onmessage = ({ data }) => {
    const { id, result } = JSON.parse(data);
    waiting.get(id)?.(result);
  };
  const send = (method, params) => new Promise((done, failed) => {
    if (socket.readyState !== WebSocket.OPEN) failed(new Error('The page is gone'));
    setTimeout(() => failed(new Error(`No answer to ${method} ${JSON.stringify(params)}`)), 4000);
    waiting.set(++calls, done);
    socket.send(JSON.stringify({ id: calls, method, params }));
  });
  // Windows on GitHub has its animations turned off, and then the planner shows none either.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  return async (code, ...args) => {
    const expression = `(${code})(...${JSON.stringify(args)})`;
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
}

test('the planner rests behind a game and while it is minimized', async ({}, info) => {
  test.setTimeout(240_000);
  const app = await launch(info.outputPath('profile'));
  const run = await withoutPlaywright(app);
  await expect.poll(() => run(() => document.readyState === 'complete' && Boolean(window.plannerRest))).toBe(true);
  const title = await run(async () => `SkyBlock Planner ${(await plannerUpdates.state()).current}`);
  const resting = () => run(() => plannerRest.on());
  const moves = () => run(async () => {
    const glint = () => document.getAnimations().find((one) => one.animationName === 'shine26').currentTime;
    const before = glint();
    await new Promise((done) => setTimeout(done, 500));
    return glint() !== before;
  });
  // The drill in the sidebar is an animated picture.
  const animated = () => run(() => document.querySelectorAll('#sidebar img[src$=".gif"]').length);

  expect(native('focus', title)).toBe(true);
  await expect.poll(resting).toBe(false);
  await run(() => {
    page = 'recipe';
    state.selected = "Divan's Drill";
    render();
    const drill = document.querySelector('#sidebar img[src$=".gif"]');
    for (let list = drill; (list = list.parentElement.closest('details')); ) list.open = true;
    drill.scrollIntoView({ block: 'center' }); // It only loads once it can be seen.
  });
  await expect.poll(() => run(() => document.querySelector('#sidebar img[src$=".gif"]').naturalWidth)).toBeGreaterThan(0);
  expect(await moves()).toBe(true);

  // More than once, because the order in which Windows moves the focus is not always the same.
  for (let i = 0; i < 3; i++) {
    const game = await showForm({ focus: true });
    await expect.poll(resting).toBe(true);
    expect(await moves()).toBe(false);
    expect(await animated()).toBe(0);
    await expect.poll(() => native('priorities', app.pid), { timeout: 15_000 }).toEqual(['BelowNormal']);
    game.kill();

    // Another window of the test machine can come to the front in between. The planner has to notice in any case.
    await expect(async () => {
      expect(native('focus', title)).toBe(true);
      await expect.poll(resting).toBe(false);
      expect(await moves()).toBe(true);
      expect(await animated()).toBe(1);
      expect(native('priorities', app.pid)).toEqual(['Normal']);
    }).toPass({ timeout: 40_000 });
  }

  await run(() => { plannerWindow.minimize(); });
  await expect.poll(() => run(() => document.hidden)).toBe(true);
  expect(native('focus', title)).toBe(true);
  await expect.poll(() => run(() => document.hidden)).toBe(false);
  await expect.poll(resting).toBe(false);

  const closed = app.waitForEvent('close');
  run(() => { plannerWindow.close(); }).catch(() => {});
  await closed;
});
