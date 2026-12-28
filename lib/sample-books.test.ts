import { describe, expect, it } from "vitest";
import {
  exportReadingBackup,
  importReadingBackup,
  listBooks,
  saveBook,
  savePosition,
} from "./book-store";
import { extractHeadings } from "./reading";
import { SAMPLE_BOOK_CATALOG, loadSampleBook } from "./sample-books";

describe("bundled sample books", () => {
  it("loads every catalog entry with valid 64-hex IDs, headings, and attribution", async () => {
    for (const entry of SAMPLE_BOOK_CATALOG) {
      const book = await loadSampleBook(entry.id);
      expect(book.documentId).toBe(entry.documentId);
      expect(book.documentId).toMatch(/^[0-9a-f]{64}$/);
      expect(book.title).toBe(entry.title);
      expect(book.sourceKind).toBe("epub");
      expect(book.blocks.length).toBeGreaterThan(1);
      expect(extractHeadings(book).length).toBeGreaterThanOrEqual(2);
    }

    const melos = await loadSampleBook("hashire-melos");
    const melosText = melos.blocks
      .map((block) => ("canonicalText" in block ? block.canonicalText : ""))
      .join("\n");
    expect(melosText).toContain("メロスは激怒した。");
    expect(melosText).toContain("青空文庫");
    expect(melosText).toContain("パブリックドメイン");

    const guide = await loadSampleBook("flash-text-guide");
    expect(extractHeadings(guide).length).toBe(5);
  });

  it("saves sample books to IndexedDB and round-trips progress via backup", async () => {
    const guide = await loadSampleBook("flash-text-guide");
    await saveBook(guide);

    const shelf = await listBooks();
    expect(shelf.some((book) => book.documentId === guide.documentId)).toBe(
      true
    );

    savePosition(guide, 12, false);
    const json = exportReadingBackup();
    window.localStorage.clear();
    const restored = importReadingBackup(json);
    expect(restored.restoredBooks).toBeGreaterThanOrEqual(1);
    expect(
      window.localStorage.getItem(`flash-position:${guide.documentId}`)
    ).toContain('"offsetCp":');
  });
});
