import { FORMAT, LIMIT, RATE } from '../../server/src/voice.ts';
import type { ClientFrame } from './protocol.ts';

export function voicePanel(root: HTMLElement, send: (frame: ClientFrame)=>boolean, flash:(s:string)=>void) {
  const box = document.createElement('dialog');
  box.className = 'voice-box';
  root.append(box);
  let seated = false;
  let generation = 0;
  let draft = '';
  let incoming: {name:string; data:string}[] = [];
  let context: AudioContext | undefined;
  let stream: MediaStream | undefined;
  let timer = 0;
  let samples = '';
  let status = '';
  function release() {
    generation++;
    clearTimeout(timer);
    stream?.getTracks().forEach(t=>t.stop());
    stream = undefined;
    void context?.close();
    context = undefined;
  }
  function cancel() {
    release();
    draft = samples = status = '';
  }
  function draw() {
    box.replaceChildren();
    const session = generation;
    function button(title:string, click:()=>void) {
      const b = document.createElement('button');
      b.textContent = title;
      b.onclick = ()=>{ if (box.open && generation===session) click(); };
      box.append(b);
    }
    box.append(status || 'Голосовые · до 8 с · слышат и зрители');
    if (status) {
      if (stream) button('Остановить', finish);
    } else if (draft) {
      button('Прослушать · '+(draft.length/RATE).toFixed(1)+' с', ()=>play(draft));
      button('Отправить за стол', ()=>{
        if (seated && draft && send({t:'voice',format:FORMAT,data:btoa(draft)})) { cancel(); box.close(); }
        else flash('Нет связи');
      });
    } else {
      if (seated) button('Начать запись', ()=>void start());
      for (const clip of incoming) button('▶ '+clip.name, ()=>play(clip.data));
    }
    button(status || draft ? 'Отменить' : 'Закрыть', ()=>{cancel();box.close();});
  }
  function play(data:string) {
    release();
    context = new AudioContext();
    const source = context.createBufferSource();
    const buffer = context.createBuffer(1,data.length,RATE);
    buffer.copyToChannel(Float32Array.from(data,c=>(c.charCodeAt(0)-128)/128),0);
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
    draw();
  }
  function finish() {
    release();
    if (samples.length >= RATE/5) draft = samples;
    else flash('Слишком короткая запись');
    samples = status = '';
    draw();
  }
  async function start() {
    cancel();
    const token = generation;
    status = 'Запрос микрофона…';
    draw();
    try {
      const ctx = context = new AudioContext({sampleRate:RATE});
      await ctx.resume();
      if (token !== generation) return;
      const input = await navigator.mediaDevices.getUserMedia({audio:true});
      if (token !== generation) return input.getTracks().forEach(t=>t.stop());
      stream = input;
      const node = ctx.createScriptProcessor(2048,1,1);
      node.onaudioprocess = e=>{
        if (token !== generation) return;
        const chunk = e.inputBuffer.getChannelData(0);
        for (let i=0; i<chunk.length && samples.length<LIMIT; i++)
          samples += String.fromCharCode(Math.max(0,Math.min(255,128+128*chunk[i]!)));
        if (samples.length===LIMIT) finish();
      };
      ctx.createMediaStreamSource(input).connect(node);
      node.connect(ctx.destination);
      timer = window.setTimeout(finish,8000);
      status = '● Идёт запись';
      draw();
    } catch {
      if (token===generation) { cancel(); box.close(); flash('Запись недоступна'); }
    }
  }
  box.oncancel = cancel;
  box.onclose = ()=>{if(!box.open) box.replaceChildren();};
  const close = ()=>{cancel(); box.close();};
  document.addEventListener('visibilitychange',()=>{if(document.hidden) close();});
  return {
    open(canRecord:boolean){seated=canRecord;draw();box.showModal();},
    receive(name:string,data:string){
      incoming = [{name,data:atob(data)},...incoming.slice(0,4)];
      if (box.open && !status && !draft) draw();
      else flash('Голосовое · '+name+' · ◉ в чате');
    },
    reset(){close(); incoming=[];},
  };
}
