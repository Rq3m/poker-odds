import { describe, expect, it } from 'vitest';
import { CHAT_KEPT, CHAT_MAX, TALK_BURST, TALK_WINDOW_MS } from '../src/talk.ts';
import { Harness } from './harness.ts';

function table() {
  const h = new Harness();
  const clients = ['c', 'a', 's'].map((id) => h.connect(id));
  h.send('c', { t: 'sit', seat: 0 });
  h.send('a', { t: 'sit', seat: 1 });
  return { h, clients };
}

describe('chat', () => {
  it('relays a line to everyone at the table, spectators included, without a new state', () => {
    const { h, clients } = table();
    const states = clients.map((c) => c.frames('state').length);
    h.now = 77;
    expect(h.send('s', { t: 'chat', text: '  ну\nчто,\u0000 играем? ' })).toBeNull();
    for (const c of clients) {
      expect(c.frames('chat').at(-1)).toEqual({
        t: 'chat',
        lines: [{ id: 1, userId: 's', name: 'S', text: 'ну что, играем?', phrase: null, at: 77 }],
      });
    }
    expect(clients.map((c) => c.frames('state').length)).toEqual(states);
  });

  it('quick phrases come from the fixed list', () => {
    const { h, clients } = table();
    expect(h.send('a', { t: 'phrase', id: 'bluff' })).toBeNull();
    expect(clients[0]!.frames('chat').at(-1)!.lines[0]).toMatchObject({ userId: 'a', text: 'Блеф!', phrase: 'bluff' });
    h.send('a', { t: 'phrase', id: 'lucky' });
    expect(clients[2]!.frames('chat').at(-1)!.lines[0].text).toBe('Ну ты и везунчик');
    for (const bad of ['nope', 'toString', 5]) expect(h.send('a', { t: 'phrase', id: bad })).toBe('bad_phrase');
  });

  it('text must be 1 to 200 characters after trimming', () => {
    const { h } = table();
    for (const bad of ['', '   ', '\n\t', 'x'.repeat(CHAT_MAX + 1), 42, null]) {
      expect(h.send('a', { t: 'chat', text: bad })).toBe('bad_text');
    }
    expect(h.send('a', { t: 'chat', text: '🂡'.repeat(CHAT_MAX) })).toBeNull();
  });

  it('keeps the last 50 lines for clients that connect later', () => {
    const { h } = table();
    for (let i = 1; i <= CHAT_KEPT + 10; i++) {
      h.now = i * TALK_WINDOW_MS;
      expect(h.send(i % 2 ? 'a' : 'c', { t: 'chat', text: `#${i}` })).toBeNull();
    }
    const log = JSON.parse(h.room.chatLog());
    expect(log.t).toBe('chat');
    expect(log.lines).toHaveLength(CHAT_KEPT);
    expect(log.lines[0]).toMatchObject({ id: 11, text: '#11' });
    expect(log.lines.at(-1)).toMatchObject({ id: 60, text: '#60', userId: 'c', name: 'C' });
  });
});

describe('rate limit', () => {
  it('five talk frames per ten seconds per user, all kinds counted together', () => {
    const { h } = table();
    h.now = 1000;
    expect(h.send('a', { t: 'chat', text: '1' })).toBeNull();
    expect(h.send('a', { t: 'phrase', id: 'gg' })).toBeNull();
    expect(h.send('a', { t: 'react', emoji: '😂' })).toBeNull();
    expect(h.send('a', { t: 'throw', item: 'tomato', to: 'c' })).toBeNull();
    expect(h.send('a', { t: 'chat', text: '5' })).toBeNull();
    expect(TALK_BURST).toBe(5);
    expect(h.send('a', { t: 'chat', text: '6' })).toBe('rate_limited');
    expect(h.send('c', { t: 'chat', text: 'other user is fine' })).toBeNull();
    h.now = 1000 + TALK_WINDOW_MS - 1;
    expect(h.send('a', { t: 'react', emoji: '😂' })).toBe('rate_limited');
    h.now = 1000 + TALK_WINDOW_MS;
    expect(h.send('a', { t: 'chat', text: 'back' })).toBeNull();
    expect(h.room.state.chat.map((l) => l.text)).not.toContain('6');
  });
});

