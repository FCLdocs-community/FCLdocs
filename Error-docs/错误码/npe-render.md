---
title: "空指针崩溃（NullPointerException）（渲染时）"
fingerprint:
  - "java.lang.nullpointerexception: rendering item"
  - "java.lang.nullpointerexception: rendering screen"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.client.renderer.texture.textureatlassprite.m_118367_(double)\" because \"sprite\" is null"
aliases:
  - "java.lang.nullpointerexception: cannot invoke \"net.fabricmc.fabric.api.renderer.v1.renderer.meshbuilder()\""
  - "java.lang.nullpointerexception: cannot invoke \"com.mojang.renderpearl.api.buffers.gpubufferslice.buffer()\" because \"bufferview\" is null"
  - "java.lang.nullpointerexception: cannot read field \"fastbreakingtexture\" because \"com.moepus.flerovium.flerovium.config\" is null"
  - "java.lang.NullPointerException: Cannot invoke \"...TextureAtlasSprite.m_118367_(double)\" because \"sprite\" is null"
  - "java.lang.NullPointerException: Cannot invoke \"...BufferSlice.buffer()\" because \"bufferView\" is null"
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 空指针崩溃（NullPointerException）（渲染时）

## 问题表现

在渲染物品、界面、实体或区块时崩溃，日志里出现：

```text
java.lang.NullPointerException: Rendering item
java.lang.NullPointerException: Rendering screen
java.lang.NullPointerException: Cannot invoke "...TextureAtlasSprite.m_118367_(double)" because "sprite" is null
java.lang.NullPointerException: Cannot invoke "...BufferSlice.buffer()" because "bufferView" is null
```

## 这类日志属于什么

- 属于渲染阶段的空指针：模组拿到了空的模型、贴图、缓冲或配置对象。
- 常见于渲染优化、模型/材质、光影、界面美化模组。
- 如果崩溃发生在玩家对象为空时，请看 [玩家尚未进入世界时的空指针](/error/错误码/npe-player-tick)。

## 可能原因

1. 模型/贴图资源缺失，渲染时拿到空 sprite。
2. 渲染模组初始化未完成，缓冲/配置为空。
3. Sodium/Iris 等渲染模组版本不匹配。
4. 资源包/模组引用了不存在的模型。
5. 模组自身未判空。

## 日志定位

1. 看 `Cannot invoke` 里的类：`TextureAtlasSprite` 是贴图，`BufferSlice` 是缓冲，`BakedModel` 是模型。
2. 看 `because "..." is null` 的对象名。
3. 看堆栈里第一个模组包名。
4. 看崩溃报告 `Description`：`Rendering item`、`Rendering screen`、`Rendering entity`。

## 排查步骤

1. 移除最近加入的资源包/渲染模组测试。
2. 更新渲染模组到匹配版本，避免混装分支。
3. 检查缺失的模型/贴图资源。
4. 关闭光影测试。
5. 仍复现时用折半法。

## 解决方法

### 情况 A：资源缺失

补回模型/贴图，或移除引用它的资源包/模组。

### 情况 B：渲染模组不匹配

更新/回退渲染模组，只保留一套。

### 情况 C：模组 bug

更新模组；仍不行则移除并反馈。

## 实战补充（RenderSystem / BufferBuilder）

如果堆栈是：

```text
NullPointerException: RenderSystem / BufferBuilder
Description: Rendering overlay
```

1. 更新日志里出现的渲染相关模组（Sodium/Iris/Oculus/Embeddium）。
2. 关闭光影后再试。
3. 二分法禁用渲染优化模组定位。
4. 附完整堆栈到对应模组 issue。

## 还解决不了怎么办


请提供：完整崩溃报告、触发模组、渲染模组版本、资源包列表、复现场景。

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

- [空指针崩溃（NullPointerException）（通用）](/error/错误码/null-pointer-exception)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
- [资源解析失败（模型 / 物品属性 / 贴图）](/error/错误码/modelblockdefinition-missingvariantexception)
