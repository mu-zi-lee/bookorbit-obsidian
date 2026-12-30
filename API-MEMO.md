# BookOrbit API 备忘

调研基线：BookOrbit `3.13.0`，上游提交 `c79c0a58346e229905ce894886e9cfe1333302fc`。接口前缀为 `/api/v1`。示例中的 ID、标题、地址和文本均为脱敏值。

## 鉴权

插件使用库范围 `access=write` API key，不要求管理员权限。每个请求同时发送：

```http
X-Api-Key: <api-key>
Authorization: Bearer <api-key>
```

API key 写入 Obsidian `SecretStorage`，插件设置的 `data.json` 只保存服务器地址和 secret 名称。401 会提示重新保存 key，403 会提示检查库范围写权限。

## 接口清单

| 用途 | 方法和路径 | 备注 |
| --- | --- | --- |
| 版本和能力 | `GET /api/v1/app-info` | `version`/`features` 用于兼容性提示 |
| 书籍列表 | `POST /api/v1/books/query` | `sort`、`pagination`，返回 `items`、`total` |
| 书籍详情 | `GET /api/v1/books/:id` | 包含作者、格式、进度、状态、评分和文件 |
| 封面 | `GET /api/v1/books/:id/cover` | 也支持 `thumbnail` |
| 划线 | `GET /api/v1/books/:bookId/annotations` | 可用 `readerFileId`、`page`、`pageSize` |
| 新增划线 | `POST /api/v1/books/:bookId/annotations` | `cfi`、`bookFileId`、`text`、`color`、`style`、`note` |
| 修改划线 | `PATCH /api/v1/books/:bookId/annotations/:annotationId` | 修改 `note`、`color`、`style` |
| 删除划线 | `DELETE /api/v1/books/:bookId/annotations/:annotationId` | 服务端保留同步语义，不能把列表缺失直接当作安全删除 |
| 阅读进度 | `GET /api/v1/reading-progress?fileId=...` | `items[0].text.cfi` 和 `percentage` |
| 写入进度 | `PUT /api/v1/reading-progress` | body 为 `{ writes: [...] }` |
| 阅读会话 | `POST /api/v1/books/files/:fileId/sessions` | `sessionId`、开始/结束时间、秒数和结束进度 |
| EPUB 元数据 | `GET /api/v1/epub/:bookId/info?fileId=...` | Foliate 解析所需的 manifest |
| EPUB 文件 | `GET /api/v1/epub/:bookId/file/<path>?fileId=...` | 按需读取 ZIP 内资源 |
| Dashboard | `POST /api/v1/dashboard/widgets/stream` | SSE，body 为 `{ widgets: [...] }` |

## 脱敏响应示例

`GET /api/v1/app-info`：

```json
{
  "version": "3.13.0",
  "features": {
    "cover-versions": true,
    "dashboard-widgets": true
  }
}
```

`POST /api/v1/books/query`：

```json
{
  "items": [
    {
      "id": 42,
      "title": "示例书",
      "authors": ["示例作者"],
      "status": "reading",
      "readStatus": "reading",
      "rating": 4,
      "readingProgress": 42,
      "isbn13": "9780000000000",
      "files": [{ "id": 77, "format": "epub", "role": "primary" }]
    }
  ],
  "total": 1,
  "page": 1,
  "size": 100
}
```

`GET /api/v1/books/42/annotations`：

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
      "highlightedAt": "2026-12-29T10:00:00.000Z",
      "createdAt": "2026-12-29T10:00:00.000Z",
      "updatedAt": "2026-12-29T10:00:00.000Z",
      "positionStatus": "exact"
    }
  ],
  "total": 1
}
```

## 定位和删除语义

EPUB CFI 是 `AnnotationItem.cfi`，阅读器深链为：

```text
/read/<bookId>/<fileId>?format=epub&cfi=<encodeURIComponent(cfi)>
```

服务端的 annotation 行支持软删除和设备同步。插件在普通增量同步中保留“服务端列表中消失”的本地条目，并报告远端消失；只有 Obsidian 阅读器主动删除且服务端 DELETE 成功时才从 Markdown 标记区移除。

## Dashboard

第一版请求 `currently-reading`、`highlight-of-the-day`、`reading-streak`、`reading-goal`、`time-to-read`、`your-week`。SSE 每条消息包含 `type`、`data` 和 `failed`。服务端不可达时读取 IndexedDB 中最近一次成功快照并显示过期状态。

## 兼容策略

3.13.0 是最低验证版本。插件先读取 `app-info.features`，再对关键接口做轻量探测。接口失败会显示具体的 HTTP 状态和可读提示，不静默失败，也不因断网清空本地 Markdown。
