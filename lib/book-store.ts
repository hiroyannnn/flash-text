import { z } from "zod";
import { type BookDocument, blockText } from "./book";
import {
  SETTINGS_KEY,
  loadReaderSettings,
  saveReaderSettings,
  validSettings,
} from "./reader-settings";
import { textTitle, validTextDocument } from "./text-document";

const DB_NAME = "flash-text-books";
const STORE_NAME = "books";
const IMAGE_STORE = "images";
const POSITION_PREFIX = "flash-position:";

export type ReadingState = {
  offset: number;
  completed: boolean;
  updatedAt: string | null;
  resetReason: "revision" | "invalid" | null;
};

export function bookLength(book: BookDocument): number {
  let offset = 0;
  let end = 0;
  for (const block of book.blocks) {
    const text = blockText(block);
    const displayedLength = Array.from(text.replace(/\s+/g, " ").trim()).length;
    if (displayedLength) end = offset + displayedLength;
    // Preserve the legacy block coordinates, including gaps that are not displayed.
    offset += Array.from(text).length + 1;
  }
  return end;
}

function emptyReadingState(
  resetReason: ReadingState["resetReason"] = null
): ReadingState {
  return { offset: 0, completed: false, updatedAt: null, resetReason };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "documentId" });
      }
      if (!request.result.objectStoreNames.contains(IMAGE_STORE)) {
        request.result.createObjectStore(IMAGE_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function request<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, mode);
      const action = operation(transaction.objectStore(STORE_NAME));
      let result: T;
      action.onsuccess = () => {
        result = action.result;
      };
      action.onerror = () => reject(action.error);
      transaction.onabort = () =>
        reject(
          transaction.error ??
            new DOMException("保存を中止しました", "AbortError")
        );
      transaction.onerror = () => reject(transaction.error);
      transaction.oncomplete = () => resolve(result);
    });
  } finally {
    db.close();
  }
}

export function saveBook(book: BookDocument): Promise<IDBValidKey> {
  return request("readwrite", (store) => store.put(book));
}

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/webp", "image/jpeg"]);
const MAX_STORED_IMAGE_BYTES = 10 * 1024 * 1024;

export async function saveFlashbook(
  book: BookDocument,
  images: { unitId: string; blob: Blob }[]
): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        [STORE_NAME, IMAGE_STORE],
        "readwrite"
      );
      const bookStore = transaction.objectStore(STORE_NAME);
      const imageStore = transaction.objectStore(IMAGE_STORE);
      let failure: unknown;
      const existingReq = bookStore.get(book.documentId);
      existingReq.onsuccess = () => {
        const existing = existingReq.result as Partial<BookDocument> | undefined;
        if (
          existing &&
          typeof existing === "object" &&
          existing.sourceKind &&
          existing.sourceKind !== book.sourceKind
        ) {
          failure = new Error("別形式の保存済み本とは上書きできません");
          transaction.abort();
          return;
        }
        bookStore.put(book);
        // Remove stale images from an earlier revision before storing the current set.
        imageStore.delete(
          IDBKeyRange.bound(
            `${book.documentId}:`,
            `${book.documentId};`,
            false,
            true
          )
        );
        for (const image of images) {
          imageStore.put(image.blob, `${book.documentId}:${image.unitId}`);
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(failure ?? transaction.error);
      transaction.onabort = () =>
        reject(
          failure ??
            transaction.error ??
            new DOMException("保存を中止しました", "AbortError")
        );
    });
  } finally {
    db.close();
  }
}

export async function getSourceImage(
  book: BookDocument,
  unitId: string
): Promise<Blob | undefined> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(IMAGE_STORE, "readonly");
      const action = transaction
        .objectStore(IMAGE_STORE)
        .get(`${book.documentId}:${unitId}`);
      action.onsuccess = () => {
        const value = action.result;
        if (value === undefined) {
          resolve(undefined);
          return;
        }
        if (
          !(value instanceof Blob) ||
          value.size > MAX_STORED_IMAGE_BYTES ||
          (value.type && !ALLOWED_IMAGE_MIMES.has(value.type))
        ) {
          resolve(undefined);
          return;
        }
        resolve(value);
      };
      action.onerror = () => reject(action.error);
    });
  } finally {
    db.close();
  }
}

export async function deleteBook(documentId: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(
        [STORE_NAME, IMAGE_STORE],
        "readwrite"
      );
      transaction.objectStore(STORE_NAME).delete(documentId);
      // ";" follows ":" in key order, so this covers exactly `${documentId}:*`.
      transaction
        .objectStore(IMAGE_STORE)
        .delete(
          IDBKeyRange.bound(`${documentId}:`, `${documentId};`, false, true)
        );
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(
          transaction.error ??
            new DOMException("削除を中止しました", "AbortError")
        );
    });
  } finally {
    db.close();
  }
  try {
    window.localStorage.removeItem(`${POSITION_PREFIX}${documentId}`);
  } catch {
    // The book is already gone; reporting a failure here would claim it still exists.
  }
}

