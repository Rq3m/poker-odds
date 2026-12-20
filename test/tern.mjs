import assert from 'node:assert/strict';
import {setup,tableFrame,id,run} from './online-fixture.mjs';

await run(async(p,base,mobile)=>{
  await setup(p,base,mobile);
  if(!mobile) await p.setViewportSize({width:p.viewportSize().width===800?900:1366,height:mobile?844:p.viewportSize().width===800?600:768});
  const shot=name=>p.screenshot({path:'preview/v2/'+p.viewportSize().width+'-'+name+'.png'});
  const click=a=>p.locator('#online [data-do="'+a+'"]:visible').first().click();
  const back=()=>p.evaluate(()=>backs[0]());
  const state=tableFrame(id);
  const put=s=>p.evaluate(s=>frame(s),s);
  await p.route('**/memory/tables',r=>r.fulfill({headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'Authorization'},json:{
    tables:[{id,name:'Вечер пятницы',standing:true,creatorId:'1',players:[{id:'1',name:'Игрок'}],variant:'holdem',mode:'cash',smallBlind:5,bigBlind:10,hands:12,lastActivity:Date.now()}]
  }}));
  await p.addInitScript(()=>{
    window.stops=0;window.played=0;window.out=[];
    Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[{stop(){stops++}}]})}});
    window.AudioContext=class {
      async resume(){} async close(){}
      createMediaStreamSource(){return {connect(){}}}
      createScriptProcessor(){return window.processor={connect(){}}}
      createBuffer(){return {copyToChannel(){}}}
      createBufferSource(){return {connect(){},start(){played++}}}
    };
  });
  await p.emulateMedia({reducedMotion:'no-preference'});
  await p.goto(base);
  await p.waitForSelector('.mtrow');
  await shot('tables');
  await click('rejoin');
  await p.waitForFunction(()=>window.socket?.sent.includes('hello'));
  await p.evaluate(()=>{socket.send=s=>out.push(JSON.parse(s));frame({t:'welcome',userId:'0',name:'Profile 0'})});
  const idle=tableFrame(id,true);
  idle.table.lastHand=null;
  await put(idle);
  await put(state);
  await p.waitForFunction(()=>document.querySelectorAll('.hold .tilt').length && document.getAnimations().some(a=>Math.abs(a.effect?.getTiming().duration-460)<0.01));
  await put(tableFrame(id,true));
  await p.waitForFunction(()=>document.querySelectorAll('.sprite.chips').length>=10);
  await p.emulateMedia({reducedMotion:'reduce'});
  state.table.hand.id++;
  await put(state);
  await click('menu');await click('look');
  assert.equal(await p.locator('.portraits button').count(),30);
  await p.locator('[data-index="29"][data-do=portrait]').click();
  assert.deepEqual(await p.evaluate(()=>out.at(-1)),{t:'portrait',index:29});
  state.table.seats[0].portrait=29;
  state.table.seats[1].portrait=13;
  await put(state);
  await p.locator('.portraits').evaluate(el=>el.scrollIntoView({block:'center'}));
  await shot('portraits');
  await back();await back();
  await p.waitForSelector('.seat.me .face.p2');
  await p.waitForSelector('.seat[data-user="1"] .face.p1');
  await p.waitForSelector('.seat.turn .ring');
  const w=await p.locator('.ofelt').evaluate(x=>x.offsetWidth);
  await click('menu');await click('focus');
  await p.waitForSelector('.side-chat',{state:'hidden'});
  assert(await p.locator('.ofelt').evaluate(x=>x.offsetWidth)>w);
  await shot('focus');
  await click('menu');await click('focus');
  await click('menu');await click('night');await back();
  await p.waitForFunction(()=>!document.querySelector('.sprite') && !document.getAnimations().some(a=>{
    const d=a.effect?.getComputedTiming().endTime;
    return a.playState==='running' && d<15000;
  }),null,{timeout:12000});
  assert.equal(await p.locator('.board .slot.on .up .pc:visible').count(),5);
  await shot('night');
  if(mobile) {await click('t-chat');await shot('night-chat');await back();}
  await click('menu');await click('night');await back();
  await put({t:'reaction',from:'1',emoji:'🔥',at:Date.now()});
  await p.waitForSelector('.react span');
  await shot('react');
  const wait=structuredClone(state);
  wait.table.hand.toActSeat=1;wait.table.you.legal=null;
  await put(wait);
  await p.click('[data-pre=checkFold]');
  await put(state);await put(state);
  assert.equal(await p.evaluate(()=>out.filter(x=>x.action==='fold').length),1);
  const result=tableFrame(id,true);
  result.table.lastHand.id=state.table.hand.id;
  result.table.lastHand.replay={players:[{seat:0,userId:'0',ante:0}],actions:[{seat:0,street:'preflop',action:'raise',to:100}]};
  await put(result);
  await p.waitForSelector('[data-reward=first]');
  await click('menu');await click('evening');
  assert.equal(await p.locator('.honours article').count(),9);
  assert.equal(new Set(await p.locator('.honours small').allTextContents()).size,9);
  await shot('evening');await back();await click('replay');await click('playback');
  await p.waitForFunction(()=>+document.querySelector('[data-seek]').value>0);
  await shot('replay');await back();await click('m-hands');
  await p.waitForSelector('.personal');await shot('profile');await back();await back();
  for(let i=0;i<4;i++){
    state.table.hand.id++;
    result.table.lastHand.id=state.table.hand.id;
    await put(state);await put(result);
  }
  await p.waitForSelector('[data-reward=star]');
  assert.equal(await p.locator('.seat.me .ava').evaluate(el=>getComputedStyle(el).outlineStyle),'double');
  await shot('reward');
  if(mobile) await click('t-chat');
  const btn=t=>p.locator('.voice-box button').filter({hasText:t}).click();
  const record=async()=>{
    await click('voice');await btn('Начать запись');await p.waitForSelector('.voice-box button:text("Остановить")');
    await p.evaluate(()=>processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(6400)}}));
  };
  await record();await btn('Остановить');await btn('Прослушать');
  assert.equal(await p.evaluate(()=>played),1);
  await shot('voice');await btn('Отменить');
  assert.equal(await p.evaluate(()=>out.filter(x=>x.t==='voice').length),0);
  await record();await btn('Остановить');await btn('Отправить за стол');
  await p.evaluate(()=>frame({...out.at(-1),from:'1'}));
  await click('voice');await btn('▶');await btn('Закрыть');
  assert.equal(await p.evaluate(()=>played),2);
  await record();await btn('Остановить');
  await p.evaluate(()=>window.oldSend=document.querySelector('.voice-box button:nth-of-type(2)'));
  await put(tableFrame('q7m9x2pk3a'));
  await p.evaluate(()=>oldSend.click());
  await p.waitForSelector('.voice-box',{state:'hidden'});
  await put(state);
  await record();await back();
  assert.equal(await p.evaluate(()=>stops),4);
  await record();await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
  assert.equal(await p.evaluate(()=>stops),5);
  await record();await p.evaluate(()=>socket.onclose({code:1006}));
  assert.deepEqual(await p.evaluate(()=>[stops,out.filter(x=>x.t==='voice').length,document.querySelector('.voice-box').open]),[6,1,false]);
});
