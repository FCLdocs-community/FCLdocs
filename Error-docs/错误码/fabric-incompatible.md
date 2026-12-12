---
title: "模组与游戏或彼此不兼容（Fabric）"
fingerprint:
  - "net.fabricmc.loader.impl.formattedexception: some of your mods are incompatible with the game or each other!"
  - "net.fabricmc.loader.impl.formattedexception: mod resolution encountered an incompatible mod set!"
  - "net.fabricmc.loader.impl.discovery.modresolutionexception: some of your mods are incompatible with the game or each other!"
aliases:
  - "caused by: net.fabricmc.loader.impl.discovery.modresolutionexception: some of your mods are incompatible with the game or each other!"
  - "- Mod 'Sodium Extra' (sodium-extra) 0.5.4 requires version 0.5.0 or later of sodium, which is missing!"
  - "- Mod 'Iris' (iris) 1.7.0 requires version 1.20.1 of minecraft, but only 1.21.1 is present!"
  - "- Mod 'Fabric API' (fabric-api) 0.90.0 requires version 0.91.0 or later of fabricloader, which is missing!"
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

# 模组与游戏或彼此不兼容（Fabric）

## 问题表现

Fabric 在加载模组时直接退出：

```text
net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!
net.fabricmc.loader.impl.FormattedException: Mod resolution encountered an incompatible mod set!
Caused by: net.fabricmc.loader.impl.discovery.ModResolutionException: Some of your mods are incompatible with the game or each other!
```

## 这类日志属于什么

- 这是 Fabric 的**依赖解析结果**，不是崩溃根因本身。
- 真正的信息在它下面的“依赖树”里：哪一行以 `-` 开头、哪个模组 `requires` 哪个版本。
- 只要看懂了依赖树，就能直接知道是哪个模组要求什么版本，而不必盲目禁用模组。

## 如何读依赖树

日志通常长这样：

```text
- Mod 'Sodium Extra' (sodium-extra) 0.5.4 requires version 0.5.0 or later of sodium, which is missing!
- Mod 'Iris' (iris) 1.7.0 requires version 1.20.1 of minecraft, but only 1.21.1 is present!
- Mod 'Fabric API' (fabric-api) 0.90.0 requires version 0.91.0 or later of fabricloader, which is missing!
```

读法：

1. `Mod '显示名' (modid) 当前版本`：出问题的模组。
2. `requires ... of 目标模组`：它要求的目标与版本。
3. `which is missing`：目标没装。
4. `but only X is present`：目标版本不符。
5. 多行 `-` 可能表示同一个冲突链，先从最上面一条看。

## 可能原因

1. 模组要求的 Minecraft 版本与当前实例不一致。
2. 缺少前置模组，或前置版本太低。
3. Fabric Loader / Fabric API 版本太旧。
4. 两个模组互相要求不同版本的前置。
5. 整合包混装了不同来源的模组。

## 排查步骤

1. 复制依赖树里第一条 `requires ...`，确认目标模组是否安装。
2. 如果缺失，安装对应前置，版本要满足 `requires`。
3. 如果版本不符，升级/降级目标模组。
4. 如果多个模组要求同一前置的不同版本，找能同时满足的版本；找不到就二选一。
5. 更新 Fabric Loader 和 Fabric API 到整合包要求版本。
6. 仍冲突时用折半法，但优先按依赖树处理，不要盲删。

## 解决方法

### 情况 A：缺前置

按 `requires ... of ...` 补装。注意是 modid，不是显示名。

### 情况 B：游戏版本不符

核对模组发布页标注的 Minecraft 和加载器版本，选择支持当前实例的构建。

### 情况 C：前置版本冲突

选择一个能同时满足所有模组的版本；做不到时移除冲突的一方。

### 情况 D：Loader/API 太旧

更新 Fabric Loader / Fabric API，再重启。

## 实战补充（26.x 模组混进 1.21.1 实例）

日志是：

```text
- 模组 'MaLiLib' (malilib) 0.31.0 需要 'Minecraft' (minecraft) 的 从 26.4（含）到 27.1（不含）的任意版本，
  但已经安装了的版本 1.21.1 不对！
- 模组 'MaLiLib' (malilib) 0.31.0 与 模组 'Sodium' (sodium) 的 0.9.4- 以下任意版本 不兼容
- 模组 'Tweakeroo' (tweakeroo) 0.31.0 需要 'Minecraft' 的 从 26.4（含）到 27.1（不含）的任意版本
```

这是把 26.4 版本的 `malilib`、`tweakeroo` 放进了 1.21.1 实例，而且 mods 里同时有两个 `tweakeroo`（0.21.61 和 0.31.0）。Fabric 会优先选中错误的版本，然后报不兼容。

处理：

1. 删除 `malilib 0.31.0` 和 `tweakeroo 0.31.0`。
2. 保留 1.21.1 的 `tweakeroo 0.21.61`，装回与它配套的 `malilib 0.21.x`。
3. 不要只改 jar 名字或 `fabric.mod.json` 里的版本号，会继续崩。

## 实战补充（英文依赖树里的 between 区间）

日志是：

```text
- Mod '宵夜的简易挠痒触手' (xiaoyes-simple-tk-tentacle) 5.4.4 requires any version between 26.2 (inclusive) and 26.3- (exclusive) of 'Minecraft' (minecraft), but only the wrong version is present: 26.1.2!
```

`between A (inclusive) and B (exclusive)` 就是大于等于 A、小于 B。`26.3-` 末尾的 `-` 只是版本构建分隔符，等同于 `26.3`。

这个模组要求 Minecraft 大于等于 26.2、小于 26.3，实例是 26.1.2。请选择支持 26.1.2 的模组版本。若没有兼容版本，可暂时移除该模组，或另建符合要求的游戏实例。

## 还解决不了怎么办


请提供：完整依赖树（从 `Incompatible mods found` 到最后）、Fabric Loader 版本、游戏版本、mods 列表。只发第一行 `Some of your mods are incompatible` 无法判断。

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

- [Fabric 入口点错误](/error/错误码/fabric-entrypoint)
- [Fabric 缺少 Kotlin 适配器](/error/错误码/kotlin-adapter-missing)
- [缺少前置模组](/error/错误码/mod-dependency-missing)
- [Fabric Class Tweaker 格式/命名空间不匹配](/error/错误码/classtweakerformatexception)
