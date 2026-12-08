export const FELTS = [
  { id: 'emerald', name: 'Изумруд' },
  { id: 'wine', name: 'Бордо' },
  { id: 'night', name: 'Полночь' },
] as const;

export const BACKS = [
  { id: 'garnet', name: 'Гранат' },
  { id: 'navy', name: 'Морская' },
  { id: 'onyx', name: 'Оникс' },
] as const;

export type Felt = (typeof FELTS)[number]['id'];
export type Back = (typeof BACKS)[number]['id'];

export interface Look {
  felt: Felt;
  back: Back;
  sound: boolean;
}

export const LOOK_KEY = 'poker-online:look';
export const DEFAULT_LOOK: Look = { felt: 'emerald', back: 'garnet', sound: true };

export function parseLook(raw: string | null): Look {
  let v: Partial<Record<keyof Look, unknown>> = {};
  try {
    v = JSON.parse(raw ?? '{}') ?? {};
  } catch {}
  return {
    felt: FELTS.some((f) => f.id === v.felt) ? (v.felt as Felt) : DEFAULT_LOOK.felt,
    back: BACKS.some((b) => b.id === v.back) ? (v.back as Back) : DEFAULT_LOOK.back,
    sound: typeof v.sound === 'boolean' ? v.sound : DEFAULT_LOOK.sound,
  };
}
