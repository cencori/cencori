import { audioDurationSeconds, readFrame } from "@/lib/audio/duration";

/** How many bars a voice note's shape is drawn with. */
export const WAVE_BARS = 40;

/** One field of the bit stream, most significant bit first. */
function bits(bytes: Uint8Array, at: number, count: number): number {
  let value = 0;
  for (let index = at; index < at + count; index += 1) value = (value << 1) | (((bytes[index >> 3] ?? 0) >> (7 - (index & 7))) & 1);
  return value;
}

/**
 * How loud a layer III frame is, without decoding it: its first granule's global gain (every step
 * of 4 doubles the sound), or 0 when the granule holds nothing.
 */
function loudness(bytes: Uint8Array, offset: number): number {
  const mpeg1 = ((bytes[offset + 1]! >> 3) & 3) === 3;
  const checked = (bytes[offset + 1]! & 1) === 0;
  const mono = bytes[offset + 3]! >> 6 === 3;
  // Past the header, its checksum, and the side information's head.
  const granule = (offset + 4 + (checked ? 2 : 0)) * 8 + (mpeg1 ? 9 + (mono ? 5 + 4 : 3 + 8) : 8 + (mono ? 1 : 2));
  if (bits(bytes, granule, 12) === 0) return 0;
  return 2 ** ((bits(bytes, granule + 21, 8) - 210) / 4);
}

/**
 * A spoken MP3's length and its shape: WAVE_BARS digits, 0 (quiet) to 9 (its loudest). Null when
 * it is not one.
 */
export function readSpeech(bytes: Uint8Array): { seconds: number; wave: string } | null {
  const seconds = audioDurationSeconds(bytes);
  if (!seconds) return null;
  const levels: number[] = [];
  let offset = 0;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) offset = 10 + ((bytes[6]! << 21) | (bytes[7]! << 14) | (bytes[8]! << 7) | bytes[9]!);
  while (offset + 40 <= bytes.length) {
    const frame = readFrame(bytes, offset);
    if (!frame) {
      offset += 1;
      continue;
    }
    levels.push(loudness(bytes, offset));
    offset += frame.length;
  }
  if (levels.length < 2) return null;
  const bars = Array.from({ length: WAVE_BARS }, (_, bar) => {
    const from = Math.floor((bar * levels.length) / WAVE_BARS);
    const here = levels.slice(from, Math.max(from + 1, Math.floor(((bar + 1) * levels.length) / WAVE_BARS)));
    return here.reduce((sum, level) => sum + level, 0) / here.length;
  });
  // Against its louder stretches, not one spike; the square root, so quiet speech still shows.
  const top = [...bars].sort((a, b) => a - b)[Math.floor(WAVE_BARS * 0.9)] || Math.max(...bars) || 1;
  return { seconds, wave: bars.map((bar) => Math.min(9, Math.round(Math.sqrt(bar / top) * 9))).join("") };
}
