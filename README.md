# BookOrbit Reader & Dashboard for Obsidian

在 Obsidian 里直接打开 BookOrbit 的 EPUB，继续阅读、划线和写批注；划线会增量同步到每本书的 Markdown 笔记，控制面板显示跨 Web、移动端、Kobo、KOReader 和 Obsidian 聚合的阅读数据。

当前版本是第一阶段可运行实现，目标服务端为 BookOrbit `3.13.0`。支持：

- 独立 Obsidian 阅读器页签，使用固定版本 BookOrbit Foliate 资源，支持目录、CFI 回跳、翻页/滚动、阅读进度和阅读会话。
- 在阅读器中选择文字后创建在线划线和批注；断网时进入 IndexedDB 队列，恢复后按书籍、文件、CFI、文本和颜色核对再上传。
- 每本书一篇 Markdown，保护 `<!-- bookorbit:highlights:start -->` 到 `<!-- bookorbit:highlights:end -->` 之外的全部内容。
- 独立 BookOrbit 控制面板页签，显示正在阅读、今日划线、阅读时长、本周日历、连续阅读、年度目标和同步状态。
- 服务器地址支持内网 HTTP 和 Tailscale 域名。API key 只写入 Obsidian SecretStorage。

## 安装开发版

```sh
npm install
npm run build
```

把 `dist/main.js`、`dist/styles.css`、`dist/assets/`、`manifest.json`、`BOOKORBIT-LICENSE`、`BOOKORBIT-NOTICE` 和 `BOOKORBIT-ADDITIONAL_TERMS.md` 复制到：

```text
<Vault>/.obsidian/plugins/bookorbit-obsidian/
```

在 Obsidian 的「设置 → 社区插件」启用插件，进入插件设置填写服务器地址和库范围 `access=write` API key。

## 命令

- `BookOrbit: 打开阅读器`
- `BookOrbit: 打开控制面板`
- `BookOrbit: 同步划线`
- `BookOrbit: 处理离线队列`

## 许可与归属

插件整体采用 **AGPL-3.0-only**。阅读核心直接复用 BookOrbit 3.13.0 固定提交 `c79c0a58346e229905ce894886e9cfe1333302fc` 的 Foliate 资源，并保留：

- `Powered by BookOrbit`
- 修改版声明
- [BookOrbit 源码](https://github.com/bookorbit/bookorbit/tree/c79c0a58346e229905ce894886e9cfe1333302fc)
- `BOOKORBIT-LICENSE`
- `BOOKORBIT-NOTICE`
- `BOOKORBIT-ADDITIONAL_TERMS.md`

如果向其他用户分发修改版，需要按 AGPL-3.0-only 提供对应源码和构建入口。

## API 备忘

见 [API-MEMO.md](API-MEMO.md)。它记录了固定版本的接口、鉴权、CFI、删除语义、Dashboard SSE 和兼容策略。
