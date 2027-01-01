---
title: "启动时必需着色器程序缺失（Failed to load required shader programs）"
fingerprint:
  - "Caused by: java.lang.RuntimeException: Failed to load required shader programs:"
  - "java.lang.runtimeexception: failed to load required shader programs"
  - "minecraft:pipeline/terrain_solid_improved_fog"
  - "minecraft:pipeline/terrain_cutout_improved_fog"
  - "minecraft:pipeline/terrain_translucent_improved_fog"
aliases:
  - "Failed to load required shader programs"
  - "terrain_solid_improved_fog"
  - "terrain_cutout_improved_fog"
  - "terrain_translucent_improved_fog"
  - "improved_fog"
category: "shader"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "26.4"
java_version: "25"
related_mods: []
count: 1075
confidence: "high"
status: "reviewed"
---

# 启动时必需着色器程序缺失（Failed to load required shader programs）

## 问题表现

启动或进入世界时崩溃，日志里出现：

```text
Caused by: java.lang.RuntimeException: Failed to load required shader programs:
```

后面通常会列出缺失的 shader 名称。

## 这类日志属于什么

- 属于游戏/渲染模组启动时找不到必需的 shader 程序。
- 与“开了光影后编译失败”不同，这类错误往往在没开光影时也会出现，说明核心 shader 资源缺失或被替换。
- 常见于资源包、渲染模组、启动器精简文件。

## MC 26.4 + MobileGlues 2.0.0：improved_fog 管线加载失败

如果日志同时是：

```text
BackendCreationException: No Vulkan capable devices
Using graphics backend OpenGL, using drivers: MobileGlues 2.0.0
Failed to load required shader programs:
 - minecraft:pipeline/terrain_solid_improved_fog
 - minecraft:pipeline/terrain_cutout_improved_fog
 - minecraft:pipeline/terrain_translucent_improved_fog
```

这是 MC 26.4 新增的 `improvedFog` 管线与 **MobileGlues 2.0.0** 的 GLSL 翻译问题，不是资源包或模组冲突。

处理：

1. **把 MobileGlues 更新到 2.0.1.1**。2.0.1 修复了 “GLSL shader translation preserves uniform declarations and applies shader-defined initial values when programs link”。
2. 临时绕过：编辑版本目录的 `options.txt`，把 `improvedFog:true` 改成 `improvedFog:false`；仍崩再把 `improvedTransparency:false`。
3. `No Vulkan capable devices` 是另一条警告：Vulkan 设备不可用时回退 OpenGL；如果 MG 更新后能加载 shader，它不会导致崩溃。

## 可能原因

1. 资源包替换了核心 shader，但文件不完整。
2. 渲染模组版本与游戏不匹配。
3. 启动器/整合包缺少 assets。
4. 手动删除了游戏 jar 内的 shader 文件。
5. 多个资源包覆盖同一 shader 路径。
6. MC 26.4 + MobileGlues 2.0.0 的 improved_fog shader 翻译 bug。

## 日志定位

1. 看 `Failed to load required shader programs:` 后面列出的 shader 名。
2. 看日志前面是否有资源包加载失败、`Unable to load`。
3. 记录最近加入的资源包/渲染模组。
4. 确认是否没开光影也报错。

## 排查步骤

1. 移除最近加入的资源包，确认是否恢复。
2. 关闭光影测试。
3. 更新渲染模组到匹配版本。
4. 用启动器重新校验游戏文件。
5. 仍失败时用折半法禁用资源包/模组。
6. MC 26.4 用户：更新 MobileGlues 到 2.0.1.1，或先在 `options.txt` 关闭 `improvedFog`。

## 解决方法

### 情况 A：资源包覆盖核心 shader

删除冲突资源包，或换不修改核心 shader 的资源包。

### 情况 B：渲染模组不匹配

按堆栈点名的渲染模组更新或回退；只保留一套 Sodium/Iris 分支。

### 情况 C：游戏文件缺失

用启动器修复/重装版本。

## 还解决不了怎么办


请提供：完整日志、缺失 shader 名、资源包/渲染模组列表、是否开光影。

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

- [必需着色器加载失败（渲染后端能力 / GLSL 翻译问题）](/error/错误码/required-shader-backend-capability)
- [Vulkan 设备枚举失败（警告）](/error/错误码/vulkan-backend-init-warning)
- [Vulkan 缺少必需特性](/error/错误码/vulkan-missing-feature)
- [着色器编译 / 链接失败（光影通用）](/error/错误码/shader-compile-failed)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
- [资源解析失败（模型 / 物品属性 / 贴图）](/error/错误码/modelblockdefinition-missingvariantexception)
