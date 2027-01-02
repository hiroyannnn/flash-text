import JSZip from "jszip";
import { type Chunk, blockText, splitIntoChunks } from "./reading";

export { REVIEW_TEXT, blockText } from "./reading";

export type BookDocument = {
  schemaVersion: 1;
  documentId: string;
  revisionId: string;
  title: string;
  language: "ja";
  sourceKind: "epub" | "kindle-capture" | "text";
  plainText?: string;
  coverage: "full-user-confirmed" | "unknown" | "partial";
  units: {
    id: string;
    ordinal: number;
    epubHref?: string;
    imagePath?: string;
    imageSha256?: string;
    widthPx?: number;
    heightPx?: number;
  }[];
  blocks: (
    | {
        id: string;
        kind: "heading" | "paragraph";
        canonicalText: string;
        sourceSpans: {
          unitId: string;
          startCp: number;
          endCp: number;
          bbox?: [number, number, number, number];
        }[];
        quality: "unreviewed" | "accepted" | "needs-review";
      }
    | {
        id: string;
        kind: "review";
        reason:
          | "figure"
          | "table"
          | "code"
          | "formula"
          | "ocr"
          | "reading-order";
        sourceUnitIds: string[];
      }
  )[];
};

export function bookChunks(
  book: BookDocument,
  size: number,
  anchor = 0
): Chunk[] {
  const result: Chunk[] = [];
  let offset = 0;
  for (const block of book.blocks) {
    const text = blockText(block);
    if (block.kind === "review") {
      result.push({
        text,
        start: offset,
        end: offset + Array.from(text).length,
        blockId: block.id,
        review: true,
      });
    } else {
      const localAnchor = anchor >= offset ? anchor - offset : 0;
      for (const chunk of splitIntoChunks(text, size, localAnchor)) {
        result.push({
          ...chunk,
          start: chunk.start + offset,
          end: chunk.end + offset,
          blockId: block.id,
        });
      }
    }
    offset += Array.from(text).length + 1;
  }
  return result;
}

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_EXPANDED_BYTES = 25 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const MAX_BLOCKS = 50_000;
const MAX_CHAPTER_BYTES = 500_000;
const MAX_BOOK_CHARS = 5_000_000;
const MAX_TITLE_CHARS = 200;

function readText(
  entry: JSZip.JSZipObject,
  limit: number,
  budget: { remaining: number }
): Promise<string> {
  const effectiveLimit = Math.min(limit, budget.remaining);
  const data = entry as JSZip.JSZipObject & {
    _data?: { uncompressedSize?: number };
  };
  const tooLarge = () => new Error("EPUB内のファイルが大きすぎます");
  if (effectiveLimit <= 0 || (data._data?.uncompressedSize ?? 0) > effectiveLimit)
    return Promise.reject(tooLarge());
  // The declared size is untrusted; enforce the limit on bytes actually emitted.
  const archiveEntry = entry as JSZip.JSZipObject & {
    internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
  };
  return new Promise((resolve, reject) => {
    const stream = archiveEntry.internalStream("uint8array");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    stream
      .on("data", (chunk) => {
        bytes += chunk.byteLength;
        budget.remaining -= chunk.byteLength;
        if (bytes > effectiveLimit || budget.remaining < 0) {
          stream.pause();
          reject(tooLarge());
          return;
        }
        try {
          text += decoder.decode(chunk, { stream: true });
        } catch {
          stream.pause();
          reject(new Error("EPUB内の文字コードを読み込めません"));
        }
      })
      .on("error", reject)
      .on("end", () => {
        try {
          resolve(text + decoder.decode());
        } catch {
          reject(new Error("EPUB内の文字コードを読み込めません"));
        }
      })
      .resume();
  });
}

function rejectUnsafeXmlDeclarations(source: string): void {
  // Block XML entity expansion declarations (e.g. Billion Laughs / external entities).
  if (/<!ENTITY\b/i.test(source))
    throw new Error("EPUBに非対応のXML宣言が含まれています");
}

function parseXml(source: string): Document {
  rejectUnsafeXmlDeclarations(source);
  const document = new DOMParser().parseFromString(source, "application/xml");
  if (document.querySelector("parsererror"))
    throw new Error("EPUBのXMLを解析できません");
  return document;
}

function childElements(element: Element, localName: string): Element[] {
  return Array.from(element.children).filter(
    (child) => child.localName === localName
  );
}

