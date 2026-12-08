export interface Random {
  int(n: number): number;
}

const SPAN = 2 ** 32;

export class CryptoRandom implements Random {
  private readonly buf = new Uint32Array(256);
  private pos = this.buf.length;

  private next(): number {
    if (this.pos === this.buf.length) {
      crypto.getRandomValues(this.buf);
      this.pos = 0;
    }
    return this.buf[this.pos++]!;
  }

  int(n: number): number {
    const limit = SPAN - (SPAN % n);
    let x = this.next();
    while (x >= limit) x = this.next();
    return x % n;
  }
}

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export const TABLE_ID_LENGTH = 10;

export function randomId(random: Random): string {
  let id = '';
  for (let i = 0; i < TABLE_ID_LENGTH; i++) id += ID_ALPHABET[random.int(ID_ALPHABET.length)];
  return id;
}

export const isTableId = (s: string): boolean => new RegExp(`^[${ID_ALPHABET}]{${TABLE_ID_LENGTH}}$`).test(s);
