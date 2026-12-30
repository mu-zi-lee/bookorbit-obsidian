# 上游复用说明

本插件不是把完整 BookOrbit Web 应用嵌入 Obsidian，也不使用 iframe。它在 Obsidian `ItemView` 外壳中复用固定版本的 Foliate EPUB 资源和 BookOrbit 的 EPUB 流式加载接口：

- `assets/foliate/view.js`
- `assets/foliate/streaming-loader.js`
- `assets/foliate/epub.js`
- `assets/foliate/epubcfi.js`
- 其余同目录 Foliate 运行时依赖

阅读器页签重新实现了 Obsidian 外壳、工具栏、目录、划线侧栏、CFI 深链、进度和会话写回。Vue Router、Pinia、全局认证、Toast 和 i18n 没有被带入插件。

控制面板使用与 BookOrbit Dashboard 相同的数据源和卡片语义，并在 Obsidian DOM 中提供独立卡片布局。它不复制完整 Vue Dashboard 应用，因此不会覆盖 Obsidian 原生首页，也不会引入 BookOrbit 的应用级依赖。

上游基线：

```text
BookOrbit 3.13.0
c79c0a58346e229905ce894886e9cfe1333302fc
```

源代码、许可证和附加条款入口见 `README.md`、`NOTICE`、`BOOKORBIT-LICENSE`、`BOOKORBIT-NOTICE` 和 `BOOKORBIT-ADDITIONAL_TERMS.md`。
