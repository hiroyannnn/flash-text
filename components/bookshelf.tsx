import { Button } from "@/components/ui/button";
import type { BookDocument } from "@/lib/book";
import type { ReadingState } from "@/lib/book-store";
import { readingProgress } from "@/lib/reading";
import { useState } from "react";

const STATUS_LABELS = {
  reading: "読書中",
  unread: "未読",
  completed: "読了",
} as const;
type Status = keyof typeof STATUS_LABELS;
const FILTERS = [
  ["all", "すべて"],
  ["reading", STATUS_LABELS.reading],
  ["unread", STATUS_LABELS.unread],
  ["completed", STATUS_LABELS.completed],
] as const;

function readingStatus(state: ReadingState): Status {
  if (state.completed) return "completed";
  return state.updatedAt || state.offset > 0 ? "reading" : "unread";
}

type BookshelfProps = {
  books: BookDocument[];
  states: Record<string, ReadingState | null>;
  lengths: Map<string, number>;
  busy: boolean;
  /** A book whose stored position could not be read; its status must not be overwritten. */
  lockedBookId: string | null;
  onOpen: (book: BookDocument) => void;
  onChangeCompletion: (book: BookDocument, completed: boolean) => void;
  onDelete: (book: BookDocument) => void;
};

export function Bookshelf({
  books,
  states,
  lengths,
  busy,
  lockedBookId,
  onOpen,
  onChangeCompletion,
  onDelete,
}: BookshelfProps) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  if (!books.length) return null;

  const rows = books.map((book) => {
    const state = states[book.documentId];
    return { book, state, status: state ? readingStatus(state) : null };
  });
  const visible = rows.filter(
    ({ status }) => filter === "all" || status === filter
  );

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-4 gap-1 rounded-md bg-muted p-1">
        {FILTERS.map(([value, label]) => (
          <Button
            key={value}
            variant={filter === value ? "outline" : "ghost"}
            className="h-11 px-1"
            aria-pressed={filter === value}
            onClick={() => {
              setFilter(value);
              setConfirmingId(null);
            }}
          >
            {label}{" "}
            {value === "all"
              ? rows.length
              : rows.filter(({ status }) => status === value).length}
          </Button>
        ))}
      </div>
      {!visible.length && (
        <p className="text-sm text-muted-foreground">該当する本はありません</p>
      )}
      <ul className="divide-y">
        {visible.map(({ book, state, status }) => {
          const progress = state
            ? readingProgress(
                state.offset,
                lengths.get(book.documentId) ?? 0,
                state.completed
              )
            : 0;
          return (
            <li key={book.documentId} className="space-y-2 py-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                <span className="truncate">{book.title}</span>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => onOpen(book)}
                >
                  続きから
                </Button>
                <p className="col-span-2 text-sm text-muted-foreground">
                  {state && status ? (
                    <>
                      {`${STATUS_LABELS[status]} · ${progress}% · 最終読書：`}
                      {state.updatedAt ? (
                        <time dateTime={state.updatedAt}>
                          {new Date(state.updatedAt).toLocaleString("ja-JP")}
                        </time>
                      ) : (
                        "記録なし"
                      )}
                    </>
                  ) : (
                    "保存情報を読み込めません"
                  )}
                </p>
              </div>
              <div
                aria-hidden="true"
                className="h-1.5 overflow-hidden rounded-full bg-secondary"
              >
                <div
                  className="h-full bg-primary"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <div className="flex justify-end gap-2">
                {confirmingId === book.documentId ? (
                  <>
                    <Button
                      variant="destructive"
                      disabled={busy}
                      onClick={() => {
                        setConfirmingId(null);
                        onDelete(book);
                      }}
                    >
                      本当に削除
                    </Button>
                    {/* Sits where 削除 was, so a double tap cancels instead of deleting. */}
                    <Button
                      variant="outline"
                      onClick={() => setConfirmingId(null)}
                    >
                      キャンセル
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      disabled={
                        busy || !state || lockedBookId === book.documentId
                      }
                      onClick={() =>
                        onChangeCompletion(book, status !== "completed")
                      }
                    >
                      {status === "completed" ? "未読に戻す" : "読了にする"}
                    </Button>
                    <Button
                      variant="ghost"
                      className="text-destructive"
                      disabled={busy}
                      onClick={() => setConfirmingId(book.documentId)}
                    >
                      削除
                    </Button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
