import type { ArchiveAuthor, ArchiveBundle, ArchiveDraft, ArchiveEntry, ArchiveRecord } from "@/domain/archives/contracts";
import type { LegacyItemRepository, LegacyLibraryRecord } from "@/infrastructure/persistence/legacyDatabase";

const ARCHIVE_PREFIX = "archive:";
const BUNDLE_FORMAT = "QuietReaderArchive" as const;
const nowIso = () => new Date().toISOString();
const makeId = (prefix: string) => globalThis.crypto?.randomUUID?.() ?? prefix + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);

export function normalizeDomain(value: string): string {
  const candidate = value.trim();
  if (!candidate) return "";
  try {
    const url = new URL(candidate.includes("://") ? candidate : "https://" + candidate);
    return url.hostname.toLocaleLowerCase().replace(/^www\./, "");
  } catch { return ""; }
}

export function sourceFromHtml(html: string): { url: string; title: string; description: string; author: string; tags: string[] } {
  if (typeof DOMParser === "undefined") return { url: "", title: "", description: "", author: "", tags: [] };
  const doc = new DOMParser().parseFromString(html, "text/html");
  const meta = (...selectors: string[]) => {
    for (const selector of selectors) {
      const value = doc.querySelector<HTMLMetaElement>(selector)?.content?.trim();
      if (value) return value;
    }
    return "";
  };
  const url = meta('meta[property="og:url"]', 'meta[name="twitter:url"]') || doc.querySelector<HTMLAnchorElement>('link[rel="canonical"]')?.href || "";
  const title = meta('meta[property="og:title"]', 'meta[name="twitter:title"]') || doc.title || "";
  const description = meta('meta[property="og:description"]', 'meta[name="description"]');
  const author = meta('meta[name="author"]', 'meta[property="article:author"]');
  const tags = meta('meta[name="keywords"]').split(",").map((tag) => tag.trim()).filter(Boolean);
  return { url, title, description, author, tags };
}