function readableBook(value: unknown): value is BookDocument {
  if (!value || typeof value !== "object") return false;
  const book = value as BookDocument;
  if (book.sourceKind === "text") return validTextDocument(book);
  return (
    book.schemaVersion === 1 &&
    ["epub", "kindle-capture"].includes(book.sourceKind) &&
    typeof book.documentId === "string" &&
    !!book.documentId &&
    typeof book.revisionId === "string" &&
    !!book.revisionId &&
    typeof book.title === "string" &&
    !!book.title &&
    Array.isArray(book.units) &&
    Array.isArray(book.blocks) &&
    book.blocks.length > 0 &&
    book.blocks.every(
      (block) =>
        block &&
        typeof block.id === "string" &&
        (block.kind === "review"
          ? Array.isArray(block.sourceUnitIds)
          : ["paragraph", "heading"].includes(block.kind) &&
            typeof block.canonicalText === "string" &&
            Array.isArray(block.sourceSpans))
    )
  );
}

export async function listSavedBooks(): Promise<{
  books: BookDocument[];
  unreadable: number;
}> {
  const records = await request<unknown[]>("readonly", (store) =>
    store.getAll()
  );
  const books = records.filter(readableBook);
  return { books, unreadable: records.length - books.length };
}

export async function listBooks(): Promise<BookDocument[]> {
  return (await listSavedBooks()).books;
}

async function changeTextBook(
  id: string,
  change: (stored: unknown) => BookDocument
): Promise<BookDocument> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const lookup = store.get(id);
      let result: BookDocument | undefined;
      let failure: unknown;
      lookup.onsuccess = () => {
        try {
          result = change(lookup.result);
          if (lookup.result === undefined) store.add(result);
          else if (result !== lookup.result) store.put(result);
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () =>
        result
          ? resolve(result)
          : reject(new Error("本文を確認できませんでした"));
      transaction.onerror = transaction.onabort = () =>
        reject(
          failure ?? transaction.error ?? new Error("保存処理が中断されました")
        );
    });
  } finally {
    db.close();
  }
}

export async function saveTextBook(book: BookDocument): Promise<BookDocument> {
  if (!validTextDocument(book))
    throw new Error("テキストの保存データを確認できません");
  return changeTextBook(book.documentId, (stored) => {
    if (stored === undefined) return book;
    if (
      validTextDocument(stored) &&
      stored.revisionId === book.revisionId &&
      stored.plainText === book.plainText
    )
      return stored;
    throw new Error("別の保存済み文書は上書きしません");
  });
}

export async function renameTextBook(
  id: string,
  title: string
): Promise<BookDocument> {
  const nextTitle = textTitle(title);
  return changeTextBook(id, (stored) => {
    if (!validTextDocument(stored))
      throw new Error("保存済みの本文を確認できません");
    return stored.title === nextTitle
      ? stored
      : { ...stored, title: nextTitle };
  });
}

export function savePosition(
  book: BookDocument,
  offset: number,
  completed = false
): ReadingState {
  if (!Number.isInteger(offset) || offset < 0 || !book.blocks.length)
    throw new RangeError("Invalid reading position");
  let remaining = offset;
  let block = book.blocks[0];
  for (let index = 1; index < book.blocks.length; index++) {
    const length = Array.from(blockText(block)).length;
    if (remaining <= length) break;
    remaining -= length + 1;
    block = book.blocks[index];
  }
  if (remaining > Array.from(blockText(block)).length)
    throw new RangeError("Invalid reading position");
  const isCompleted = completed && offset === bookLength(book);
  const updatedAt = new Date().toISOString();
  window.localStorage.setItem(
    `${POSITION_PREFIX}${book.documentId}`,
    JSON.stringify({
      revisionId: book.revisionId,
      blockId: block.id,
      offsetCp: Math.max(0, remaining),
      completed: isCompleted,
      updatedAt,
    })
  );
  return { offset, completed: isCompleted, updatedAt, resetReason: null };
}

