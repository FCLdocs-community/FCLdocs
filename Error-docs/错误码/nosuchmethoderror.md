---
title: "模组与方法不匹配（NoSuchMethodError / NoSuchMethodException）"
fingerprint:
  - "java.lang.NoSuchMethodError: '...' / java.lang.NoSuchFieldError: ..."
  - "java.lang.nosuchmethoderror: 'java.lang.object java.util.list.getfirst()'"
  - "java.lang.nosuchmethoderror: 'double net.minecraft.client.util.window.getscalefactor()'"
  - "java.lang.nosuchmethodexception: net.minecraft.nbt.compoundtag.putstring(java.lang.string,java.lang.string)"
  - "java.lang.nosuchmethoderror: 'boolean net.caffeinemc.mods.sodium.client.model.quad.bakedquadview.hascolor()'"
  - "java.lang.NoSuchMethodError: 'void net.caffeinemc.mods.sodium.api.vertex.buffer.VertexBufferWriter.push(...)'"
aliases:
  - "AbstractMethodError"
  - "IncompatibleClassChangeError"
  - "Incompatible mod set"
  - "java.lang.nosuchmethoderror: 'net.minecraft.resources.resourcelocation net.minecraft.resources.resourcelocation.parse(java.lang.string)'"
  - "java.lang.nosuchmethoderror: 'void net.caffeinemc.mods.sodium.api.vertex.buffer.vertexbufferwriter.push(org.lwjgl.system.memorystack, long, int, com.mojang.blaz"
  - "java.lang.abstractmethoderror: receiver class meteordevelopment.meteorclient.utils.render.meshvertexconsumerprovider$meshvertexconsumer does not define or inher"
  - "java.lang.NoSuchMethodException: net.minecraft.nbt.CompoundTag.putString(java.lang.String,java.lang.String)"
  - "返回类型 类名.方法名(参数类型)"
  - "boolean net.caffeinemc.mods.sodium.client.model.quad.BakedQuadView.hasColor()"
  - "java.lang.nosuchmethoderror: 'boolean net.caffeinemc.mods.sodium.client.model.quad.bakedquadview.hascolor()'"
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
count: 1105
confidence: "high"
status: "reviewed"
---

# 模组与方法不匹配（NoSuchMethodError / NoSuchMethodException）

## 问题表现

启动或运行中崩溃，日志里出现：

```text
java.lang.NoSuchMethodError: 'boolean net.caffeinemc.mods.sodium.client.model.quad.BakedQuadView.hasColor()'
java.lang.NoSuchMethodError: 'void net.caffeinemc.mods.sodium.api.vertex.buffer.VertexBufferWriter.push(...)'
java.lang.NoSuchMethodError: 'net.minecraft.resources.ResourceLocation net.minecraft.resources.ResourceLocation.parse(java.lang.String)'
java.lang.NoSuchMethodException: net.minecraft.nbt.CompoundTag.putString(java.lang.String,java.lang.String)
```

`NoSuchMethodError` 是运行时链接错误；`NoSuchMethodException` 通常是模组通过反射按名字找方法时没找到。两者都表示“调用方以为这个方法存在，但实际没有”。

## 先学会读方法签名

冒号后面的一般格式是：

```text
返回类型 类名.方法名(参数类型)
```

例如：

```text
boolean net.caffeinemc.mods.sodium.client.model.quad.BakedQuadView.hasColor()
```

- `BakedQuadView`：方法所属的类（被调用方）。
- `hasColor()`：方法名和参数。
- 下一行 `at TRANSFORMER/模组名@版本/...`：真正调用它的是谁。

**先看调用方，再看被调用方。** 绝大多数情况是调用方（附属模组）没有跟上被调用方（Sodium、Iris、Forge、原版）的版本。

## 常见类型与处理

### 类型 A：Sodium API 变更

典型：

```text
NoSuchMethodError: 'void net.caffeinemc.mods.sodium.api.vertex.buffer.VertexBufferWriter.push(...)'
NoSuchMethodError: 'boolean net.caffeinemc.mods.sodium.client.model.quad.BakedQuadView.hasColor()'
```

常见调用方：Flerovium、CreateBetterFPS 等渲染附属。

处理：

1. 更新调用方（Flerovium / CreateBetterFPS）到支持当前 Sodium 的版本。
2. 如果作者还没更新，回退 Sodium 到附属要求的版本。
3. 不要只更新 Sodium，否则附属会继续缺方法。

### 类型 B：原版/Forge 方法缺失

典型：

```text
NoSuchMethodError: 'net.minecraft.resources.ResourceLocation net.minecraft.resources.ResourceLocation.parse(java.lang.String)'
```

如果在 1.20.1 的 Forge 日志里看到 `ResourceLocation.parse`，通常是 Forge/游戏版本混用或安装不完整。

处理：

1. 用启动器重新安装与游戏版本匹配的 Forge。
2. 不要手动把 1.21 的库/模组放进 1.20.1。
3. 检查 `libraries/net/minecraftforge` 是否混了多个版本。

### 类型 C：反射按名字找方法

典型：

```text
NoSuchMethodException: net.minecraft.nbt.CompoundTag.putString(java.lang.String,java.lang.String)
```

常见于 ApricityUI 之类的模组用反射保存数据。生产环境的方法名/版本与开发环境不同，或模组还没适配当前游戏版本。

处理：

1. 更新该模组；这类错误有时只影响局部功能（例如本地存储保存失败），不一定崩溃。
2. 如果游戏能正常运行，可以先观察；如果每次保存都报错，按堆栈点名模组更新到同一游戏版本；仍失败就移除它。
3. 不要为了这一条去改原版 jar。

### 类型 D：前置 API 变更

典型：Iris、CommonNetwork、JEI、FastUtil 等 API 方法缺失。

处理：更新调用方模组；若调用方要求的前置版本更高，同时更新前置。

## 日志定位

1. 复制异常行的完整签名。
2. 看下一行 `at TRANSFORMER/...` 的模组名与版本，这是调用方。
3. 看签名里的类名，这是被调用方。
4. 记录游戏版本、加载器版本、被调用方版本。

## 排查步骤

1. 先更新调用方模组。
2. 如果调用方已是最新，回退被调用方到兼容版本。
3. 检查是否混装多个版本/分支（Sodium、Iris 尤其常见）。
4. 如果签名指向 `net.minecraft.*`，优先检查游戏/加载器版本，而不是模组。
5. 仍复现时用折半法禁用模组定位。

## 解决方法

### 情况 A：附属跟不上 Sodium/Iris

更新附属；没有更新就回退 Sodium/Iris，保持配套。

### 情况 B：Forge/原版方法缺失

重装匹配版本的 Forge/游戏，不要跨版本混装。

### 情况 C：反射方法缺失

更新模组；只影响局部功能时可暂时忽略，但不要长期保留。

## 实战补充（OptiFine / API 变动）

1. 堆栈含 OptiFine 类（Config、CustomColorizer）→ 按 OptiFine 冲突处理。
2. 模组更新后 API 变动 → 把调用方和被调用方都更新到同一游戏版本。
3. 不要混用不同 Minecraft 版本的模组 jar。

## 还解决不了怎么办


请提供：完整异常行、异常下一行的模组名/版本、游戏与加载器版本、相关前置版本。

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

- [模组与字段不匹配（NoSuchFieldError / NoSuchFieldException）](/error/错误码/nosuchfieldexception)
- [类链接 / 字节码错误（LinkageError、VerifyError 等）](/error/错误码/linkageerror)
- [渲染线程违规（RenderSystem called from wrong thread / render pass）](/error/错误码/illegal-state-render-thread)
