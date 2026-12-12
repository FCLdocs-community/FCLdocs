---
title: "资源解析失败（模型 / 物品属性 / 贴图）"
fingerprint:
  - "Caused by: net.minecraft.client.renderer.block.model.ModelBlockDefinition$MissingVariantException"
  - "[render thread/warn]: failed to parse an identifier in item.properties for the key item.#"
  - "[render thread/warn]: failed to parse an resourcelocation in item.properties for the key item.#"
  - "com.google.gson.jsonsyntaxexception: missing texture, expected to find a string"
  - "[Render thread/WARN]: Failed to parse an identifier in item.properties for the key item.0"
aliases:
  - "[worker-resourcereload-3/warn]: unable to load model: 'cobblemon-additions:item/pokemon_spawner' referenced from: cobblemon-additions:item/pokemon_spawner"
  - "[render thread/warn] [iris/]: failed to parse an resourcelocation in item.properties for the key item.#"
  - "[render thread] [oculus/warn]: failed to parse an resourcelocation in item.properties for the key item.#"
  - "[Render thread/WARN]: Failed to parse an ResourceLocation in item.properties for the key item.0"
  - "[Render thread/WARN]: Unable to load model: 'cobblemon-additions:item/pokemon_spawner'"
  - "com.google.gson.JsonSyntaxException: Missing texture, expected to find a string"
category: "crash"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "1.12.2"
java_version: "unknown"
related_mods: []
count: 52
confidence: "high"
status: "reviewed"
---

# 资源解析失败（模型 / 物品属性 / 贴图）

## 问题表现

资源加载阶段出现以下之一：

```text
Caused by: net.minecraft.client.renderer.block.model.ModelBlockDefinition$MissingVariantException
[Render thread/WARN]: Failed to parse an identifier in item.properties for the key item.0
[Render thread/WARN]: Failed to parse an ResourceLocation in item.properties for the key item.0
[Render thread/WARN]: Unable to load model: 'cobblemon-additions:item/pokemon_spawner'
com.google.gson.JsonSyntaxException: Missing texture, expected to find a string
```

`identifier` 与 `resourcelocation` 是同一类问题的两种写法，Iris/Oculus 常见后者。

## 这类日志属于什么

- 属于资源包/模组资源引用错误。
- `Unable to load model` 后面的资源 ID 就是问题对象；`referenced from` 指出谁在引用它。
- `MissingVariantException` 表示方块状态找不到对应模型变体。
- `item.properties` 解析失败通常是格式/版本不匹配；`state properties are currently not supported` 表示当前版本不支持在物品属性里写方块状态。
- 很多这类错误只是 `WARN`，游戏仍可进入，但会出现紫黑方块或缺失贴图。

## 可能原因

1. 模组/资源包引用了不存在的模型或贴图。
2. 资源包版本与游戏版本不匹配。
3. `item.properties` 写法不被当前版本支持（例如给物品写 block state 属性）。
4. 模组 jar 下载不完整，缺少 assets。
5. 多个资源包覆盖同一路径，导致引用断裂。

## 日志定位

1. 记下 `Unable to load model` 后的资源 ID 和 `referenced from`。
2. 看命名空间（冒号前）判断属于哪个模组/资源包。
3. 如果是 `item.properties`，看 key 与具体值；搜索资源包里对应的 `item.properties`。
4. 看是 `identifier` 还是 `resourcelocation`、是 `WARN` 还是导致崩溃的 `ERROR`。

## 排查步骤

1. 先移除最近加入的资源包，确认是否恢复。
2. 更新报错涉及的模组/资源包到匹配版本。
3. 重新下载模组，排除 assets 缺失。
4. 如果是 `state properties are currently not supported`，删除该资源包中对应的 `item.properties`，或换支持当前版本的资源包。
5. 只是警告且不影响画面时，可以暂时忽略。

## 解决方法

### 情况 A：资源包版本不匹配

换用与游戏版本匹配的资源包；不要跨版本使用。

### 情况 B：模组资源缺失

重新下载模组；仍缺失则向作者反馈资源 ID。

### 情况 C：item.properties 状态属性不支持

删除/修正对应 `item.properties`，不要给物品写方块状态；或更新资源包。

## 还解决不了怎么办


请提供：资源 ID、`referenced from`、完整日志、资源包/模组列表、游戏版本。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [JSON 解析错误](/error/错误码/jsonsyntaxexception)
- [Forge 联合文件系统找不到文件（UnionFileSystem$NoSuchFileException）](/error/错误码/unionfilesystem-nosuchfileexception)
- [数据包/配方解析失败](/error/错误码/data-parse-recipe)
