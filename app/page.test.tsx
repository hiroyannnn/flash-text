import { type BookDocument, importEpub, readingText } from "@/lib/book";
import {
  bookLength,
  listBooks,
  saveBook,
  savePosition,
} from "@/lib/book-store";
import * as bookStore from "@/lib/book-store";
import { SETTINGS_KEY, saveReaderSettings } from "@/lib/reader-settings";
import { MAX_TEXT_BYTES, createTextDocument } from "@/lib/text-document";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Page from "./page";

describe("FlashReader", () => {
  it("reaches 100% only after the final chunk has finished displaying", async () => {
    vi.useFakeTimers();
    try {
      render(<Page />);
      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: "あいうえおか" },
      });
      fireEvent.click(screen.getByRole("button", { name: "開始" }));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByText("か")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).not.toHaveAttribute(
        "aria-valuenow",
        "100"
      );
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "100"
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("リセットボタンをクリックすると、再生状態と進捗がリセットされる", async () => {
    render(<Page />);

    const sampleButton = screen.getByText("サンプルのテキストを入力");
    await act(async () => {
      fireEvent.click(sampleButton);
    });

    const startButton = screen.getByText("開始");
    await act(async () => {
      fireEvent.click(startButton);
    });

    const resetButton = screen.getByText("最初から読む");
    await act(async () => {
      fireEvent.click(resetButton);
    });

    const progressBar = screen.getByRole("progressbar");
    expect(progressBar).toHaveAttribute("aria-valuenow", "0");

    const startButtonAfterReset = screen.getByText("開始");
    expect(startButtonAfterReset).not.toBeDisabled();
  });

  it("テキストが入力されていない場合、リセットボタンは無効化されている", () => {
    render(<Page />);
    const resetButton = screen.getByText("最初から読む");
    expect(resetButton).toBeDisabled();
  });

  it("サンプルテキストを入力すると、以前の状態がリセットされる", async () => {
    render(<Page />);

    const textarea = screen.getByPlaceholderText(
      "ここに長文テキストを入力または貼り付けてください..."
    );
    await act(async () => {
      fireEvent.change(textarea, { target: { value: "テスト文章" } });
    });

    const startButton = screen.getByText("開始");
    await act(async () => {
      fireEvent.click(startButton);
    });

    const sampleButton = screen.getByText("サンプルのテキストを入力");
    await act(async () => {
      fireEvent.click(sampleButton);
    });

    const progressBar = screen.getByRole("progressbar");
    expect(progressBar).toHaveAttribute("aria-valuenow", "0");

    const startButtonAfterSample = screen.getByText("開始");
    expect(startButtonAfterSample).not.toBeDisabled();
    expect(screen.queryByText("一時停止")).not.toBeInTheDocument();
  });
});

const BOOK_A = "絵文字😀の試験本";
const BOOK_B = "ふたつめの試験本";

type Chapter = { heading?: string; paragraphs: string[] };

// Self-made DRM-free EPUBs only. No real book, server, or network is involved.
async function epubFile(
  name: string,
  title: string,
  chapters: Chapter[],
  options: {
    encrypted?: boolean;
    missingChapter?: boolean;
  } = {}
): Promise<File> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.file(
    "META-INF/container.xml",
    `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`
  );
  if (options.encrypted) zip.file("META-INF/encryption.xml", "<encryption/>");
  const ids = chapters.map((_, index) => `c${index + 1}`);
  zip.file(
    "OEBPS/content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:language>ja</dc:language></metadata>
  <manifest>${ids.map((id) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`).join("")}</manifest>
  <spine>${ids.map((id) => `<itemref idref="${id}"/>`).join("")}</spine>
</package>`
  );
  chapters.forEach((chapter, index) => {
    if (options.missingChapter && index === chapters.length - 1) return;
    const heading = chapter.heading ? `<h1>${chapter.heading}</h1>` : "";
    zip.file(
      `OEBPS/${ids[index]}.xhtml`,
      `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head>
<body>${heading}${chapter.paragraphs.map((text) => `<p>${text}</p>`).join("")}</body></html>`
    );
  });
  return fileFromBytes(name, await zip.generateAsync({ type: "uint8array" }));
}

function fileFromBytes(name: string, bytes: Uint8Array): File {
  const buffer = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength
  );
  // jsdom's File lacks arrayBuffer; browsers supply it.
  return Object.assign(new File([bytes], name), {
    arrayBuffer: async () => buffer,
  });
}

const bookA = () =>
  epubFile("emoji.epub", BOOK_A, [
    {
      heading: "第一章🌸はじまり",
      paragraphs: ["あ😀いうえおか🍣きくけこさしす", "たちつ🐱てと"],
    },
    { paragraphs: ["なにぬねの😀はひふへほ"] },
  ]);
const bookB = () =>
  epubFile("second.epub", BOOK_B, [
    {
      paragraphs: [
        "まみむめもやゆよらりるれろわをん",
        "がぎぐげご🎌ざじずぜぞ",
      ],
    },
  ]);

const flashText = () => document.querySelector("p.text-2xl")?.textContent;
const savedPosition = (book: BookDocument) =>
  JSON.parse(
    localStorage.getItem(`flash-position:${book.documentId}`) ?? "null"
  );

async function importFile(file: File) {
  const input = screen.getByLabelText("本のファイルを選ぶ");
  await act(async () => {
    fireEvent.change(input, { target: { files: [file] } });
  });
  await waitFor(() => expect(input).not.toBeDisabled());
}

async function storedBook(title: string): Promise<BookDocument> {
  const book = (await listBooks()).find(
    (candidate) => candidate.title === title
  );
  if (!book) throw new Error(`${title} is not stored`);
  return book;
}

function resumeButton(title: string) {
  const row = screen.getByText(title, { selector: "span" }).parentElement;
  if (!row) throw new Error(`${title} has no shelf row`);
  return within(row).getByRole("button", { name: "続きから" });
}

function shelfRow(title: string) {
  const row = screen.getByText(title, { selector: "span" }).parentElement;
  if (!row) throw new Error("Missing bookshelf row");
  return row;
}

async function renderReadyPage() {
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(<Page />);
  });
  if (!view) throw new Error("Page did not mount");
  return view;
}

function openSettings() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  fireEvent.click(screen.getByRole("button", { name: "読書設定" }));
}

async function advanceReading(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

// Plays with fake timers, then pauses. Every 5-code-point chunk lasts at most 1000ms at 300 CPM.
async function readChunks(count: number) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(screen.getByText("開始"));
    for (let index = 0; index < count; index++) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }
    fireEvent.click(screen.getByText("一時停止"));
  } finally {
    vi.useRealTimers();
  }
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperties(document, {
    visibilityState: { value: state, configurable: true },
    hidden: { value: state === "hidden", configurable: true },
  });
  fireEvent(document, new Event("visibilitychange"));
}

function restoreVisibility() {
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hidden");
}

async function reload(unmount: () => void) {
  unmount();
  const view = render(<Page />);
  await screen.findAllByRole("button", { name: "続きから" });
  return view;
}

function expectStopped() {
  expect(screen.getByText("開始")).toBeInTheDocument();
  expect(screen.queryByText("一時停止")).not.toBeInTheDocument();
}

