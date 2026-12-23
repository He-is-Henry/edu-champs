import { randomInt } from "node:crypto";

// No 0/O/1/I/L so a code read out loud or copied from paper is hard to get wrong
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function certificateCode(prefix = "EC") {
  let s = "";
  for (let i = 0; i < 8; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return `${prefix}-${s.slice(0, 4)}-${s.slice(4)}`;
}
