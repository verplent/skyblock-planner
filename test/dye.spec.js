const { test, expect } = require('@playwright/test');
const { launch } = require('./app.js');

// How many points of the preview are clearly red.
const red = (page) => page.evaluate(() => {
  const canvas = document.querySelector('.dp-canvas');
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] > 120 && data[i + 1] < 40 && data[i + 2] < 40 && data[i + 3]) count++;
  return count;
});

test('Dye planner wears real armor, dyes it and keeps the outfit', async ({}, info) => {
  const app = await launch(info.outputPath('profile'));
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForLoadState('load');
  // What the planner before this one saved.
  await page.evaluate(() => {
    state.dyePlanner = { parts: ["Necron's Armor", 'Diamond Armor', 'Diamond Armor', 'Nothing'].map((set) => ({ set, dye: 'Mango Dye' })) };
    v7Go('dye');
  });
  const slots = page.locator('.dp-slot:not(.dp-all)');
  await expect(slots).toHaveText(["Necron's HelmetCan’t be dyed", 'Diamond ChestplateMango Dye', 'Diamond LeggingsMango Dye', 'No bootsBoots']);

  // A whole set. A head takes no dye, the rest does.
  const cards = page.locator('.dp-set');
  expect(await cards.count()).toBeGreaterThan(290);
  await page.locator('.dp-choose .search').fill('superior dragon');
  await cards.first().click();
  await expect(slots.nth(3)).toHaveText('Superior Dragon BootsNot dyed');
  await page.locator('.dp-choose').getByRole('button', { name: 'Dyes', exact: true }).click();
  await expect(page.locator('.dp-dye')).toHaveCount(69);
  const before = await red(page);
  await page.locator('.dp-dye', { hasText: 'Sangria' }).click();
  await expect(slots).toHaveText(['Superior Dragon HelmetCan’t be dyed', 'Superior Dragon ChestplateSangria Dye', 'Superior Dragon LeggingsSangria Dye', 'Superior Dragon BootsSangria Dye']);
  await expect.poll(() => red(page)).toBeGreaterThan(before + 10_000);

  // One piece only.
  await slots.nth(3).click();
  await page.locator('.dp-dye', { hasText: 'Aurora' }).click();
  await expect(slots.nth(2)).toContainText('Sangria Dye');
  await expect(slots.nth(3)).toContainText('Aurora Dye');
  await slots.nth(0).click();
  await expect(page.locator('.dp-dye').first()).toBeDisabled();

  // A helmet skin, and one piece of another set.
  await page.locator('.dp-skins button', { hasText: 'Helmet skins' }).click();
  await expect(cards.filter({ hasText: 'Superior Dragon Helmet' })).toHaveCount(await cards.count());
  await cards.filter({ hasText: 'Baby' }).click();
  await expect(slots.nth(0)).toHaveText('Superior Dragon HelmetBaby Skin');
  await page.locator('.dp-choose').getByRole('button', { name: 'All', exact: true }).click();
  await expect(cards).toHaveCount(146);
  // A skin of another helmet brings its helmet along.
  await cards.filter({ hasText: 'Hot Head' }).click();
  await expect(slots.nth(0)).toHaveText('Shadow Assassin HelmetHot Head Skin');
  await page.locator('.dp-choose').getByRole('button', { name: 'Armor', exact: true }).click();
  await page.locator('.dp-choose .search').fill('glacite helmet');
  await cards.first().click();
  await expect(slots.nth(0)).toContainText('Glacite Helmet');
  await expect(slots.nth(1)).toContainText('Sangria Dye');

  await page.reload();
  await page.evaluate(() => v7Go('dye'));
  await expect(slots.nth(0)).toContainText('Glacite Helmet');
  await expect(slots.nth(3)).toContainText('Aurora Dye');
  expect(errors).toEqual([]);
  await app.close();
});
