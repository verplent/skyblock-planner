const { test, expect } = require('@playwright/test');
const { launch } = require('./app.js');

test('typing anywhere and Ctrl + F open the search', async ({}, info) => {
  const app = await launch(info.outputPath('profile'));
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForLoadState('load');
  const query = page.locator('#v7query');
  const leave = () => page.evaluate(() => document.activeElement.blur());

  await leave();
  await page.keyboard.type('hyperion');
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('hyperion');
  await expect(page.locator('#v7matches')).toContainText('Hyperion');

  // A new word replaces the old one, and what is open makes room for it.
  await leave();
  await page.evaluate(() => { document.getElementById('settings').open = true; });
  await page.keyboard.type('drill');
  await expect(query).toHaveValue('drill');
  await expect(page.locator('#settings')).not.toHaveAttribute('open');

  await page.evaluate(() => { v7Dialog.classList.remove('hidden'); });
  await expect(page.locator('.v7-detail')).toBeVisible();
  await page.keyboard.press('Control+f');
  await expect(page.locator('.v7-detail')).toBeHidden();
  await expect(query).toBeFocused();
  await expect(query).toHaveValue('drill');
  await page.keyboard.type('x');
  await expect(query).toHaveValue('x');

  // Minecraft sends a letter without its key when it can't name the key.
  await leave();
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keypress', { charCode: 246, bubbles: true, cancelable: true })));
  await expect(query).toHaveValue('ö');

  // Shortcuts, Space and other text boxes stay as they are.
  await query.fill('');
  await leave();
  await page.keyboard.press('Control+b');
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowDown');
  await expect(query).not.toBeFocused();
  await page.evaluate(() => v7Go('mobs'));
  const mobs = page.locator('#v7View input').first();
  await mobs.click();
  await page.keyboard.type('ghost');
  await expect(mobs).toHaveValue('ghost');
  await expect(query).toHaveValue('');
  expect(errors).toEqual([]);
  await app.close();
});
