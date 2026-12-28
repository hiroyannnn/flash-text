"use client";

import type React from "react";

import { BackupControls } from "@/components/backup-controls";
import { Bookshelf } from "@/components/bookshelf";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { useScreenWakeLock } from "@/hooks/use-screen-wake-lock";
import {
  type BookDocument,
  bookChunks,
  importEpub,
  readingText,
} from "@/lib/book";
import {
  type ReadingState,
  bookLength,
  deleteBook,
  getSourceImage,
  listSavedBooks,
  loadReadingState,
  markBookCompleted,
  markBookUnread,
  renameTextBook,
  saveBook,
  saveFlashbook,
  savePosition,
  saveTextBook,
} from "@/lib/book-store";
import { importFlashbook } from "@/lib/flashbook";
import {
  DEFAULT_SETTINGS,
  type ReaderSettings,
  type SpeedMode,
  loadReaderSettings,
  saveReaderSettings,
} from "@/lib/reader-settings";
import {
  SAMPLE_BOOK_CATALOG,
  type SampleBookEntry,
  loadSampleBook,
} from "@/lib/sample-books";
import {
  type Chunk,
  chunkIndexAt,
  contextWindow,
  currentHeadingAt,
  displayDurationMs,
  estimateRemainingMinutes,
  extractHeadings,
  readingProgress,
  splitIntoChunks,
} from "@/lib/reading";
import {
  createTextDocument,
  importTextFile,
  textTitle,
} from "@/lib/text-document";
import { List, Pause, Play, RotateCcw, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const CONTEXT_GRAPHEMES = 20;
const STEPS = [
  [-15, "-15"],
  [-5, "-5"],
  [-1, "-1"],
  [1, "+1"],
] as const;

export default function FlashReader() {
  const [inputText, setInputText] = useState("");
  const [draftText, setDraftText] = useState("");
  const [draftWarning, setDraftWarning] = useState(false);
  const [bodySaveError, setBodySaveError] = useState("");
  const [savingText, setSavingText] = useState(false);
  const pendingText = useRef<BookDocument | null>(null);
  const textSaveInFlight = useRef(false);
  const mounted = useRef(false);
  const shelfVersion = useRef(0);
  const [titleDraft, setTitleDraft] = useState("");
  const [titleError, setTitleError] = useState("");
  const [savingTitle, setSavingTitle] = useState(false);
  const [books, setBooks] = useState<BookDocument[]>([]);
  const [bookLoadError, setBookLoadError] = useState(false);
  const [unreadableBooks, setUnreadableBooks] = useState(0);
  const [bookStates, setBookStates] = useState<
    Record<string, ReadingState | null>
  >({});
  const [activeBook, setActiveBook] = useState<BookDocument | null>(null);
  const [importError, setImportError] = useState("");
  const [positionError, setPositionError] = useState<"read" | "write" | null>(
    null
  );
  const positionReadFailed = positionError === "read";
  const [positionNotice, setPositionNotice] = useState("");
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [shelfError, setShelfError] = useState("");
  const [tocOpen, setTocOpen] = useState(false);
  const activeHeadingRef = useRef<HTMLButtonElement | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const sourceUrlRef = useRef<string | null>(null);
  const sourceRequestRef = useRef(0);
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const [currentChunkIndex, setCurrentChunkIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState(DEFAULT_SETTINGS.speed);
  const [chunkSize, setChunkSize] = useState(DEFAULT_SETTINGS.chunkSize);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const [completed, setCompleted] = useState(false);
  const [speedMode, setSpeedMode] = useState<SpeedMode>(
    DEFAULT_SETTINGS.speedMode
  );
  const [settingsReadError, setSettingsReadError] = useState(false);
  const [settingsSaveError, setSettingsSaveError] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState("");
  const readingEnd = chunks.at(-1)?.end ?? 0;
  const position = completed
    ? readingEnd
    : (chunks[currentChunkIndex]?.start ?? 0);
  const progress = readingProgress(position, readingEnd, completed);
  const lengths = useMemo(
    () => new Map(books.map((book) => [book.documentId, bookLength(book)])),
    [books]
  );
  const sortedBooks = useMemo(
    () =>
      [...books].sort(
        (a, b) =>
          Date.parse(bookStates[b.documentId]?.updatedAt ?? "1970-01-01") -
          Date.parse(bookStates[a.documentId]?.updatedAt ?? "1970-01-01")
      ),
    [books, bookStates]
  );
  const recentBook = sortedBooks.find(
    (book) => bookStates[book.documentId]?.updatedAt
  );
  const busy = savingText || importing || savingTitle || deleting;
  const currentChunk = chunks[currentChunkIndex];
  const headings = useMemo(
    () => (activeBook ? extractHeadings(activeBook) : []),
    [activeBook]
  );
  const currentHeading = currentHeadingAt(headings, position);
  const remainingChars = readingEnd - position;
  const context =
    !isPlaying && currentChunk && !currentChunk.review
      ? contextWindow(
          chunks,
          currentChunkIndex,
          Math.ceil(CONTEXT_GRAPHEMES / chunkSize)
        )
      : null;
  const canTapToToggle =
    !!inputText.trim() && !completed && !busy && !currentChunk?.review;
  useScreenWakeLock(isPlaying);

  const changeChunkSize = (size: number) => {
    if (size === chunkSize) return;
    setChunkSize(size);
    if (!chunks.length) return;
    const offset = position;
    const textChunks = activeBook
      ? bookChunks(activeBook, size, offset)
      : splitIntoChunks(inputText, size, offset);
    const index = chunkIndexAt(textChunks, offset);
    setChunks(textChunks);
    setCurrentChunkIndex(index);
  };

  const startReading = () => {
    if (!activeBook) {
      void saveDraft(true);
      return;
    }
    if (chunks.length === 0) {
      const initial = bookChunks(activeBook, chunkSize);
      setChunks(initial);
      setCurrentChunkIndex(0);
    }
    if (chunks[currentChunkIndex]?.review) {
      void openSource();
      return;
    }
    setIsPlaying(true);
  };

  const putOnShelf = (book: BookDocument) => {
    shelfVersion.current += 1;
    setBooks((saved) => [
      ...saved.filter((item) => item.documentId !== book.documentId),
      book,
    ]);
  };

  const saveDraft = async (play: boolean) => {
    if (activeBook || textSaveInFlight.current) return;
    let book: BookDocument;
    try {
      book =
        pendingText.current?.plainText === inputText.replace(/^\uFEFF/, "")
          ? pendingText.current
          : createTextDocument(inputText);
    } catch (error) {
      setBodySaveError(
        error instanceof Error ? error.message : "本文を確認できません"
      );
      return;
    }
    pendingText.current = book;
    textSaveInFlight.current = true;
    setSavingText(true);
    setBodySaveError("");
    if (!chunks.length) {
      setChunks(bookChunks(book, chunkSize));
      setCurrentChunkIndex(0);
    }
    if (play && !completed) setIsPlaying(true);
    try {
      const saved = await saveTextBook(book);
      if (!mounted.current) return;
      putOnShelf(saved);
      setActiveBook(saved);
      setTitleDraft(saved.title);
      setTitleError("");
      setPositionError(null);
      setPositionNotice("");
      setDraftWarning(false);
      pendingText.current = null;
    } catch {
      if (mounted.current)
        setBodySaveError(
          "本文を保存できません。この画面では読めますが、ページを閉じると失われます。"
        );
    } finally {
      textSaveInFlight.current = false;
      if (mounted.current) setSavingText(false);
    }
  };

  const saveTitle = async () => {
    if (!activeBook || activeBook.sourceKind !== "text" || savingTitle) return;
    let title: string;
    try {
      title = textTitle(titleDraft);
    } catch (error) {
      setTitleError(
        error instanceof Error ? error.message : "タイトルを確認してください"
      );
      return;
    }
    setSavingTitle(true);
    setTitleError("");
    try {
      const saved = await renameTextBook(activeBook.documentId, title);
      if (!mounted.current) return;
      putOnShelf(saved);
      setActiveBook(saved);
      setTitleDraft(saved.title);
    } catch {
      if (mounted.current)
        setTitleError(
          "タイトルを保存できません。変更前の名前は残っています。もう一度お試しください。"
        );
    } finally {
      if (mounted.current) setSavingTitle(false);
    }
  };

  const pauseReading = () => setIsPlaying(false);

  const resetReading = () => {
    closeSource();
    setIsPlaying(false);
    setCurrentChunkIndex(0);
    setCompleted(false);
  };

  const stepChunks = (delta: number) => {
    closeSource();
    setCurrentChunkIndex((index) =>
      Math.max(0, Math.min(chunks.length - 1, index + delta))
    );
    if (delta < 0) setCompleted(false);
  };

  const jumpToHeading = (offset: number) => {
    closeSource();
    setTocOpen(false);
    setIsPlaying(false);
    setCompleted(false);
    setCurrentChunkIndex(chunkIndexAt(chunks, offset));
  };

  const handleTextChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    closeSource();
    setActiveBook(null);
    setPositionError(null);
    setInputText(e.target.value);
    setDraftText(e.target.value);
    pendingText.current = null;
    setBodySaveError("");
    setChunks([]);
    setCurrentChunkIndex(0);
    setCompleted(false);
    setIsPlaying(false);
  };

  const openBook = (book: BookDocument, size = chunkSize) => {
    let offset = 0;
    let isCompleted = false;
    setPositionNotice("");
    setDraftWarning(false);
    setBodySaveError("");
    setTitleDraft(book.title);
    setTitleError("");
    try {
      const saved = loadReadingState(book);
      offset = saved.offset;
      isCompleted = saved.completed;
      if (saved.resetReason === "revision")
        setPositionNotice("本文の版が変わったため、先頭から開きました。");
      if (saved.resetReason === "invalid")
        setPositionNotice("保存位置を使えないため、先頭から開きました。");
      setPositionError(null);
    } catch {
      if (
        positionReadFailed &&
        activeBook?.documentId === book.documentId &&
        activeBook.revisionId === book.revisionId
      ) {
        return;
      }
      setPositionError("read");
    }
    closeSource();
    const text =
      book.sourceKind === "text"
        ? (book.plainText ?? readingText(book))
        : readingText(book);
    const nextChunks = bookChunks(book, size, offset);
    const index = chunkIndexAt(nextChunks, offset);
    setActiveBook(book);
    setInputText(text);
    setChunks(nextChunks);
    setCurrentChunkIndex(index);
    setCompleted(isCompleted);
    setIsPlaying(false);
  };

  const handleOpenSampleBook = async (entry: SampleBookEntry) => {
    const existing = books.find((book) => book.documentId === entry.documentId);
    if (existing) {
      openBook(existing);
      return;
    }
    setImportError("");
    setImporting(true);
    try {
      const book = await loadSampleBook(entry.id);
      await saveBook(book);
      putOnShelf(book);
      void reloadBooks();
      openBook(book);
    } catch (error) {
      setImportError(
        error instanceof Error
          ? error.message
          : "サンプル本の読み込みに失敗しました"
      );
    } finally {
      setImporting(false);
    }
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setImportError("");
    setImporting(true);
    try {
      let book: BookDocument;
      if (file.name.toLowerCase().endsWith(".flashbook.zip")) {
        const imported = await importFlashbook(file);
        book = imported.book;
        await saveFlashbook(book, imported.images);
      } else if (file.name.toLowerCase().endsWith(".epub")) {
        book = await importEpub(file);
        await saveBook(book);
      } else if (file.name.toLowerCase().endsWith(".txt")) {
        book = await saveTextBook(await importTextFile(file));
      } else
        throw new Error("EPUB、UTF-8の.txt、.flashbook.zipを選んでください");
      putOnShelf(book);
      void reloadBooks();
      openBook(book);
    } catch (error) {
      setImportError(
        error instanceof Error ? error.message : "取り込みに失敗しました"
      );
    } finally {
      setImporting(false);
      event.target.value = "";
    }
  };

  const currentBlock = activeBook?.blocks.find(
    (block) => block.id === chunks[currentChunkIndex]?.blockId
  );
  const illustratedUnitIds = useMemo(
    () =>
      new Set(
        activeBook?.units
          .filter((unit) => unit.imagePath)
          .map((unit) => unit.id)
      ),
    [activeBook]
  );
  const sourceUnitId = (
    currentBlock?.kind === "review"
      ? currentBlock.sourceUnitIds
      : currentBlock?.sourceSpans.map((span) => span.unitId)
  )?.find((unitId) => illustratedUnitIds.has(unitId));
  const sourceBox =
    currentBlock?.kind === "review"
      ? undefined
      : currentBlock?.sourceSpans.find((span) => span.unitId === sourceUnitId)
          ?.bbox;

  const openSource = async () => {
    if (!activeBook || !sourceUnitId) return;
    setIsPlaying(false);
    const request = ++sourceRequestRef.current;
    try {
      const blob = await getSourceImage(activeBook, sourceUnitId);
      if (request !== sourceRequestRef.current) return;
      if (!blob) throw new Error("元画像が保存されていません");
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      sourceUrlRef.current = URL.createObjectURL(blob);
      setSourceUrl(sourceUrlRef.current);
    } catch (error) {
      if (request !== sourceRequestRef.current) return;
      setImportError(
        error instanceof Error ? error.message : "元画像を開けませんでした"
      );
    }
  };

  const closeSource = () => {
    sourceRequestRef.current++;
    setSourceUrl(null);
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    sourceUrlRef.current = null;
  };

  const openNewText = (text = draftText) => {
    closeSource();
    setDraftWarning(positionError !== null);
    setActiveBook(null);
    setInputText(text);
    setDraftText(text);
    setChunks([]);
    setCurrentChunkIndex(0);
    setCompleted(false);
    setIsPlaying(false);
    setPositionError(null);
    setPositionNotice("");
    pendingText.current = null;
    setBodySaveError("");
    setTitleError("");
  };

  // The open book would write its position again, so it must leave the reader.
  const closeBook = (book: BookDocument) => {
    openNewText(
      draftText.replace(/^\uFEFF/, "") === book.plainText ? "" : draftText
    );
    setDraftWarning(false);
  };

  const changeCompletion = (book: BookDocument, toCompleted: boolean) => {
    setShelfError("");
    let state: ReadingState;
    try {
      state = toCompleted ? markBookCompleted(book) : markBookUnread(book);
    } catch {
      setShelfError(
        "読了状態を保存できません。変更前の記録は残っています。もう一度お試しください。"
      );
      return;
    }
    setBookStates((states) => ({ ...states, [book.documentId]: state }));
    if (activeBook?.documentId !== book.documentId) return;
    if (!toCompleted) {
      closeBook(book);
      return;
    }
    closeSource();
    setIsPlaying(false);
    setCurrentChunkIndex(chunks.length - 1);
    setCompleted(true);
  };

  const removeBook = async (book: BookDocument) => {
    const isActive = activeBook?.documentId === book.documentId;
    if (isActive) setIsPlaying(false);
    setShelfError("");
    setDeleting(true);
    try {
      await deleteBook(book.documentId);
      if (!mounted.current) return;
      shelfVersion.current += 1;
      setBooks((saved) =>
        saved.filter((item) => item.documentId !== book.documentId)
      );
      if (isActive) closeBook(book);
    } catch {
      if (mounted.current)
        setShelfError(
          "本を削除できません。本と読書位置は残っています。もう一度お試しください。"
        );
    } finally {
      if (mounted.current) setDeleting(false);
    }
  };

  const refreshBookStates = useCallback((savedBooks: BookDocument[]) => {
    const states: Record<string, ReadingState | null> = {};
    for (const book of savedBooks) {
      try {
        states[book.documentId] = loadReadingState(book);
      } catch {
        states[book.documentId] = null;
      }
    }
    setBookStates(states);
  }, []);

  const reloadBooks = useCallback(async () => {
    const version = shelfVersion.current;
    try {
      const saved = await listSavedBooks();
      if (!mounted.current || version !== shelfVersion.current) return;
      setBooks(saved.books);
      setUnreadableBooks(saved.unreadable);
      setBookLoadError(false);
      refreshBookStates(saved.books);
    } catch {
      if (mounted.current && version === shelfVersion.current)
        setBookLoadError(true);
    }
  }, [refreshBookStates]);

  const restoreSettings = useCallback(
    (updateChunkSize: (size: number) => void = setChunkSize) => {
      try {
        const { settings, invalid } = loadReaderSettings();
        setSpeed(settings.speed);
        updateChunkSize(settings.chunkSize);
        setSpeedMode(settings.speedMode);
        setSettingsReadError(false);
        setSettingsSaveError(false);
        setSettingsNotice(
          invalid ? "保存済みの設定を使えないため、標準設定で開きました。" : ""
        );
      } catch {
        setSettingsReadError(true);
      }
    },
    []
  );

  const applyRestoredBackup = () => {
    refreshBookStates(books);
    if (!activeBook) {
      restoreSettings(changeChunkSize);
      return;
    }
    let size = chunkSize;
    restoreSettings((restored) => {
      size = restored;
      setChunkSize(restored);
    });
    openBook(activeBook, size);
  };

  const persistSettings = (settings: ReaderSettings) => {
    try {
      saveReaderSettings(settings);
      setSettingsSaveError(false);
      setSettingsNotice("");
    } catch {
      setSettingsSaveError(true);
    }
  };

  const applySettings = (settings: ReaderSettings) => {
    setSpeed(settings.speed);
    changeChunkSize(settings.chunkSize);
    setSpeedMode(settings.speedMode);
    if (!settingsReadError) persistSettings(settings);
  };

  useEffect(() => {
    restoreSettings();
  }, [restoreSettings]);

  useEffect(
    () => () => {
      sourceRequestRef.current++;
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    },
    []
  );

  useEffect(() => {
    mounted.current = true;
    void reloadBooks();
    return () => {
      mounted.current = false;
    };
  }, [reloadBooks]);

  const persistPosition = useCallback(
    (book: BookDocument, offset: number, isCompleted: boolean) => {
      try {
        const saved = savePosition(book, offset, isCompleted);
        setBookStates((states) => ({ ...states, [book.documentId]: saved }));
        setPositionError(null);
      } catch {
        setPositionError("write");
      }
    },
    []
  );

  useEffect(() => {
    if (activeBook && chunks.length && !positionReadFailed) {
      persistPosition(activeBook, position, completed);
    }
  }, [
    activeBook,
    chunks,
    position,
    completed,
    persistPosition,
    positionReadFailed,
  ]);

  const handleSpeedPresetChange = (value: SpeedMode) => {
    const speeds = { low: 150, mid: 300, high: 600 };
    applySettings({
      speed: value === "custom" ? speed : speeds[value],
      chunkSize,
      speedMode: value,
    });
  };

  useEffect(() => {
    if (isPlaying && chunks.length > 0) {
      if (chunks[currentChunkIndex]?.review) {
        setIsPlaying(false);
        return;
      }
      timerRef.current = setTimeout(
        () => {
          if (currentChunkIndex < chunks.length - 1) {
            setCurrentChunkIndex((prev) => prev + 1);
          } else {
            setIsPlaying(false);
            setCompleted(true);
          }
        },
        displayDurationMs(chunks[currentChunkIndex].text, speed)
      );
    }

    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, [isPlaying, currentChunkIndex, chunks, speed]);

  useEffect(() => {
    const pauseWhenHidden = () => {
      if (document.hidden) setIsPlaying(false);
    };
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () =>
      document.removeEventListener("visibilitychange", pauseWhenHidden);
  }, []);

  const settingsFeedback = (
    <>
      {settingsReadError && (
        <div role="alert" className="mb-4 space-y-2 text-destructive">
          <p>
            設定を読み込めません。変更はこの画面だけに反映し、保存済みの設定は上書きしません。
          </p>
          <Button
            variant="outline"
            onClick={() => restoreSettings(changeChunkSize)}
          >
            設定を再読込
          </Button>
        </div>
      )}
      {!settingsReadError && settingsSaveError && (
        <div role="alert" className="mb-4 space-y-2 text-destructive">
          <p>設定を保存できません。次回は最後に保存できた設定で開きます。</p>
          <Button
            variant="outline"
            onClick={() => persistSettings({ speed, chunkSize, speedMode })}
          >
            設定の保存を再試行
          </Button>
        </div>
      )}
      {settingsNotice && (
        <output className="mb-4 block">{settingsNotice}</output>
      )}
    </>
  );

  return (
    <div className="container mx-auto px-4 py-8 max-w-3xl">
      <h1 className="text-3xl font-bold text-center mb-6">
        速読フラッシュリーダー
      </h1>
      {settingsFeedback}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6">
        <Card>
          <CardHeader>
            <CardTitle>本を取り込む</CardTitle>
            <CardDescription>
              暗号化されていないEPUB、UTF-8の.txt（1MiBまで）、読書用ZIPをこのブラウザ内に保存します
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <input
              type="file"
              accept=".epub,.txt,.zip,application/epub+zip,text/plain"
              aria-label="本のファイルを選ぶ"
              className="block w-full"
              onChange={handleImport}
              disabled={busy}
            />
            <div className="space-y-2 rounded-md border p-3">
              <p className="text-xs font-medium text-muted-foreground">
                サンプル本で試す（著作権フリー・1タップで本棚へ追加）
              </p>
              <div className="flex flex-wrap gap-2">
                {SAMPLE_BOOK_CATALOG.map((entry) => (
                  <Button
                    key={entry.id}
                    variant="outline"
                    className="h-auto min-h-11 touch-manipulation flex-col items-start py-2 text-left"
                    disabled={busy}
                    onClick={() => void handleOpenSampleBook(entry)}
                  >
                    <span className="font-medium">{entry.title}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {entry.subtitle}
                    </span>
                  </Button>
                ))}
              </div>
            </div>
            {importing && <output>取り込み中...</output>}
            {importError && (
              <p role="alert" className="text-destructive">
                {importError}
              </p>
            )}
            {(bookLoadError || unreadableBooks > 0) && (
              <div role="alert" className="space-y-2 text-destructive">
                <p>
                  {bookLoadError
                    ? "本棚を読み込めませんでした。表示中の本文は残しています。"
                    : `${unreadableBooks}件の本文を読み込めません。元データは削除していません。`}
                </p>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void reloadBooks()}
                >
                  本棚を再読込
                </Button>
              </div>
            )}
            {recentBook && (
              <p className="text-sm">最近読んだ本：{recentBook.title}</p>
            )}
            {recentBook && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => openBook(recentBook)}
              >
                最近の本の続きから
              </Button>
            )}
            {shelfError && (
              <p role="alert" className="text-destructive">
                {shelfError}
              </p>
            )}
            <Bookshelf
              books={sortedBooks}
              states={bookStates}
              lengths={lengths}
              busy={busy}
              lockedBookId={
                positionReadFailed ? (activeBook?.documentId ?? null) : null
              }
              onOpen={openBook}
              onChangeCompletion={changeCompletion}
              onDelete={(book) => void removeBook(book)}
            />
            {activeBook && (
              <p className="text-sm text-muted-foreground">
                {activeBook.title}・取り込み済み範囲
              </p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>テキスト入力</CardTitle>
            <CardDescription>
              {activeBook
                ? "保存済みの本文は読み取り専用です。新しい入力に戻っても本文と保存済みの位置は本棚に残ります。"
                : "開始時に本文をこのブラウザへ保存します（1MiBまで）。保存できないときは、その場でお知らせします。"}
            </CardDescription>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => openNewText()}
            >
              新しいテキスト
            </Button>
          </CardHeader>
          <CardContent>
            {draftWarning && (
              <p role="alert" className="mb-2 text-destructive">
                直前の読書位置は保存を確認できていません。本棚からは最後に保存できた位置で再開します。
              </p>
            )}
            {savingText && (
              <output className="mb-2 block">本文を保存中...</output>
            )}
            {bodySaveError && (
              <div role="alert" className="mb-2 space-y-2 text-destructive">
                <p>{bodySaveError}</p>
                {pendingText.current && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void saveDraft(false)}
                  >
                    本文の保存を再試行
                  </Button>
                )}
              </div>
            )}
            {activeBook?.sourceKind === "text" && (
              <div className="mb-3 space-y-2">
                <Label htmlFor="saved-text-title">タイトル</Label>
                <Input
                  id="saved-text-title"
                  value={titleDraft}
                  maxLength={120}
                  disabled={busy}
                  onChange={(event) => setTitleDraft(event.target.value)}
                />
                <Button
                  variant="outline"
                  disabled={busy || titleDraft.trim() === activeBook.title}
                  onClick={() => void saveTitle()}
                >
                  タイトルを保存
                </Button>
                {titleError && (
                  <p role="alert" className="text-destructive">
                    {titleError}
                  </p>
                )}
              </div>
            )}
            <Textarea
              placeholder="ここに長文テキストを入力または貼り付けてください..."
              className="min-h-[150px]"
              value={inputText}
              onChange={handleTextChange}
              readOnly={activeBook !== null}
              disabled={busy}
            />
            <div className="mt-4">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  const sample = `「あれ、意外と読める」と気づきました。フラッシュテキストで文章を読んでみたら、普段より早く読めるんです。目線を左右に動かす必要がないから、自然と読むスピードが上がるみたい。

長文を読む時って、目線を右から左に動かすのが意外と時間を取るんですよね。でもフラッシュテキストなら、文字が目の前に表示されるから、その分だけ早く読める。最初は「こんな速さで読めるの？」って思ったけど、使ってみたら意外と自然に読めました。

友達と一緒に試してみたら、「確かに目線の移動がない分、読みやすいね」って言ってました。一度試してみると、その違いが分かるかもしれません。`;
                  openNewText(sample);
                }}
              >
                サンプルのテキストを入力
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="relative">
          <CardHeader>
            <div className="flex justify-between items-center">
              <CardTitle className="text-xl sm:text-2xl">
                フラッシュ表示
              </CardTitle>
              <div className="flex gap-2">
                <Sheet>
                  <SheetTrigger asChild>
                    <Button variant="outline" size="icon" aria-label="読書設定">
                      <Settings className="h-4 w-4" />
                    </Button>
                  </SheetTrigger>
                  <SheetContent className="overflow-y-auto pb-safe pr-safe">
                    <SheetHeader>
                      <SheetTitle>設定</SheetTitle>
                      <SheetDescription>
                        速度とチャンクサイズを調整します
                      </SheetDescription>
                    </SheetHeader>
                    {settingsFeedback}
                    <div className="space-y-4">
                      <div>
                        <h3 className="text-sm font-medium mb-3">速度設定</h3>
                        <RadioGroup
                          value={speedMode}
                          onValueChange={(value) =>
                            handleSpeedPresetChange(value as SpeedMode)
                          }
                          className="flex flex-col space-y-2"
                        >
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="low" id="low" />
                            <Label htmlFor="low">Low (150 CPM)</Label>
                          </div>
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="mid" id="mid" />
                            <Label htmlFor="mid">Mid (300 CPM)</Label>
                          </div>
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="high" id="high" />
                            <Label htmlFor="high">High (600 CPM)</Label>
                          </div>
                          <div className="flex items-center space-x-2">
                            <RadioGroupItem value="custom" id="custom" />
                            <Label htmlFor="custom">Custom</Label>
                          </div>
                        </RadioGroup>
                      </div>

                      {speedMode === "custom" && (
                        <div className="space-y-2">
                          <h3 className="text-sm font-medium">
                            カスタム速度: {speed} CPM (文字/分)
                          </h3>
                          <Slider
                            value={[speed]}
                            min={100}
                            max={1000}
                            step={10}
                            onValueChange={(value) =>
                              applySettings({
                                speed: value[0],
                                chunkSize,
                                speedMode,
                              })
                            }
                          />
                        </div>
                      )}
                    </div>
                    <div className="grid gap-4 py-4">
                      <div className="space-y-2">
                        <h3 className="text-sm font-medium">
                          チャンクサイズ: {chunkSize} 文字
                        </h3>
                        <Slider
                          value={[chunkSize]}
                          min={1}
                          max={10}
                          step={1}
                          onValueChange={(value) =>
                            applySettings({
                              speed,
                              chunkSize: value[0],
                              speedMode,
                            })
                          }
                        />
                      </div>
                    </div>
                    <BackupControls onRestored={applyRestoredBackup} />
                  </SheetContent>
                </Sheet>
                {headings.length > 0 && (
                  <Sheet
                    open={tocOpen}
                    onOpenChange={(open) => {
                      if (open) setIsPlaying(false);
                      setTocOpen(open);
                    }}
                  >
                    <SheetTrigger asChild>
                      <Button variant="outline">
                        <List className="mr-2 h-4 w-4" /> 目次
                      </Button>
                    </SheetTrigger>
                    <SheetContent
                      side="bottom"
                      className="max-h-[80dvh] overflow-y-auto pb-safe"
                      onOpenAutoFocus={(event) => {
                        if (!activeHeadingRef.current) return;
                        event.preventDefault();
                        activeHeadingRef.current.focus();
                      }}
                    >
                      <SheetHeader>
                        <SheetTitle>目次</SheetTitle>
                        <SheetDescription>
                          選んだ見出しの先頭へ移動して停止します
                        </SheetDescription>
                      </SheetHeader>
                      <ol className="mt-4">
                        {headings.map((heading) => {
                          const active =
                            heading.blockId === currentHeading?.blockId;
                          return (
                            <li key={heading.blockId}>
                              <Button
                                ref={active ? activeHeadingRef : undefined}
                                variant={active ? "secondary" : "ghost"}
                                className={`h-auto min-h-11 w-full justify-between gap-3 whitespace-normal text-left ${
                                  heading.offset < (currentHeading?.offset ?? 0)
                                    ? "text-muted-foreground"
                                    : ""
                                }`}
                                aria-current={active ? "location" : undefined}
                                onClick={() => jumpToHeading(heading.offset)}
                              >
                                {heading.title}
                                <small className="text-muted-foreground">
                                  {readingProgress(
                                    heading.offset,
                                    readingEnd,
                                    false
                                  )}
                                  %
                                </small>
                              </Button>
                            </li>
                          );
                        })}
                      </ol>
                    </SheetContent>
                  </Sheet>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {positionNotice && (
              <output className="mb-4 block">{positionNotice}</output>
            )}
            {completed && (
              <output className="mb-4 block">
                {activeBook &&
                bookStates[activeBook.documentId]?.completed &&
                positionError === null
                  ? "読了"
                  : "読了（未保存）"}
              </output>
            )}
            {activeBook && positionReadFailed && (
              <div className="mb-4 space-y-2">
                <p role="alert" className="text-destructive">
                  読書位置を読み込めません。先頭から一時的に開いています。保存済みの位置は上書きしません。
                </p>
                <Button variant="outline" onClick={() => openBook(activeBook)}>
                  保存位置を再読込
                </Button>
              </div>
            )}
            {activeBook && positionError === "write" && (
              <div className="mb-4 space-y-2">
                <p role="alert" className="text-destructive">
                  読書位置を保存できません。別の本を開いたりページを閉じると、最後に保存できた位置に戻ります。
                </p>
                <Button
                  variant="outline"
                  onClick={() =>
                    persistPosition(activeBook, position, completed)
                  }
                >
                  保存を再試行
                </Button>
              </div>
            )}
            <div className="flex flex-col items-center">
              {currentHeading && (
                <p className="mb-2 max-w-full truncate rounded-full bg-secondary px-3 py-1 text-sm">
                  {currentHeading.title}
                </p>
              )}
              <div className="relative h-32 flex items-center justify-center w-full mb-4 border rounded-lg">
                <p className="text-2xl font-medium text-center px-4">
                  {chunks.length > 0
                    ? chunks[currentChunkIndex].review
                      ? "原文の確認が必要です"
                      : chunks[currentChunkIndex].text
                    : "テキストを入力して開始ボタンを押してください"}
                </p>
                <button
                  type="button"
                  className="absolute inset-0 touch-manipulation rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={isPlaying ? "タップで一時停止" : "タップで再生"}
                  disabled={!canTapToToggle}
                  onClick={isPlaying ? pauseReading : startReading}
                />
              </div>
              {chunks.length > 0 && (
                // Keeps its height while playing so the controls below do not move under the thumb.
                <div className="mb-4 min-h-[3.75rem] w-full text-sm">
                  {context && (
                    <p
                      data-testid="reading-context"
                      className="break-words text-muted-foreground"
                    >
                      {context.before}
                      <mark className="rounded bg-primary/15 font-medium text-foreground">
                        {context.current}
                      </mark>
                      {context.after}
                    </p>
                  )}
                </div>
              )}

              <div
                className="w-full bg-gray-200 rounded-full h-2.5 dark:bg-gray-700"
                role="progressbar"
                aria-valuenow={progress}
                aria-valuemin={0}
                aria-valuemax={100}
                tabIndex={0}
              >
                <div
                  className="bg-primary h-2.5 rounded-full transition-all duration-300"
                  style={{ width: `${progress}%` }}
                />
              </div>

              <p className="mb-4 mt-2 min-h-5 text-sm text-muted-foreground">
                {chunks.length > 0 &&
                  !completed &&
                  (remainingChars < speed
                    ? "残り1分未満"
                    : `残り約 ${estimateRemainingMinutes(remainingChars, speed)} 分`)}
              </p>

              <div className="mb-3 grid w-full max-w-sm grid-cols-4 gap-2">
                {STEPS.map(([delta, label]) => (
                  <Button
                    key={delta}
                    variant="outline"
                    className="h-11 touch-manipulation"
                    disabled={
                      delta < 0
                        ? !currentChunk ||
                          (currentChunkIndex === 0 && !completed)
                        : completed || currentChunkIndex >= chunks.length - 1
                    }
                    onClick={() => stepChunks(delta)}
                  >
                    {label}
                  </Button>
                ))}
              </div>

              <div className="flex flex-wrap justify-center gap-2">
                {sourceUnitId && (
                  <Button variant="outline" onClick={() => void openSource()}>
                    元画像
                  </Button>
                )}
                {chunks[currentChunkIndex]?.review && (
                  <Button
                    onClick={() => {
                      closeSource();
                      if (currentChunkIndex < chunks.length - 1) {
                        setCurrentChunkIndex((index) => index + 1);
                        setIsPlaying(true);
                      } else {
                        setIsPlaying(false);
                        setCompleted(true);
                      }
                    }}
                  >
                    確認して続ける
                  </Button>
                )}
                {!isPlaying ? (
                  <Button
                    onClick={startReading}
                    disabled={!inputText.trim() || completed || busy}
                  >
                    <Play className="mr-2 h-4 w-4" /> 開始
                  </Button>
                ) : (
                  <Button onClick={pauseReading}>
                    <Pause className="mr-2 h-4 w-4" /> 一時停止
                  </Button>
                )}
                <Button
                  variant="outline"
                  onClick={resetReading}
                  disabled={chunks.length === 0}
                >
                  <RotateCcw className="mr-2 h-4 w-4" /> 最初から読む
                </Button>
              </div>
              {sourceUrl && (
                <div className="mt-6 w-full">
                  <Button variant="outline" onClick={closeSource}>
                    元画像を閉じる
                  </Button>
                  <div className="relative mt-2">
                    <img
                      src={sourceUrl}
                      alt="取り込み時の元画面"
                      className="w-full h-auto"
                      onError={() => {
                        closeSource();
                        setImportError("元画像を表示できませんでした");
                      }}
                    />
                    {sourceBox && (
                      <div
                        className="absolute border-2 border-red-500 pointer-events-none"
                        style={{
                          left: `${sourceBox[0] * 100}%`,
                          top: `${sourceBox[1] * 100}%`,
                          width: `${sourceBox[2] * 100}%`,
                          height: `${sourceBox[3] * 100}%`,
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
