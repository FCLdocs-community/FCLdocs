---
title: "资源包缺少 min_format / max_format"
fingerprint:
  - "Pack declares support for version newer than 64, but is missing mandatory fields min_format and max_format"
aliases:
  - "Error reading pack metadata, attempting fallback type"
  - "missing mandatory fields min_format and max_format"
category: "resource"
severity: "warning"
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 资源包缺少 min_format / max_format

## 问题表现

新版游戏读取资源包元数据时，发现 `pack_format` 高于 64，但资源包没有声明必需的 `min_format` 和 `max_format`：

```text
Error reading pack metadata, attempting fallback type
com.google.gson.JsonParseException: Pack declares support for version newer than 64, but is missing mandatory fields min_format and max_format
```

这通常是一条可恢复警告，游戏随后回退到旧式资源包类型读取，不必然导致崩溃。

## 排查步骤

1. 更新资源包到明确支持当前 Minecraft 版本的构建。
2. 暂时没有新版时，先停用它，再逐个启用资源包确认警告来源。
3. 自行维护资源包时，按当前版本规范补齐 `min_format` 和 `max_format`，并核对 `pack_format`。
4. 若同一日志后面另有最终异常或崩溃报告，应优先处理最终故障。

## 注意事项

- 不要把这条回退警告直接解释成游戏崩溃根因。
- 日志未点名资源包时，不要猜测具体资源包名称。
