import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  MAX_BACKUP_BYTES,
  exportReadingBackup,
  importReadingBackup,
} from "@/lib/book-store";
import type React from "react";
import { useState } from "react";

export function BackupControls({ onRestored }: { onRestored: () => void }) {
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [restoring, setRestoring] = useState(false);

  const download = () => {
    setNotice("");
    setError("");
    let url: string | null = null;
    try {
      url = URL.createObjectURL(
        new Blob([exportReadingBackup()], { type: "application/json" })
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = `flash-reader-backup-${new Date().toLocaleDateString("sv-SE")}.json`;
      link.click();
      // Safari reads the URL after click() returns.
      const createdUrl = url;
      setTimeout(() => URL.revokeObjectURL(createdUrl), 60_000);
    } catch {
      if (url) URL.revokeObjectURL(url);
      setError("読書記録を書き出せません。もう一度お試しください。");
    }
  };

  const restore = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    if (!file || restoring) return;
    setRestoring(true);
    setNotice("");
    setError("");
    try {
      if (file.size > MAX_BACKUP_BYTES) {
        throw new Error("1MB以下のバックアップファイルを選んでください");
      }
      const raw = new TextDecoder("utf-8", { fatal: true }).decode(
        await file.arrayBuffer()
      );
      const { restoredBooks, restoredSettings } = importReadingBackup(raw);
      onRestored();
      setNotice(
        `${restoredBooks}冊分の読書記録${restoredSettings ? "と設定" : ""}を復元しました。`
      );
    } catch (failure) {
      setError(
        failure instanceof Error && !(failure instanceof DOMException)
          ? failure.message
          : "読書記録を復元できません。元の記録は残しています。"
      );
    } finally {
      input.value = "";
      setRestoring(false);
    }
  };

  return (
    <div className="space-y-3 border-t pt-4">
      <h3 className="text-sm font-medium">読書記録のバックアップ</h3>
      <p className="text-sm text-muted-foreground">
        読書位置・読了・設定を保存します。本文は含みません。復元すると、同じ本の今の記録を置き換えます。
      </p>
      <Button variant="outline" onClick={download} disabled={restoring}>
        バックアップを書き出す
      </Button>
      <div className="space-y-2">
        <Label htmlFor="reading-backup">バックアップから復元</Label>
        <input
          id="reading-backup"
          type="file"
          accept=".json,application/json"
          className="block w-full text-sm"
          disabled={restoring}
          onChange={(event) => void restore(event)}
        />
      </div>
      {notice && <output className="block text-sm">{notice}</output>}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