describe('reactions and thrown items', () => {
  it('a seated player reacts with an emoji from the list', () => {
    const { h, clients } = table();
    h.now = 5;
    expect(h.send('s', { t: 'react', emoji: '😂' })).toBe('not_seated');
    expect(h.send('a', { t: 'react', emoji: '💩' })).toBe('bad_emoji');
    expect(h.send('a', { t: 'react', emoji: '🔥' })).toBeNull();
    for (const c of clients) expect(c.frames('reaction')).toEqual([{ t: 'reaction', from: 'a', emoji: '🔥', at: 5 }]);
  });

  it.each(['slipper', 'confetti', 'duck', 'crown', 'crystal'])('broadcasts %s as an ordinary throw', (item) => {
    const { h, clients } = table();
    h.now = 12;
    expect(h.send('a', { t: 'throw', item, to: 'c' })).toBeNull();
    for (const c of clients) expect(c.frames('throw')).toEqual([{ t: 'throw', from: 'a', to: 'c', item, at: 12 }]);
  });

  it('a seated player throws an item at another seated player', () => {
    const { h, clients } = table();
    h.now = 9;
    expect(h.send('s', { t: 'throw', item: 'tomato', to: 'a' })).toBe('not_seated');
    expect(h.send('a', { t: 'throw', item: 'brick', to: 'c' })).toBe('bad_item');
    expect(h.send('a', { t: 'throw', item: 'beer', to: 'a' })).toBe('bad_target');
    expect(h.send('a', { t: 'throw', item: 'beer', to: 's' })).toBe('bad_target');
    expect(h.send('a', { t: 'throw', item: 'beer', to: 'ghost' })).toBe('bad_target');
    expect(h.send('a', { t: 'throw', item: 'flower', to: 'c' })).toBeNull();
    for (const c of clients) expect(c.frames('throw')).toEqual([{ t: 'throw', from: 'a', to: 'c', item: 'flower', at: 9 }]);
    expect(h.room.state.chat).toEqual([]);
  });
});

it('charges gifts to the same burst budget as throws', () => {
  const { h } = table();
  for (let i = 0; i < TALK_BURST; i++) expect(h.send('a', { t: 'throw', item: 'duck', to: 'c' })).toBeNull();
  expect(h.send('a', { t: 'throw', item: 'egg', to: 'c' })).toBe('rate_limited');
});

import { FORMAT, LIMIT } from '../src/voice.ts';
it('voice is seated, bounded, transient and attributed by server', () => {
  const {h, clients} = table();
  const clip = { t:'voice', format:FORMAT, data:btoa('x'.repeat(LIMIT)) };
  expect(h.send('s',clip)).toBe('not_seated');
  for (const bad of [{format:'audio/mp3'}, {data:'!!!!'}, {data:btoa('x'.repeat(LIMIT+1))}])
    expect(h.send('a',{...clip,...bad})).toBe('bad_voice');
  expect(h.send('a',{...clip,from:'c'})).toBeNull();
  for (const c of clients) expect(c.frames('voice').at(-1)).toEqual({...clip,from:'a'});
  expect(JSON.stringify(h.room.state)).not.toContain(clip.data);
  expect(h.room.chatLog()).not.toContain(clip.data);
});
it('publishes only the selected portrait of the authenticated member',()=>{
  const {h,clients}=table();
  expect(h.send('a',{t:'portrait',index:29,userId:'c'})).toBeNull();
  for (const peer of clients) {
    expect(peer.last.seats[1]?.portrait).toBe(29);
    expect(peer.last.seats[0]?.portrait).toBeUndefined();
  }
  for(const index of [-1,30,1.5,'1']) expect(h.send('a',{t:'portrait',index})).toBe('bad_value');
});
