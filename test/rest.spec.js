const { test, expect } = require('@playwright/test');
const { launch, native, showForm } = require('./app.js');

test('the planner rests behind a game and while it is minimized', async ({}, info) => {
  const app = await launch(info.outputPath('profile'));
  const page = await app.firstWindow();
  await page.waitForLoadState('load');
  const title = await page.evaluate(async () => `SkyBlock Planner ${(await plannerUpdates.state()).current}`);
  await page.evaluate(() => { page = 'recipe'; state.selected = "Divan's Drill"; render(); });
  const glint = () => page.evaluate(() => document.getAnimations().find((one) => one.animationName === 'shine26')?.currentTime);
  const moves = async () => {
    const before = await glint();
    await page.waitForTimeout(500);
    return (await glint()) !== before;
  };
  await expect.poll(async () => typeof await glint()).toBe('number');

  // The drill in the sidebar is an animated picture. It only loads once it can be seen.
  const picture = page.locator('#sidebar img[src$=".gif"]');
  await page.evaluate(() => {
    const drill = [...document.querySelectorAll('#sidebar img')].find((one) => /gif$/.test(one.dataset.moving || one.src));
    for (let list = drill; (list = list.parentElement.closest('details')); ) list.open = true;
    drill.scrollIntoView({ block: 'center' });
  });

  // Whether a new window gets the focus is up to Windows, so give it back first.
  const game = await showForm({ focus: true });
  await expect.poll(() => page.evaluate(() => plannerRest.on())).toBe(true);
  expect(await moves()).toBe(false);
  await expect(picture).toHaveCount(0);
  await expect.poll(() => native('priorities', app.pid)).toEqual(['BelowNormal']);
  game.kill();

  native('focus', title);
  await expect.poll(() => page.evaluate(() => plannerRest.on())).toBe(false);
  expect(await moves()).toBe(true);
  await expect(picture).toHaveCount(1);
  await expect.poll(() => native('priorities', app.pid)).toEqual(['Normal']);

  await page.evaluate(() => plannerWindow.minimize());
  await expect.poll(() => page.evaluate(() => document.hidden)).toBe(true);
  native('focus', title);
  await expect.poll(() => page.evaluate(() => document.hidden)).toBe(false);
  await app.close();
});
