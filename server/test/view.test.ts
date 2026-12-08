import { describe, expect, it } from 'vitest';
import { createTable, Table } from '../src/table.ts';
import { viewFor } from '../src/view.ts';
import { seeded } from './helpers.ts';

describe('seat photo', () => {
  it('shows the photo the user logged in with, null without one, and follows a new login', () => {
    const t = new Table(createTable({ id: 't', creatorId: 'c', creatorName: 'Host', smallBlind: 5, bigBlind: 10, now: 0 }), seeded(1));
    t.join('c', 'Host', 'https://t.me/i/userpic/320/c.jpg');
    t.join('a', 'A');
    t.sit('c', 0, 0);
    t.sit('a', 3, 0);
    const seats = () => viewFor(t.state, 'a', new Set()).seats;
    expect(seats()[0]).toMatchObject({ userId: 'c', photo: 'https://t.me/i/userpic/320/c.jpg' });
    expect(seats()[3]).toMatchObject({ userId: 'a', photo: null });
    t.join('c', 'Host');
    t.join('a', 'A', 'https://t.me/i/userpic/320/a.jpg');
    expect(seats()[0]!.photo).toBeNull();
    expect(seats()[3]!.photo).toBe('https://t.me/i/userpic/320/a.jpg');
  });
});
