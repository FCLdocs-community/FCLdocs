---
title: "创建世界失败：注册表存在未绑定值（Unbound values in registry）"
fingerprint:
  - "java.lang.illegalstateexception: unbound values in registry resourcekey[minecraft:root / minecraft:worldgen/structure]"
aliases:
  - "java.lang.IllegalStateException: Unbound values in registry ResourceKey"
  - "Failed to load registries"
category: "mods"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 创建世界失败：注册表存在未绑定值（Unbound values in registry）

## 问题表现

```text
java.lang.IllegalStateException: Unbound values in registry ResourceKey[minecraft:root / minecraft:worldgen/structure]: [yourmod:example_structure]
Failed to load registries
```

“未绑定值”表示代码引用了某个已命名对象，但游戏加载世界时没有找到对应的定义。以结构注册表为例，日志方括号中的 `命名空间:结构名` 就是找不到本体的引用。

## 为什么创建世界会失败

世界生成前需要冻结注册表。这时只要还有引用没有对应定义，游戏就会停止创建世界，并进入 `Failed to load registries` 崩溃流程。

这不是单纯的 TOML 格式或 JSON 语法警告。前面即使出现配置解析警告，只要最终失败行是 `Unbound values in registry`，就应优先处理这里列出的对象。

## 可能原因

1. 模组或数据包只引用了结构，却漏掉结构本体，例如只写进生物群系或套接点结构列表，没有添加结构文件。
2. 更新、降级或替换模组后，存档或依赖模组仍引用旧名字的结构。
3. 自定义数据包与模组版本不配套，或整合包打包时遗漏了数据文件。
4. 结构定义文件存在，但注册键名与引用名称不一致。

## 建议处理顺序

1. 备份存档，记录错误中全部 `命名空间:结构名`，确认它们属于哪个模组或数据包。
2. 更新或换回该组件的兼容构建；整合包应重新校验组件，避免只覆盖部分文件。
3. 如果引用来自自己修改的数据包，检查结构文件、注册键名和引用位置是否一致。
4. 用当前版本新建一个测试世界验证。不要为了测试先删除已有世界。
5. 仍失败时，保留 `Unbound values` 到 `Failed to load registries` 的完整日志和模组版本，反馈给对应维护者。