export function loadReadingState(book: BookDocument): ReadingState {
  // Storage access failures must reach the UI so it cannot overwrite an unread bookmark.
  const raw = window.localStorage.getItem(
    `${POSITION_PREFIX}${book.documentId}`
  );
  if (raw === null) return emptyReadingState();
  try {
    const saved = JSON.parse(raw);
    if (saved?.revisionId !== book.revisionId) {
      return emptyReadingState(
        typeof saved?.revisionId === "string" ? "revision" : "invalid"
      );
    }
    if (!Number.isInteger(saved.offsetCp) || saved.offsetCp < 0)
      return emptyReadingState("invalid");
    let offset = 0;
    for (const block of book.blocks) {
      if (block.id === saved.blockId) {
        // Same revision means the same blocks, so an offset past this block is corrupt.
        // Clamping it would resume at the next block instead of the beginning.
        if (saved.offsetCp > Array.from(blockText(block)).length)
          return emptyReadingState("invalid");
        const position = offset + saved.offsetCp;
        return {
          offset: position,
          completed: saved.completed === true && position === bookLength(book),
          updatedAt:
            typeof saved.updatedAt === "string" &&
            Number.isFinite(Date.parse(saved.updatedAt))
              ? saved.updatedAt
              : null,
          resetReason: null,
        };
      }
      offset += Array.from(blockText(block)).length + 1;
    }
    return emptyReadingState("invalid");
  } catch {
    return emptyReadingState("invalid");
  }
}

export function markBookCompleted(book: BookDocument): ReadingState {
  return savePosition(book, bookLength(book), true);
}

export function markBookUnread(book: BookDocument): ReadingState {
  window.localStorage.removeItem(`${POSITION_PREFIX}${book.documentId}`);
  return emptyReadingState();
}

export const MAX_BACKUP_BYTES = 1024 * 1024;
const MAX_BACKUP_POSITIONS = 1000;
const VALID_BACKUP_DOCUMENT_ID =
  /^(?:[0-9a-f]{64}|text:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

// Bookmarks written before completion tracking have neither completed nor updatedAt.
const backupPosition = z.object({
  revisionId: z.string().min(1).max(128),
  blockId: z.string().min(1).max(128),
  offsetCp: z.number().int().min(0).max(5_000_000),
  completed: z.boolean().optional(),
  updatedAt: z
    .string()
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value)))
    .optional(),
});
const readingBackup = z.object({
  version: z.literal(1),
  exportedAt: z
    .string()
    .max(64)
    .refine((value) => Number.isFinite(Date.parse(value))),
  settings: z
    .object({
      speed: z.number(),
      chunkSize: z.number(),
      speedMode: z.enum(["low", "mid", "high", "custom"]),
    })
    .refine(validSettings)
    .nullable(),
  positions: z
    .record(z.string().regex(VALID_BACKUP_DOCUMENT_ID), backupPosition)
    .refine((positions) => Object.keys(positions).length <= MAX_BACKUP_POSITIONS),
});

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function exportReadingBackup(): string {
  const storage = window.localStorage;
  const positions: [string, z.infer<typeof backupPosition>][] = [];
  for (
    let index = 0;
    index < storage.length && positions.length < MAX_BACKUP_POSITIONS;
    index++
  ) {
    const key = storage.key(index);
    if (!key?.startsWith(POSITION_PREFIX)) continue;
    const documentId = key.slice(POSITION_PREFIX.length);
    if (!VALID_BACKUP_DOCUMENT_ID.test(documentId)) continue;
    const entry = backupPosition.safeParse(
      parseJson(storage.getItem(key) ?? "")
    );
    if (entry.success) positions.push([documentId, entry.data]);
  }
  const { settings, invalid } = loadReaderSettings();
  return JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      settings:
        invalid || storage.getItem(SETTINGS_KEY) === null ? null : settings,
      positions: Object.fromEntries(positions),
    },
    null,
    2
  );
}

export function importReadingBackup(raw: string): {
  restoredBooks: number;
  restoredSettings: boolean;
} {
  if (new TextEncoder().encode(raw).byteLength > MAX_BACKUP_BYTES)
    throw new Error("1MB以下のバックアップファイルを選んでください");
  const parsed = readingBackup.safeParse(parseJson(raw));
  if (!parsed.success)
    throw new Error("読書記録のバックアップとして読み込めません");
  const { settings, positions } = parsed.data;
  const storage = window.localStorage;
  const entries = Object.entries(positions).map(
    ([id, position]) =>
      [`${POSITION_PREFIX}${id}`, JSON.stringify(position)] as const
  );
  const touchedKeys = [
    ...(settings !== null ? [SETTINGS_KEY] : []),
    ...entries.map(([key]) => key),
  ];
  const previous = touchedKeys.map(
    (key) => [key, storage.getItem(key)] as const
  );
  try {
    for (const [key, value] of entries) storage.setItem(key, value);
    if (settings) saveReaderSettings(settings);
  } catch (error) {
    // Free the space first so that writing the old values back cannot hit the quota.
    try {
      for (const [key] of previous) storage.removeItem(key);
      for (const [key, value] of previous)
        if (value !== null) storage.setItem(key, value);
    } catch {
      throw new Error(
        "読書記録の復元に失敗し、元の記録も戻せませんでした。保存容量を確認してください。"
      );
    }
    throw error;
  }
  return { restoredBooks: entries.length, restoredSettings: settings !== null };
}

/** Compatibility for callers that only need the legacy numeric position. */
export function loadPosition(book: BookDocument): number {
  return loadReadingState(book).offset;
}
