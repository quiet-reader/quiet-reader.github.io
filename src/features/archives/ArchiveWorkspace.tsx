import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type FormEvent } from "react";
import { createArchiveService, normalizeDomain, sourceFromHtml } from "@/application/archives/archiveService";
import type { ArchiveDraft, ArchiveEntryStatus, ArchiveRecord } from "@/domain/archives/contracts";
import { legacyItemRepository } from "@/infrastructure/persistence/legacyDatabase";

const service = createArchiveService(legacyItemRepository);
const emptyDraft: ArchiveDraft = { title: "", sourceUrl: "", description: "", notes: "", authorNames: "", tags: "", status: "not-downloaded", imageDataUrl: "", imageName: "" };
type Filter = "all" | "downloaded" | "not-downloaded";

function fileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Unable to read image."));
    reader.onerror = () => reject(new Error("Unable to read image."));
    reader.readAsDataURL(file);
  });
}
function saveJson(filename: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = filename; anchor.click();
  URL.revokeObjectURL(url);
}
function Icon({ children }: { children: string }) { return <span className="archive-icon" aria-hidden="true">{children}</span>; }

export function ArchiveWorkspace() {
  const [archives, setArchives] = useState<ArchiveRecord[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [authorFilter, setAuthorFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState<ArchiveDraft>(emptyDraft);
  const [showComposer, setShowComposer] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const selected = archives.find((item) => item.id === selectedId) ?? null;

  async function refresh(preferredId?: string) {
    const items = await service.list();
    setArchives(items);
    const nextId = preferredId && items.some((item) => item.id === preferredId) ? preferredId : selectedId && items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id ?? "";
    setSelectedId(nextId);
  }
  useEffect(() => { void refresh().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Unable to load archives.")); }, []);

  const visibleEntries = useMemo(() => {
    if (!selected) return [];
    const needle = query.trim().toLocaleLowerCase();
    return selected.entries.filter((entry) => {
      if (statusFilter !== "all" && entry.status !== statusFilter) return false;
      if (authorFilter !== "all" && !entry.authorIds.includes(authorFilter)) return false;
      if (!needle) return true;
      const authorNames = selected.authors.filter((author) => entry.authorIds.includes(author.id)).map((author) => author.name).join(" ");
      return [entry.title, entry.description, entry.notes, entry.sourceUrl, entry.sourceDomain, entry.tags.join(" "), authorNames].join(" ").toLocaleLowerCase().includes(needle);
    });
  }, [selected, query, authorFilter, statusFilter]);

  function updateDraft(key: Exclude<keyof ArchiveDraft, "status">, value: string) { setDraft((current) => ({ ...current, [key]: value })); }
  async function createArchive() {
    const name = window.prompt("Name this archive (for example, Pixiv):");
    if (!name?.trim()) return;
    try { const archive = await service.create(name, ""); await refresh(archive.id); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to create archive."); }
  }
  async function renameArchive() {
    if (!selected) return;
    const name = window.prompt("Rename archive:", selected.name);
    if (!name?.trim()) return;
    try { await service.rename(selected.id, name); await refresh(selected.id); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to rename archive."); }
  }
  async function toggleLock() {
    if (!selected) return;
    try { await service.setLocked(selected.id, !selected.locked); await refresh(selected.id); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to update archive."); }
  }
  async function deleteArchive() {
    if (!selected || !window.confirm("Delete this archive and all its entries? This cannot be undone.")) return;
    try { await service.remove(selected.id); await refresh(); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to delete archive."); }
  }
  async function selectImage(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) { setError("Choose an image file."); return; }
    try { updateDraft("imageDataUrl", await fileAsDataUrl(file)); updateDraft("imageName", file.name); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to read image."); }
  }
  async function handlePaste(event: ClipboardEvent<HTMLElement>) {
    const image = [...event.clipboardData.items].find((item) => item.type.startsWith("image/"));
    if (image) {
      const file = image.getAsFile();
      if (file) await selectImage(file);
      setShowComposer(true);
      return;
    }
    const html = event.clipboardData.getData("text/html");
    const text = event.clipboardData.getData("text/plain").trim();
    if (html) {
      const metadata = sourceFromHtml(html);
      const source = metadata.url || text;
      const domain = normalizeDomain(source);
      setDraft((current) => ({ ...current, sourceUrl: source, title: metadata.title || current.title, description: metadata.description || current.description, authorNames: metadata.author || current.authorNames, tags: metadata.tags.join(", ") || current.tags }));
      if (domain) {
        const archive = await service.findOrCreateForSource(domain);
        if (archive) await refresh(archive.id);
      }
      setShowComposer(true);
      return;
    }
    if (text) await handlePastedText(text);
  }
  async function handlePastedText(text: string) {
    const match = text.match(/https?:\/\/[^\s<>"']+/i);
    const source = match?.[0] ?? "";
    if (source) {
      const domain = normalizeDomain(source);
      setDraft((current) => ({ ...current, sourceUrl: source, title: current.title || source }));
      const archive = await service.findOrCreateForSource(domain);
      if (archive) await refresh(archive.id);
    } else {
      setDraft((current) => ({ ...current, notes: current.notes ? current.notes + "\n" + text : text }));
    }
    setShowComposer(true);
  }
  async function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) { setError("Create or select an archive first."); return; }
    setBusy(true); setError("");
    try {
      const updated = await service.addEntry(selected.id, draft);
      await refresh(updated.id); setDraft(emptyDraft); setShowComposer(false);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to save entry."); }
    finally { setBusy(false); }
  }
  async function toggleDownloaded(entryId: string, downloaded: boolean) {
    if (!selected) return;
    try { await service.updateEntry(selected.id, entryId, { status: downloaded ? "downloaded" : "not-downloaded" }); await refresh(selected.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to update entry."); }
  }
  async function deleteEntry(entryId: string) {
    if (!selected || !window.confirm("Delete this archive entry?")) return;
    try { await service.removeEntry(selected.id, entryId); await refresh(selected.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to delete entry."); }
  }
  async function manageAuthors() {
    if (!selected || selected.authors.length === 0) { window.alert("Add an author when creating an entry first."); return; }
    const list = selected.authors.map((author, index) => (index + 1) + ". " + author.name).join("\n");
    const choice = window.prompt("Enter the author number to rename:\n" + list);
    if (choice === null) return;
    const index = Number(choice) - 1;
    const author = selected.authors[index];
    if (!author) { setError("That author number does not exist."); return; }
    const name = window.prompt("New author name:", author.name);
    if (!name?.trim()) return;
    try { await service.renameAuthor(selected.id, author.id, name); await refresh(selected.id); setError(""); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to rename author."); }
  }
  async function editEntry(entryId: string) {
    if (!selected) return;
    const entry = selected.entries.find((item) => item.id === entryId);
    if (!entry) return;
    const title = window.prompt("Entry title:", entry.title);
    if (title === null) return;
    const description = window.prompt("Description:", entry.description);
    if (description === null) return;
    const notes = window.prompt("Notes:", entry.notes);
    if (notes === null) return;
    try { await service.updateEntry(selected.id, entryId, { title, description, notes }); await refresh(selected.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to update entry."); }
  }
  async function exportArchives() {
    try { const all = await service.list(); saveJson("quiet-reader-archives.json", service.exportBundle(all)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to export archives."); }
  }
  async function importArchives(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = "";
    if (!file) return;
    try { const imported = await service.importBundle(JSON.parse(await file.text()) as unknown); await refresh(); setError(""); window.alert("Imported " + imported + " archive(s)."); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to import archive backup."); }
  }

  return (
    <section className="archive-workspace" onPaste={(event) => { void handlePaste(event).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : "Unable to process pasted content.")); }}>
      <header className="archive-heading">
        <div><p className="eyebrow"><i /> LOCAL COLLECTIONS</p><h1>Archive <span>library.</span></h1><p className="archive-subtitle">Keep artwork, source links, creators and notes organized on this device.</p></div>
        <div className="archive-heading-actions"><button type="button" className="archive-button" onClick={() => importRef.current?.click()}>Import backup</button><button type="button" className="archive-button" onClick={() => void exportArchives()}>Export backup</button><button type="button" className="archive-button archive-primary" onClick={() => void createArchive()}>＋ New archive</button><input ref={importRef} type="file" accept="application/json,.json" hidden onChange={(event) => void importArchives(event)} /></div>
      </header>
      {error && <p className="archive-error" role="alert">{error}</p>}
      <div className="archive-layout">
        <aside className="archive-sidebar">
          <div className="archive-sidebar-title"><span>YOUR ARCHIVES</span><button type="button" aria-label="Create archive" onClick={() => void createArchive()}>＋</button></div>
          {archives.map((archive) => <button type="button" key={archive.id} className={"archive-list-item" + (archive.id === selectedId ? " selected" : "")} onClick={() => { setSelectedId(archive.id); setAuthorFilter("all"); setQuery(""); }}><span className="archive-list-name">{archive.name}</span><span className="archive-list-count">{archive.entries.length}</span>{archive.locked && <span title="Locked">⌑</span>}</button>)}
          {!archives.length && <p className="archive-muted">No archives yet. Create one to begin.</p>}
          <div className="archive-sidebar-foot"><span>{archives.length} archives</span><span>{archives.reduce((sum, archive) => sum + archive.entries.length, 0)} entries</span></div>
        </aside>
        <div className="archive-main">
          {selected ? <>
            <div className="archive-toolbar"><div><p className="archive-kicker">{selected.domain || "PERSONAL ARCHIVE"}</p><h2>{selected.name} {selected.locked && <small>LOCKED</small>}</h2><p className="archive-muted">{selected.entries.length} entries · {selected.authors.length} authors</p></div><div className="archive-actions"><button type="button" className="archive-button" onClick={() => void manageAuthors()} disabled={selected.locked}>Authors</button><button type="button" className="archive-button" onClick={() => void renameArchive()} disabled={selected.locked}>Rename</button><button type="button" className="archive-button" onClick={() => void toggleLock()}>{selected.locked ? "Unlock" : "Lock"}</button><button type="button" className="archive-button archive-danger" onClick={() => void deleteArchive()} disabled={selected.locked}>Delete</button></div></div>
            <div className="archive-controls"><input aria-label="Search archive" placeholder="Search title, author, tags, notes…" value={query} onChange={(event) => setQuery(event.target.value)} /><select aria-label="Filter by author" value={authorFilter} onChange={(event) => setAuthorFilter(event.target.value)}><option value="all">All authors</option>{selected.authors.map((author) => <option key={author.id} value={author.id}>{author.name}</option>)}</select><select aria-label="Filter by download status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as Filter)}><option value="all">All statuses</option><option value="downloaded">Downloaded</option><option value="not-downloaded">Not downloaded</option></select><button type="button" className="archive-button archive-primary" onClick={() => { setDraft(emptyDraft); setShowComposer((value) => !value); }} disabled={selected.locked}>＋ Add entry</button></div>
            {showComposer && <form className="archive-composer" onSubmit={(event) => void saveEntry(event)}><div className="archive-composer-title"><h3>New archive entry</h3><button type="button" onClick={() => setShowComposer(false)}>×</button></div><div className="archive-form-grid"><label>Title<input value={draft.title} onChange={(event) => updateDraft("title", event.target.value)} placeholder="Artwork or post title" /></label><label>Source URL<input type="url" value={draft.sourceUrl} onChange={(event) => updateDraft("sourceUrl", event.target.value)} placeholder="https://…" /></label><label>Authors / creators<input value={draft.authorNames} onChange={(event) => updateDraft("authorNames", event.target.value)} placeholder="Comma-separated names" /></label><label>Tags<input value={draft.tags} onChange={(event) => updateDraft("tags", event.target.value)} placeholder="Comma-separated tags" /></label><label className="archive-wide">Description<textarea rows={2} value={draft.description} onChange={(event) => updateDraft("description", event.target.value)} /></label><label className="archive-wide">Notes<textarea rows={2} value={draft.notes} onChange={(event) => updateDraft("notes", event.target.value)} /></label></div><div className="archive-composer-footer"><input ref={fileRef} type="file" accept="image/*" hidden onChange={(event) => void selectImage(event.target.files?.[0])} /><button type="button" className="archive-button" onClick={() => fileRef.current?.click()}>＋ Attach image</button><span className="archive-muted">{draft.imageName || (draft.imageDataUrl ? "Image attached" : "No image attached")}</span><select aria-label="Entry download status" value={draft.status} onChange={(event) => setDraft((current) => ({ ...current, status: event.target.value as ArchiveEntryStatus }))}><option value="not-downloaded">Not downloaded</option><option value="downloaded">Downloaded</option></select><button type="submit" className="archive-button archive-primary" disabled={busy}>{busy ? "Saving…" : "Save entry"}</button></div></form>}
            <div className="archive-entry-heading"><h3>Entries</h3><span>{visibleEntries.length} shown</span></div>
            {visibleEntries.length ? <div className="archive-entry-grid">{visibleEntries.map((entry) => <article className="archive-entry-card" key={entry.id}>{entry.imageDataUrl ? <img className="archive-entry-image" src={entry.imageDataUrl} alt={entry.title} /> : <div className="archive-entry-placeholder"><Icon>▧</Icon><span>NO IMAGE</span></div>}<div className="archive-entry-body"><div className="archive-entry-title"><h4>{entry.title}</h4><label className="archive-status"><input type="checkbox" checked={entry.status === "downloaded"} disabled={selected.locked} onChange={(event) => void toggleDownloaded(entry.id, event.target.checked)} /> Downloaded</label></div>{entry.sourceUrl && <a className="archive-source" href={entry.sourceUrl} target="_blank" rel="noreferrer">{entry.sourceDomain || entry.sourceUrl}</a>}{entry.description && <p>{entry.description}</p>}{entry.notes && <p className="archive-entry-notes">{entry.notes}</p>}<div className="archive-tags">{entry.tags.map((tag) => <span key={tag}>{tag}</span>)}</div><div className="archive-entry-footer"><span>{selected.authors.filter((author) => entry.authorIds.includes(author.id)).map((author) => author.name).join(", ") || "No author linked"}</span><div><button type="button" onClick={() => void editEntry(entry.id)} disabled={selected.locked}>Edit</button><button type="button" className="archive-danger-text" onClick={() => void deleteEntry(entry.id)} disabled={selected.locked}>Delete</button></div></div></div></article>)}</div> : <div className="archive-empty"><Icon>▣</Icon><h3>{selected.entries.length ? "No matching entries" : "This archive is empty"}</h3><p>Paste a URL, HTML metadata or image here, or add an entry manually.</p><button type="button" className="archive-button archive-primary" onClick={() => setShowComposer(true)} disabled={selected.locked}>＋ Add first entry</button></div>}
          </> : <div className="archive-empty"><Icon>▣</Icon><h3>Create your first archive</h3><p>Archives are grouped by source, such as Pixiv, ArtStation or a personal collection.</p><button type="button" className="archive-button archive-primary" onClick={() => void createArchive()}>＋ New archive</button></div>}
        </div>
      </div>
      <p className="archive-footnote">Archive records and attached images are stored locally in Quiet Reader’s existing IndexedDB database. Export an archive backup before clearing browser data. Paste an image, URL or copied webpage content anywhere in this workspace.</p>
    </section>
  );
}
