import assert from 'node:assert/strict';
import { setup, tableFrame, id, run } from './online-fixture.mjs';

await run(async (p, base, mobile) => {
  await setup(p, base, mobile);
  const api = 'https://table.invalid/tables/' + id;
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type' };
  const sample = 'a'.repeat(32);
  let granted = false, issued = 0, revoked = false, release;
  let delay = false, started;
  await p.route(api + '**', async r => {
    const req = r.request();
    assert(!req.url().includes(sample));
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers });
    if (req.method() === 'GET') return r.fulfill({ headers, status: granted ? 200 : 403, json: granted ? { id } : {} });
    const data = req.postDataJSON();
    if (data.action === 'redeem') {
      granted = data.code === sample;
      return r.fulfill({ headers, status: granted ? 200 : 403, json: {} });
    }
    if (data.action === 'revoke') revoked = data.ref === String(issued);
    if (data.action === 'issue') {
      issued++;
      if (delay) await new Promise(resolve => { release = resolve; started(); });
    }
    const ref = String(issued);
    await r.fulfill({ headers, json: { ref, code: data.action === 'issue' ? sample : undefined,
      passes: revoked ? [] : [{ ref, expires: Date.now() + 60000, used: false }] } });
  });
  const click = action => p.click('#online [data-do="' + action + '"]');
  await p.addInitScript(() => localStorage.setItem('poker-online:evening', 'preserve'));
  await p.goto(base);
  await p.waitForSelector('.lobby');
  assert.equal(await p.locator('[data-do=create]').count(), 0);
  await p.goto(base + '?table=' + id);
  await p.waitForSelector('[data-pass]');
  assert(await p.evaluate(() => !sockets.length && localStorage.getItem('poker-online:evening') === 'preserve'));
  await p.fill('[data-pass]', 'b'.repeat(32));
  await click('redeem');
  await p.waitForSelector('.otoast.on');
  assert(await p.evaluate(() => !sockets.length && !document.querySelector('[data-pass]').value));
  await p.fill('[data-pass]', sample);
  await click('redeem');
  await p.waitForFunction(() => window.socket?.sent.includes('hello'));
  const state = tableFrame(id);
  await p.evaluate(s => frame(s), state);
  await p.waitForSelector('.bet.on');
  await click('menu');
  await p.evaluate(() => socket.onclose({ code: 4004 }));
  await p.waitForSelector('[data-pass]');
  assert.equal(await p.locator('.ofelt:visible,.mine:visible,[role=dialog]:visible,.side-chat:visible').count(), 0);
  assert(await p.evaluate(() => localStorage.getItem('poker-online:evening') === 'preserve'));
  await click('calc');
  await p.waitForSelector('#hero button');
  // Simulate a separate owner login.
  await p.goto(base);
  await p.fill('[data-draft=code]', id);
  await click('join');
  await p.waitForFunction(() => window.socket?.sent.includes('hello'));
  state.table.you.isCreator = true;
  state.table.creatorId = '0';
  await p.evaluate(s => frame(s), state);
  await click('invite');
  await click('pass-issue');
  const dialog = p.locator('.private-pass');
  await dialog.waitFor();
  assert(await dialog.evaluate((el, sample) => el.innerText.includes('№1') && el.innerText.includes(sample), sample));
  await p.click('.private-pass button');
  assert(await dialog.evaluate(el => !el.querySelector('strong').textContent));
  await click('pass-revoke');
  await p.waitForSelector('[data-do=pass-revoke]', { state: 'detached' });
  assert(revoked);
  delay = true;
  for (const leave of ['minimize', 'close']) {
    const issuedRequest = new Promise(resolve => { started = resolve; });
    await click('pass-issue');
    await issuedRequest;
    if (leave === 'close') {
      await p.evaluate(() => backs.forEach(fn => fn()));
      await click('invite');
    } else await p.evaluate(() => { for (const fn of events.deactivated) fn(); for (const fn of events.activated) fn(); });
    const completed = p.waitForResponse(r => r.url() === api + '/access');
    release();
    await completed;
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert(await p.evaluate(sample => !document.querySelector('.private-pass').open &&
      ![document.body.textContent, location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)]
        .some(text => text.includes(sample)), sample));
  }
});
