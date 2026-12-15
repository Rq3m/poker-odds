// Run from the repository root with node test/menu-back.mjs and local Playwright browsers.
// PLAYWRIGHT_MODULE may point to a local playwright-core/index.mjs.
import assert from 'node:assert/strict';
import { setup, tableFrame, id, run } from './online-fixture.mjs';

async function check(p, base, mobile) {
  await setup(p, base, mobile);
  const click = action => p.click('#online [data-do="' + action + '"]');
  const dialog = p.locator('#online [role=dialog]');
  const body = dialog.locator('.sbody');
  const back = () => p.evaluate(() => backs.forEach(fn => fn()));
  const expectSheet = async name => {
    assert.deepEqual(await dialog.evaluateAll(ds => ds.map(d => d.getAttribute('aria-labelledby'))),
      name ? [name + '-title'] : []);
  };
  const state = tableFrame(id);
  async function connect(n) {
    await p.waitForFunction(n => sockets.length === n && socket.sent.includes('hello'), n);
    await p.evaluate(s => {
      frame({ t: 'welcome', userId: '0', name: 'Profile 0' });
      frame(s);
      frame(s);
    }, state);
    await p.waitForSelector('.bet.on');
  }
  await p.goto(base);
  await p.waitForSelector('.lobby');
  await click('ranks');
  await expectSheet('ranks');
  await back();
  await expectSheet(null);
  await p.waitForSelector('.lobby');
  await p.fill('[data-draft=code]', id);
  await click('join');
  await connect(1);

  for (const action of ['ranks','look','evening','m-hands','m-rating','m-awards','ranks']) {
    await click('menu');
    await expectSheet('table');
    const scroll = await body.evaluate(el => { el.scrollTop = 42; return el.scrollTop; });
    assert(scroll > 0);
    // Preserve the exact offset instead of letting Playwright scroll the tile into view.
    await dialog.locator('[data-do="' + action + '"]').evaluate(el => el.click());
    await expectSheet(action.replace('m-', ''));
    if (action === 'ranks' && state.table.members[8].name !== 'Тест') {
      state.table.members[8].name = state.table.seats[8].name = 'Тест';
      await p.evaluate(s => { frame(s); frame(s); }, state);
      await expectSheet('ranks');
      await p.evaluate(() => { socket.close(); socket.onclose({ code: 1006 }); });
      await expectSheet('ranks');
      await connect(2);
      await expectSheet('ranks');
    }
    await back();

    await expectSheet('table');
    assert.equal(await body.evaluate(el => el.scrollTop), scroll);
    assert.equal(await dialog.locator('.members > li').count(), 9);
    assert.match(await dialog.innerText(), /Тест/);
    await back();
    await expectSheet(null);
  }

  assert.equal(await p.locator('#online [data-do=menu]').count(), 1);
  assert.equal(await p.locator('.seat[data-user]').count(), 9);
  await p.evaluate(s => frame(s), tableFrame(id, true));
  await click('menu');
  await click('replay');
  assert.equal(await dialog.locator('#replay-title').count(), 1);
  await back();
  await expectSheet('table');
  await click('ranks');
  // A different table's state must invalidate the saved menu even while ranks is open.
  await p.evaluate(s => frame(s), tableFrame('q7m9x2pk3a'));
  await back();
  await expectSheet(null);
  await click('menu');
  assert.match(await dialog.innerText(), /q7m9x2pk3a/);
  await back();
  await expectSheet(null);
  assert.deepEqual(await p.evaluate(() => [backs.length, sockets.filter(s => s.readyState === 1).length,
    sockets.map(s => s.sent.filter(t => t !== 'ping'))]), [1,1,[['hello'],['hello']]]);
}

await run(check);
