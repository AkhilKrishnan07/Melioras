// Short human-friendly card codes, e.g. "K7M2XA".
// Alphabet omits 0/O/1/I/L to avoid transcription mistakes.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 6;

export function generateCardCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return code;
}

/** Normalize user-typed codes for lookup. */
export function normalizeCode(input: string): string {
  return input.trim().toUpperCase();
}
