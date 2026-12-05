/**
 * Minimal bidirectional layout for PDF text (a practical subset of UAX #9).
 *
 * pdfkit/fontkit shape Arabic letters correctly (initial/medial/final forms,
 * lam-alef) and lay out each Arabic WORD right-to-left, but they place words
 * left-to-right and have no fallback font, so Latin codes, numbers and
 * Arabic names in one line come out scrambled. This splits a line into
 * words, gives each a direction (Arabic = RTL, Latin letters/digits = LTR,
 * punctuation takes its neighbours' direction), groups them into runs and
 * returns the segments in VISUAL order (left to right), each tagged with the
 * script so the caller can pick the Arabic or the Latin font.
 */

export interface VisualSegment {
  text: string;
  arabic: boolean;
}

type Dir = 'R' | 'L' | 'N';

const ARABIC = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR = /[A-Za-z0-9\u00C0-\u024F]/;

export function hasArabic(text: string): boolean {
  return ARABIC.test(text);
}

function dirOf(word: string): Dir {
  if (ARABIC.test(word)) return 'R';
  if (LTR.test(word)) return 'L';
  return 'N';
}

export function visualSegments(text: string, base: 'rtl' | 'ltr'): VisualSegment[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const dirs = words.map(dirOf);
  const baseDir: Dir = base === 'rtl' ? 'R' : 'L';
  // Neutrals take the direction of their strong neighbours when both agree, else the base direction.
  const resolved = dirs.map((d, i) => {
    if (d !== 'N') return d;
    let before: Dir | undefined;
    for (let j = i - 1; j >= 0; j--)
      if (dirs[j] !== 'N') {
        before = dirs[j];
        break;
      }
    let after: Dir | undefined;
    for (let j = i + 1; j < dirs.length; j++)
      if (dirs[j] !== 'N') {
        after = dirs[j];
        break;
      }
    return before && before === after ? before : baseDir;
  });

  // Logical runs of one direction.
  const runs: { dir: Dir; words: string[] }[] = [];
  words.forEach((w, i) => {
    const d = resolved[i]!;
    const last = runs[runs.length - 1];
    if (last && last.dir === d) last.words.push(w);
    else runs.push({ dir: d, words: [w] });
  });

  // RTL runs show their words right-to-left; an RTL paragraph shows its runs right-to-left.
  const ordered = base === 'rtl' ? [...runs].reverse() : runs;
  const out: VisualSegment[] = [];
  for (const r of ordered) {
    if (r.dir === 'R') {
      for (const w of [...r.words].reverse()) out.push({ text: w, arabic: hasArabic(w) });
    } else {
      out.push({ text: r.words.join(' '), arabic: false });
    }
  }
  return out;
}
