---
title: "着色器编译 / 链接失败（光影通用）"
fingerprint:
  - "ShaderCompileException: Couldn't parse GLSL: ... invalid directive: moj_import / failed to compile shader"
  - "java.lang.runtimeexception: could not reload shaders"
  - "caused by: java.lang.runtimeexception: error linking shader"
  - "java.lang.runtimeexception: failed to compile shader: 0"
aliases:
  - "couldn't parse GLSL"
  - "invalid directive: moj_import"
  - "Shader ... could not find sampler/uniform"
  - "caused by: java.lang.illegalstateexception: this pc does not support compute shaders"
  - "java.lang.classcastexception: class net.caffeinemc.mods.sodium.client.render.chunk.compile.chunkbuildbuffers cannot be cast to class net.irisshaders.iris.vertic"
  - "java.lang.nullpointerexception: cannot invoke \"net.minecraft.client.renderer.shaderinstance.m_173350_\""
  - "Caused by: java.lang.RuntimeException: Error linking shader: ..."
  - "java.lang.ClassCastException: class net.caffeinemc.mods.sodium... cannot be cast to class net.irisshaders.iris..."
category: "shader"
severity: "degraded"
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
count: 26
confidence: "high"
status: "reviewed"
---

# 着色器编译 / 链接失败（光影通用）

## 问题表现

开启光影或加载渲染时崩溃/黑屏，日志里出现：

```text
java.lang.RuntimeException: Could not reload shaders
java.lang.RuntimeException: Failed to compile shader: 0
Caused by: java.lang.RuntimeException: Error linking shader: ...
java.lang.ClassCastException: class net.caffeinemc.mods.sodium... cannot be cast to class net.irisshaders.iris...
```

## 这类日志属于什么

- 属于光影包、光影加载器（Iris/Oculus）和渲染优化模组（Sodium 等）之间的编译/链接/类型不匹配。
- `Could not reload shaders` 是结果，具体编译错误通常在下面几行。
- `ClassCastException` 常见于 Sodium 与 Iris 版本不配套。
- 如果错误是启动时 `Failed to load required shader programs`，请看 [着色器加载失败](/error/错误码/runtimeexception)。
- 如果错误是 `Unknown variable`，请看 [光影变量不被识别](/error/错误码/shader-unknown-variable)。

## 可能原因

1. 光影包与 Iris/Oculus 版本不匹配。
2. Sodium 与 Iris 版本不配套，或混装分支。
3. 光影包使用了当前 GPU/驱动不支持的指令。
4. 资源包替换了核心 shader，但版本不对。
5. 显卡驱动过旧。

## 日志定位

1. 搜索 `Failed to compile shader` 或 `Error linking shader`，看具体 shader 名称与行号。
2. 看 `Caused by` 里第一个模组包名。
3. 记录 Iris/Oculus、Sodium、光影包版本。
4. 看崩溃发生在启动、进入世界还是切换光影时。

## 排查步骤

1. 关闭光影进入游戏，确认是否恢复。
2. 换一个与当前 Iris/Oculus 匹配的光影包。
3. 只保留一套 Sodium 与 Iris，删除重复分支/附属。
4. 更新显卡驱动。
5. 如果只在某个光影包出现，换包或向作者反馈。

## 解决方法

### 情况 A：光影包不匹配

换匹配版本的光影包，或更新 Iris/Oculus。

### 情况 B：Sodium/Iris 不配套

按 Iris 发布页要求安装对应 Sodium 版本。

### 情况 C：GPU 不支持

关闭高级光影特性或换轻量光影；手机端不能单独换驱动，更新系统版本。

## 实战补充（GL_INVALID_OPERATION）

```text
Shader compilation failed / GL_INVALID_OPERATION
```

1. 先关闭光影，确认能启动。
2. 更新显卡驱动。
3. 换与当前游戏版本匹配的光影包。
4. 移动端优先用 MobileGlues / Zink，Krypton 只适合基础光影。

## 还解决不了怎么办


请提供：光影包名称/版本、Iris/Oculus 与 Sodium 版本、显卡/驱动、完整日志。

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

- [着色器加载失败（Failed to load required shader programs）](/error/错误码/runtimeexception)
- [光影变量不被识别（Unknown variable）](/error/错误码/shader-unknown-variable)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
