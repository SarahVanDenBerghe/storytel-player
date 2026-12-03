// Read along: matches a Whisper transcript of the audiobook to the EPUB text.
// Pure functions, no React. Word pairs from short windows of transcript vote
// for where in the book that window starts; confident, in-order windows become
// anchors (audio time → word), and positions between anchors are interpolated.

import { estimateParagraph } from './epub';

/** Words per vote bucket: a window votes for the 25-word block it starts in. */
const BUCKET_WORDS = 25;
/** Transcript windows are 25 s of segments, on a grid that restarts per chunk. */
const WINDOW_SEC = 25;
/** Must match CHUNK_SEC in src/modules/readAlongSync.ts. */
const CHUNK_SEC = 600;
const MIN_PAIRS = 8;
const MIN_CONFIDENCE = 0.3;
/** A manual anchor replaces automatic ones this close; a position this close to an anchor is "synced". */
const SYNCED_SEC = 60;
/** Narration rate used when there is only one anchor to extrapolate from. */
const FALLBACK_WORDS_PER_SEC = 2.5;

export interface BookIndex {
  /** Every normalised word of the book, in reading order. */
  words: string[];
  /** Paragraph index of each word. */
  paragraphOfWord: number[];
  /** Index of the first word of each paragraph (a paragraph without words gets the next word's index). */
  firstWordOfParagraph: number[];
  /** "w1 w2" → every position of w1 where w2 follows. */
  pairPositions: Map<string, number[]>;
}

export interface SyncAnchor {
  timeSec: number;
  wordIndex: number;
  manual?: boolean;
}

export interface SyncSegment {
  start: number;
  end: number;
  text: string;
  /** [start in seconds, word as spoken]; absent in books synced before word timings. */
  words?: [number, string][];
}

export interface SyncPosition {
  paragraphIndex: number;
  /** True when an anchor lies within 60 s of the asked time. */
  synced: boolean;
}

