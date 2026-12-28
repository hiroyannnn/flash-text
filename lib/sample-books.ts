import type { BookDocument } from "./book";

export type SampleBookId = "hashire-melos" | "flash-text-guide";

export type SampleBookEntry = {
  id: SampleBookId;
  documentId: string;
  title: string;
  subtitle: string;
};

export const SAMPLE_BOOK_CATALOG: readonly SampleBookEntry[] = [
  {
    id: "hashire-melos",
    documentId:
      "fbd40c45385ab9fc45b7ad1070af2b972b28960b0b35d8ce6c2a1ee00db78329",
    title: "走れメロス（太宰治）",
    subtitle: "青空文庫・著作権切れ（約1万字）",
  },
  {
    id: "flash-text-guide",
    documentId:
      "9084dcad7ce0f24284930986aaae4622f8815f70a4b393490e57bf424ff81e0d",
    title: "Flash Text 使い方ガイド",
    subtitle: "5章構成・目次/既読管理の確認用",
  },
];

export async function loadSampleBook(id: SampleBookId): Promise<BookDocument> {
  const { SAMPLE_BOOK_DOCUMENTS } = await import("./sample-books-data");
  return SAMPLE_BOOK_DOCUMENTS[id]();
}
