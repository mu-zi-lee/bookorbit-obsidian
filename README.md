# BookOrbit Sync for Obsidian

BookOrbit Sync is an independent Obsidian plugin that copies BookOrbit book metadata, highlights, and notes into Markdown. Reading and highlighting stay in BookOrbit; this plugin only reads the BookOrbit API and writes to the configured Obsidian folder.

## Features

- One Markdown note per book, named from the book title.
- Incremental highlight updates, chapter headings, BookOrbit links, and stable Obsidian block IDs.
- Each synced highlight is rendered as one Obsidian callout with its BookOrbit color; a note is shown as a separate nested purple callout.
- The managed highlight block is a BookOrbit mirror: edit highlights and annotations in BookOrbit, then sync. Text outside the block, custom frontmatter fields, and tags are preserved.
- Excludes selected BookOrbit libraries, such as a fiction library.
- Manual, startup, or scheduled sync.
- Incremental backups are saved before an existing note is changed, with a configurable retention count.
- API key selection through Obsidian SecretStorage. The key value is never stored in `data.json`.
- Uses Obsidian `requestUrl`, including on mobile.

## Setup

1. Configure the BookOrbit server address.
2. Select an existing library-scoped API key from Obsidian's SecretStorage picker.
3. Test the connection.
4. Choose the destination folder, sync scope, and any libraries to exclude.
5. Run **BookOrbit Sync: 同步划线**.

The plugin uses a read-only workflow: it does not create, edit, or delete BookOrbit data. If a highlight disappears on the server, its existing Markdown block is kept and reported.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```

Copy the files from `dist/` into `.obsidian/plugins/bookorbit-obsidian/`, or use the packaged release ZIP.

## License and relationship to BookOrbit

This plugin is independently implemented and licensed under the MIT License. It communicates with BookOrbit through its public API and does not bundle BookOrbit application code or assets. BookOrbit remains a separate project; this plugin is not an official BookOrbit release.

See [API-MEMO.md](API-MEMO.md) for the endpoints and response shapes used.
