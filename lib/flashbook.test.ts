import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { bookChunks } from "./book";
import { importFlashbook } from "./flashbook";

function sampleImageBytes(
  ext: string,
  width = 100,
  height = 200,
  salt = 1
): Uint8Array {
  if (ext === "png") {
    const buf = new Uint8Array(25);
    buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    // IHDR length = 13
    buf.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
    const view = new DataView(buf.buffer);
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
    buf[24] = salt & 0xff;
    return buf;
  }
  if (ext === "jpg" || ext === "jpeg") {
    // Minimal SOI + SOF0 segment with valid height/width + trailing salt byte
    const buf = new Uint8Array(14);
    buf.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x09, 0x08], 0);
    const view = new DataView(buf.buffer);
    view.setUint16(7, height, false);
    view.setUint16(9, width, false);
    buf[11] = 1;
    buf[12] = salt & 0xff;
    buf[13] = 0xd9;
    return buf;
  }
  // Minimal VP8X (non-animated) WebP header (30 bytes)
  const buf = new Uint8Array(31);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  buf.set([0x16, 0x00, 0x00, 0x00], 4);
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  buf.set([0x0a, 0x00, 0x00, 0x00], 16);
  buf[20] = 0x00; // non-animated flags
  const w = width - 1;
  const h = height - 1;
  buf[24] = w & 0xff;
  buf[25] = (w >> 8) & 0xff;
  buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff;
  buf[28] = (h >> 8) & 0xff;
  buf[29] = (h >> 16) & 0xff;
  buf[30] = salt & 0xff;
  return buf;
}

