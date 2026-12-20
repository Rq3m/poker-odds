// Run from the project root with PLAYWRIGHT_MODULE and CHROMIUM pointing to local installations.
// An isolated production build, no .env, Telegram SDK, fonts, game server or external requests.
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build, preview } from 'vite';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const outDir = await mkdtemp(join(tmpdir(), 'poker-desktop-'));
const shots = join(process.cwd(), 'preview', 'v2');
await mkdir(shots, { recursive: true });
const id = 'k3m9x2pq7a';
const config = {
  envDir: false, logLevel: 'error',
  define: {
    'import.meta.env.VITE_TG_BOT': JSON.stringify('example_bot'),
    'import.meta.env.VITE_TG_APP': JSON.stringify(''),
    'import.meta.env.VITE_SERVER_URL': JSON.stringify('https://table.invalid'),
  },
  build: { outDir }, preview: { host: '127.0.0.1', port: 0 },
};
let browser, server;
try {
  await build(config);
  server = await preview(config);
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const errors = [];
  async function pageFor(telegram) {
    const p = await browser.newPage({ serviceWorkers: 'block', reducedMotion: 'reduce' });
    p.setDefaultTimeout(3000);
    p.on('pageerror', e => { errors.push(e); console.error(e); });
    await p.route('**/*', r => {
      const url = r.request().url();
      if (url.startsWith(base)) return r.continue();
      if (telegram && url === 'https://table.invalid/memory/tables') {
        return r.fulfill({ json: { tables: [] }, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization' } });
      }
      if (telegram && url === 'https://table.invalid/tables/' + id) {
        return r.fulfill({ json: { id }, headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      return r.abort();
    });
    if (telegram) await p.addInitScript(() => {
      const events = {};
      window.Telegram = { WebApp: {
        platform: 'tdesktop', initData: 'synthetic', ready() {}, expand() {}, isVersionAtLeast: () => true,
        onEvent(name, fn) { (events[name] ??= []).push(fn); },
        requestFullscreen() { this.isFullscreen = true; events.fullscreenChanged.forEach(f => f()); },
        exitFullscreen() { this.isFullscreen = false; events.fullscreenChanged.forEach(f => f()); },
      }};
      window.sent = [];
      window.WebSocket = class {
        readyState = 1;
        constructor() { window.socket = this; setTimeout(() => this.onopen(), 10); }
        send(data) { window.sent.push(JSON.parse(data)); }
        close() {}
      };
      window.frame = f => {
        if (f.t === 'state') window.state = f;
        socket.onmessage({data:JSON.stringify(f)});
      };
    });
    return p;
  }
  const game = await pageFor(true);
  const web = await pageFor(false);
  async function checkTable() {
    // Let ResizeObserver reposition the dealer after the raise controls change the felt height.
    await game.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const issues = await game.evaluate(() => {
      const boxes = selector => [...document.querySelectorAll(selector)]
        .filter(el => el.offsetWidth && getComputedStyle(el).visibility !== 'hidden')
        .map(el => el.getBoundingClientRect());
      const problems = [];
      const board = boxes('.board .slot.on');
      const bets = boxes('.bet.on');
      const people = boxes('.seat .tag, .seat .hold, .seat .ava, .seat .note');
      const center = [...board,...boxes('.pot.on, .status, .wins')];
      const check = (a,b,label) => {
        for (const x of a) for (const y of b) {
          if (x !== y && Math.min(x.right,y.right)>Math.max(x.left,y.left) &&
            Math.min(x.bottom,y.bottom)>Math.max(x.top,y.top)) problems.push(label+" "+[x.x,x.y,x.width,x.height,y.x,y.y,y.width,y.height].map(Math.round));
        }
      };
      const selector = '.act, .slide button, [data-raise], .presets button, .side-chat input, .side-chat [data-do=t-send]';
      const controls = boxes(selector);
      if (innerWidth>=800) check(boxes('.otray button, .tbtn em'),[...people,...bets,...controls],'tray/table');
      check(controls,controls,'controls');
      check(controls,[...board,...bets,...people,...boxes('.mine')],'control/table');
      for (const el of document.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        if (el.disabled || !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) problems.push('blocked '+el.dataset.do);
      }
      check(bets,bets,'bets');
      check(bets,center,'bet/center');
      check(bets,people,'bet/seat');
      check(people,board,'seat/board');
      if (innerWidth>=900 || innerWidth<=430) check(boxes(".seat:not(.shown) .hold"),boxes(".seat .ava"),"backs/avatar");
      check(boxes('.dealer.on'),[...board,...bets],'dealer');
      for (const rect of [...board,...bets,...controls,...boxes('.side-chat, .mine, .seat .tag')]) {
        if (rect.left<0 || rect.top<0 || rect.right>innerWidth || rect.bottom>innerHeight) problems.push('clipped');
      }
      return problems;
    });
    assert.deepEqual(issues,[], JSON.stringify(game.viewportSize())+' '+issues);
  }
  const sizes = [[1586,992],[860,640],[899,680],[900,600],[901,600],[960,600],[1024,640],[1366,768],[800,700],[1440,900],[1280,720],[1024,768],[320,740],[375,740]];
  const full = '#online-fullscreen';
  const draft = '[data-talk-draft]';
  for (const [width,height] of sizes) {
    const size = {width,height};
    const shot = (p,name) => p.screenshot({path:join(shots, width+'x'+height+'-'+name+'.png')});
    await web.setViewportSize(size);
    await web.goto(base);
    await web.click('#hero button');
    await shot(web,'picker');
    for (const [rank,suit] of [[12,1],[11,2]]) {
      await web.click('[data-rank="'+rank+'"]');
      await web.click('[data-suit="'+suit+'"]');
    }
    await web.waitForSelector('#picker',{state:'hidden'});
    await web.waitForFunction(() => document.querySelector('#result').textContent.includes('%'));
    assert(await web.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await shot(web,'odds');
    await web.click('#open-online');
    assert.equal(await web.getAttribute('.notice a','href'), 'https://t.me/example_bot?startapp=');
    await shot(web,'telegram');
    await web.goto(base+'?table='+id);
    assert.equal(await web.getAttribute('.notice a','href'), 'https://t.me/example_bot?startapp='+id);
    await game.setViewportSize(size);
    await game.goto(base);
    await game.waitForSelector('.lobby');
    await game.waitForSelector('.mtables',{state:'detached'});
    await shot(game,'lobby');
    await game.fill('[data-draft=code]', id);
    await game.click('[data-do=join]');
    await game.waitForFunction(() => sent.some(m => m.t === 'hello'));
    await game.evaluate(() => frame({t:'welcome', userId:'0',name:'Сергей'}));
    for (let count = 5; count <= 9; count++) {
      for (const reveal of [false,true]) {
        await game.evaluate(({count,reveal,id}) => {
          const names = ['Сергей','Анна','Александр','Вера','Матвей','Лиза','Виктор','Кира','Андрей'];
          const cards = ['AhKd','AsQc','JcJs','9s9h','7c7h','6d6h','5c5d','4c4s','3s3h'];
          const board = ['Ad','Ks','8h','2c','Td'];
          const seats = names.map((name,i) => i >= count ? null : {
            userId:String(i), name, chips:2500+i*50, photo:null, online:true, inHand:!reveal,
            folded:false, sittingOut:false, bet:reveal?0:i===0?50:100, timeBank:60000,
          });
          const members = seats.filter(Boolean).map((s,seat)=>({...s,seat}));
          const ids = members.map(m=>m.userId);
          const hand = {id:count,street:'river',button:2,sbSeat:3,bbSeat:4,board,pot:count*200-50,
            currentBet:100,toActSeat:0,deadline:Date.now()+25000,timeBank:false,pausedLeft:null,
            straddleSeat:null,runItTwice:null,actions:[]};
          const result = {id:count,board,byFold:false,runs:null,
            pots:[{amount:count*200,eligible:ids,winners:['0']}],
            delta:Object.fromEntries(ids.map((u,i)=>[u,i?-200:(count-1)*200])),
            shown:Object.fromEntries(ids.map((u,i)=>[u,{cards:cards[i].match(/../g),category:i?1:2}]))};
          frame({t:'state',table:{id,mode:'cash',creatorId:'1',smallBlind:5,bigBlind:10,helper:false,
            running:true,seats,members,hand:reveal?null:hand,lastHand:reveal?result:null,nextHandAt:reveal?Date.now()+7000:null,
            issued:[],rules:{straddle:false,runItTwice:true},groupLink:null,tournament:null,
            you:{userId:'0',seat:0,isCreator:false,chips:2500,hole:['Ah','Kd'],rabbit:null,canRabbit:false,
              legal:reveal?null:{canCheck:false,toCall:50,canRaise:true,minRaiseTo:200,maxRaiseTo:2550}}}});
          if (count===5 && !reveal) frame({t:'chat',lines:['Всем привет!','Привет! Ещё одну раздачу?','Я за'].map((text,i)=>({
            text,id:i+1,name:names[i],userId:String(i),at:Date.now()}))});
        },{count,reveal,id});
        await game.waitForSelector(reveal?'.showdown':'.bet.on');
        assert.equal(await game.locator(reveal?'.seat[data-user]':'.bet.on').count(),count);
        if (!reveal && count===9) await game.click('[data-do=peek]');
        await checkTable();
        if (count===9 || count===5) await shot(game,(reveal?'showdown':'table')+count);
        if (count===5 && !reveal && width>=1200) {
          await game.evaluate(() => {
            const t = state.table;
            const places = [0,2,4,5,7];
            t.seats = Array.from({length:9}, (_,i)=>t.seats[places.indexOf(i)] ?? null);
            t.members.forEach((m,i)=>m.seat=places[i]);
            Object.assign(t.hand,{button:4,sbSeat:5,bbSeat:7});
            frame(state);
          });
          await game.click('[data-do=peek]');
          await checkTable();
          await shot(game,'spread5');
        }
        if (count===9 && !reveal) {
          await game.click('[data-do=raise-open]');
          await checkTable();
          await shot(game,'raise');
          if (width>=800) {
            await game.click('[data-do=raise-step][data-dir="1"]');
            if (width>=900) {
              await game.fill(draft,'Мой ход');
              await game.setViewportSize({width:900,height:600});
              await checkTable();
              assert(await game.locator(draft).evaluate(el=>el===document.activeElement));
              if (width===900) {
                await game.click(full);
                assert.equal(await game.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--host-top')), '48px');
                await checkTable();
                await shot(game,'fullscreen');
                await game.click(full);
              }
              assert.equal(await game.inputValue(draft),'Мой ход');
              await game.focus(draft);
              await game.setViewportSize({width:899,height:680});
              await game.waitForSelector('.side-chat',{state:'hidden'});
              await checkTable();
              await game.setViewportSize(size);
              await game.waitForSelector('.side-chat');
              assert.equal(await game.inputValue(draft),'Мой ход');
            }
            await checkTable();
            assert.equal(await game.inputValue('[data-raise]'),'210');
          }
          if (width<900) await game.click('[data-do=raise-close]');
          await game.click('[data-do=t-chat]');
          await game.fill(draft,'Сыграем ещё?');
          await shot(game,'chat');
          if (width>=800) {
            const commands = () => game.evaluate(()=>sent.filter(m=>['chat','act'].includes(m.t)));
            assert.deepEqual(await commands(),[]);
            await game.keyboard.press('Enter');
            const expected = [{t:'chat',text:'Сыграем ещё?'}];
            assert.deepEqual(await commands(),expected);
            assert.equal(await game.inputValue(draft),'');
            if (width<900) await game.click('.turn-back');
            else {
              assert.equal(await game.inputValue('[data-raise]'),'210');
              await game.click('[data-do=raise-close]');
            }
            for (const action of ['fold','call','check','raise']) {
              await game.evaluate(action=>{
                const t = state.table;
                t.hand.id++;
                t.seats[0].bet = action==='check'?100:50;
                t.hand.pot = action==='check'?1800:1750;
                t.you.legal.canCheck = action==='check';
                t.you.legal.toCall = action==='check'?0:50;
                frame(state);
              },action);
              await checkTable();
              if (action==='raise') {
                await game.click('[data-do=raise-open]');
                await checkTable();
                await game.click('[data-do=raise-step][data-dir="-1"]');
                await game.click('[data-do=raise-step][data-dir="1"]');
                assert.equal(await game.inputValue('[data-raise]'),'210');
                await game.click('[data-do=raise-send]');
              } else await game.click('[data-do='+action+']');
              expected.push(action==='raise'?{t:'act',action,amount:210}:{t:'act',action});
              assert.deepEqual(await commands(),expected);
            }
          } else await game.click('.turn-back');
        }
      }
    }
    console.log(width,height,'ok');
  }
  assert.equal(await game.getAttribute(full,'aria-label'),'На весь экран');
  await game.click(full);
  assert.equal(await game.getAttribute(full,'aria-label'),'Выйти из полного экрана');
  await game.setViewportSize({width:1280,height:720});
  await game.waitForSelector('.side-chat');
  assert.equal(await game.inputValue(draft),'Сыграем ещё?');
  await game.fill(draft,'После разворота');
  await game.evaluate(()=>frame({t:'chat', lines:[{userId:'1', name:'Анна', text:'Готовы?', at:Date.now(), id:4}]}));
  assert.equal(await game.inputValue(draft),'После разворота');
  assert.match(await game.innerText('.side-chat .chatlog'),/Готовы/);
  await game.click(full);
  assert.equal(await game.evaluate(()=>Telegram.WebApp.isFullscreen),false);
  await game.setViewportSize({width:375,height:740});
  await game.waitForSelector('.side-chat',{state:'hidden'});
  await game.click('[data-do=t-chat]');
  assert.equal(await game.inputValue(draft),'После разворота');
  await game.setViewportSize({width:1024,height:768});
  await game.waitForSelector('.side-chat');
  assert.equal(await game.inputValue(draft),'После разворота');
  await game.press(draft,'Enter');
  assert.equal(await game.evaluate(()=>sent.filter(m=>m.t==='chat' && m.text==='После разворота').length),1);
  await web.goto(base);
  await web.click('.tail [data-fullscreen]');
  await web.waitForFunction(()=>!!document.fullscreenElement);
  await web.click('.tail [data-fullscreen]');
  await web.waitForFunction(()=>!document.fullscreenElement);
  assert.deepEqual(errors,[]);
  console.log('Fullscreen, drafts, send OK',shots);
} finally {
  await browser?.close();
  await server?.close();
  await rm(outDir,{recursive:true,force:true});
}