describe("EPUB取り込みから続きからまでの統合受入", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("日本語と絵文字のEPUBを取り込むと、本棚に題名が出てIndexedDBに残る", async () => {
    render(<Page />);
    await importFile(await bookA());

    expect(
      await screen.findByText(BOOK_A, { selector: "span" })
    ).toBeInTheDocument();
    expect(resumeButton(BOOK_A)).toBeInTheDocument();
    const book = await storedBook(BOOK_A);
    expect(readingText(book)).toBe(
      "第一章🌸はじまり あ😀いうえおか🍣きくけこさしす たちつ🐱てと なにぬねの😀はひふへほ"
    );
    expect(flashText()).toBe("第一章🌸は");
  });

  it("途中まで読んで再マウントしても、続きからで同じ版・block・code-point位置に停止状態で戻る", async () => {
    const { unmount } = render(<Page />);
    await importFile(await bookA());
    await screen.findByText(BOOK_A, { selector: "span" });
    await readChunks(3);
    const book = await storedBook(BOOK_A);

    expect(flashText()).toBe("おか🍣きく");
    // "あ😀いうえ" is 5 code points but 6 UTF-16 units.
    expect(savedPosition(book)).toMatchObject({
      revisionId: book.revisionId,
      blockId: "b2",
      offsetCp: 5,
    });

    await reload(unmount);
    expect(flashText()).toBe("テキストを入力して開始ボタンを押してください");
    fireEvent.click(resumeButton(BOOK_A));

    expect(flashText()).toBe("おか🍣きく");
    expectStopped();
    expect(
      Number(screen.getByRole("progressbar").getAttribute("aria-valuenow"))
    ).toBeGreaterThan(0);
    expect(savedPosition(book)).toMatchObject({
      revisionId: book.revisionId,
      blockId: "b2",
      offsetCp: 5,
    });

    // Stopped means the position does not move until the reader presses 開始.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    vi.useRealTimers();
    expect(flashText()).toBe("おか🍣きく");
  });

  it("本A→本B→本Aと切り替えても、それぞれの位置を混同しない", async () => {
    const { unmount } = render(<Page />);
    await importFile(await bookA());
    await screen.findByText(BOOK_A, { selector: "span" });
    await readChunks(2);
    await importFile(await bookB());
    await screen.findByText(BOOK_B, { selector: "span" });
    expect(flashText()).toBe("まみむめも");
    await readChunks(5);
    const a = await storedBook(BOOK_A);
    const b = await storedBook(BOOK_B);
    expect(savedPosition(a)).toMatchObject({ blockId: "b2", offsetCp: 0 });
    expect(savedPosition(b)).toMatchObject({ blockId: "b2", offsetCp: 5 });

    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));
    expect(flashText()).toBe("あ😀いうえ");
    fireEvent.click(resumeButton(BOOK_B));
    expect(flashText()).toBe("🎌ざじずぜ");
    fireEvent.click(resumeButton(BOOK_A));
    expect(flashText()).toBe("あ😀いうえ");
    expectStopped();
    expect(savedPosition(a)).toMatchObject({ blockId: "b2", offsetCp: 0 });
    expect(savedPosition(b)).toMatchObject({ blockId: "b2", offsetCp: 5 });
  });

  it.each(["QuotaExceededError", "SecurityError"])(
    "位置保存の%sでも画面と直前の保存値を保ち、現在位置を再保存できる",
    async (errorName) => {
      const { unmount } = render(<Page />);
      await importFile(await bookA());
      await screen.findByText(BOOK_A, { selector: "span" });
      await readChunks(2);
      const book = await storedBook(BOOK_A);
      const key = `flash-position:${book.documentId}`;
      const before = localStorage.getItem(key);
      const originalSetItem = Storage.prototype.setItem;
      const write = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, storageKey, value) {
          if (storageKey === key)
            throw new DOMException("storage unavailable", errorName);
          originalSetItem.call(this, storageKey, value);
        });

      await readChunks(1);
      expect(screen.getByRole("alert")).toHaveTextContent(
        "読書位置を保存できません"
      );
      expect(localStorage.getItem(key)).toBe(before);
      expect(flashText()).toBe("おか🍣きく");
      fireEvent.click(screen.getByRole("button", { name: "保存を再試行" }));
      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(localStorage.getItem(key)).toBe(before);

      await readChunks(1);
      expect(flashText()).toBe("けこさしす");
      write.mockRestore();
      fireEvent.click(screen.getByRole("button", { name: "保存を再試行" }));
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(savedPosition(book)).toMatchObject({
        blockId: "b2",
        offsetCp: 10,
      });

      await reload(unmount);
      fireEvent.click(resumeButton(BOOK_A));
      expect(flashText()).toBe("けこさしす");
      expectStopped();
    }
  );

  it("再生中にタブが隠れると表示中の位置で止まり、戻っても再開せず、開始で未読部分から続く", async () => {
    expect(document.visibilityState).toBe("visible");
    await renderReadyPage();
    await importFile(await bookA());
    const book = await storedBook(BOOK_A);
    await readChunks(2);
    const position = { blockId: "b2", offsetCp: 0 };

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByText("開始"));
      await advanceReading(500);
      expect(screen.getByText("一時停止")).toBeInTheDocument();
      expect(flashText()).toBe("あ😀いうえ");

      setVisibility("hidden");
      expectStopped();
      await advanceReading(5000);
      expect(flashText()).toBe("あ😀いうえ");
      expect(savedPosition(book)).toMatchObject(position);

      setVisibility("visible");
      await advanceReading(5000);
      expectStopped();
      expect(flashText()).toBe("あ😀いうえ");
      expect(savedPosition(book)).toMatchObject(position);

      fireEvent.click(screen.getByText("開始"));
      // The interrupted chunk gets its full display time again.
      await advanceReading(999);
      expect(flashText()).toBe("あ😀いうえ");
      await advanceReading(1);
      expect(flashText()).toBe("おか🍣きく");
    } finally {
      restoreVisibility();
    }
  });

  it("位置を保存できないままタブが隠れても、読みかけの位置を保ち、戻ってから保存できる", async () => {
    const { unmount } = await renderReadyPage();
    await importFile(await bookA());
    const book = await storedBook(BOOK_A);
    await readChunks(2);
    const key = `flash-position:${book.documentId}`;
    const before = localStorage.getItem(key);
    const originalSetItem = Storage.prototype.setItem;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, storageKey, value) {
        if (storageKey === key)
          throw new DOMException("storage unavailable", "QuotaExceededError");
        originalSetItem.call(this, storageKey, value);
      });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(screen.getByText("開始"));
      await advanceReading(1000);
      expect(flashText()).toBe("おか🍣きく");

      for (const state of ["hidden", "visible"] as const) {
        setVisibility(state);
        await advanceReading(5000);
        expectStopped();
        expect(flashText()).toBe("おか🍣きく");
        expect(screen.getByRole("alert")).toHaveTextContent(
          "読書位置を保存できません"
        );
        expect(localStorage.getItem(key)).toBe(before);
      }
    } finally {
      restoreVisibility();
      vi.useRealTimers();
    }

    write.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "保存を再試行" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(savedPosition(book)).toMatchObject({ blockId: "b2", offsetCp: 5 });

    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));
    expect(flashText()).toBe("おか🍣きく");
    expectStopped();
  });

  it("保存位置の読取拒否中は既存値を上書きせず、再読込で保存位置へ戻れる", async () => {
    const { unmount } = render(<Page />);
    await importFile(await bookA());
    await screen.findByText(BOOK_A, { selector: "span" });
    await readChunks(3);
    const book = await storedBook(BOOK_A);
    const key = `flash-position:${book.documentId}`;
    const before = localStorage.getItem(key);
    const originalGetItem = Storage.prototype.getItem;
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, storageKey) {
        if (storageKey === key)
          throw new DOMException("storage unavailable", "SecurityError");
        return originalGetItem.call(this, storageKey);
      });
    const write = vi.spyOn(Storage.prototype, "setItem");

    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "読書位置を読み込めません"
    );
    expect(flashText()).toBe("第一章🌸は");
    await readChunks(1);
    const temporaryText = flashText();
    fireEvent.click(screen.getByRole("button", { name: "保存位置を再読込" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(flashText()).toBe(temporaryText);
    expect(write).not.toHaveBeenCalledWith(key, expect.anything());

    read.mockRestore();
    expect(localStorage.getItem(key)).toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "保存位置を再読込" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(flashText()).toBe("おか🍣きく");
    expectStopped();
    expect(savedPosition(book)).toMatchObject({ blockId: "b2", offsetCp: 5 });
  });

  it("本Aの保存失敗を本Bに持ち越さず、それぞれの保存位置を保つ", async () => {
    render(<Page />);
    await importFile(await bookA());
    await screen.findByText(BOOK_A, { selector: "span" });
    await readChunks(3);
    await importFile(await bookB());
    await screen.findByText(BOOK_B, { selector: "span" });
    await readChunks(1);
    const a = await storedBook(BOOK_A);
    const b = await storedBook(BOOK_B);
    const beforeA = savedPosition(a);
    const beforeB = savedPosition(b);
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value
    ) {
      if (key === `flash-position:${a.documentId}`)
        throw new DOMException("storage unavailable", "QuotaExceededError");
      originalSetItem.call(this, key, value);
    });

    fireEvent.click(resumeButton(BOOK_A));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "読書位置を保存できません"
    );
    await readChunks(1);
    fireEvent.click(resumeButton(BOOK_B));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(flashText()).toBe("やゆよらり");
    expectStopped();
    expect(savedPosition(a)).toMatchObject(beforeA);
    expect(savedPosition(b)).toMatchObject({
      ...beforeB,
      updatedAt: expect.any(String),
    });
  });

  it("表示文字数を変えても読書位置を保持する", async () => {
    // Radix Slider measures its thumb; jsdom has no ResizeObserver.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    const { unmount } = render(<Page />);
    await importFile(await bookA());
    await screen.findByText(BOOK_A, { selector: "span" });
    await readChunks(3);
    const book = await storedBook(BOOK_A);

    const settings = document.querySelector('button[aria-haspopup="dialog"]');
    if (!settings) throw new Error("settings trigger is missing");
    fireEvent.click(settings);
    fireEvent.keyDown(await screen.findByRole("slider"), { key: "ArrowRight" });

    expect(
      await screen.findByText("チャンクサイズ: 6 文字")
    ).toBeInTheDocument();
    expect(flashText()).toBe("おか🍣きくけ");
    expect(savedPosition(book)).toMatchObject({ blockId: "b2", offsetCp: 5 });

    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));
    expect(flashText()).toBe("おか🍣きくけ");
  });

  it("1チャンクの結合文字と絵文字は表示時間後にだけ読了となり、再起動と最初から読むに対応する", async () => {
    const file = await epubFile("single.epub", "短い本", [
      { paragraphs: ["か\u3099😀"] },
    ]);
    const { unmount } = await renderReadyPage();
    await importFile(file);
    const book = await storedBook("短い本");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByRole("button", { name: "開始" }));
    await advanceReading(399);
    expect(savedPosition(book).completed).toBe(false);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0"
    );
    await advanceReading(1);
    expect(savedPosition(book)).toMatchObject({ completed: true, offsetCp: 2 });
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "100"
    );
    vi.useRealTimers();

    await reload(unmount);
    fireEvent.click(resumeButton("短い本"));
    expectStopped();
    expect(screen.getByRole("button", { name: "開始" })).toBeDisabled();
    expect(shelfRow("短い本")).toHaveTextContent("読了 · 100%");
    openSettings();
    fireEvent.keyDown(screen.getByRole("slider"), { key: "Home" });
    expect(savedPosition(book)).toMatchObject({ completed: true, offsetCp: 2 });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "最初から読む" }));
    expect(savedPosition(book)).toMatchObject({
      completed: false,
      offsetCp: 0,
    });
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0"
    );
    expect(screen.getByRole("button", { name: "開始" })).not.toBeDisabled();
  });

  it("最終チャンクへの移動は読了ではなく、停止と再起動後にも残りを表示してから読了にする", async () => {
    const file = await epubFile("boundary.epub", "境界の本", [
      { paragraphs: ["あいうえおか"] },
    ]);
    const { unmount } = await renderReadyPage();
    await importFile(file);
    const book = await storedBook("境界の本");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByText("開始"));
    await advanceReading(1000);
    expect(flashText()).toBe("か");
    expect(savedPosition(book)).toMatchObject({
      completed: false,
      offsetCp: 5,
    });
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "83"
    );
    fireEvent.click(screen.getByText("一時停止"));
    vi.useRealTimers();
    await reload(unmount);
    fireEvent.click(resumeButton("境界の本"));
    expectStopped();
    expect(flashText()).toBe("か");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByText("開始"));
    await advanceReading(199);
    expect(savedPosition(book).completed).toBe(false);
    await advanceReading(1);
    expect(savedPosition(book).completed).toBe(true);
  });

  it("読了の保存拒否を未保存と表示し、本棚の確定済み状態を保って再試行できる", async () => {
    const file = await epubFile("blocked.epub", "保存拒否の本", [
      { paragraphs: ["短😀"] },
    ]);
    await renderReadyPage();
    await importFile(file);
    const book = await storedBook("保存拒否の本");
    const originalSetItem = Storage.prototype.setItem;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === `flash-position:${book.documentId}`)
          throw new DOMException("full", "QuotaExceededError");
        originalSetItem.call(this, key, value);
      });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(screen.getByText("開始"));
    await advanceReading(400);
    expect(screen.getByText("読了（未保存）")).toBeInTheDocument();
    expect(savedPosition(book).completed).toBe(false);
    expect(shelfRow("保存拒否の本")).not.toHaveTextContent("読了");
    vi.useRealTimers();
    write.mockRestore();
    fireEvent.click(screen.getByRole("button", { name: "保存を再試行" }));
    expect(savedPosition(book).completed).toBe(true);
    expect(shelfRow("保存拒否の本")).toHaveTextContent("読了 · 100%");
  });

  it("速度と表示文字数を共通設定として復元し、設定の保存拒否と再試行でも本の位置を保つ", async () => {
    const { unmount } = await renderReadyPage();
    await importFile(await bookA());
    await readChunks(3);
    const book = await storedBook(BOOK_A);
    const originalSetItem = Storage.prototype.setItem;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === SETTINGS_KEY)
          throw new DOMException("full", "QuotaExceededError");
        originalSetItem.call(this, key, value);
      });
    openSettings();
    fireEvent.click(screen.getByRole("radio", { name: "High (600 CPM)" }));
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
    expect(
      within(screen.getByRole("dialog")).getByRole("alert")
    ).toHaveTextContent("設定を保存できません");
    expect(localStorage.getItem(SETTINGS_KEY)).toBeNull();
    expect(savedPosition(book)).toMatchObject({ blockId: "b2", offsetCp: 5 });
    write.mockRestore();
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "設定の保存を再試行",
      })
    );
    expect(
      JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null")
    ).toMatchObject({ speed: 600, chunkSize: 6 });
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    const speedSlider = screen
      .getAllByRole("slider")
      .find((slider) => slider.getAttribute("aria-valuemax") === "1000");
    if (!speedSlider) throw new Error("Missing speed slider");
    fireEvent.keyDown(speedSlider, { key: "ArrowRight" });

    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));
    expectStopped();
    expect(flashText()).toBe("おか🍣きくけ");
    expect(savedPosition(book)).toMatchObject({ blockId: "b2", offsetCp: 5 });
    openSettings();
    expect(
      screen.getByText("カスタム速度: 610 CPM (文字/分)")
    ).toBeInTheDocument();
    expect(screen.getByText("チャンクサイズ: 6 文字")).toBeInTheDocument();
  });

  it("設定の読取拒否では変更しても既存値を上書きせず、再読込で復元する", async () => {
    saveReaderSettings({ speed: 150, chunkSize: 3, speedMode: "low" });
    const before = localStorage.getItem(SETTINGS_KEY);
    const originalGetItem = Storage.prototype.getItem;
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (this: Storage, key) {
        if (key === SETTINGS_KEY)
          throw new DOMException("denied", "SecurityError");
        return originalGetItem.call(this, key);
      });
    await renderReadyPage();
    openSettings();
    fireEvent.click(screen.getByRole("radio", { name: "High (600 CPM)" }));
    expect(
      within(screen.getByRole("dialog")).getByRole("alert")
    ).toHaveTextContent("設定を読み込めません");
    read.mockRestore();
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(before);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "設定を再読込",
      })
    );
    expect(
      screen.getByRole("radio", { name: "Low (150 CPM)" })
    ).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("チャンクサイズ: 3 文字")).toBeInTheDocument();
  });

  it("破損した設定は標準値と通知で開き、利用者が変更するまで書き換えない", async () => {
    localStorage.setItem(SETTINGS_KEY, "{broken");
    await renderReadyPage();
    expect(
      screen.getByText("保存済みの設定を使えないため、標準設定で開きました。")
    ).toBeInTheDocument();
    expect(localStorage.getItem(SETTINGS_KEY)).toBe("{broken");
    openSettings();
    expect(
      screen.getByRole("radio", { name: "Mid (300 CPM)" })
    ).toHaveAttribute("aria-checked", "true");
  });

  it("本棚は保存済みの進捗と読了・日時を示して最近の本を先頭に置き、入力へ戻っても本を失わない", async () => {
    const a = await importEpub(await bookA());
    const b = await importEpub(await bookB());
    await saveBook(a);
    await saveBook(b);
    savePosition(a, bookLength(a), true);
    savePosition(b, 5);
    const keyA = `flash-position:${a.documentId}`;
    const keyB = `flash-position:${b.documentId}`;
    localStorage.setItem(
      keyA,
      JSON.stringify({
        ...savedPosition(a),
        updatedAt: "2026-10-01T00:00:00.000Z",
      })
    );
    localStorage.setItem(
      keyB,
      JSON.stringify({
        ...savedPosition(b),
        updatedAt: "2026-10-02T00:00:00.000Z",
      })
    );
    const { unmount } = await renderReadyPage();
    await screen.findByText(BOOK_A, { selector: "span" });
    expect(screen.getByText(`最近読んだ本：${BOOK_B}`)).toBeInTheDocument();
    expect(shelfRow(BOOK_A)).toHaveTextContent("読了 · 100%");
    expect(shelfRow(BOOK_B)).toHaveTextContent("読書中");
    expect(shelfRow(BOOK_B).querySelector("time")).toHaveAttribute(
      "dateTime",
      "2026-10-02T00:00:00.000Z"
    );
    fireEvent.click(screen.getByRole("button", { name: "最近の本の続きから" }));
    expect(flashText()).toBe("やゆよらり");
    expectStopped();
    fireEvent.click(resumeButton(BOOK_A));
    expect(screen.getByRole("button", { name: "開始" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "新しいテキスト" }));
    const input = screen.getByPlaceholderText(
      "ここに長文テキストを入力または貼り付けてください..."
    );
    expect(input).not.toHaveAttribute("readonly");
    fireEvent.change(input, { target: { value: "画面内の下書き😀" } });
    fireEvent.click(resumeButton(BOOK_B));
    expect(input).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("button", { name: "新しいテキスト" }));
    expect(input).toHaveValue("画面内の下書き😀");
    expect((await listBooks()).map((book) => book.title).sort()).toEqual(
      [BOOK_A, BOOK_B].sort()
    );
    expect(savedPosition(a).completed).toBe(true);
    expect(savedPosition(b)).toMatchObject({ completed: false, offsetCp: 5 });
    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "100"
    );
    fireEvent.click(resumeButton(BOOK_B));
    expect(
      screen.getByRole("progressbar").getAttribute("aria-valuenow")
    ).not.toBe("100");
    expectStopped();
  });

  it("位置の保存拒否中に新しい入力へ戻っても、EPUBと最後の保存位置を残す", async () => {
    await renderReadyPage();
    await importFile(await bookA());
    await readChunks(3);
    const book = await storedBook(BOOK_A);
    const key = `flash-position:${book.documentId}`;
    const before = localStorage.getItem(key);
    const originalSetItem = Storage.prototype.setItem;
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, storageKey, value) {
        if (storageKey === key)
          throw new DOMException("full", "QuotaExceededError");
        originalSetItem.call(this, storageKey, value);
      });
    await readChunks(1);
    fireEvent.click(screen.getByRole("button", { name: "新しいテキスト" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "保存を確認できていません"
    );
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "別の入力" },
    });
    expect(localStorage.getItem(key)).toBe(before);
    expect(await storedBook(BOOK_A)).toMatchObject({
      documentId: book.documentId,
      revisionId: book.revisionId,
    });
    write.mockRestore();
    fireEvent.click(resumeButton(BOOK_A));
    expect(flashText()).toBe("おか🍣きく");
    expectStopped();
  });

  it("版が変わった本は保存位置を使わず先頭から停止状態で開く", async () => {
    const { unmount } = render(<Page />);
    await importFile(await bookA());
    await screen.findByText(BOOK_A, { selector: "span" });
    await readChunks(3);
    const book = await storedBook(BOOK_A);
    await act(async () => {
      await saveBook({ ...book, revisionId: "next-edition" });
    });

    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));

    expect(flashText()).toBe("第一章🌸は");
    expect(
      screen.getByText("本文の版が変わったため、先頭から開きました。")
    ).toBeInTheDocument();
    expectStopped();
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "0"
    );
    expect(savedPosition(book)).toMatchObject({
      revisionId: "next-edition",
      blockId: "b1",
      offsetCp: 0,
    });
  });

  it.each([
    ["JSONでない", "{壊れた"],
    ["オブジェクトでない", "42"],
    [
      "存在しないblock",
      JSON.stringify({ revisionId: "$rev", blockId: "b999", offsetCp: 1 }),
    ],
    [
      "負のoffset",
      JSON.stringify({ revisionId: "$rev", blockId: "b2", offsetCp: -1 }),
    ],
    [
      "整数でないoffset",
      JSON.stringify({ revisionId: "$rev", blockId: "b2", offsetCp: 1.5 }),
    ],
    [
      "文字列のoffset",
      JSON.stringify({ revisionId: "$rev", blockId: "b2", offsetCp: "5" }),
    ],
    [
      "blockより長いoffset",
      JSON.stringify({ revisionId: "$rev", blockId: "b2", offsetCp: 9999 }),
    ],
  ])("壊れた保存値(%s)は先頭から停止状態で開く", async (_, raw) => {
    const book = await importEpub(await bookA());
    await saveBook(book);
    localStorage.setItem(
      `flash-position:${book.documentId}`,
      raw.replace("$rev", book.revisionId)
    );

    render(<Page />);
    await screen.findByText(BOOK_A, { selector: "span" });
    fireEvent.click(resumeButton(BOOK_A));

    expect(flashText()).toBe("第一章🌸は");
    expectStopped();
    expect(savedPosition(book)).toMatchObject({
      revisionId: book.revisionId,
      blockId: "b1",
      offsetCp: 0,
    });
  });

  it("暗号化・不正なEPUBはエラーを表示し、既存の本と読書位置を失わない", async () => {
    const { unmount } = render(<Page />);
    await importFile(await bookA());
    await screen.findByText(BOOK_A, { selector: "span" });
    await readChunks(3);
    const book = await storedBook(BOOK_A);
    const before = localStorage.getItem(`flash-position:${book.documentId}`);

    const broken = [
      {
        file: await epubFile(
          "locked.epub",
          "暗号化された本",
          [{ paragraphs: ["秘密"] }],
          { encrypted: true }
        ),
        message: /暗号化/,
      },
      {
        file: fileFromBytes(
          "broken.epub",
          new TextEncoder().encode("これはZIPではありません")
        ),
        message: /./,
      },
      {
        file: await epubFile(
          "missing.epub",
          "欠けた本",
          [{ paragraphs: ["一"] }, { paragraphs: ["二"] }],
          { missingChapter: true }
        ),
        message: /本文ファイルが見つかりません/,
      },
    ];
    for (const { file, message } of broken) {
      await importFile(file);
      expect(screen.getByRole("alert")).toHaveTextContent(message);
      expect(screen.getAllByRole("button", { name: "続きから" })).toHaveLength(
        1
      );
      expect(flashText()).toBe("おか🍣きく");
    }
    expect((await listBooks()).map((stored) => stored.title)).toEqual([BOOK_A]);
    expect(localStorage.getItem(`flash-position:${book.documentId}`)).toBe(
      before
    );

    await reload(unmount);
    fireEvent.click(resumeButton(BOOK_A));
    expect(flashText()).toBe("おか🍣きく");
    expectStopped();
  });
});

