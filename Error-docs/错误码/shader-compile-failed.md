---
title: "着色器编译 / 链接失败（GLSL）"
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
count: 26
confidence: "high"
status: "reviewed"
---

# 着色器编译 / 链接失败（GLSL）

## 问题表现

加载资源、进入世界或切换渲染配置时崩溃/黑屏，日志里出现具体的 GLSL 编译或链接错误：

```text
java.lang.RuntimeException: Could not reload shaders
java.lang.RuntimeException: Failed to compile shader: 0
Caused by: java.lang.RuntimeException: Error linking shader: ...
java.lang.ClassCastException: class net.caffeinemc.mods.sodium... cannot be cast to class net.irisshaders.iris...
```

## 这类日志属于什么

- 本页处理日志已经给出的普通 GLSL 编译或链接错误；仅凭 `Could not reload shaders` 不能确定具体原因。
- `required_shaders` 或 `Failed to load required shader programs` 后的最终清单属于**游戏必需程序**，不要默认归因于光影包。
- 只有日志明确报告渲染后端缺少所需能力或不兼容时，才使用[必需着色器加载失败（渲染后端能力缺失 / 不兼容）](/error/错误码/required-shader-backend-capability)页。
- 如果失败程序属于光影包，或日志明确指向 Iris/Oculus、Sodium 等组件，再按对应版本组合排查。
- `ClassCastException` 常见于 Sodium 与 Iris 版本不配套，但应以完整栈中的模组路径和版本为证据。
- 如果错误是 `Unknown variable`，请看 [光影变量不被识别](/error/错误码/shader-unknown-variable)。
- 如果报 `RegisterShadersEvent` 和 `not cancellable`，属于[模组着色器注册失败](/error/错误码/mod-shader-registration-failed)，不是本页的编译问题。
- 如果报 `no default precision defined`，请看 [Sodium 着色器缺少默认精度](/error/错误码/shader-precision-missing)。

## 可能原因

1. 着色器源码与当前游戏版本或渲染管线不匹配。
2. 光影包与 Iris/Oculus 版本不匹配（仅在日志确认涉及光影组件时）。
3. Sodium 与 Iris 版本不配套，或混装分支（仅在日志确认涉及这些组件时）。
4. 资源包替换了核心 shader，但版本不对。
5. GPU 或驱动不支持日志中指出的指令；这需要具体编译错误或能力报告作为证据。

## 日志定位

1. 搜索 `Failed to compile shader` 或 `Error linking shader`，看具体 shader 名称、行号和首条错误。
2. 确认失败的是游戏必需程序、资源包替换的核心程序，还是光影包程序。
3. 如果日志明确报告后端能力缺失或不兼容，转用后端能力页；否则继续按普通编译错误排查。
4. 仅当 `Caused by` 或程序路径明确指向模组时，再记录对应 Iris/Oculus、Sodium 或光影包版本。
5. 看崩溃发生在启动、进入世界还是切换渲染配置时。

## 排查步骤

1. 先记录具体 shader 名称、行号和首条编译错误，确认失败程序属于游戏、资源包还是光影包。
2. 如果是游戏必需程序且没有后端能力缺失证据，按普通编译错误核对游戏文件、资源包和渲染器组合。
3. 如果日志明确指向光影包或 Iris/Oculus，关闭光影进入游戏做对照，并核对版本支持关系。
4. 如果日志明确指向 Sodium 与 Iris，只保留一套配套组件，删除重复分支或附属。
5. 根据编译错误检查 GPU、驱动或渲染后端是否支持所用指令；不要在没有证据时直接归因于驱动。
6. 如果只在某个资源包或光影包出现，换用匹配版本或向作者反馈。

## 解决方法

### 情况 A：游戏或资源包着色器编译失败

核对游戏与资源包版本，重新校验核心资源，并移除或替换版本不匹配的资源包。

### 情况 B：日志明确指向光影组件

按日志中涉及的光影包、Iris/Oculus 或 Sodium 核对发布页的版本配套要求。

### 情况 C：日志明确指向后端能力或指令不支持

更新到支持所需能力的渲染后端或驱动；移动端按设备支持情况选择渲染器。

## 实战补充（GL_INVALID_OPERATION）

```text
Shader compilation failed / GL_INVALID_OPERATION
```

1. 先确认 `GL_INVALID_OPERATION` 前的具体编译或链接错误，以及对应的 shader 程序。
2. 如果失败程序属于光影包，关闭光影做对照；如果属于游戏必需程序，不要直接套用光影包结论。
3. 根据日志核对游戏、资源包、光影组件和渲染后端的版本组合。
4. 移动端可尝试设备支持的渲染后端，但应先确认日志是否指向后端能力问题。

## 还解决不了怎么办


请提供：具体 shader 名称与编译错误、游戏和资源包版本、涉及的渲染组件版本、显卡/驱动及完整日志。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 失败 shader 的名称、行号和首条错误
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [必需着色器加载失败（渲染后端能力缺失 / 不兼容）](/error/错误码/required-shader-backend-capability)
- [光影变量不被识别（Unknown variable）](/error/错误码/shader-unknown-variable)
- [渲染管线缺失（Failed to find or load pipeline）](/error/错误码/render-pipeline-missing)
