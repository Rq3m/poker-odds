import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build, preview } from 'vite';

const { chromium, webkit } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const id = 'k3m9x2pq7a';
const outDir = await mkdtemp(resolve('node_modules/menu-build-'));
const config = {
  configFile: false, root: 'app', base: './', envDir: false, logLevel: 'error',
  define: {
    'import.meta.env.VITE_TG_BOT': '"example_bot"',
    'import.meta.env.VITE_TG_APP': '""',
    'import.meta.env.VITE_SERVER_URL': '"https://table.invalid"',
  },
  build: { outDir, target: 'es2020' }, preview: { host: '127.0.0.1', port: 0 },
};

function tableFrame(id, reveal = false) {
  const count = 9;
  const names = Array.from({ length: count }, (_, i) => 'Profile ' + i);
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
  return {t:'state',table:{id,mode:'cash',creatorId:'1',smallBlind:5,bigBlind:10,helper:false,
    running:true,seats,members,hand:reveal?null:hand,lastHand:reveal?result:null,nextHandAt:reveal?Date.now()+7000:null,
    issued:[],rules:{straddle:false,runItTwice:true},groupLink:null,tournament:null,
    you:{userId:'0',seat:0,isCreator:false,chips:2500,hole:['Ah','Kd'],rabbit:null,canRabbit:false,
      legal:reveal?null:{canCheck:false,toCall:50,canRaise:true,minRaiseTo:200,maxRaiseTo:2550}}}};
}

async function setup(p, base, mobile) {
  p.setDefaultTimeout(4000);
  await p.route('**/*', r => {
    const url = r.request().url();
    if (url.startsWith(base) && r.request().method() === 'GET') return r.continue();
    if (url === 'https://table.invalid/memory/tables' || url === 'https://table.invalid/tables/' + id) {
      return r.fulfill({ json: url.endsWith(id) ? { id } : { tables: [] },
        headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization' } });
    }
    return r.abort();
  });
  await p.addInitScript(mobile => {
    window.backs = [];
    window.events = {};
    window.Telegram = { WebApp: {
      platform: mobile ? 'ios' : 'tdesktop', initData: 'synthetic', ready() {}, expand() {},
      isVersionAtLeast: () => true, onEvent(name, fn) { (window.events[name] ??= []).push(fn); },
      BackButton: { show() {}, hide() {}, onClick(fn) { backs.push(fn); } },
    }};
    window.sockets = [];
    window.WebSocket = class {
      readyState = 1;
      sent = [];
      constructor() {
        window.socket = this;
        sockets.push(this);
        setTimeout(() => this.onopen(), 10);
      }
      send(data) {
        const { t } = JSON.parse(data);
        this.sent.push(t);
        if (!['hello','ping','visible'].includes(t)) throw Error(t);
      }
      close() { this.readyState = 3; }
    };
    window.frame = f => socket.onmessage({ data: JSON.stringify(f) });
  }, mobile);
}

export { setup, tableFrame, id };
export async function run(check) {
  let server;
  try {
    await build(config);
    server = await preview(config);
    for (const [engine,width,height] of [[chromium,800,700],[chromium,860,640],[webkit,390,844]]) {
      const mobile = engine === webkit;
      const browser = await engine.launch(mobile ? {} : { executablePath: process.env.CHROMIUM,
        args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server'] });
      try {
        const p = await browser.newPage({ viewport: { width,height }, isMobile: mobile, hasTouch: mobile,
          serviceWorkers: 'block', reducedMotion: 'reduce' });
        const errors = [];
        p.on('pageerror', e => errors.push(e));
        await check(p, server.resolvedUrls.local[0], mobile);
        assert.deepEqual(errors, []);
        console.log(engine.name(), browser.version(), width, height, 'OK');
      } finally { await browser.close(); }
    }
  } finally {
    await server?.close();
    await rm(outDir, { recursive: true, force: true });
  }
}
