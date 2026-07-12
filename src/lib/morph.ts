// Karuta-style morphs: a rare mint-time roll that permanently recolors the
// whole card render (frame included). Encoded on Card.morph as
// "<hueDegrees>" or "<hueDegrees>:<abnormality>".
import { GAME } from './constants';

export const ABNORMALITIES: Record<string, string> = {
  mono: 'Black & White',
  invert: 'Inverted',
  sepia: 'Sepia',
  vivid: 'Vivid',
};

/** Rolled once at mint. Returns null (normal card) most of the time. */
export function rollMorph(): string | null {
  if (Math.random() >= GAME.morphChance) return null;
  const hue = 30 + Math.floor(Math.random() * 300); // always visibly shifted
  const roll = Math.random();
  let abnormality = '';
  if (roll < 0.15) abnormality = 'mono';
  else if (roll < 0.3) abnormality = 'invert';
  else if (roll < 0.4) abnormality = 'sepia';
  else if (roll < 0.45) abnormality = 'vivid';
  return abnormality ? `${hue}:${abnormality}` : `${hue}`;
}

export function parseMorph(morph: string): { hue: number; abnormality: string | null } {
  const [hueStr, abnormality] = morph.split(':');
  return { hue: Number.parseInt(hueStr, 10) || 0, abnormality: abnormality || null };
}

export function morphLabel(morph: string): string {
  const { hue, abnormality } = parseMorph(morph);
  const parts = [`Hue ${hue}°`];
  if (abnormality && ABNORMALITIES[abnormality]) parts.push(ABNORMALITIES[abnormality]);
  return parts.join(' · ');
}