/** Lowercase, curly apostrophes made straight, words = runs of [a-z0-9']. */
export function normalizeWords(text: string): string[] {
  return text.toLowerCase().replace(/[‘’ʼ]/g, "'").match(/[a-z0-9']+/g) ?? [];
}

/** Start and end character offsets of each word normalizeWords finds, in the original text. */
export function wordRanges(text: string): [number, number][] {
  // Lowercasing and the apostrophe swap keep the length for the text books use.
  const normalized = text.toLowerCase().replace(/[‘’ʼ]/g, "'");
  return [...normalized.matchAll(/[a-z0-9']+/g)].map((m) => [m.index!, m.index! + m[0].length]);
}

/** Book words before and after a window's matched start that its words may align to. */
const ALIGN_BEFORE = 30;
const ALIGN_AFTER = 60;

/**
 * One anchor per transcript word that lines up with the book (longest common
 * subsequence of the window's words and the book words around its start).
 * A match counts only next to another match, so a stray "the" does not.
 */
export function alignWindow(index: BookIndex, timed: { time: number; word: string }[], startWord: number): SyncAnchor[] {
  const from = Math.max(0, startWord - ALIGN_BEFORE);
  const to = Math.min(index.words.length, startWord + timed.length + ALIGN_AFTER);
  const book = index.words.slice(from, to);
  const n = timed.length;
  const m = book.length;
  if (n === 0 || m === 0) return [];
  // lcs[i * (m + 1) + j]: longest common subsequence of timed[i..] and book[j..].
  const lcs = new Uint16Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * (m + 1) + j] = timed[i].word === book[j]
        ? lcs[(i + 1) * (m + 1) + j + 1] + 1
        : Math.max(lcs[(i + 1) * (m + 1) + j], lcs[i * (m + 1) + j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    if (timed[i].word === book[j]) pairs.push([i++, j++]);
    else if (lcs[(i + 1) * (m + 1) + j] >= lcs[i * (m + 1) + j + 1]) i++;
    else j++;
  }
  const adjacent = (a?: [number, number], b?: [number, number]) =>
    !!a && !!b && b[0] - a[0] === 1 && b[1] - a[1] === 1;
  return pairs
    .filter((p, k) => adjacent(pairs[k - 1], p) || adjacent(p, pairs[k + 1]))
    .map(([i, j]) => ({ timeSec: timed[i].time, wordIndex: from + j }));
}

/** Built once per book from the same paragraphs the reading view renders. */
export function buildBookIndex(paragraphs: { text: string }[]): BookIndex {
  const words: string[] = [];
  const paragraphOfWord: number[] = [];
  const firstWordOfParagraph: number[] = [];
  paragraphs.forEach((p, pi) => {
    firstWordOfParagraph.push(words.length);
    for (const w of normalizeWords(p.text)) {
      words.push(w);
      paragraphOfWord.push(pi);
    }
  });
  const pairPositions = new Map<string, number[]>();
  for (let i = 0; i + 1 < words.length; i++) {
    const key = `${words[i]} ${words[i + 1]}`;
    const list = pairPositions.get(key);
    if (list) list.push(i);
    else pairPositions.set(key, [i]);
  }
  return { words, paragraphOfWord, firstWordOfParagraph, pairPositions };
}

/** Groups segments (sorted by start) into 25 s windows; the grid restarts at each 600 s chunk. */
export function transcriptWindows(segments: SyncSegment[]): SyncSegment[][] {
  const windows: SyncSegment[][] = [];
  let currentKey = '';
  for (const seg of segments) {
    const chunk = Math.floor(seg.start / CHUNK_SEC);
    const slot = Math.floor((seg.start - chunk * CHUNK_SEC) / WINDOW_SEC);
    const key = `${chunk}:${slot}`;
    if (key !== currentKey) {
      windows.push([]);
      currentKey = key;
    }
    windows[windows.length - 1].push(seg);
  }
  return windows;
}

/**
 * Where in the book a window of transcript starts. Each word pair votes for the
 * 25-word bucket its book occurrences imply, at most once per bucket, so the
 * confidence (best bucket's votes / pairs) never exceeds 1.
 */
export function matchWindow(
  index: BookIndex,
  windowWords: string[],
): { wordIndex: number; pairs: number; confidence: number } | null {
  const pairs = windowWords.length - 1;
  if (pairs < 1) return null;
  const votes = new Map<number, number>();
  for (let i = 0; i < pairs; i++) {
    const positions = index.pairPositions.get(`${windowWords[i]} ${windowWords[i + 1]}`);
    if (!positions) continue;
    const seen = new Set<number>();
    for (const pos of positions) {
      const bucket = Math.floor((pos - i) / BUCKET_WORDS);
      if (bucket < 0 || seen.has(bucket)) continue;
      seen.add(bucket);
      votes.set(bucket, (votes.get(bucket) ?? 0) + 1);
    }
  }
  let bestBucket = -1;
  let bestVotes = 0;
  for (const [bucket, count] of votes) {
    if (count > bestVotes || (count === bestVotes && bucket < bestBucket)) {
      bestBucket = bucket;
      bestVotes = count;
    }
  }
  if (bestBucket < 0) return null;
  // The bucket only says roughly where the window starts; rounding down to its
  // first word would put the highlight up to 24 words behind. Use the median
  // start implied by the pairs that agree (best bucket and its neighbours, as a
  // window can straddle a bucket boundary).
  const offsets: number[] = [];
  for (let i = 0; i < pairs; i++) {
    const positions = index.pairPositions.get(`${windowWords[i]} ${windowWords[i + 1]}`);
    if (!positions) continue;
    for (const pos of positions) {
      const start = pos - i;
      if (Math.abs(Math.floor(start / BUCKET_WORDS) - bestBucket) <= 1) offsets.push(start);
    }
  }
  offsets.sort((a, b) => a - b);
  const median = offsets[Math.floor(offsets.length / 2)];
  const wordIndex = Math.min(Math.max(median, 0), Math.max(index.words.length - 1, 0));
  return { wordIndex, pairs, confidence: bestVotes / pairs };
}

/** Keeps the longest run of anchors (sorted by time) whose wordIndex strictly increases. */
export function longestIncreasing(anchors: SyncAnchor[]): SyncAnchor[] {
  // Patience sorting: tails[k] = index of the smallest tail of a run of length k + 1.
  const tails: number[] = [];
  const prev: number[] = new Array(anchors.length).fill(-1);
  anchors.forEach((a, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (anchors[tails[mid]].wordIndex < a.wordIndex) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  });
  const out: SyncAnchor[] = [];
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.push(anchors[i]);
  return out.reverse();
}

/** Anchors of each transcript window already matched, per book index. */
const windowAnchorCache = new WeakMap<BookIndex, Map<string, SyncAnchor[]>>();

/** Anchors of one 25 s window: one per aligned word, or one at its start without word timings. */
function matchTranscriptWindow(index: BookIndex, window: SyncSegment[]): SyncAnchor[] {
  const words = window.flatMap((seg) => normalizeWords(seg.text));
  const match = matchWindow(index, words);
  if (!match || match.pairs < MIN_PAIRS || match.confidence < MIN_CONFIDENCE) return [];
  if (!window.every((seg) => seg.words)) return [{ timeSec: window[0].start, wordIndex: match.wordIndex }];
  const timed = window.flatMap((seg) => seg.words!.flatMap(([time, spoken]) =>
    normalizeWords(spoken).map((word) => ({ time, word }))));
  return alignWindow(index, timed, match.wordIndex);
}

/**
 * Automatic anchors from a transcript, in time order and strictly increasing
 * in both time and book position. A window with word timings gives an anchor
 * per aligned word; one without (synced before word timings) gives one at its start.
 */
export function matchTranscript(index: BookIndex, segments: SyncSegment[]): SyncAnchor[] {
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  // A finished chunk's windows never change, so while the sync runs (a chunk
  // every few seconds) only the new chunk's windows are matched.
  let cache = windowAnchorCache.get(index);
  if (!cache) windowAnchorCache.set(index, cache = new Map());
  const anchors: SyncAnchor[] = [];
  for (const window of transcriptWindows(sorted)) {
    const last = window[window.length - 1];
    const key = `${window[0].start}|${last.end}|${window.length}|${last.text}`;
    let windowAnchors = cache.get(key);
    if (!windowAnchors) cache.set(key, windowAnchors = matchTranscriptWindow(index, window));
    anchors.push(...windowAnchors);
  }
  anchors.sort((a, b) => a.timeSec - b.timeSec || a.wordIndex - b.wordIndex);
  // Equal times would make a zero-length span between two anchors.
  return longestIncreasing(anchors).filter((a, k, all) => k === 0 || a.timeSec > all[k - 1].timeSec);
}

/**
 * Adds the user's manual anchors (at the first word of their paragraph). They
 * win over automatic anchors within 60 s. Anchors for paragraphs the book does
 * not have (another EPUB was chosen) are ignored.
 */
export function mergeManualAnchors(
  index: BookIndex,
  automatic: SyncAnchor[],
  manual: { timeSec: number; paragraphIndex: number }[],
): SyncAnchor[] {
  const lastWord = Math.max(index.words.length - 1, 0);
  const manualAnchors: SyncAnchor[] = manual
    .filter((m) => m.paragraphIndex >= 0 && m.paragraphIndex < index.firstWordOfParagraph.length)
    .map((m) => ({
      timeSec: m.timeSec,
      wordIndex: Math.min(index.firstWordOfParagraph[m.paragraphIndex], lastWord),
      manual: true,
    }));
  const kept = automatic.filter((a) => manualAnchors.every((m) => Math.abs(m.timeSec - a.timeSec) >= SYNCED_SEC));
  return [...kept, ...manualAnchors].sort((a, b) => a.timeSec - b.timeSec);
}

/** Words per second between two anchors, or null when they share a time. */
function rate(a: SyncAnchor, b: SyncAnchor): number | null {
  const dt = b.timeSec - a.timeSec;
  return dt > 0 ? (b.wordIndex - a.wordIndex) / dt : null;
}

export interface SyncWordPosition {
  /** Fractional word index, clamped to the book: 12.5 is halfway through word 12. */
  wordIndex: number;
  /** True when an anchor lies within 60 s of the asked time. */
  synced: boolean;
  /** Narration speed here (audio time), from the anchors used for this position. */
  wordsPerSec: number;
}

/**
 * The word being heard at `timeSec`, from anchors sorted by time, as a
 * fractional index. Between anchors: linear interpolation. Outside them:
 * extrapolation at the rate of the two nearest anchors (2.5 words/s with one
 * anchor). Returns null only when there are no anchors (or no words).
 */
export function wordPositionAt(index: BookIndex, anchors: SyncAnchor[], timeSec: number): SyncWordPosition | null {
  if (anchors.length === 0 || index.words.length === 0 || !Number.isFinite(timeSec)) return null;
  const first = anchors[0];
  const last = anchors[anchors.length - 1];

  let wordIndex: number;
  let nearestSec: number;
  let wordsPerSec: number;
  if (timeSec < first.timeSec || timeSec > last.timeSec) {
    const before = timeSec < first.timeSec;
    const edge = before ? first : last;
    nearestSec = Math.abs(timeSec - edge.timeSec);
    const r = anchors.length > 1
      ? (before ? rate(anchors[0], anchors[1]) : rate(anchors[anchors.length - 2], last))
      : null;
    wordsPerSec = r ?? FALLBACK_WORDS_PER_SEC;
    wordIndex = edge.wordIndex + wordsPerSec * (timeSec - edge.timeSec);
  } else {
    // Last anchor at or before timeSec.
    let lo = 0;
    let hi = anchors.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (anchors[mid].timeSec <= timeSec) lo = mid;
      else hi = mid - 1;
    }
    const a = anchors[lo];
    const b = anchors[Math.min(lo + 1, anchors.length - 1)];
    const span = b.timeSec - a.timeSec;
    wordsPerSec = rate(a, b) ?? FALLBACK_WORDS_PER_SEC;
    wordIndex = span > 0 ? a.wordIndex + wordsPerSec * (timeSec - a.timeSec) : a.wordIndex;
    nearestSec = Math.min(timeSec - a.timeSec, b.timeSec - timeSec);
  }

  return {
    wordIndex: Math.min(Math.max(wordIndex, 0), index.words.length - 1),
    synced: nearestSec <= SYNCED_SEC,
    wordsPerSec,
  };
}

/** Faster than anyone reads aloud: book words passed this fast were not narrated. */
const SKIP_WORDS_PER_SEC = 6;

/**
 * Paragraphs the narration skips (abridged cuts, unread titles): every word
 * lies between two anchors that the audio passes faster than speech allows.
 * Whole paragraphs only, so a few misheard words never count.
 */
export function unspokenParagraphs(index: BookIndex, anchors: SyncAnchor[]): Set<number> {
  const skipped = new Set<number>();
  for (let k = 1; k < anchors.length; k++) {
    const a = anchors[k - 1];
    const b = anchors[k];
    const gap = b.wordIndex - a.wordIndex - 1;
    // Whisper sometimes squeezes two words into a split second: a gap needs 3+ words.
    if (gap < 3 || gap / (b.timeSec - a.timeSec) < SKIP_WORDS_PER_SEC) continue;
    // Paragraphs starting after word a and ending before word b.
    for (let p = index.paragraphOfWord[a.wordIndex] + 1; p < index.firstWordOfParagraph.length; p++) {
      const end = index.firstWordOfParagraph[p + 1] ?? index.words.length;
      if (end > b.wordIndex) break;
      if (end > index.firstWordOfParagraph[p]) skipped.add(p);
    }
  }
  return skipped;
}

/** The paragraph being heard at `timeSec`: wordPositionAt rounded to the nearest word. */
export function positionAt(index: BookIndex, anchors: SyncAnchor[], timeSec: number): SyncPosition | null {
  const position = wordPositionAt(index, anchors, timeSec);
  if (!position) return null;
  return { paragraphIndex: index.paragraphOfWord[Math.round(position.wordIndex)], synced: position.synced };
}

/**
 * The reverse of positionAt: the audio time where a paragraph starts, for
 * "play from here". Only answers inside the synced range (or within
 * SYNCED_SEC of it), so a click never jumps to a guessed time.
 */
export function timeAtParagraph(index: BookIndex, anchors: SyncAnchor[], paragraphIndex: number): number | null {
  const wordIndex = index.firstWordOfParagraph[paragraphIndex];
  if (anchors.length < 2 || wordIndex === undefined) return null;
  // Anchors increase in both time and wordIndex: find the pair around the word.
  let lo = 0;
  let hi = anchors.length - 1;
  if (wordIndex <= anchors[0].wordIndex) hi = 1;
  else if (wordIndex >= anchors[hi].wordIndex) lo = hi - 1;
  else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (anchors[mid].wordIndex <= wordIndex) lo = mid;
      else hi = mid;
    }
  }
  const a = anchors[lo];
  const b = anchors[hi];
  const r = rate(a, b);
  if (!r) return null;
  const timeSec = a.timeSec + (wordIndex - a.wordIndex) / r;
  const outside = Math.max(anchors[0].timeSec - timeSec, timeSec - anchors[anchors.length - 1].timeSec, 0);
  return outside <= SYNCED_SEC ? Math.max(timeSec, 0) : null;
}

// Where the narration is: a paragraph and how far through its words (0–1).
export interface ReadingPlace {
    paragraphIndex: number;
    fraction: number;
    /** The position comes from a nearby sync anchor. */
    synced: boolean;
    /** Words of this paragraph already spoken, counting the word being heard. */
    spokenWords: number;
    /** Narration speed here in words per second of audio time (from the sync only). */
    wordsPerSec?: number;
}

export function readingPlace(
    index: BookIndex,
    anchors: SyncAnchor[],
    lengths: number[],
    timeSec: number,
    duration: number,
    part?: {n: number; total: number},
): ReadingPlace | null {
    const audioFraction = Number.isFinite(timeSec / duration) ? timeSec / duration : 0;
    // A part of a split audiobook ("(2 of 2)") covers its share of the one ebook,
    // so the guess before any sync anchor starts there instead of at the top.
    const bookFraction = part && part.n >= 1 && part.n <= part.total
        ? (part.n - 1 + audioFraction) / part.total
        : audioFraction;
    if (index.words.length === 0) {
        // No word the sync can use (e.g. a script outside a-z): estimate by characters, at the paragraph start.
        const paragraphIndex = estimateParagraph(bookFraction, lengths);
        return paragraphIndex < 0 ? null : {paragraphIndex, fraction: 0, synced: false, spokenWords: 0};
    }
    const lastWord = index.words.length - 1;
    const position = wordPositionAt(index, anchors, timeSec);
    // Without anchors, assume the narration advances evenly through the words.
    const word = position ? position.wordIndex : Math.min(Math.max(bookFraction * index.words.length, 0), lastWord);
    const paragraphIndex = index.paragraphOfWord[Math.floor(word)];
    const start = index.firstWordOfParagraph[paragraphIndex];
    const end = index.firstWordOfParagraph[paragraphIndex + 1] ?? index.words.length;
    return {
        paragraphIndex,
        fraction: (word - start) / (end - start),
        synced: !!position?.synced,
        spokenWords: Math.floor(word) - start + 1,
        wordsPerSec: position?.wordsPerSec,
    };
}