describe("貼り付け本文の保存と復元 (HIR-75)", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const paste = (text: string) =>
    fireEvent.change(screen.getByRole("textbox", { name: "" }), {
      target: { value: text },
    });
  async function startText(text: string) {
    paste(text);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "開始" }));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("タイトル")).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole("button", { name: "一時停止" }));
  }

  it("開始だけで独立したA/Bを保存し、名前・速度・チャンク・本別位置を再起動後に停止状態で復元する", async () => {
    saveReaderSettings({ speed: 470, speedMode: "custom", chunkSize: 6 });
    const { unmount } = await renderReadyPage();
    const raw = "文章A😀\nあいうえおかきくけこさしすせそ";
    await startText(raw);
    await readChunks(2);
    const a = await storedBook("文章A😀");
    const stateA = savedPosition(a);
    const displayA = flashText();
    fireEvent.change(screen.getByLabelText("タイトル"), {
      target: { value: "名前を変えたA" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "タイトルを保存" }));
    });
    expect(savedPosition(a)).toMatchObject({
      ...stateA,
      updatedAt: expect.any(String),
    });
    fireEvent.click(screen.getByRole("button", { name: "新しいテキスト" }));
    await startText("文章B\nたちつてとなにぬねのはひふへほまみむめも");
    await readChunks(1);
    const b = await storedBook("文章B");
    const stateB = savedPosition(b);
    const displayB = flashText();
    await reload(unmount);
    fireEvent.click(resumeButton("名前を変えたA"));
    expect(
      screen.getByPlaceholderText(
        "ここに長文テキストを入力または貼り付けてください..."
      )
    ).toHaveValue(raw);
    expect(flashText()).toBe(displayA);
    expectStopped();
    openSettings();
    expect(screen.getByText(/470/)).toBeInTheDocument();
    expect(screen.getByText("チャンクサイズ: 6 文字")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(resumeButton("文章B"));
    expect(flashText()).toBe(displayB);
    expectStopped();
    expect(savedPosition(a)).toMatchObject({
      ...stateA,
      updatedAt: expect.any(String),
    });
    expect(savedPosition(b)).toMatchObject({
      ...stateB,
      updatedAt: expect.any(String),
    });
  });

  it.each(["QuotaExceededError", "SecurityError", "missing"])(
    "本文保存の%sでも読めて、完読後の再試行で重複せず保存する",
    async (name) => {
      await renderReadyPage();
      const real = indexedDB;
      if (name === "missing") vi.stubGlobal("indexedDB", undefined);
      else
        vi.spyOn(indexedDB, "open").mockImplementation(() => {
          throw new DOMException("denied", name);
        });
      paste("か\u3099😀");
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "開始" }));
      });
      expect(screen.getByText(/本文を保存できません/)).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "続きから" })
      ).not.toBeInTheDocument();
      await advanceReading(400);
      expect(screen.getByText("読了（未保存）")).toBeInTheDocument();
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.stubGlobal("indexedDB", real);
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "本文の保存を再試行" })
        );
      });
      const book = (await listBooks())[0];
      expect(await listBooks()).toHaveLength(1);
      expect(savedPosition(book)).toMatchObject({
        offsetCp: 3,
        completed: true,
      });
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "100"
      );
      expectStopped();
    }
  );

  it("初回からIndexedDBがなくても本棚と本文保存の失敗を表示し、入力を保つ", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await renderReadyPage();
    expect(screen.getByText(/本棚を読み込めませんでした/)).toBeInTheDocument();
    paste("保存拒否の合成本文");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "開始" }));
    });
    expect(screen.getByText(/本文を保存できません/)).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveValue("保存拒否の合成本文");
  });

  it("UTF-8 txtを保存し、不正・空・巨大・容量不足の取り込みでも既存本文と位置を保つ", async () => {
    await renderReadyPage();
    await importFile(
      fileFromBytes(
        "synthetic.txt",
        new TextEncoder().encode("合成txt😀\r\nあいうえおかきくけこさしすせそ")
      )
    );
    await readChunks(1);
    const book = await storedBook("合成txt😀");
    const before = savedPosition(book);
    const display = flashText();
    for (const bytes of [
      new Uint8Array(),
      new Uint8Array([0xff]),
      new Uint8Array(MAX_TEXT_BYTES + 1),
    ]) {
      await importFile(fileFromBytes("invalid.txt", bytes));
      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(flashText()).toBe(display);
      expect(savedPosition(book)).toEqual(before);
    }
    const denied = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    await importFile(
      fileFromBytes(
        "full.txt",
        new TextEncoder().encode("保存できない合成本文")
      )
    );
    expect(flashText()).toBe(display);
    expect(savedPosition(book)).toEqual(before);
    denied.mockRestore();
    expect(await listBooks()).toEqual([book]);
  });

  it("破損した保存本文を隔離し、本棚再読込拒否でも画面と健康な本を保つ", async () => {
    const good = createTextDocument("正常な本文😀");
    await bookStore.saveTextBook(good);
    await saveBook({ ...good, documentId: "text:broken", plainText: "不一致" });
    await renderReadyPage();
    fireEvent.click(resumeButton(good.title));
    expect(screen.getByText(/1件の本文を読み込めません/)).toBeInTheDocument();
    const denied = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "本棚を再読込" }));
    });
    expect(screen.getByText(/本棚を読み込めませんでした/)).toBeInTheDocument();
    expect(resumeButton(good.title)).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText(
        "ここに長文テキストを入力または貼り付けてください..."
      )
    ).toHaveValue(good.plainText);
    denied.mockRestore();
  });

  it("タイトル保存の失敗でも元の本文・題名・位置を残す", async () => {
    await renderReadyPage();
    await startText("変更前の合成タイトル\n本文あいうえおかきくけこさしすせそ");
    await readChunks(1);
    const a = await storedBook("変更前の合成タイトル");
    const position = savedPosition(a);
    fireEvent.change(screen.getByLabelText("タイトル"), {
      target: { value: "新しい名前" },
    });
    const denied = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "タイトルを保存" }));
    });
    expect(screen.getByText(/タイトルを保存できません/)).toBeInTheDocument();
    expect(resumeButton(a.title)).toBeInTheDocument();
    denied.mockRestore();
    expect(await listBooks()).toEqual([a]);
    expect(savedPosition(a)).toEqual(position);
  });
});

