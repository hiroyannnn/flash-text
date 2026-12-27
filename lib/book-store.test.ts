import { afterEach, describe, expect, it, vi } from "vitest";
import { type BookDocument, bookChunks } from "./book";
import {
  bookLength,
  deleteBook,
  exportReadingBackup,
  getSourceImage,
  importReadingBackup,
  listBooks,
  loadPosition,
  loadReadingState,
  markBookCompleted,
  markBookUnread,
  saveBook,
  saveFlashbook,
  savePosition,
} from "./book-store";
import {
  SETTINGS_KEY,
  loadReaderSettings,
  saveReaderSettings,
} from "./reader-settings";

const book: BookDocument = {
  schemaVersion: 1,
  documentId: "test-book",
  revisionId: "v1",
  title: "試験",
  language: "ja",
  sourceKind: "epub",
  coverage: "unknown",
  units: [],
  blocks: [
    {
      id: "b1",
      kind: "paragraph",
      canonicalText: "あいう",
      sourceSpans: [],
      quality: "unreviewed",
    },
    {
      id: "b2",
      kind: "paragraph",
      canonicalText: "えおか",
      sourceSpans: [],
      quality: "unreviewed",
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("reading position", () => {
  it("uses the actual displayed end while retaining legacy coordinates for whitespace", () => {
    const spaced: BookDocument = {
      ...book,
      blocks: [
        {
          id: "b1",
          kind: "paragraph",
          canonicalText: " あ  い ",
          sourceSpans: [],
          quality: "unreviewed",
        },
      ],
    };
    const end = bookChunks(spaced, 5).at(-1)?.end ?? 0;
    expect(bookLength(spaced)).toBe(end);
    savePosition(spaced, end, true);
    expect(loadReadingState(spaced).completed).toBe(true);
  });

  it("reads legacy bookmarks without inventing completion or dates", () => {
    localStorage.setItem(
      "flash-position:test-book",
      JSON.stringify({ revisionId: "v1", blockId: "b2", offsetCp: 1 })
    );
    expect(loadReadingState(book)).toEqual({
      offset: 5,
      completed: false,
      updatedAt: null,
      resetReason: null,
    });
  });

  it("persists completion at the end and explicitly resets it", () => {
    const saved = savePosition(book, bookLength(book), true);
    expect(saved).toMatchObject({
      offset: 7,
      completed: true,
      updatedAt: expect.any(String),
    });
    expect(loadReadingState(book)).toEqual(saved);
    savePosition(book, 0, false);
    expect(loadReadingState(book)).toMatchObject({
      offset: 0,
      completed: false,
    });
  });

  it("does not trust completion before the end", () => {
    savePosition(book, 5, true);
    expect(loadReadingState(book)).toMatchObject({
      offset: 5,
      completed: false,
    });
  });

  it("reports a changed revision and drops its completion and date", () => {
    savePosition(book, 7, true);
    expect(loadReadingState({ ...book, revisionId: "v2" })).toEqual({
      offset: 0,
      completed: false,
      updatedAt: null,
      resetReason: "revision",
    });
  });

  it("invalid metadata cannot manufacture completion or crash date display", () => {
    localStorage.setItem(
      "flash-position:test-book",
      JSON.stringify({
        revisionId: "v1",
        blockId: "b2",
        offsetCp: 1,
        completed: "true",
        updatedAt: "broken",
      })
    );
    expect(loadReadingState(book)).toMatchObject({
      offset: 5,
      completed: false,
      updatedAt: null,
    });
    localStorage.setItem("flash-position:test-book", "{broken");
    expect(loadReadingState(book)).toMatchObject({
      offset: 0,
      completed: false,
      resetReason: "invalid",
    });
  });

  it("failed completion writes leave the last saved bookmark intact", () => {
    savePosition(book, 5);
    const before = localStorage.getItem("flash-position:test-book");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => savePosition(book, 7, true)).toThrow("full");
    expect(localStorage.getItem("flash-position:test-book")).toBe(before);
  });

  it("rejects an invalid write without replacing a bookmark", () => {
    savePosition(book, 5);
    expect(() => savePosition(book, bookLength(book) + 1)).toThrow(RangeError);
    expect(() => savePosition(book, 999)).toThrow(RangeError);
    expect(loadPosition(book)).toBe(5);
  });

  it("restores the same code point in the second block", () => {
    savePosition(book, 5);
    expect(loadPosition(book)).toBe(5);
    expect(
      JSON.parse(
        window.localStorage.getItem("flash-position:test-book") ?? "null"
      )
    ).toMatchObject({
      revisionId: "v1",
      blockId: "b2",
      offsetCp: 1,
    });
  });

  it("does not restore a position into a changed revision", () => {
    savePosition(book, 5);
    expect(loadPosition({ ...book, revisionId: "v2" })).toBe(0);
  });

  it("does not treat a failed storage read as an empty bookmark", () => {
    savePosition(book, 5);
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementationOnce(() => {
        throw new DOMException("Unavailable", "SecurityError");
      });
    try {
      expect(() => loadPosition(book)).toThrow(/Unavailable/);
      expect(loadPosition(book)).toBe(5);
    } finally {
      read.mockRestore();
    }
  });

  it("starts from the beginning when the saved offset is past its block", () => {
    window.localStorage.setItem(
      "flash-position:test-book",
      JSON.stringify({
        revisionId: "v1",
        blockId: "b1",
        offsetCp: 4,
      })
    );
    expect(loadPosition(book)).toBe(0);
  });

  it("keeps an offset at the end of its block", () => {
    window.localStorage.setItem(
      "flash-position:test-book",
      JSON.stringify({
        revisionId: "v1",
        blockId: "b2",
        offsetCp: 3,
      })
    );
    expect(loadPosition(book)).toBe(7);
  });
});

describe("read-state management", () => {
  it("marks a book completed at its end, and unread by removing the bookmark", () => {
    savePosition(book, 2);
    const completed = markBookCompleted(book);
    expect(completed).toMatchObject({
      offset: bookLength(book),
      completed: true,
      updatedAt: expect.any(String),
    });
    expect(loadReadingState(book)).toEqual(completed);

    const unread = markBookUnread(book);
    expect(unread).toEqual({
      offset: 0,
      completed: false,
      updatedAt: null,
      resetReason: null,
    });
    expect(localStorage.getItem("flash-position:test-book")).toBeNull();
    expect(loadReadingState(book)).toEqual(unread);
  });
});

describe("deleting a book", () => {
  const other: BookDocument = { ...book, documentId: "test-book-2" };
  const images = [
    { unitId: "u1", blob: new Blob(["1"]) },
    { unitId: "u2", blob: new Blob(["2"]) },
  ];

  it("removes the book, its images and its bookmark, and leaves other books alone", async () => {
    await saveFlashbook(book, images);
    await saveFlashbook(other, images);
    savePosition(book, 2);
    savePosition(other, 2);

    await deleteBook(book.documentId);

    expect((await listBooks()).map((saved) => saved.documentId)).toEqual([
      other.documentId,
    ]);
    expect(await getSourceImage(book, "u1")).toBeUndefined();
    expect(await getSourceImage(book, "u2")).toBeUndefined();
    expect(await getSourceImage(other, "u1")).toBeDefined();
    expect(await getSourceImage(other, "u2")).toBeDefined();
    expect(localStorage.getItem("flash-position:test-book")).toBeNull();
    expect(loadPosition(other)).toBe(2);
  });

  it("removes stale images when re-importing a book with fewer images", async () => {
    await saveFlashbook(book, images);
    await saveFlashbook(book, [{ unitId: "u1", blob: new Blob(["new-1"]) }]);
    expect(await getSourceImage(book, "u1")).toBeDefined();
    expect(await getSourceImage(book, "u2")).toBeUndefined();
  });

  it("keeps the bookmark when the database refuses the deletion", async () => {
    await saveBook(book);
    savePosition(book, 2);
    vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    await expect(deleteBook(book.documentId)).rejects.toThrow("denied");
    expect(loadPosition(book)).toBe(2);
  });
});

describe("reading backup", () => {
  const hashId = "a".repeat(64);
  const textId = "text:00000000-0000-4000-8000-000000000001";
  const fullId = "b".repeat(64);
  const hashBook: BookDocument = { ...book, documentId: hashId };
  const textBook: BookDocument = { ...book, documentId: textId };
  const settings = {
    speed: 600,
    chunkSize: 7,
    speedMode: "high",
  } as const;

  it("restores settings and every bookmark into an empty browser", () => {
    saveReaderSettings(settings);
    const first = savePosition(hashBook, 5);
    const second = markBookCompleted(textBook);
    localStorage.setItem("unrelated", "secret");

    const raw = exportReadingBackup();
    expect(JSON.parse(raw)).toMatchObject({
      version: 1,
      exportedAt: expect.any(String),
      settings,
    });
    expect(raw).not.toContain("secret");

    localStorage.clear();
    expect(importReadingBackup(raw)).toEqual({
      restoredBooks: 2,
      restoredSettings: true,
    });
    expect(loadReaderSettings().settings).toEqual(settings);
    expect(loadReadingState(hashBook)).toEqual(first);
    expect(loadReadingState(textBook)).toEqual(second);
  });

  it("carries legacy bookmarks and leaves out unreadable stored values", () => {
    localStorage.setItem(
      `flash-position:${hashId}`,
      JSON.stringify({ revisionId: "v1", blockId: "b2", offsetCp: 1 })
    );
    localStorage.setItem(`flash-position:${fullId}`, "{broken");
    localStorage.setItem(SETTINGS_KEY, "{broken");
    const raw = exportReadingBackup();
    expect(JSON.parse(raw).settings).toBeNull();
    expect(Object.keys(JSON.parse(raw).positions)).toEqual([hashId]);

    localStorage.clear();
    saveReaderSettings(settings);
    expect(importReadingBackup(raw)).toEqual({
      restoredBooks: 1,
      restoredSettings: false,
    });
    expect(loadPosition(hashBook)).toBe(5);
    expect(loadReaderSettings().settings).toEqual(settings);
  });

  const position = { revisionId: "v1", blockId: "b1", offsetCp: 1 };
  const backup = (overrides: Record<string, unknown>) =>
    JSON.stringify({
      version: 1,
      exportedAt: "2026-12-24T00:00:00.000Z",
      settings: null,
      positions: {},
      ...overrides,
    });

  it.each([
    ["not JSON", "{broken"],
    ["null", "null"],
    ["an array", "[]"],
    ["a string", '"backup"'],
    ["another version", backup({ version: 2 })],
    ["no positions", backup({ positions: undefined })],
    ["positions as an array", backup({ positions: [position] })],
    [
      "out-of-range settings",
      backup({ settings: { speed: 5, chunkSize: 5, speedMode: "custom" } }),
    ],
    [
      "invalid documentId key like constructor",
      backup({ positions: { constructor: position } }),
    ],
    [
      "arbitrary non-documentId key",
      backup({ positions: { "not-a-valid-id": position } }),
    ],
    [
      "one broken entry among valid ones",
      backup({
        positions: {
          [hashId]: position,
          [fullId]: { ...position, offsetCp: -1 },
        },
      }),
    ],
    [
      "a non-boolean completion",
      backup({ positions: { [hashId]: { ...position, completed: "yes" } } }),
    ],
    [
      "an unreadable date",
      backup({ positions: { [hashId]: { ...position, updatedAt: "x" } } }),
    ],
  ])("rejects %s without touching stored data", (_, raw) => {
    saveReaderSettings(settings);
    savePosition(hashBook, 5);
    const before = { ...localStorage };
    expect(() => importReadingBackup(raw)).toThrow(/バックアップ/);
    expect({ ...localStorage }).toEqual(before);
  });

  it("rejects backups larger than 1MB", () => {
    const oversized = " ".repeat(1024 * 1024 + 10);
    expect(() => importReadingBackup(oversized)).toThrow(/1MB以下/);
  });

  it("puts the previous values back when storage fills up halfway", () => {
    savePosition(hashBook, 5);
    const before = { ...localStorage };
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value
    ) {
      if (key === `flash-position:${fullId}`)
        throw new DOMException("full", "QuotaExceededError");
      original.call(this, key, value);
    });
    expect(() =>
      importReadingBackup(
        backup({ positions: { [hashId]: position, [fullId]: position } })
      )
    ).toThrow("full");
    expect({ ...localStorage }).toEqual(before);
  });
});
