---
title: "模组与字段不匹配（NoSuchFieldError / NoSuchFieldException）"
fingerprint:
  - ": : java.lang.NoSuchFieldException: pokemonEntityFunctions"
  - "java.lang.nosuchfielderror: animatedsprites"
  - "java.lang.nosuchfielderror: tesselation_shaders"
  - "java.lang.nosuchfieldexception: pokemonentityfunctions"
  - "caused by: java.lang.nosuchfieldexception: xaero_chunkdirty"
  - "java.lang.NoSuchFieldError: class io.github.reserveword.imblocker... does not have member field '... windowsCompatibilitySettings'"
aliases:
  - "Caused by: java.lang.NoSuchFieldException: xaero_chunkDirty"
  - "java.lang.NoSuchFieldException: health"
  - "Caused by: java.lang.NoSuchFieldException: path"
  - "java.lang.nosuchfielderror: class fi.dy.masa.litematica.config.configs$infooverlays does not have member field 'fi.dy.masa.malilib.config.options.configdouble v"
  - "java.lang.nosuchfielderror: class traben.entity_model_features.emfmanager does not have member field 'it.unimi.dsi.fastutil.objects.object2objectlinkedopenhashm"
  - "java.lang.nosuchfielderror: class io.github.reserveword.imblocker.common.imblockerautoconfig does not have member field 'io.github.reserveword.imblocker.common."
  - "java.lang.NoSuchFieldError: tesselation_shaders"
  - "java.lang.NoSuchFieldException: pokemonEntityFunctions"
  - "class 目标类 does not have member field '字段类型 字段名'"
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
mc_version: "1.21.1"
java_version: "21"
related_mods: []
count: 43
confidence: "high"
status: "reviewed"
---

# 模组与字段不匹配（NoSuchFieldError / NoSuchFieldException）

## 问题表现

日志里出现：

```text
java.lang.NoSuchFieldError: class io.github.reserveword.imblocker... does not have member field '... windowsCompatibilitySettings'
java.lang.NoSuchFieldError: animatedSprites
java.lang.NoSuchFieldError: tesselation_shaders
java.lang.NoSuchFieldException: pokemonEntityFunctions
Caused by: java.lang.NoSuchFieldException: xaero_chunkDirty
```

`NoSuchFieldError` 是运行时链接错误；`NoSuchFieldException` 通常是模组用反射按字段名查找失败。

## 先读字段签名

常见两种格式：

```text
class 目标类 does not have member field '字段类型 字段名'
java.lang.NoSuchFieldException: 字段名
```

- 第一种：目标类确实没有这个字段，通常是目标模组版本变了。
- 第二种：反射按名字找，字段被改名/删除，或当前环境用了不同映射。

## 常见类型与处理

### 类型 A：附属模组与主体版本不匹配

典型：

```text
NoSuchFieldError: class fi.dy.masa.litematica.config.Configs$InfoOverlays does not have member field '... verifier_error_hilight_alpha'
```

Litematica / MaLiLib / MiniHUD 这类同作者模组必须成套更新。

处理：把同作者的模组统一到同一版本，不要只更新其中一个。

### 类型 B：Cobblemon 附属反射字段

典型：

```text
NoSuchFieldException: pokemonEntityFunctions
```

来自 FollowMe 等附属按字段名反射 Cobblemon 内部数据。Cobblemon 更新后字段改名/移除就会这样。

处理：

1. 更新 FollowMe 到支持当前 Cobblemon 的版本。
2. 若 FollowMe 没更新，回退 Cobblemon 或暂时移除 FollowMe。
3. 这类错误通常只影响附属功能，不一定会让游戏崩溃。

### 类型 C：小地图/渲染模组字段

典型：

```text
NoSuchFieldException: xaero_chunkDirty
NoSuchFieldError: tesselation_shaders
NoSuchFieldError: animatedSprites
```

通常是 Xaero、OptiFine/光影、动画资源类模组版本不匹配。

处理：更新对应模组；同时检查是否混装了 OptiFine 与 Sodium/Iris 两套体系。

### 类型 D：配置/兼容层字段

典型：ImBlocker 的 `windowsCompatibilitySettings`、EMF 的 `rootPartsPerEntityTypeForVariation`。

处理：更新模组；如果是最新版本仍报错，向作者反馈字段签名。

## 日志定位

1. 记录字段名和它所属的类。
2. 看异常下方第一个 `at TRANSFORMER/...` 的模组，这是调用方。
3. 判断字段属于哪个主体模组（Cobblemon、Xaero、Litematica 等）。
4. 对比调用方与主体的版本要求。

## 排查步骤

1. 更新调用方模组。
2. 若调用方要求特定主体版本，按发布页配对。
3. 同作者模组成套更新。
4. 检查是否混装多个版本/分支。
5. 仍复现时用折半法禁用模组。

## 解决方法

### 情况 A：附属与主体不匹配

更新附属；没有更新就回退主体或移除附属。

### 情况 B：反射字段改名

更新模组；只影响局部功能时可暂时忽略。

### 情况 C：同作者模组版本不一致

统一 Litematica/MaLiLib、Xaero 系列等成套版本。

## 还解决不了怎么办


请提供：完整异常行、字段名、调用方模组与版本、主体模组与版本。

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

- [模组与方法不匹配（NoSuchMethodError / NoSuchMethodException）](/error/错误码/nosuchmethoderror)
- [类链接 / 字节码错误（LinkageError、VerifyError 等）](/error/错误码/linkageerror)
- [Mixin 目标/定义不匹配（The specified mixin / InvalidMixinException）](/error/错误码/mixin-class-target-missing)
