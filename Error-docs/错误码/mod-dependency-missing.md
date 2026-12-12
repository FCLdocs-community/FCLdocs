---
title: "缺少前置模组或依赖版本不满足"
fingerprint:
  - "Missing or unsupported mandatory dependencies: Mod ID: ... Requested by: ... / ... requires ... which is missing"
  - "[main/error]: missing or unsupported mandatory dependencies:"
  - "common network requires any version of fabric-api, which is missing!"
  - "- mod 'trender' (trender) 1.0.17 requires any version of fabric-api, which is missing!"
  - "- mod 'just enough items' (jei) **.**.**.** requires any version between 0.6.10 (inclusive) and 1.0.0 (exclusive) of mezz_config, which is missing!"
aliases:
  - "which is missing"
  - "mandatory dependency"
  - "[main/error]: missing or unsupported mandatory dependencies:"
  - "[main/error] [net.minecraftforge.fml.loading.modsorter/loading]: missing or unsupported mandatory dependencies:"
  - "- mod 'trender' (trender) 1.0.17 requires any version of fabric-api, which is missing!"
  - "- mod 'just enough items' (jei) **.**.**.** requires any version between 0.6.10 (inclusive) and 1.0.0 (exclusive) of mezz_config, which is missing!"
  - "common network requires any version of fabric-api, which is missing!"
  - "- mod 'combine' (combine) 0.0.1 requires any version of fabric-language-kotlin, which is missing!"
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
count: 1075
confidence: "high"
status: "reviewed"
---

# 缺少前置模组或依赖版本不满足

## 问题表现

启动时提示缺失必需依赖，或依赖版本范围不满足。

```text
- mod 'just enough items' (jei) **.**.**.** requires any version between 0.6.10 (inclusive) and 1.0.0 (exclusive) of mezz_config, which is missing!
```


## 先看是不是“模组与游戏版本不兼容”

如果日志是：

```text
Missing or unsupported mandatory dependencies:
Mod ID: 'minecraft', Requested by: 'xiaoxiang_cultivation', Expected range: '[1.20.1,1.21)', Actual version: '26.4'
```

这不是“缺前置”，而是这个模组只支持 Minecraft 1.20.1–1.20.x，当前却是 26.4。补前置没有用：

- 删除该模组，换支持 26.4 的版本；
- 或新建 1.20.1 Forge 实例，把模组装到对应版本。

## 可能原因

- 没有安装某个模组的前置。
- 前置版本过旧或过新，不在要求范围内。

## 排查方法

- 看 `Mod ID` / `Requested by` 找到缺的具体前置。
- 核对前置版本是否落在要求区间。

## 解决方法

1. 按日志里的 requires / which is missing，安装对应游戏版本、对应加载器的前置。
2. 把前置更新或回退到日志给出的版本区间；仍不满足就移除依赖它的模组。

## 实战补充（要求更高的 Forge / NeoForge 版本）

如果日志是：

```text
Missing or unsupported mandatory dependencies:
Mod ID: 'forge', Requested by: 'irons_spells_js', Expected range: '[47.4.0,)', Actual version: '47.3.22'
```

`Mod ID` 这里是 `forge`，不是模组缺装，而是 `irons_spells_js` 要求 Forge 47.4.0 或更高，当前实例是 47.3.22。

处理：

1. 在启动器里把 Forge 升级到 47.4.0 或更高，再启动。
2. 不想升级加载器，就移除 `irons_spells_js`，或换成支持 47.3.22 的旧版本。
3. 不要只改 `mods.toml` 里的版本号，加载器仍会拒绝。

`[47.4.0,)` 表示大于等于 47.4.0，没有上限。

## 实战补充（Fabric ModResolution 报告）

如果日志是 Fabric 的 Mod Resolution 报告：

```text
ModResolutionException: Could not find required mod:
  mod 'xxx' requires any version of fabric-api, which is missing!
```

处理顺序：

1. 按报错逐条补齐 `requires ... of ...` 里的前置。
2. 版本区间 `[18.0,)` 表示 ≥18.0，`[19,20)` 表示 ≥19 且 &lt;20。
3. 从同一发行页选择与游戏版本、加载器完全一致的构建。
4. 只装主模组、漏装前置是最常见原因。

## 实战补充（创建模组实例时找不到 GeckoLib）

如果日志是：

```text
[modloading-worker-0/ERROR]: Failed to create mod instance. ModID: sras, class net.mcreator.sras.SrasMod
java.lang.NoClassDefFoundError: software/bernie/geckolib/animatable/GeoItem
Caused by: java.lang.ClassNotFoundException: software.bernie.geckolib.animatable.GeoItem
```

`software.bernie.geckolib` 是 GeckoLib 的包名，说明 `sras` 这个模组需要 GeckoLib，但实例里没有装或版本不对。

处理：

1. 安装与当前 Minecraft 版本匹配的 GeckoLib（Forge / Fabric 版本不要混用）。
2. 已经装过的话，删除旧版本，只保留一个 GeckoLib。
3. 不需要 `sras` 的话，直接把它移除。

## 还解决不了怎么办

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

- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [类初始化失败（NoClassDefFoundError）（系统信息库(oshi)）](/error/错误码/no-class-def-oshi)
- [类初始化失败（NoClassDefFoundError）（SDL / LWJGL）](/error/错误码/no-class-def-sdl-lwjgl)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