function isArchiveRecord(record: LegacyLibraryRecord): record is ArchiveRecord {
  const value = record as Partial<ArchiveRecord>;
  return value.kind === "archive" && value.schemaVersion === 1 &&
    typeof value.name === "string" && Array.isArray(value.entries) && Array.isArray(value.authors);
}
function cleanNames(value: string): string[] {
  return [...new Set(value.split(/[,\n;]/).map((part) => part.trim()).filter(Boolean))];
}
function authorForName(archive: ArchiveRecord, name: string): ArchiveAuthor {
  const existing = archive.authors.find((author) => author.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (existing) return existing;
  const author = { id: makeId("author"), name, aliases: [], notes: "" };
  archive.authors.push(author);
  return author;
}

export function createArchiveService(repository: LegacyItemRepository) {
  async function list(): Promise<ArchiveRecord[]> {
    const records = await repository.getAll();
    return records.filter(isArchiveRecord).sort((a, b) => a.name.localeCompare(b.name));
  }
  async function persist(archive: ArchiveRecord): Promise<ArchiveRecord> {
    archive.updatedAt = nowIso();
    await repository.save(archive);
    return archive;
  }
  return {
    list,
    async create(name: string, domain = ""): Promise<ArchiveRecord> {
      const cleanName = name.trim();
      if (!cleanName) throw new Error("Enter an archive name.");
      const cleanDomain = normalizeDomain(domain);
      const archives = await list();
      if (archives.some((item) => item.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase())) throw new Error("An archive with that name already exists.");
      if (cleanDomain && archives.some((item) => item.domain === cleanDomain)) throw new Error("An archive already exists for this domain.");
      const createdAt = nowIso();
      const archive: ArchiveRecord = { id: ARCHIVE_PREFIX + makeId("id"), kind: "archive", schemaVersion: 1, name: cleanName, domain: cleanDomain, locked: false, createdAt, updatedAt: createdAt, authors: [], entries: [] };
      await repository.save(archive);
      return archive;
    },
    async rename(id: string, name: string): Promise<ArchiveRecord> {
      const archive = (await list()).find((item) => item.id === id);
      if (!archive) throw new Error("Archive not found.");
      if (archive.locked) throw new Error("Unlock this archive before renaming it.");
      const cleanName = name.trim();
      if (!cleanName) throw new Error("Enter an archive name.");
      if ((await list()).some((item) => item.id !== id && item.name.toLocaleLowerCase() === cleanName.toLocaleLowerCase())) throw new Error("An archive with that name already exists.");
      archive.name = cleanName;
      return persist(archive);
    },
    async setLocked(id: string, locked: boolean): Promise<ArchiveRecord> {
      const archive = (await list()).find((item) => item.id === id);
      if (!archive) throw new Error("Archive not found.");
      archive.locked = locked;
      return persist(archive);
    },
    async remove(id: string): Promise<void> {
      const archive = (await list()).find((item) => item.id === id);
      if (!archive) return;
      if (archive.locked) throw new Error("Unlock this archive before deleting it.");
      await repository.delete(id);
    },
    async addEntry(archiveId: string, draft: ArchiveDraft): Promise<ArchiveRecord> {
      const archive = (await list()).find((item) => item.id === archiveId);
      if (!archive) throw new Error("Choose an archive.");
      if (archive.locked) throw new Error("This archive is locked.");
      const sourceDomain = normalizeDomain(draft.sourceUrl);
      const authorIds = cleanNames(draft.authorNames).map((name) => authorForName(archive, name).id);
      const timestamp = nowIso();
      const entry: ArchiveEntry = {
        id: makeId("entry"), createdAt: timestamp, updatedAt: timestamp,
        title: draft.title.trim() || draft.imageName || (sourceDomain ? sourceDomain : "Untitled entry"),
        sourceUrl: draft.sourceUrl.trim(), sourceDomain, imageDataUrl: draft.imageDataUrl,
        imageName: draft.imageName, description: draft.description.trim(), notes: draft.notes,
        authorIds, tags: cleanNames(draft.tags), status: draft.status,
      };
      archive.entries.unshift(entry);
      return persist(archive);
    },
    async updateEntry(archiveId: string, entryId: string, patch: Partial<Pick<ArchiveEntry, "title" | "description" | "notes" | "authorIds" | "tags" | "status">>): Promise<ArchiveRecord> {
      const archive = (await list()).find((item) => item.id === archiveId);
      if (!archive) throw new Error("Archive not found.");
      if (archive.locked) throw new Error("This archive is locked.");
      const entry = archive.entries.find((item) => item.id === entryId);
      if (!entry) throw new Error("Entry not found.");
      Object.assign(entry, patch, { updatedAt: nowIso() });
      return persist(archive);
    },
    async removeEntry(archiveId: string, entryId: string): Promise<ArchiveRecord> {
      const archive = (await list()).find((item) => item.id === archiveId);
      if (!archive) throw new Error("Archive not found.");
      if (archive.locked) throw new Error("This archive is locked.");
      archive.entries = archive.entries.filter((entry) => entry.id !== entryId);
      return persist(archive);
    },
    async renameAuthor(archiveId: string, authorId: string, name: string): Promise<ArchiveRecord> {
      const archive = (await list()).find((item) => item.id === archiveId);
      if (!archive) throw new Error("Archive not found.");
      if (archive.locked) throw new Error("This archive is locked.");
      const author = archive.authors.find((item) => item.id === authorId);
      if (!author) throw new Error("Author not found.");
      const cleanName = name.trim();
      if (!cleanName) throw new Error("Enter an author name.");
      author.name = cleanName;
      return persist(archive);
    },
    async findOrCreateForSource(source: string): Promise<ArchiveRecord | null> {
      const domain = normalizeDomain(source);
      if (!domain) return null;
      const archives = await list();
      const existing = archives.find((archive) => archive.domain === domain);
      if (existing) return existing;
      return this.create(domain, domain);
    },
    exportBundle(archives: ArchiveRecord[]): ArchiveBundle {
      return { format: BUNDLE_FORMAT, version: 1, exportedAt: nowIso(), archives };
    },
    async importBundle(value: unknown): Promise<number> {
      if (!value || typeof value !== "object") throw new Error("This is not a Quiet Reader archive backup.");
      const bundle = value as Partial<ArchiveBundle>;
      if (bundle.format !== BUNDLE_FORMAT || bundle.version !== 1 || !Array.isArray(bundle.archives)) throw new Error("Unsupported archive backup format.");
      const current = await list();
      const byId = new Map(current.map((archive) => [archive.id, archive]));
      let imported = 0;
      for (const candidate of bundle.archives) {
        if (!isArchiveRecord(candidate as LegacyLibraryRecord)) continue;
        const existing = byId.get(candidate.id);
        const safe = { ...candidate, locked: false };
        if (existing) {
          const merged = new Map(existing.entries.map((entry) => [entry.id, entry]));
          for (const entry of safe.entries) merged.set(entry.id, entry);
          safe.entries = [...merged.values()];
          const authors = new Map(existing.authors.map((author) => [author.id, author]));
          for (const author of safe.authors) authors.set(author.id, author);
          safe.authors = [...authors.values()];
        }
        await repository.save(safe);
        imported += 1;
      }
      return imported;
    },
  };
}