async function fixture({
  duplicateBlock = false,
  schemaVersion = 1,
}: { duplicateBlock?: boolean; schemaVersion?: number } = {}): Promise<File> {
  const zip = new JSZip();
  const image = sampleImageBytes("png", 100, 200, 1);
  const digest = await crypto.subtle.digest("SHA-256", image);
  const sha = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  zip.file("assets/pages/000001.png", image);
  zip.file(
    "book.json",
    JSON.stringify({
      schemaVersion,
      documentId: sha,
      revisionId: sha,
      title: "試験",
      language: "ja",
      sourceKind: "kindle-capture",
      coverage: "partial",
      units: [
        {
          id: "u1",
          ordinal: 1,
          imagePath: "assets/pages/000001.png",
          imageSha256: sha,
          widthPx: 100,
          heightPx: 200,
        },
      ],
      blocks: [
        {
          id: "b1",
          kind: "paragraph",
          canonicalText: "あいうえお",
          quality: "unreviewed",
          sourceSpans: [{ unitId: "u1", startCp: 0, endCp: 5 }],
        },
        { id: "b2", kind: "review", reason: "table", sourceUnitIds: ["u1"] },
        {
          id: duplicateBlock ? "b2" : "b3",
          kind: "paragraph",
          canonicalText: "続きです",
          quality: "unreviewed",
          sourceSpans: [{ unitId: "u1", startCp: 0, endCp: 4 }],
        },
      ],
    })
  );
  const bytes = await zip.generateAsync({ type: "uint8array" });
  return {
    name: "test.flashbook.zip",
    size: bytes.length,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as File;
}

describe("flashbook import", () => {
  it("rejects an unsupported manifest version", async () => {
    await expect(
      importFlashbook(await fixture({ schemaVersion: 2 }))
    ).rejects.toThrow(/本文形式/);
  });

  it("rejects duplicate block IDs that would make bookmarks ambiguous", async () => {
    await expect(
      importFlashbook(await fixture({ duplicateBlock: true }))
    ).rejects.toThrow(/参照位置/);
  });
  it("checks image integrity and stops at review blocks", async () => {
    const { book, images } = await importFlashbook(await fixture());
    expect(images).toHaveLength(1);
    const chunks = bookChunks(book, 3);
    expect(chunks.map((chunk) => chunk.review ?? false)).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    expect(chunks[2].blockId).toBe("b2");
  });
});

type UnitImage = {
  extension?: string;
  imagePath?: string;
  rawBytes?: Uint8Array;
  omitSha?: boolean;
  omitPath?: boolean;
  omitFile?: boolean;
};

/** A book with one paragraph per unit. Only units listed in `images` carry a source image. */
async function fullBook({
  unitCount = 3,
  images = {},
  reviewUnitIds = [],
  coverage = "full-user-confirmed",
  unitExtras = {},
  extraFiles = 0,
}: {
  unitCount?: number;
  images?: Record<number, UnitImage>;
  reviewUnitIds?: string[];
  coverage?: string;
  unitExtras?: Record<string, unknown>;
  extraFiles?: number;
} = {}): Promise<File> {
  const zip = new JSZip();
  const units: Record<string, unknown>[] = [];
  for (let ordinal = 1; ordinal <= unitCount; ordinal++) {
    const unit: Record<string, unknown> = {
      id: `u${ordinal}`,
      ordinal,
      ...unitExtras,
    };
    const image = images[ordinal];
    if (image) {
      const ext = image.extension ?? "webp";
      const bytes = image.rawBytes ?? sampleImageBytes(ext, 100, 200, ordinal % 256);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const path =
        image.imagePath ??
        `assets/pages/${String(ordinal).padStart(6, "0")}.${ext}`;
      if (!image.omitPath) unit.imagePath = path;
      if (!image.omitSha)
        unit.imageSha256 = Array.from(new Uint8Array(digest))
          .map((byte) => byte.toString(16).padStart(2, "0"))
          .join("");
      if (!image.omitFile) zip.file(path, bytes);
    }
    units.push(unit);
  }
  for (let index = 0; index < extraFiles; index++)
    zip.file(`extra/${index}`, "", { createFolders: false });
  zip.file(
    "book.json",
    JSON.stringify({
      schemaVersion: 1,
      documentId: "a".repeat(64),
      revisionId: "b".repeat(64),
      title: "一冊",
      language: "ja",
      sourceKind: "kindle-capture",
      coverage,
      units,
      blocks: [
        ...units.map((unit, index) => ({
          id: `b${index + 1}`,
          kind: "paragraph",
          canonicalText: "本文です",
          quality: "unreviewed",
          sourceSpans: [{ unitId: unit.id, startCp: 0, endCp: 4 }],
        })),
        ...(reviewUnitIds.length
          ? [
              {
                id: "review",
                kind: "review",
                reason: "figure",
                sourceUnitIds: reviewUnitIds,
              },
            ]
          : []),
      ],
    })
  );
  const bytes = await zip.generateAsync({ type: "uint8array" });
  return {
    name: "full.flashbook.zip",
    size: bytes.length,
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  } as File;
}

describe("full-book lightweight import", () => {
  it("reads a book of more than 20 units and loads only the images it declares", async () => {
    const { book, images } = await importFlashbook(
      await fullBook({
        unitCount: 300,
        images: {
          2: { extension: "webp" },
          5: { extension: "jpg" },
          7: { extension: "jpeg" },
          9: { extension: "png" },
        },
        reviewUnitIds: ["u2", "u5"],
      })
    );
    expect(book.coverage).toBe("full-user-confirmed");
    expect(book.units).toHaveLength(300);
    expect(book.units[0].imagePath).toBeUndefined();
    expect(images.map(({ unitId, blob }) => [unitId, blob.type])).toEqual([
      ["u2", "image/webp"],
      ["u5", "image/jpeg"],
      ["u7", "image/jpeg"],
      ["u9", "image/png"],
    ]);
  });

  it("accepts a text-only book of 2000 units and rejects one more", async () => {
    const { book, images } = await importFlashbook(
      await fullBook({ unitCount: 2000, coverage: "unknown" })
    );
    expect(book.units).toHaveLength(2000);
    expect(images).toEqual([]);
    await expect(
      importFlashbook(await fullBook({ unitCount: 2001 }))
    ).rejects.toThrow(/本文形式/);
  });

  it("accepts 2001 archive entries and rejects one more", async () => {
    await expect(
      importFlashbook(await fullBook({ extraFiles: 2000 }))
    ).resolves.toBeDefined();
    await expect(
      importFlashbook(await fullBook({ extraFiles: 2001 }))
    ).rejects.toThrow(/構成/);
  });

  it.each([
    ["the hash is missing", { images: { 1: { omitSha: true } } }],
    ["the path is missing", { images: { 1: { omitPath: true } } }],
    ["the image type is unsupported", { images: { 1: { extension: "gif" } } }],
    [
      "the path leaves the page folder",
      { images: { 1: { imagePath: "assets/other/000001.png" } } },
    ],
    ["the coverage is unknown to the schema", { coverage: "complete" }],
    ["a pixel size is zero", { unitExtras: { widthPx: 0 } }],
    ["a pixel size is fractional", { unitExtras: { heightPx: 1.5 } }],
  ])("rejects the manifest when %s", async (_, options) => {
    await expect(importFlashbook(await fullBook(options))).rejects.toThrow(
      /本文形式/
    );
  });

  it("rejects a review block when any of its units has no image", async () => {
    await expect(
      importFlashbook(
        await fullBook({ images: { 1: {} }, reviewUnitIds: ["u1", "u2"] })
      )
    ).rejects.toThrow(/確認用の元画像/);
  });

  it("rejects a declared image that is absent from the archive", async () => {
    await expect(
      importFlashbook(
        await fullBook({
          images: { 1: { omitFile: true } },
          reviewUnitIds: ["u1"],
        })
      )
    ).rejects.toThrow(/元画像が見つかりません/);
  });

  it("rejects an image named after another unit", async () => {
    await expect(
      importFlashbook(
        await fullBook({
          images: { 2: { imagePath: "assets/pages/000001.webp" } },
        })
      )
    ).rejects.toThrow(/順序/);
  });

  it("rejects spoofed image bytes (e.g. SVG disguised as .png)", async () => {
    const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>");
    await expect(
      importFlashbook(
        await fullBook({
          images: { 1: { extension: "png", rawBytes: svg } },
          reviewUnitIds: ["u1"],
        })
      )
    ).rejects.toThrow(/形式が不正/);
  });

  it("rejects decompression pixel bombs (>16MP) and mismatched declared dimensions", async () => {
    const bomb = sampleImageBytes("png", 5000, 5000, 1);
    await expect(
      importFlashbook(
        await fullBook({
          images: { 1: { extension: "png", rawBytes: bomb } },
          reviewUnitIds: ["u1"],
        })
      )
    ).rejects.toThrow(/解像度が大きすぎます/);

    const valid = sampleImageBytes("png", 100, 200, 1);
    await expect(
      importFlashbook(
        await fullBook({
          images: { 1: { extension: "png", rawBytes: valid } },
          unitExtras: { widthPx: 999, heightPx: 200 },
          reviewUnitIds: ["u1"],
        })
      )
    ).rejects.toThrow(/寸法が一致しません/);

    // Animated WebP (VP8X animation bit 0x02) must be rejected.
    const animated = sampleImageBytes("webp", 100, 200, 1);
    animated[20] = 0x02;
    await expect(
      importFlashbook(
        await fullBook({
          images: { 1: { extension: "webp", rawBytes: animated } },
          reviewUnitIds: ["u1"],
        })
      )
    ).rejects.toThrow(/形式が不正/);
  });

  it("rejects malformed book.json with a safe user-facing error", async () => {
    const zip = new JSZip();
    zip.file("book.json", "{not valid json");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const file = {
      name: "broken.flashbook.zip",
      size: bytes.length,
      arrayBuffer: async () =>
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    } as File;
    await expect(importFlashbook(file)).rejects.toThrow(/本文形式が不正/);
  });
});
