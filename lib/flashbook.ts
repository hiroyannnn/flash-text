import JSZip from "jszip";
import { z } from "zod";
import type { BookDocument } from "./book";
import { readZipEntry } from "./zip-entry";

const MAX_UNITS = 2000;
const MAX_BLOCKS = 50_000;
const MAX_BLOCK_CHARS = 50_000;
const MAX_TOTAL_CHARS = 5_000_000;
const MAX_IMAGE_DIM = 8_192;
const MAX_IMAGE_PIXELS = 16_000_000;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_ENTRIES = MAX_UNITS + 1;
const MAX_RAW_ENTRIES = MAX_ENTRIES * 2;
const MAX_MANIFEST_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 100 * 1024 * 1024;

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const bboxSchema = z
  .tuple([
    z.number().finite().min(0).max(1),
    z.number().finite().min(0).max(1),
    z.number().finite().gt(0).max(1),
    z.number().finite().gt(0).max(1),
  ])
  .refine(([x, y, w, h]) => x + w <= 1.001 && y + h <= 1.001);

const span = z.object({
  unitId: z.string().min(1).max(64),
  startCp: z.number().int().min(0),
  endCp: z.number().int().min(0),
  bbox: bboxSchema.optional(),
});
const textBlock = z.object({
  id: z.string().min(1).max(128),
  kind: z.enum(["heading", "paragraph"]),
  canonicalText: z.string().min(1).max(MAX_BLOCK_CHARS),
  sourceSpans: z.array(span).min(1).max(100),
  quality: z.enum(["unreviewed", "accepted", "needs-review"]),
});
const reviewBlock = z.object({
  id: z.string().min(1).max(128),
  kind: z.literal("review"),
  reason: z.enum([
    "figure",
    "table",
    "code",
    "formula",
    "ocr",
    "reading-order",
  ]),
  sourceUnitIds: z.array(z.string().min(1).max(64)).min(1).max(100),
});
const schema = z.object({
  schemaVersion: z.literal(1),
  documentId: hash,
  revisionId: hash,
  title: z.string().min(1).max(200),
  language: z.literal("ja"),
  sourceKind: z.literal("kindle-capture"),
  coverage: z.enum(["partial", "full-user-confirmed", "unknown"]),
  units: z
    .array(
      z
        .object({
          id: z.string().min(1).max(64),
          ordinal: z.number().int().positive(),
          imagePath: z
            .string()
            .regex(/^assets\/pages\/\d{6}\.(png|webp|jpe?g)$/)
            .optional(),
          imageSha256: hash.optional(),
          widthPx: z.number().int().positive().max(MAX_IMAGE_DIM).optional(),
          heightPx: z.number().int().positive().max(MAX_IMAGE_DIM).optional(),
        })
        .refine(
          (unit) =>
            (unit.imagePath === undefined) === (unit.imageSha256 === undefined)
        )
    )
    .min(1)
    .max(MAX_UNITS),
  blocks: z.array(z.union([textBlock, reviewBlock])).min(1).max(MAX_BLOCKS),
});

export type FlashbookImport = {
  book: BookDocument;
  images: { unitId: string; blob: Blob }[];
};

function readEntry(entry: JSZip.JSZipObject, limit: number) {
  return readZipEntry(entry, limit, "読書用ファイル内のデータが大きすぎます");
}

function imageType(path: string): "image/png" | "image/webp" | "image/jpeg" {
  if (path.endsWith(".png")) return "image/png";
  return path.endsWith(".webp") ? "image/webp" : "image/jpeg";
}

function readPngDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (
    bytes.length < 24 ||
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return width > 0 && height > 0 ? { width, height } : null;
}

function readJpegDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let steps = 0;
  while (offset + 3 < bytes.length && steps++ < 4096) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return null;
    const marker = bytes[offset++];
    // Standalone markers without length
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7))
      continue;
    if (marker === 0xd9 || marker === 0xda) break;
    if (offset + 2 > bytes.length) return null;
    const segmentLength = view.getUint16(offset, false);
    if (segmentLength < 2 || offset + segmentLength > bytes.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLength < 7) return null;
      const height = view.getUint16(offset + 3, false);
      const width = view.getUint16(offset + 5, false);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += segmentLength;
  }
  return null;
}

function readWebpDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (
    bytes.length < 30 ||
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }
  const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a)
      return null;
    const width = view.getUint16(26, true) & 0x3fff;
    const height = view.getUint16(28, true) & 0x3fff;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return null;
    const bits = view.getUint32(21, true);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (chunk === "VP8X") {
    // Reject animated WebP (bit 1 of feature flags byte).
    if ((bytes[20] & 0x02) !== 0) return null;
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function readImageDimensions(
  bytes: Uint8Array,
  mime: "image/png" | "image/webp" | "image/jpeg"
): { width: number; height: number } | null {
  if (mime === "image/png") return readPngDimensions(bytes);
  if (mime === "image/jpeg") return readJpegDimensions(bytes);
  return readWebpDimensions(bytes);
}

export async function importFlashbook(file: File): Promise<FlashbookImport> {
  if (file.size > MAX_FILE_BYTES)
    throw new Error("100MB以下のファイルを選んでください");
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const names = Object.keys(zip.files);
  const manifest = zip.file("book.json");
  if (
    names.length > MAX_RAW_ENTRIES ||
    names.filter((name) => !zip.files[name].dir).length > MAX_ENTRIES ||
    !manifest
  )
    throw new Error("読書用ファイルの構成が不正です");
  let manifestJson: unknown;
  try {
    const manifestText = new TextDecoder("utf-8", { fatal: true }).decode(
      await readEntry(manifest, MAX_MANIFEST_BYTES)
    );
    manifestJson = JSON.parse(manifestText);
  } catch {
    throw new Error("読書用ファイルの本文形式が不正です");
  }
  const parsed = schema.safeParse(manifestJson);
  if (!parsed.success) throw new Error("読書用ファイルの本文形式が不正です");
  const book = parsed.data;
  const unitIds = new Set(book.units.map((unit) => unit.id));
  const blockIds = new Set(book.blocks.map((block) => block.id));
  let totalChars = 0;
  for (const block of book.blocks) {
    if (block.kind !== "review") {
      totalChars += block.canonicalText.length;
      if (totalChars > MAX_TOTAL_CHARS)
        throw new Error("読書用ファイルの本文が大きすぎます");
    }
  }
  if (
    unitIds.size !== book.units.length ||
    blockIds.size !== book.blocks.length ||
    book.blocks.some((block) =>
      block.kind === "review"
        ? block.sourceUnitIds.some((id) => !unitIds.has(id))
        : block.canonicalText.replace(/\s+/g, " ").trim() !==
            block.canonicalText ||
          block.sourceSpans.some(
            (source) =>
              !unitIds.has(source.unitId) ||
              source.startCp > source.endCp ||
              source.endCp > Array.from(block.canonicalText).length
          )
    )
  ) {
    throw new Error("読書用ファイルの参照位置が不正です");
  }
  const illustratedIds = new Set(
    book.units.filter((unit) => unit.imagePath).map((unit) => unit.id)
  );
  if (
    book.blocks.some(
      (block) =>
        block.kind === "review" &&
        block.sourceUnitIds.some((id) => !illustratedIds.has(id))
    )
  ) {
    throw new Error("確認用の元画像が指定されていません");
  }
  const images: FlashbookImport["images"] = [];
  let totalBytes = 0;
  for (const [index, unit] of book.units.entries()) {
    const pageName = `assets/pages/${String(index + 1).padStart(6, "0")}.`;
    if (
      unit.ordinal !== index + 1 ||
      (unit.imagePath && !unit.imagePath.startsWith(pageName))
    ) {
      throw new Error("元画像の順序が不正です");
    }
    if (!unit.imagePath) continue;
    const entry = zip.file(unit.imagePath);
    if (!entry) throw new Error("元画像が見つかりません");
    const bytes = await readEntry(
      entry,
      Math.min(MAX_IMAGE_BYTES, MAX_TOTAL_IMAGE_BYTES - totalBytes)
    );
    totalBytes += bytes.byteLength;
    const mime = imageType(unit.imagePath);
    const dims = readImageDimensions(bytes, mime);
    if (!dims) throw new Error("元画像の形式が不正です");
    if (
      dims.width > MAX_IMAGE_DIM ||
      dims.height > MAX_IMAGE_DIM ||
      dims.width * dims.height > MAX_IMAGE_PIXELS
    ) {
      throw new Error("元画像の解像度が大きすぎます");
    }
    if (
      (unit.widthPx !== undefined && unit.widthPx !== dims.width) ||
      (unit.heightPx !== undefined && unit.heightPx !== dims.height)
    ) {
      throw new Error("元画像の寸法が一致しません");
    }
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const actual = Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    if (actual !== unit.imageSha256)
      throw new Error("元画像の内容が一致しません");
    images.push({
      unitId: unit.id,
      blob: new Blob([bytes], { type: mime }),
    });
  }
  return { book, images };
}
