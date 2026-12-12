---
title: "资源 ID 含非法字符（ResourceLocationException）"
fingerprint:
  - "net.minecraft.resources.ResourceLocationException: Non [a-z0-9/._-] character in path of location"
  - "non [a-z0-9/._-] character in path of location"
  - "non [a-z0-9_.-] character in namespace"
aliases:
  - "ResourceLocationException"
  - "Invalid resource location"
  - "模组把中文拼进了资源 ID"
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
related_mods:
  - "ArcaneVortex"
confidence: "high"
status: "reviewed"
---

# 资源 ID 含非法字符（ResourceLocationException）

## 问题表现

创建或加载世界时崩溃，日志里出现：

```text
java.util.concurrent.ExecutionException: net.minecraft.ResourceLocationException:
  Non [a-z0-9/._-] character in path of location: arcanevortex:auto_vanilla_淬炼金核
	at net.minecraft.resources.ResourceLocation.<init>(ResourceLocation.java:40)
	at com.erchien.arcanevortex.ArcaneVortex.rl(ArcaneVortex.java:34)
	at com.erchien.arcanevortex.Content.Block.RelicBrassBlock.VanillaCraftingBridge.toVanillaShaped(...)
	at ...VanillaRecipeInjector.injectRecipes(...)
```

崩溃前常见：

```text
Failed to load level data or datapacks, can't proceed with server load
```

## 这类日志属于什么

- Minecraft 的 `ResourceLocation` 只允许小写字母、数字和 `_ - . /`；中文、空格、大写字母都不合法。
- 这不是文件路径问题（文件路径报的是 `InvalidPathException`），而是**模组在运行时生成了非法 ID**。
- 最常见于模组把物品的**本地化显示名**拼进配方/注册 ID：中文环境下就变成 `auto_vanilla_淬炼金核`。
- 属于模组自身 bug，通常出现在 Alpha / Beta 版本。

## 日志定位

1. 复制 `location:` 后面的完整 ID；冒号前是命名空间，一般就是模组 ID（例如 `arcanevortex`）。
2. 看下一行 `at ...` 里第一个模组包名，确认是哪个模组生成的。
3. 注意区分：
   - `Non [a-z0-9/._-] character in path of location` → 本文，资源 ID 非法；
   - `java.nio.file.InvalidPathException: Illegal char` → 文件/文件夹名非法。

## 解决方法

1. 更新日志里点名的模组到修复版本；Alpha/Beta 版本优先怀疑。
2. 没有修复版本时，直接移除该模组。移除模组不会损坏存档。
3. 临时验证：把游戏语言切成英文后再进一次世界。如果不再崩，说明确实是本地化名称被拼进了 ID；这只是验证手段，不是长期方案。
4. 如果是自定义数据包/配方：把 namespace 和 path 改成小写英文、数字、下划线或短横线。
5. 不要只删配方文件或手改存档绕过，模组加载时会重新生成。

## 实战补充（ArcaneVortex 0.6.8 Alpha）

日志里如果看到下面这些，基本可以锁定 ArcaneVortex：

- `at com.erchien.arcanevortex...VanillaCraftingBridge.toVanillaShaped`
- `ArcaneVortex [Alpha]-0.6.8-1.20.1-Forge.jar`
- 崩溃发生在点击「创建新的世界」或加载世界、数据包重载阶段
- 同日志里还有 `[ArcaneVortex] OS not supported: linux`、`Now try to cheat` 之类的着色器提示

处理建议：

1. 优先移除 `ArcaneVortex 0.6.8`（Alpha 版本），或换成本文写作时已修复该问题的新版。
2. 切英文语言只用于确认原因，不建议长期靠改语言运行。
3. 同日志里的这些**不是**本次崩溃原因，不用一起处理：
   - `Parsing error loading recipe sjap_adder:... Unknown item 'iceandfire:...'`：缺少 Ice and Fire，配方被跳过；
   - `Mod mixin into Embeddium internals detected` / Oculus 修改 Embeddium：兼容性警告；
   - `Shader ... could not find sampler/uniform`、`Program ... linking failed`：模组自带着色器警告，游戏已经继续加载。

## 还解决不了怎么办


请提供：`location:` 后面的完整 ID、堆栈里第一个模组包名、模组版本、是创建世界还是加载存档时崩溃。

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

- [路径包含非法字符（InvalidPathException）](/error/错误码/invalid-path-illegal-char)
- [资源与数据错误（配方 / 物品 / 模型）](/error/存档与资源/资源与数据错误)
- [JSON 解析失败（JsonSyntaxException）](/error/错误码/jsonsyntaxexception)
