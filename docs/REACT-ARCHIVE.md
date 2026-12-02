# React Archive feature

The Archive feature is implemented as a React + TypeScript feature under \`src/features/archives\`. It does not add a JavaScript module or modify the legacy \`js/app.js\` entry point.

## Integration boundary

- UI: \`ArchiveWorkspace.tsx\`
- Public feature API: \`src/features/archives/index.ts\`
- Domain contracts: \`src/domain/archives/contracts.ts\`
- Persistence/service: \`src/application/archives/archiveService.ts\`
- Storage: the existing \`quietbook-v2\` IndexedDB database and \`items\` object store through \`legacyItemRepository\`

An archive is one record in the existing object store with \`kind: "archive"\` and an \`id\` prefixed by \`archive:\`. This keeps the feature local-first and avoids changing the IndexedDB database version or rewriting existing novel/gallery records. Existing novel/gallery selectors should continue to ignore records whose kind is \`archive\`.

## Features

- Create, rename, lock/unlock and delete archives.
- Create/find an archive by normalized source hostname.
- Paste image files, URLs, or copied HTML with Open Graph/title/description/author/keyword metadata.
- Attach image files to entries; image data is stored with the archive record.
- Store entry title, source URL, description, notes, author links, tags and downloaded status.
- Filter/search entries by author, status, title, source, tags and notes.
- Rename archive-scoped authors.
- Export/import a portable \`QuietReaderArchive\` JSON bundle, including attached image data.

## Preview and legacy integration

\`react-preview.html\` is a separate Vite entry point so the React feature can be built and previewed without replacing the currently deployed legacy \`index.html\`. The existing legacy app remains the root entry until reader/library parity and backup/restore safety are verified.

When the full migration is ready, the root entry can be switched to the React bootstrap in \`src/main.tsx\`; the Archive feature is already mounted through the React \`AppShell\` navigation and does not need to be rewritten or translated back into JavaScript.

## Backup note

The feature currently has its own portable JSON archive backup/import. It does not yet add archive payloads to the legacy ZIP backup flow in \`js/backup.js\`; that integration belongs in the future typed backup service/adapter so both old and React screens use the same archive bundle contract. Do not remove the legacy ZIP backup until that adapter is implemented and restore-tested.