it("初期本棚の遅い読み込みが、直後に保存した本文を一覧から消さない", async () => {
  localStorage.clear();
  let finishLoad:
    | ((value: { books: BookDocument[]; unreadable: number }) => void)
    | undefined;
  const load = vi.spyOn(bookStore, "listSavedBooks").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishLoad = resolve;
      })
  );
  try {
    await renderReadyPage();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "読み込み競合の合成本文あいうえおかきくけこ" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "開始" }));
    });
    await screen.findByLabelText("タイトル");
    fireEvent.click(screen.getByRole("button", { name: "一時停止" }));
    await act(async () => {
      finishLoad?.({ books: [], unreadable: 0 });
    });
    expect(
      resumeButton("読み込み競合の合成本文あいうえおかきくけこ")
    ).toBeInTheDocument();
    expect(await listBooks()).toHaveLength(1);
  } finally {
    load.mockRestore();
  }
});

it("保存待ち中も読み始められ、連打で重複せず、完了後に現在位置を保存する", async () => {
  localStorage.clear();
  await renderReadyPage();
  const save = bookStore.saveTextBook;
  let finishSave: (() => Promise<BookDocument>) | undefined;
  const delayed = vi.spyOn(bookStore, "saveTextBook").mockImplementationOnce(
    (book) =>
      new Promise((resolve, reject) => {
        finishSave = async () => {
          try {
            const stored = await save(book);
            resolve(stored);
            return stored;
          } catch (error) {
            reject(error);
            throw error;
          }
        };
      })
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "保存待ちでも読む合成本文あいうえおかきくけこ" },
    });
    fireEvent.click(screen.getByRole("button", { name: "開始" }));
    expect(screen.getByText("本文を保存中...")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "新しいテキスト" })
    ).toBeDisabled();
    await advanceReading(1000);
    fireEvent.click(screen.getByRole("button", { name: "一時停止" }));
    expect(screen.getByRole("button", { name: "開始" })).toBeDisabled();
    const displayed = flashText();
    await act(async () => {
      await finishSave?.();
    });
    expect(delayed).toHaveBeenCalledTimes(1);
    expect(flashText()).toBe(displayed);
    expect(savedPosition((await listBooks())[0])).toMatchObject({
      offsetCp: 5,
      completed: false,
    });
    expectStopped();
  } finally {
    delayed.mockRestore();
    vi.useRealTimers();
  }
});

