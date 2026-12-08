import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authenticate, verifyInitData } from '../src/auth.ts';

const TOKEN = '7000000001:AAFakeTokenForTestsOnly_0123456789ab';
const AUTH_DATE = 1765180800;
const VECTOR =
  'auth_date=1765180800&query_id=AAHdF6IQAAAAAN0XohDhrOrc' +
  '&user=%7B%22id%22%3A279058397%2C%22first_name%22%3A%22Vladislav%22%2C%22last_name%22%3A%22Kibenko%22' +
  '%2C%22username%22%3A%22vdkfrost%22%2C%22language_code%22%3A%22ru%22%2C%22is_premium%22%3Atrue' +
  '%2C%22allows_write_to_pm%22%3Atrue%7D' +
  '&signature=xNh5qkvE0pUp1c0WVMTZT5LbWpvvGt9SVTyEXv9mSlj0zfmrc8AAf2PhOfrWaV1-ycuRoAgIqEwAl9zCX3lsAQ' +
  '&hash=0a8bab1885d239a1009fc0e29f9c9f8febeef1652de059d019f6da5311b62602';

function sign(fields: Record<string, string>, token = TOKEN): string {
  const check = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

describe('initData', () => {
  it('accepts the known test vector', async () => {
    expect(await verifyInitData(VECTOR, TOKEN, AUTH_DATE + 60)).toEqual({ id: '279058397', name: 'Vladislav Kibenko' });
  });

  it('rejects a wrong token, a changed field, a changed hash, a missing hash', async () => {
    expect(await verifyInitData(VECTOR, TOKEN.replace('7', '8'), AUTH_DATE)).toBeNull();
    expect(await verifyInitData(VECTOR.replace('279058397', '279058398'), TOKEN, AUTH_DATE)).toBeNull();
    expect(await verifyInitData(VECTOR.replace('hash=0a8b', 'hash=0a8c'), TOKEN, AUTH_DATE)).toBeNull();
    expect(await verifyInitData(VECTOR.replace(/&hash=.*/, ''), TOKEN, AUTH_DATE)).toBeNull();
    expect(await verifyInitData(`${VECTOR}&auth_date=1`, TOKEN, AUTH_DATE)).toBeNull();
  });

  it('checks auth_date freshness', async () => {
    expect(await verifyInitData(VECTOR, TOKEN, AUTH_DATE + 24 * 3600)).not.toBeNull();
    expect(await verifyInitData(VECTOR, TOKEN, AUTH_DATE + 24 * 3600 + 1)).toBeNull();
    expect(await verifyInitData(VECTOR, TOKEN, AUTH_DATE - 3600)).toBeNull();
    expect(await verifyInitData(VECTOR, TOKEN, AUTH_DATE + 600, 300)).toBeNull();
  });

  it('agrees with an independent signer and builds a display name', async () => {
    const data = sign({ auth_date: '100', user: JSON.stringify({ id: 42, first_name: '  ', username: 'serg' }) });
    expect(await verifyInitData(data, TOKEN, 100)).toEqual({ id: '42', name: 'serg' });
    const bad = sign({ auth_date: '100', user: JSON.stringify({ id: 'x' }) });
    expect(await verifyInitData(bad, TOKEN, 100)).toBeNull();
    const none = sign({ auth_date: '100' });
    expect(await verifyInitData(none, TOKEN, 100)).toBeNull();
  });
});

describe('photo_url', () => {
  const withPhoto = (photo_url: unknown) => sign({ auth_date: '100', user: JSON.stringify({ id: 42, first_name: 'Серж', photo_url }) });

  it('keeps an https photo of the user', async () => {
    const url = 'https://t.me/i/userpic/320/abc_DEF-123.jpg';
    expect(await verifyInitData(withPhoto(url), TOKEN, 100)).toEqual({ id: '42', name: 'Серж', photo: url });
  });

  it('drops anything that is not a plain https link, the login still works', async () => {
    for (const bad of ['http://t.me/i/userpic/1.jpg', 'javascript:alert(1)', 'https://x.y/a b.jpg', 'https://x.y/"onerror', `https://x.y/${'a'.repeat(600)}`, 42, null]) {
      expect(await verifyInitData(withPhoto(bad), TOKEN, 100)).toEqual({ id: '42', name: 'Серж' });
    }
  });
});

describe('authenticate', () => {
  const now = (AUTH_DATE + 10) * 1000;

  it('uses BOT_TOKEN from the env', async () => {
    expect(await authenticate(VECTOR, { BOT_TOKEN: TOKEN }, now)).toMatchObject({ id: '279058397' });
    expect(await authenticate(VECTOR, {}, now)).toBeNull();
    expect(await authenticate(42, { BOT_TOKEN: TOKEN }, now)).toBeNull();
  });

  it('dev users only when DEV_AUTH is exactly 1', async () => {
    expect(await authenticate('dev:7:Петя', { DEV_AUTH: '1' }, now)).toEqual({ id: '7', name: 'Петя' });
    expect(await authenticate('dev:7:Петя', {}, now)).toBeNull();
    expect(await authenticate('dev:7:Петя', { DEV_AUTH: 'true' }, now)).toBeNull();
    expect(await authenticate('dev:7:Петя', { DEV_AUTH: '0', BOT_TOKEN: TOKEN }, now)).toBeNull();
    expect(await authenticate('dev::x', { DEV_AUTH: '1' }, now)).toBeNull();
    expect(await authenticate(VECTOR, { DEV_AUTH: '1', BOT_TOKEN: TOKEN }, now)).toMatchObject({ id: '279058397' });
  });
});
