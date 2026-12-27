import type { BookDocument } from "./book";

export const REVIEW_TEXT = "［原文を確認］";

export function blockText(block: BookDocument["blocks"][number]): string {
  return block.kind === "review" ? REVIEW_TEXT : block.canonicalText;
}

export type Heading = { blockId: string; title: string; offset: number };

export type Chunk = {
  text: string;
  start: number;
  end: number;
  blockId?: string;
  review?: boolean;
};

const segmenter = new Intl.Segmenter("ja", { granularity: "grapheme" });

export function splitIntoChunks(
  text: string,
  size: number,
  anchor = 0
): Chunk[] {
  if (!Number.isInteger(size) || size < 1)
    throw new RangeError("Chunk size must be a positive integer");
  const chunks: Chunk[] = [];
  let start = 0;
  let end = 0;
  let count = 0;
  let chunk = "";
  for (const { segment } of segmenter.segment(
    text.replace(/\s+/g, " ").trim()
  )) {
    if (count && (count === size || end === anchor)) {
      chunks.push({ text: chunk, start, end });
      start = end;
      count = 0;
      chunk = "";
    }
    end += Array.from(segment).length;
    count++;
    chunk += segment;
  }
  if (count) chunks.push({ text: chunk, start, end });
  return chunks;
}

export function chunkIndexAt(chunks: Chunk[], offset: number): number {
  const index = chunks.findIndex((chunk) => chunk.end > offset);
  return index < 0 ? Math.max(0, chunks.length - 1) : index;
}

export function displayDurationMs(text: string, cpm: number): number {
  if (cpm <= 0) throw new RangeError("CPM must be positive");
  const graphemes = Array.from(segmenter.segment(text)).length;
  return (60_000 * graphemes) / cpm;
}

// Reaching the final chunk starts its display timer; it does not complete the book.
export function readingProgress(
  offset: number,
  total: number,
  completed: boolean
): number {
  if (completed) return 100;
  return total > 0
    ? Math.max(0, Math.min(99, Math.floor((offset / total) * 100)))
    : 0;
}

export function extractHeadings(book: BookDocument): Heading[] {
  const headings: Heading[] = [];
  let offset = 0;
  for (const block of book.blocks) {
    const text = blockText(block);
    if (block.kind === "heading")
      headings.push({ blockId: block.id, title: text, offset });
    offset += Array.from(text).length + 1;
  }
  return headings;
}

export function currentHeadingAt(
  headings: Heading[],
  offset: number
): Heading | null {
  let current: Heading | null = null;
  for (const heading of headings) {
    if (heading.offset > offset) break;
    current = heading;
  }
  return current;
}

export function estimateRemainingMinutes(
  remainingChars: number,
  cpm: number
): number {
  if (remainingChars <= 0) return 0;
  if (cpm <= 0) throw new RangeError("CPM must be positive");
  return Math.ceil(remainingChars / cpm);
}

export function contextWindow(
  chunks: Chunk[],
  currentIndex: number,
  radius = 5
): { before: string; current: string; after: string } {
  const current = chunks[currentIndex];
  if (!current) return { before: "", current: "", after: "" };
  let before = "";
  let after = "";
  let edge = current.start;
  // Offsets skip one code point between blocks; show that gap as a space.
  for (
    let index = currentIndex - 1;
    index >= Math.max(0, currentIndex - radius);
    index--
  ) {
    const chunk = chunks[index];
    before = `${chunk.text}${chunk.end < edge ? " " : ""}${before}`;
    edge = chunk.start;
  }
  edge = current.end;
  for (const chunk of chunks.slice(
    currentIndex + 1,
    currentIndex + 1 + radius
  )) {
    after += `${chunk.start > edge ? " " : ""}${chunk.text}`;
    edge = chunk.end;
  }
  return { before, current: current.text, after };
}