describe("本棚の既読管理とiPhone向けの読書操作", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const button = (name: string) => screen.getByRole("button", { name });
  function bookItem(title: string) {
    const item = shelfRow(title).closest("li");
    if (!item) throw new Error(`${title} has no shelf item`);
    return within(item);
  }
  const shelfTitles = () =>
    screen
      .queryAllByRole("button", { name: "続きから" })
      .map(
        (resume) => resume.parentElement?.querySelector("span")?.textContent
      );
  const isPlaying = () => screen.queryByText("一時停止") !== null;
  const contextText = () => screen.queryByTestId("reading-context");

  async function openBookA() {
    const view = await renderReadyPage();
    await importFile(await bookA());
    return { ...view, book: await storedBook(BOOK_A) };
  }

  // One figure page keeps its image; the other pages are text only.
  async function lightweightFlashbook(): Promise<File> {
    const zip = new JSZip();
    // Minimal 100x200 VP8X WebP header
    const image = new Uint8Array(31);
    image.set([0x52, 0x49, 0x46, 0x46, 0x16, 0x00, 0x00, 0x00], 0);
    image.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58], 8);
    image.set([0x0a, 0x00, 0x00, 0x00, 0x00], 16);
    image[24] = 99;
    image[27] = 199;
    image[30] = 1;
    const digest = await crypto.subtle.digest("SHA-256", image);
    const sha = Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    zip.file("assets/pages/000002.webp", image);
    const paragraph = (id: string, unitIds: string[], text: string) => ({
      id,
      kind: "paragraph",
      canonicalText: text,
      quality: "unreviewed",
      sourceSpans: unitIds.map((unitId) => ({ unitId, startCp: 0, endCp: 1 })),
    });
    zip.file(
      "book.json",
      JSON.stringify({
        schemaVersion: 1,
        documentId: sha,
        revisionId: sha,
        title: "軽量な本",
        language: "ja",
        sourceKind: "kindle-capture",
        coverage: "full-user-confirmed",
        units: [
          { id: "u1", ordinal: 1, widthPx: 100, heightPx: 200 },
          {
            id: "u2",
            ordinal: 2,
            imagePath: "assets/pages/000002.webp",
            imageSha256: sha,
          },
        ],
        blocks: [
          paragraph("b1", ["u1"], "画像なし"),
          paragraph("b2", ["u1", "u2"], "画像あり"),
          { id: "b3", kind: "review", reason: "figure", sourceUnitIds: ["u2"] },
        ],
      })
    );
    return fileFromBytes(
      "light.flashbook.zip",
      await zip.generateAsync({ type: "uint8array" })
    );
  }

  it("状態タブは件数を示し、選んだ状態の本だけを並べる", async () => {
    const reading = createTextDocument("読みかけの本文");
    const unread = createTextDocument("まだの本文");
    const completed = createTextDocument("終えた本文");
    for (const book of [reading, unread, completed])
      await bookStore.saveTextBook(book);
    savePosition(reading, 2);
    bookStore.markBookCompleted(completed);
    await renderReadyPage();

    expect(button("すべて 3")).toHaveAttribute("aria-pressed", "true");
    expect(shelfTitles()).toHaveLength(3);
    for (const [name, title] of [
      ["読書中 1", reading.title],
      ["未読 1", unread.title],
      ["読了 1", completed.title],
    ]) {
      fireEvent.click(button(name));
      expect(shelfTitles()).toEqual([title]);
    }

    fireEvent.click(bookItem(completed.title).getByText("未読に戻す"));
    expect(shelfTitles()).toEqual([]);
    expect(screen.getByText("該当する本はありません")).toBeInTheDocument();
    fireEvent.click(button("未読 2"));
    expect(shelfTitles()).toHaveLength(2);
  });

  it("開いている本を手動で読了にし、未読へ戻すと記録を消したまま画面を閉じる", async () => {
    const { book, unmount } = await openBookA();
    await readChunks(3);
    fireEvent.click(bookItem(BOOK_A).getByText("読了にする"));
    expect(shelfRow(BOOK_A)).toHaveTextContent("読了 · 100%");
    expect(savedPosition(book).completed).toBe(true);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "100"
    );
    expect(button("開始")).toBeDisabled();

    fireEvent.click(bookItem(BOOK_A).getByText("未読に戻す"));
    expect(shelfRow(BOOK_A)).toHaveTextContent("未読 · 0%");
    expect(flashText()).toBe("テキストを入力して開始ボタンを押してください");
    expect(savedPosition(book)).toBeNull();
    await reload(unmount);
    expect(shelfRow(BOOK_A)).toHaveTextContent("未読 · 0%");
  });

  it("読了の手動保存が拒否されたら、元の状態を残して知らせる", async () => {
    const { book } = await openBookA();
    const before = savedPosition(book);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    fireEvent.click(bookItem(BOOK_A).getByText("読了にする"));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "読了状態を保存できません"
    );
    expect(shelfRow(BOOK_A)).toHaveTextContent("読書中 · 0%");
    expect(savedPosition(book)).toEqual(before);
  });

  it("削除は2段階で確認し、開いている本なら読書画面も閉じる", async () => {
    const { book, unmount } = await openBookA();
    await importFile(await bookB());
    fireEvent.click(resumeButton(BOOK_A));

    fireEvent.click(bookItem(BOOK_A).getByText("削除"));
    // The second tap of a double tap lands on the last button.
    expect(bookItem(BOOK_A).getAllByRole("button").at(-1)).toHaveTextContent(
      "キャンセル"
    );
    fireEvent.click(bookItem(BOOK_A).getByText("キャンセル"));
    expect(bookItem(BOOK_A).queryByText("本当に削除")).toBeNull();
    expect(await listBooks()).toHaveLength(2);

    fireEvent.click(bookItem(BOOK_A).getByText("削除"));
    await act(async () => {
      fireEvent.click(bookItem(BOOK_A).getByText("本当に削除"));
    });
    expect(shelfTitles()).toEqual([BOOK_B]);
    expect(flashText()).toBe("テキストを入力して開始ボタンを押してください");
    expect((await listBooks()).map((saved) => saved.title)).toEqual([BOOK_B]);
    expect(savedPosition(book)).toBeNull();
    await reload(unmount);
    expect(shelfTitles()).toEqual([BOOK_B]);
  });

  it("別の本を削除しても、読んでいる本の位置を保つ", async () => {
    await openBookA();
    await importFile(await bookB());
    await readChunks(1);
    fireEvent.click(bookItem(BOOK_A).getByText("削除"));
    await act(async () => {
      fireEvent.click(bookItem(BOOK_A).getByText("本当に削除"));
    });
    expect(shelfTitles()).toEqual([BOOK_B]);
    expect(flashText()).toBe("やゆよらり");
  });

  it("貼り付けた本文を削除したら入力欄にも残さず、削除に失敗したら本を残す", async () => {
    await renderReadyPage();
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "消す予定の本文" },
    });
    await act(async () => {
      fireEvent.click(button("開始"));
    });
    fireEvent.click(button("一時停止"));
    const denied = vi.spyOn(indexedDB, "open").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    const remove = async () => {
      fireEvent.click(bookItem("消す予定の本文").getByText("削除"));
      await act(async () => {
        fireEvent.click(bookItem("消す予定の本文").getByText("本当に削除"));
      });
    };
    await remove();
    expect(screen.getByRole("alert")).toHaveTextContent("本を削除できません");
    expect(flashText()).toBe("消す予定の");

    denied.mockRestore();
    await remove();
    expect(shelfTitles()).toEqual([]);
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("目次から見出しへ移動すると、停止状態でその位置を保存する", async () => {
    await renderReadyPage();
    await importFile(
      await epubFile("toc.epub", "目次の本", [
        { heading: "第一章🌸", paragraphs: ["あいうえおかきくけこ"] },
        { heading: "第二章", paragraphs: ["さしすせそ"] },
      ])
    );
    const book = await storedBook("目次の本");
    expect(
      screen.getByText("第一章🌸", { selector: "p.truncate" })
    ).toBeVisible();
    fireEvent.click(button("開始"));
    fireEvent.click(button("目次"));
    const toc = within(screen.getByRole("dialog"));
    expect(toc.getByRole("button", { name: /第一章🌸/ })).toHaveAttribute(
      "aria-current",
      "location"
    );
    fireEvent.click(toc.getByRole("button", { name: /第二章/ }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expectStopped();
    expect(flashText()).toBe("第二章");
    expect(
      screen.getByText("第二章", { selector: "p.truncate" })
    ).toBeVisible();
    expect(savedPosition(book)).toMatchObject({ blockId: "b3", offsetCp: 0 });
  });

  it("見出しのない本には目次を出さない", async () => {
    await renderReadyPage();
    await importFile(await bookB());
    expect(screen.queryByRole("button", { name: "目次" })).toBeNull();
  });

  it("巻き戻しとコマ送りは両端で止まり、読了から戻ると読書中になる", async () => {
    const { book } = await openBookA();
    expect(button("-1")).toBeDisabled();
    fireEvent.click(button("+1"));
    fireEvent.click(button("+1"));
    fireEvent.click(button("+1"));
    expect(flashText()).toBe("おか🍣きく");
    expect(savedPosition(book)).toMatchObject({ blockId: "b2", offsetCp: 5 });
    fireEvent.click(button("-1"));
    expect(flashText()).toBe("あ😀いうえ");
    fireEvent.click(button("-15"));
    expect(flashText()).toBe("第一章🌸は");

    fireEvent.click(bookItem(BOOK_A).getByText("読了にする"));
    expect(button("+1")).toBeDisabled();
    fireEvent.click(button("-5"));
    expect(savedPosition(book).completed).toBe(false);
    expect(shelfRow(BOOK_A)).toHaveTextContent("読書中");
    expect(button("開始")).toBeEnabled();
  });

  it("表示枠のタップで再生と一時停止を切り替え、読了後は反応しない", async () => {
    await renderReadyPage();
    expect(button("タップで再生")).toBeDisabled();
    await importFile(await bookA());
    fireEvent.click(button("タップで再生"));
    expect(isPlaying()).toBe(true);
    fireEvent.click(button("タップで一時停止"));
    expect(isPlaying()).toBe(false);
    fireEvent.click(bookItem(BOOK_A).getByText("読了にする"));
    expect(button("タップで再生")).toBeDisabled();
  });

  it("停止中だけ前後の文脈を示す", async () => {
    await openBookA();
    await readChunks(3);
    expect(contextText()).toHaveTextContent(
      "第一章🌸はじまり あ😀いうえおか🍣きくけこさしす たちつ🐱てと なにぬねの"
    );
    expect(contextText()?.querySelector("mark")).toHaveTextContent(
      "おか🍣きく"
    );
    fireEvent.click(button("開始"));
    expect(contextText()).toBeNull();
  });

  it("残り時間を設定速度から示し、読了後は消す", async () => {
    await renderReadyPage();
    await importFile(
      fileFromBytes("long.txt", new TextEncoder().encode("あ".repeat(601)))
    );
    expect(screen.getByText("残り約 3 分")).toBeInTheDocument();
    for (let step = 0; step < 61; step++) fireEvent.click(button("+1"));
    expect(screen.getByText("残り1分未満")).toBeInTheDocument();
    fireEvent.click(
      bookItem("あ".repeat(60)).getByRole("button", { name: "読了にする" })
    );
    expect(screen.queryByText(/^残り/)).not.toBeInTheDocument();
  });

  it("軽量なflashbookでは画像のある箇所だけ元画像を出し、確認箇所のタップでは再生しない", async () => {
    await renderReadyPage();
    await importFile(await lightweightFlashbook());
    expect(flashText()).toBe("画像なし");
    expect(screen.queryByText("元画像")).not.toBeInTheDocument();
    fireEvent.click(button("+1"));
    expect(flashText()).toBe("画像あり");
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = () => "blob:source";
        static revokeObjectURL = () => {};
      }
    );
    await act(async () => {
      fireEvent.click(button("元画像"));
    });
    expect(screen.getByAltText("取り込み時の元画面")).toBeInTheDocument();
    fireEvent.click(button("+1"));
    expect(screen.queryByAltText("取り込み時の元画面")).toBeNull();
    expect(flashText()).toBe("原文の確認が必要です");
    expect(button("タップで再生")).toBeDisabled();
    expect(contextText()).toBeNull();
    expect(button("元画像")).toBeInTheDocument();
  });

  it("再生中だけ画面のスリープを止め、拒否されても読書を続ける", async () => {
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ release }));
    Object.defineProperty(navigator, "wakeLock", {
      value: { request },
      configurable: true,
    });
    try {
      await openBookA();
      expect(request).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(button("開始"));
      });
      expect(request).toHaveBeenCalledWith("screen");
      expect(release).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.click(button("一時停止"));
      });
      expect(release).toHaveBeenCalledTimes(1);

      request.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
      await act(async () => {
        fireEvent.click(button("開始"));
      });
      expect(isPlaying()).toBe(true);

      // Paused before the browser answered: the late lock must not stay held.
      fireEvent.click(button("一時停止"));
      let grant: ((lock: { release: typeof release }) => void) | undefined;
      request.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            grant = resolve;
          })
      );
      fireEvent.click(button("開始"));
      fireEvent.click(button("一時停止"));
      await act(async () => grant?.({ release }));
      expect(release).toHaveBeenCalledTimes(2);
    } finally {
      Reflect.deleteProperty(navigator, "wakeLock");
    }
  });

  it("書き出したバックアップを復元すると、開いている本の位置と設定も戻る", async () => {
    const { book } = await openBookA();
    await readChunks(3);
    let exported: Blob | undefined;
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = (blob: Blob) => {
          exported = blob;
          return "blob:backup";
        };
        static revokeObjectURL = () => {};
      }
    );
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});
    openSettings();
    fireEvent.click(screen.getByRole("radio", { name: "High (600 CPM)" }));
    fireEvent.click(button("バックアップを書き出す"));
    expect(click).toHaveBeenCalledTimes(1);
    expect(exported?.type).toBe("application/json");
    const raw = bookStore.exportReadingBackup();

    fireEvent.click(screen.getByRole("radio", { name: "Low (150 CPM)" }));
    fireEvent.keyDown(screen.getByRole("slider"), { key: "ArrowRight" });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    fireEvent.click(button("最初から読む"));
    expect(savedPosition(book)).toMatchObject({ blockId: "b1", offsetCp: 0 });

    openSettings();
    const restore = async (content: string) => {
      await act(async () => {
        fireEvent.change(screen.getByLabelText("バックアップから復元"), {
          target: {
            files: [
              fileFromBytes("backup.json", new TextEncoder().encode(content)),
            ],
          },
        });
      });
    };
    await restore('{"version":2}');
    expect(
      within(screen.getByRole("dialog")).getByRole("alert")
    ).toHaveTextContent("バックアップとして読み込めません");
    expect(savedPosition(book)).toMatchObject({ blockId: "b1", offsetCp: 0 });

    await restore(raw);
    expect(
      screen.getByText("1冊分の読書記録と設定を復元しました。")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("radio", { name: "High (600 CPM)" })
    ).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("チャンクサイズ: 5 文字")).toBeInTheDocument();
    expect(flashText()).toBe("おか🍣きく");
    expect(savedPosition(book)).toMatchObject({ blockId: "b2", offsetCp: 5 });
  });

  it("同梱サンプル本を1タップで本棚に追加して開け、再タップで重複しない", async () => {
    render(<Page />);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Flash Text 使い方ガイド/ })
      ).toBeEnabled()
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Flash Text 使い方ガイド/ })
      );
    });
    await waitFor(() =>
      expect(
        screen.getByText("Flash Text 使い方ガイド・取り込み済み範囲")
      ).toBeInTheDocument()
    );
    expect(screen.getByRole("button", { name: "目次" })).toBeInTheDocument();

    const shelfBefore = await bookStore.listBooks();
    expect(shelfBefore).toHaveLength(1);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /Flash Text 使い方ガイド/ })
      );
    });
    const shelfAfter = await bookStore.listBooks();
    expect(shelfAfter).toHaveLength(1);
  });
});
