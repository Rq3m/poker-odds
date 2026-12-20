import assert from 'node:assert/strict';
import { setup, tableFrame, id, run } from './online-fixture.mjs';

await run(async (p, base, mobile) => {
  await setup(p, base, mobile);
  const api = 'https://table.invalid/tables/' + id;
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' };
  const sample = id + '_' + 'a'.repeat(32);
  const next = id + '_' + 'b'.repeat(32);
  let granted = false, current = sample, count = 0, ended = false;
  let delay = false, started, release;
  const leaks = [];
  p.on('request', req => {
    // The original navigation URL comes from Telegram. No follow-up request may repeat it.
    if (req.isNavigationRequest() && req.url() === base + '?tgWebAppStartParam=' + sample) return;
    if (req.url().includes(sample) || (!req.url().startsWith('https://table.invalid/') &&
      JSON.stringify(req.headers()).includes(sample))) leaks.push(req.resourceType());
  });
  // Intercept the SDK after fixture setup, without loading Telegram or sending data.
  await p.route('https://telegram.org/**', r => r.fulfill({ contentType: 'application/javascript', body: `
    const fragment = new URLSearchParams(location.hash.slice(1));
    const initData = fragment.get('tgWebAppData') || sessionStorage.getItem('__telegram__initParams');
    if (initData) {
      if (initData === 'normal') sessionStorage.setItem('__telegram__initParams', initData);
      const start_param = new URLSearchParams(initData).get('start_param');
      Object.assign(Telegram.WebApp, { initData, initDataUnsafe: {start_param} });
    }
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(text) { window.copied = text; } } });
  ` }));
  await p.route(api + '**', async r => {
    const req = r.request();
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
    if (req.method() === 'GET') return r.fulfill({ headers, status: granted ? 200 : 403, json: granted ? { id } : {} });
    const data = req.postDataJSON();
    assert(!JSON.stringify(data).includes(sample));
    if (data.action === 'join') {
      count++;
      const valid = current && req.headers().authorization === 'tma start_param=' + current;
      if (valid) granted = true;
      return r.fulfill({ headers, status: valid ? 200 : 403, json: {} });
    }
    if (data.action === 'disable') current = null;
    if (data.action === 'replace') current = next;
    if (data.action === 'finish') ended = data.confirm === true;
    if (data.action === 'invite' && delay) await new Promise(resolve => { release = resolve; started(); });
    await r.fulfill({ headers, json: { link: current } });
  });
  const click = action => p.click('#online [data-do="' + action + '"]');
  const hello = () => p.waitForFunction(() => window.socket?.sent.includes('hello'));
  const launch = token => p.goto(base + '?tgWebAppStartParam=' + token +
    '#tgWebAppPlatform=ios&tgWebAppData=' + encodeURIComponent('start_param=' + token));
  const clean = async token => assert(await p.evaluate(token =>
    ![document.body.textContent, location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)]
      .some(text => text.includes(token)), token));
  await p.goto(base + '#tgWebAppData=normal&tgWebAppPlatform=ios');
  await p.waitForSelector('.lobby');
  assert.equal(await p.locator('[data-do=create]').count(), 0);
  const original = p.url();
  await p.reload();
  await p.waitForSelector('.lobby');
  assert.equal(p.url(), original);
  assert(await p.evaluate(() => sessionStorage.getItem('__telegram__initParams') === 'normal'));
  await p.goto(base + '?table=' + id);
  await p.waitForSelector('.notice');
  assert(await p.evaluate(() => !sockets.length && !document.querySelector('[data-pass]')));
  assert.equal(count, 0);
  await launch(next);
  await p.waitForSelector('.notice');
  assert(await p.evaluate(() => !sockets.length));
  await launch(sample);
  await hello();
  assert.equal(count, 2);
  assert(p.url().endsWith('#tgWebAppPlatform=ios'));
  const state = tableFrame(id);
  await p.evaluate(s => frame(s), state);
  await p.waitForSelector('.bet.on');
  await clean(sample);
  assert.equal(await p.locator('[data-do=invite]').count(), 0);
  await click('menu');
  assert.equal(await p.locator('[data-do=finish]').count(), 0);
  await p.evaluate(() => socket.onclose({ code: 4004 }));
  await p.waitForSelector('.notice');
  assert.equal(await p.locator('.ofelt:visible,.mine:visible,[role=dialog]:visible,.side-chat:visible').count(), 0);
  // Returning by identity, without a link. Ordinary reload retains SDK state.
  await p.goto(base + '?table=' + id);
  await hello();
  await p.reload();
  await hello();
  assert.equal(count, 2);
  state.table.you.isCreator = true;
  state.table.creatorId = '0';
  await p.evaluate(s => frame(s), state);
  await click('invite');
  assert((await p.locator('#online .sbody').innerText()).includes('сохраняют доступ'));
  const dialog = p.locator('.private-pass');
  for (let i = 0; i < 2; i++) {
    await click('show-link');
    await dialog.waitFor();
    await dialog.locator('.cta').click();
    assert(await p.evaluate(token => window.copied.endsWith('?startapp=' + token), sample));
    await dialog.locator('.link').click();
    await clean(sample);
  }
  await click('disable-link');
  await p.waitForSelector('.otoast.on');
  assert.equal(current, null);
  p.once('dialog', d => d.accept());
  await click('replace-link');
  await dialog.waitFor();
  assert((await dialog.innerText()).includes(next));
  await dialog.locator('.link').click();
  delay = true;
  for (const leave of ['minimize', 'close']) {
    const pending = new Promise(resolve => { started = resolve; });
    await click('show-link');
    await pending;
    if (leave === 'close') {
      await p.evaluate(() => backs.forEach(fn => fn()));
      await click('invite');
    } else await p.evaluate(() => { for (const fn of events.deactivated) fn(); for (const fn of events.activated) fn(); });
    const completed = p.waitForResponse(r => r.url() === api + '/access');
    release();
    await completed;
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await clean(next);
  }
  await p.click('button[data-do=close-sheet]');
  await click('menu');
  assert(await p.isDisabled('[data-do=finish]'));
  state.table.hand = null;
  state.table.you.legal = null;
  await p.evaluate(s => frame(s), state);
  p.once('dialog', d => d.dismiss());
  await click('finish');
  assert(!ended);
  p.once('dialog', d => d.accept());
  await click('finish');
  await p.waitForSelector('.lobby');
  assert(ended);
  assert.deepEqual(leaks, []);
});
