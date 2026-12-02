import { describe, expect, it } from "vitest";
import { createArchiveService, normalizeDomain, sourceFromHtml } from "@/application/archives/archiveService";
import type { LegacyItemRepository, LegacyLibraryRecord } from "@/infrastructure/persistence/legacyDatabase";

function memoryRepository(): LegacyItemRepository {
  const records = new Map<string, LegacyLibraryRecord>();
  return {
    async getAll() { return [...records.values()]; },
    async get(id) { return records.get(id) ?? null; },
    async save(record) { records.set(record.id, structuredClone(record)); },
    async delete(id) { records.delete(id); },
    async saveMany(items) { for (const item of items) records.set(item.id, structuredClone(item)); },
  };
}

describe("archive service", () => {
  it("normalizes source domains and extracts Open Graph metadata", () => {
    expect(normalizeDomain("https://www.pixiv.net/artworks/123")).toBe("pixiv.net");
    expect(normalizeDomain("not a url")).toBe("");
    const metadata = sourceFromHtml('<html><head><title>Fallback</title><meta property="og:url" content="https://www.pixiv.net/artworks/42"><meta property="og:title" content="Artwork"><meta name="author" content="Artist"><meta name="keywords" content="blue, fantasy"></head></html>');
    expect(metadata).toMatchObject({ url: "https://www.pixiv.net/artworks/42", title: "Artwork", author: "Artist", tags: ["blue", "fantasy"] });
  });
  it("creates domain archives, scoped authors and independently tracked entries", async () => {
    const service = createArchiveService(memoryRepository());
    const archive = await service.findOrCreateForSource("https://www.pixiv.net/artworks/1");
    expect(archive?.domain).toBe("pixiv.net");
    const same = await service.findOrCreateForSource("https://pixiv.net/users/2");
    expect(same?.id).toBe(archive?.id);
    const saved = await service.addEntry(archive!.id, {
      title: "Work", sourceUrl: "https://pixiv.net/artworks/1", description: "A description",
      notes: "Personal note", authorNames: "Artist A, Artist B", tags: "blue, fantasy",
      status: "downloaded", imageDataUrl: "data:image/png;base64,AA==", imageName: "work.png",
    });
    expect(saved.entries).toHaveLength(1);
    expect(saved.authors.map((author) => author.name)).toEqual(["Artist A", "Artist B"]);
    expect(saved.entries[0]).toMatchObject({ status: "downloaded", tags: ["blue", "fantasy"], imageName: "work.png" });
    const changed = await service.updateEntry(saved.id, saved.entries[0]!.id, { status: "not-downloaded" });
    expect(changed.entries[0]?.status).toBe("not-downloaded");
  });
  it("prevents changes while locked and supports portable archive backup", async () => {
    const service = createArchiveService(memoryRepository());
    const archive = await service.create("Personal");
    await service.setLocked(archive.id, true);
    await expect(service.addEntry(archive.id, {
      title: "Blocked", sourceUrl: "", description: "", notes: "", authorNames: "", tags: "",
      status: "not-downloaded", imageDataUrl: "", imageName: "",
    })).rejects.toThrow("locked");
    await service.setLocked(archive.id, false);
    const bundle = service.exportBundle(await service.list());
    expect(await service.importBundle(bundle)).toBe(1);
    expect((await service.list())[0]?.name).toBe("Personal");
  });
});
