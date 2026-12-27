import { describe, expect, it } from "vitest";
import { type BookDocument, bookChunks } from "./book";
import {
  chunkIndexAt,
  contextWindow,
  currentHeadingAt,
  displayDurationMs,
  estimateRemainingMinutes,
  extractHeadings,
  readingProgress,
  splitIntoChunks,
} from "./reading";

describe("flash reading positions and timing", () => {
  it("never displays 100 percent before confirmed completion", () => {
    expect(readingProgress(5, 6, false)).toBe(83);
    expect(readingProgress(6, 6, false)).toBe(99);
    expect(readingProgress(0, 2, false)).toBe(0);
    expect(readingProgress(2, 2, true)).toBe(100);
  });

  it("uses actual displayed graphemes for CPM", () => {
    expect(displayDurationMs("あいうえおかきくけこ", 600)).toBe(1000);
    expect(displayDurationMs("👨‍👩‍👧‍👦", 60)).toBe(1000);
  });

  it("keeps the source offset when display length changes", () => {
    const text = "あいうえおかきくけこ";
    const oldChunks = splitIntoChunks(text, 5);
    const newChunks = splitIntoChunks(text, 3, oldChunks[1].start);
    expect(newChunks[chunkIndexAt(newChunks, oldChunks[1].start)].text).toBe(
      "かきく"
    );
    expect(newChunks.map((chunk) => chunk.text).join("")).toBe(text);
  });

  it("does not split a surrogate pair", () => {
    expect(splitIntoChunks("あ😀い", 2).map((chunk) => chunk.text)).toEqual([
      "あ😀",
      "い",
    ]);
  });

  it("keeps joined emoji and combining marks together at a chunk boundary", () => {
    const chunks = splitIntoChunks("あ👨‍👩‍👧‍👦e\u0301い", 1, 2);
    expect(chunks.map(({ text }) => text)).toEqual([
      "あ",
      "👨‍👩‍👧‍👦",
      "e\u0301",
      "い",
    ]);
    expect(chunks.map(({ start }) => start)).toEqual([0, 1, 8, 10]);
  });
});

const text = (
  id: string,
  kind: "heading" | "paragraph",
  canonicalText: string
): BookDocument["blocks"][number] => ({
  id,
  kind,
  canonicalText,
  sourceSpans: [],
  quality: "unreviewed",
});
const book: BookDocument = {
  schemaVersion: 1,
  documentId: "headings",
  revisionId: "v1",
  title: "見出しの試験",
  language: "ja",
  sourceKind: "kindle-capture",
  coverage: "unknown",
  units: [],
  blocks: [
    text("b1", "paragraph", "まえ😀がき"),
    text("b2", "heading", "第一章🌸"),
    { id: "b3", kind: "review", reason: "figure", sourceUnitIds: ["u1"] },
    text("b4", "heading", "第二章"),
    text("b5", "paragraph", "ほんぶん"),
  ],
};

describe("headings", () => {
  it("reports code-point offsets that match the chunks, across emoji and review blocks", () => {
    const headings = extractHeadings(book);
    expect(headings).toEqual([
      { blockId: "b2", title: "第一章🌸", offset: 6 },
      { blockId: "b4", title: "第二章", offset: 19 },
    ]);
    const chunks = bookChunks(book, 3);
    for (const heading of headings) {
      const chunk = chunks[chunkIndexAt(chunks, heading.offset)];
      expect(chunk).toMatchObject({
        blockId: heading.blockId,
        start: heading.offset,
      });
    }
  });

  it("returns the latest heading at or before the position", () => {
    const headings = extractHeadings(book);
    expect(currentHeadingAt(headings, 5)).toBeNull();
    expect(currentHeadingAt(headings, 6)?.blockId).toBe("b2");
    expect(currentHeadingAt(headings, 18)?.blockId).toBe("b2");
    expect(currentHeadingAt(headings, 19)?.blockId).toBe("b4");
    expect(currentHeadingAt(headings, 999)?.blockId).toBe("b4");
    expect(currentHeadingAt([], 0)).toBeNull();
  });
});

describe("remaining time", () => {
  it("rounds up to whole minutes and never goes below zero", () => {
    expect(estimateRemainingMinutes(0, 300)).toBe(0);
    expect(estimateRemainingMinutes(-5, 300)).toBe(0);
    expect(estimateRemainingMinutes(1, 300)).toBe(1);
    expect(estimateRemainingMinutes(300, 300)).toBe(1);
    expect(estimateRemainingMinutes(301, 300)).toBe(2);
    expect(() => estimateRemainingMinutes(10, 0)).toThrow(RangeError);
  });
});

describe("paused context", () => {
  it("returns the surrounding chunks and clamps at both ends", () => {
    const chunks = splitIntoChunks("あいうえおかきくけこ", 2);
    expect(contextWindow(chunks, 2, 1)).toEqual({
      before: "うえ",
      current: "おか",
      after: "きく",
    });
    expect(contextWindow(chunks, 0, 2)).toEqual({
      before: "",
      current: "あい",
      after: "うえおか",
    });
    expect(contextWindow(chunks, 4, 9)).toEqual({
      before: "あいうえおかきく",
      current: "けこ",
      after: "",
    });
    expect(contextWindow([], 0)).toEqual({
      before: "",
      current: "",
      after: "",
    });
  });

  it("separates neighbouring blocks so a heading does not run into the body", () => {
    const chunks = bookChunks(book, 10);
    expect(contextWindow(chunks, 3, 1)).toEqual({
      before: "［原文を確認］ ",
      current: "第二章",
      after: " ほんぶん",
    });
  });
});
