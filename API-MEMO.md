# BookOrbit API memo

This plugin uses the BookOrbit API as a read-only client. A library-scoped `access=read` API key is sufficient; the plugin does not create, modify, or delete BookOrbit data. Examples below are anonymized. The target compatibility baseline is BookOrbit 3.13.0; verify behavior against the server version shown by the connection test.

## Authentication

Requests send the selected library-scoped API key in both headers:

```http
X-Api-Key: <api-key>
Authorization: Bearer <api-key>
```

The key value is read from Obsidian SecretStorage. Only the SecretStorage entry name and server URL are saved in plugin settings.

## Endpoints

| Purpose | Method and path | Notes |
| --- | --- | --- |
| Server version | `GET /api/v1/app-info` | Used by the connection test |
| Accessible libraries | `GET /api/v1/libraries` | Returns the libraries visible to the API key |
| Books in a library | `POST /api/v1/libraries/:libraryId/books` | Zero-based pagination in `pagination.page`; response includes `items`, `total`, and/or `bookTotal` |
| Highlights | `GET /api/v1/books/:bookId/annotations` | One-based `page`, `pageSize=100`; fetched until `total` or a short page |

Book queries include the library ID in the plugin's in-memory result so the sync can omit excluded libraries. It is not added to generated frontmatter.

## Example book query

```json
{
  "items": [
    {
      "id": 42,
      "title": "示例书",
      "authors": ["示例作者"],
      "status": "reading",
      "readStatus": "reading",
      "readingProgress": 42,
      "tags": ["科幻"],
      "files": [{ "id": 77, "format": "epub", "role": "primary" }]
    }
  ],
  "total": 1,
  "page": 0,
  "pageSize": 100
}
```

## Example highlight response

`GET /api/v1/books/42/annotations?page=1&pageSize=100`:

```json
{
  "items": [
    {
      "id": 9001,
      "bookId": 42,
      "cfi": "epubcfi(/6/10!/4/2/6)",
      "jumpFileId": 77,
      "text": "示例划线",
      "color": "#FACC15",
      "style": "highlight",
      "note": "示例批注",
      "chapterTitle": "第三章",
      "highlightedAt": "2026-12-29T10:00:00.000Z"
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 100
}
```

Unexpected response shapes are reported as errors instead of being treated as an empty highlight list.
