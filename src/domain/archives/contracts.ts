import type { LegacyLibraryRecord } from "@/infrastructure/persistence/legacyDatabase";

export type ArchiveEntryStatus = "downloaded" | "not-downloaded";
export interface ArchiveAuthor { id: string; name: string; aliases: string[]; notes: string; }
export interface ArchiveEntry {
  id: string;
  createdAt: string;
  updatedAt: string;
  title: string;
  sourceUrl: string;
  sourceDomain: string;
  imageDataUrl: string;
  imageName: string;
  description: string;
  notes: string;
  authorIds: string[];
  tags: string[];
  status: ArchiveEntryStatus;
}
export interface ArchiveRecord extends LegacyLibraryRecord {
  kind: "archive";
  schemaVersion: 1;
  name: string;
  domain: string;
  locked: boolean;
  createdAt: string;
  updatedAt: string;
  authors: ArchiveAuthor[];
  entries: ArchiveEntry[];
}
export interface ArchiveDraft {
  title: string;
  sourceUrl: string;
  description: string;
  notes: string;
  authorNames: string;
  tags: string;
  status: ArchiveEntryStatus;
  imageDataUrl: string;
  imageName: string;
}
export interface ArchiveBundle {
  format: "QuietReaderArchive";
  version: 1;
  exportedAt: string;
  archives: ArchiveRecord[];
}
