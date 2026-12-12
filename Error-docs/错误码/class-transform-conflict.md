---
title: "模组转换器冲突导致缺类（Transformer / NoClassDefFoundError）"
fingerprint:
  - "Caused by: java.lang.IllegalArgumentException ... at dev.galacticshaders.loader.UniformTransformer.transform"
aliases:
  - "NoClassDefFoundError: net/coderbot/iris/Iris"
  - "dev.galacticshaders.loader.UniformTransformer"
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
  - "galacticshaders"
  - "angelica"
confidence: "high"
status: "reviewed"
---

# 模组转换器冲突导致缺类（Transformer / NoClassDefFoundError）

## 问题表现

日志最后是缺类，但真正出错的是前面的字节码转换器：

```text
java.lang.NoClassDefFoundError: net/coderbot/iris/Iris
	at ...GameSettings.handler$zfe000$angelica$InitializeShaders(GameSettings.java:1736)
Caused by: java.lang.ClassNotFoundException: net.coderbot.iris.Iris
	...
Caused by: java.lang.IllegalArgumentException
	at dev.galacticshaders.loader.UniformTransformer$1.<init>(UniformTransformer.java:12)
	at dev.galacticshaders.loader.UniformTransformer.transform(UniformTransformer.java:12)
```

## 这类日志属于什么

- 类不是没装，而是在加载时被某个模组的 transformer 打断，最后才报成 `NoClassDefFoundError`。
- 这里 `GalacticShaders` 的 `UniformTransformer` 抛了 `IllegalArgumentException`，把 Angelica 的光影入口 `net.coderbot.iris.Iris` 一起带崩。

## 解决方法

1. 先移除或更新日志里那个 transformer 所属的模组（示例是 `GalacticShaders`）。
2. 移除或更新转换器所属的模组；缺类会随转换器一起恢复，别单独补 jar。
3. 1.7.10 的光影入口由 Angelica 提供；要用光影就用 Angelica 自带的，不要同时装这个转换器。
4. 确认 Angelica 和 GTNHLib 是最新版本。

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

- [找不到类（ClassNotFoundException）（通用）](/error/错误码/classnotfoundexception)
- [Mixin 注入失败](/error/错误码/mixin-apply-failed)
- [类初始化失败（ExceptionInInitializerError）](/error/错误码/exceptionininitializererror)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
