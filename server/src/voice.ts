// Fixed mono unsigned PCM. All bytes are samples, no container, metadata or codec.
export const RATE = 16000;
export const FORMAT = 'audio/pcm;rate=16000;channels=1;format=u8';
export const LIMIT = RATE * 8;
export const MAX_WIRE = Math.ceil(LIMIT / 3) * 4 + 128;

export function validVoice(format: unknown, data: unknown): data is string {
  if (format !== FORMAT || typeof data !== 'string' || data.length > MAX_WIRE || data.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
  const bytes = data.length * .75 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
  return bytes >= RATE / 5 && bytes <= LIMIT;
}
