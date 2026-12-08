import { describe, expect, it } from 'vitest';
import { sendTurnNotice, type Fetch } from '../src/notify.ts';

const notice = { userId: '123456', tableId: 'k3m9x2pq7a', smallBlind: 5, bigBlind: 10 };

function fake(answer: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn: Fetch = async (url, init) => {
    calls.push({ url, init });
    return answer();
  };
  return { calls, fetchFn };
}

describe('«your turn» message', () => {
  it('posts sendMessage with a button that opens the table in the Mini App', async () => {
    const { calls, fetchFn } = fake(() => new Response('{"ok":true}'));
    expect(await sendTurnNotice(fetchFn, 'TOKEN', 'TERN_TUAPSE_BOT', notice)).toBe('sent');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.telegram.org/botTOKEN/sendMessage');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      chat_id: '123456',
      text: 'Твой ход за столом 5/10',
      reply_markup: {
        inline_keyboard: [[{ text: 'Открыть стол', url: 'https://t.me/TERN_TUAPSE_BOT?startapp=k3m9x2pq7a' }]],
      },
    });
  });

  it('a user who never pressed Start (403) is skipped quietly', async () => {
    const { fetchFn } = fake(() => new Response('{"ok":false,"error_code":403}', { status: 403 }));
    expect(await sendTurnNotice(fetchFn, 'TOKEN', 'bot', notice)).toBe('blocked');
  });

  it('other errors and network failures never throw', async () => {
    expect(await sendTurnNotice(fake(() => new Response('', { status: 500 })).fetchFn, 'T', 'bot', notice)).toBe('failed');
    expect(await sendTurnNotice(fake(() => Promise.reject(new Error('offline'))).fetchFn, 'T', 'bot', notice)).toBe(
      'failed',
    );
  });
});
