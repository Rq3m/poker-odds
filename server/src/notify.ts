export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface TurnNotice {
  userId: string;
  tableId: string;
  smallBlind: number;
  bigBlind: number;
}

export type NoticeResult = 'sent' | 'blocked' | 'failed';

export async function sendTurnNotice(fetchFn: Fetch, token: string, bot: string, n: TurnNotice): Promise<NoticeResult> {
  const body = {
    chat_id: n.userId,
    text: `Твой ход за столом ${n.smallBlind}/${n.bigBlind}`,
    reply_markup: {
      inline_keyboard: [[{ text: 'Открыть стол', url: `https://t.me/${bot}?startapp=${n.tableId}` }]],
    },
  };
  try {
    const res = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) return 'sent';
    return res.status === 403 ? 'blocked' : 'failed';
  } catch {
    return 'failed';
  }
}