function safePath(base: string, href: string): string {
  const path = decodeURIComponent(href.split("#")[0]);
  if (
    !path ||
    path.startsWith("/") ||
    path.includes("\\") ||
    /^[a-z]+:/i.test(path)
  ) {
    throw new Error("EPUB内に不正な参照があります");
  }
  const segments: string[] = [];
  for (const segment of `${base}${path}`.split("/")) {
    if (segment === "..") {
      if (!segments.length) throw new Error("EPUB内に不正な参照があります");
      segments.pop();
    } else if (segment && segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

function paragraphs(
  source: string
): { kind: "heading" | "paragraph"; text: string }[] {
  rejectUnsafeXmlDeclarations(source);
  const doc = new DOMParser().parseFromString(source, "application/xhtml+xml");
  if (doc.querySelector("parsererror"))
    throw new Error("本文のXHTMLを解析できません");
  const body = doc.getElementsByTagName("body")[0];
  if (!body) return [];
  for (const nonContent of Array.from(
    body.querySelectorAll("script,style,noscript")
  )) {
    nonContent.remove();
  }
  const selected = Array.from(
    body.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,blockquote")
  )
    .filter(
      (element) => !element.querySelector("h1,h2,h3,h4,h5,h6,p,li,blockquote")
    )
    .map((element) => ({
      kind: /^h[1-6]$/.test(element.localName)
        ? ("heading" as const)
        : ("paragraph" as const),
      text: (element.textContent ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .normalize("NFC"),
    }))
    .filter((item) => item.text);
  if (selected.length) return selected;
  const text = (body.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .normalize("NFC");
  return text ? [{ kind: "paragraph", text }] : [];
}

export async function importEpub(file: File): Promise<BookDocument> {
  if (file.size > MAX_FILE_BYTES)
    throw new Error("20MB以下のEPUBを選んでください");
  const bytes = await file.arrayBuffer();
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files);
  if (names.length > MAX_ENTRIES)
    throw new Error("EPUB内のファイル数が多すぎます");
  const declaredSize = Object.values(zip.files).reduce((sum, entry) => {
    const data = entry as JSZip.JSZipObject & {
      _data?: { uncompressedSize?: number };
    };
    return sum + (data._data?.uncompressedSize ?? 0);
  }, 0);
  if (declaredSize > MAX_TOTAL_EXPANDED_BYTES)
    throw new Error("EPUBの展開サイズが大きすぎます");
  if (zip.file("META-INF/encryption.xml")) {
    throw new Error("暗号化されたEPUBには対応していません");
  }
  const budget = { remaining: MAX_TOTAL_EXPANDED_BYTES };
  const container = zip.file("META-INF/container.xml");
  if (!container) throw new Error("EPUBの目次情報がありません");
  const containerXml = parseXml(await readText(container, 100_000, budget));
  const root = Array.from(containerXml.getElementsByTagName("rootfile"))[0];
  const opfPath = root?.getAttribute("full-path");
  if (!opfPath) throw new Error("EPUBの書籍情報がありません");
  const opf = zip.file(safePath("", opfPath));
  if (!opf) throw new Error("EPUBの書籍情報を開けません");
  const packageXml = parseXml(await readText(opf, 1_000_000, budget));
  const rawTitle =
    Array.from(packageXml.getElementsByTagName("*"))
      .find((element) => element.localName === "title")
      ?.textContent?.trim() || file.name;
  const sanitizedTitle = Array.from(rawTitle, (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f ? " " : ch;
  })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  const title =
    Array.from(sanitizedTitle).slice(0, MAX_TITLE_CHARS).join("") ||
    "無題のEPUB";
  const manifest = Array.from(packageXml.getElementsByTagName("*")).find(
    (element) => element.localName === "manifest"
  );
  const spine = Array.from(packageXml.getElementsByTagName("*")).find(
    (element) => element.localName === "spine"
  );
  if (!manifest || !spine) throw new Error("EPUBの本文順序がありません");
  const items = new Map(
    childElements(manifest, "item").map((item) => [
      item.getAttribute("id"),
      item,
    ])
  );
  const base = opfPath.includes("/")
    ? opfPath.slice(0, opfPath.lastIndexOf("/") + 1)
    : "";
  // Not the bare ArrayBuffer: Node's WebCrypto can reject it under jsdom.
  const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  const documentId = Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const book: BookDocument = {
    schemaVersion: 1,
    documentId,
    revisionId: documentId,
    title,
    language: "ja",
    sourceKind: "epub",
    coverage: "unknown",
    units: [],
    blocks: [],
  };
  let total = 0;
  const references = childElements(spine, "itemref");
  if (references.length > MAX_ENTRIES)
    throw new Error("EPUB内の章が多すぎます");
  for (const reference of references) {
    if (reference.getAttribute("linear") === "no") continue;
    const item = items.get(reference.getAttribute("idref"));
    if (
      !item ||
      !["application/xhtml+xml", "text/html"].includes(
        item.getAttribute("media-type") ?? ""
      )
    ) {
      throw new Error("未対応の本文形式があります");
    }
    const href = safePath(base, item.getAttribute("href") ?? "");
    const entry = zip.file(href);
    if (!entry) throw new Error(`本文ファイルが見つかりません: ${href}`);
    const unitId = `u${book.units.length + 1}`;
    book.units.push({
      id: unitId,
      ordinal: book.units.length + 1,
      epubHref: href,
    });
    const chapter = await readText(entry, MAX_CHAPTER_BYTES, budget);
    for (const part of paragraphs(chapter)) {
      total += Array.from(part.text).length;
      if (total > MAX_BOOK_CHARS || book.blocks.length >= MAX_BLOCKS)
        throw new Error("本文が大きすぎます");
      book.blocks.push({
        id: `b${book.blocks.length + 1}`,
        kind: part.kind,
        canonicalText: part.text,
        sourceSpans: [
          { unitId, startCp: 0, endCp: Array.from(part.text).length },
        ],
        quality: "unreviewed",
      });
    }
  }
  if (!book.blocks.length) throw new Error("読める本文がありません");
  return book;
}

export function readingText(book: BookDocument): string {
  return book.blocks.map(blockText).join(" ");
}
