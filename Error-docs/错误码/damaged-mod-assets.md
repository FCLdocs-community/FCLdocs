---
title: "模组资源损坏（Missing fallback icons / The mod is damaged）"
fingerprint:
  - "java.lang.RuntimeException: Missing fallback icons. The mod is damaged"
aliases:
  - "Missing fallback icons"
  - "The mod is damaged"
category: "mods"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "zl"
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

# 模组资源损坏（Missing fallback icons / The mod is damaged）

## 问题表现

资源重载时出现：

```text
java.util.concurrent.CompletionException: java.lang.RuntimeException: Missing fallback icons. The mod is damaged
	at nukeduck.armorchroma.config.IconData.lambda$load$1(IconData.java:96) ~[armorchroma-1.2.6_mapped_srg_1.20.1.jar]
```

之后可能出现：

```text
java.lang.IllegalStateException: Failed to load registries due to above errors
```

## 这类日志属于什么

- 某个模组的 jar 不完整或资源文件损坏，加载兜底图标时直接抛异常。
- 后面的注册表加载失败、创建世界失败，都是资源重载失败后的连锁反应，不是独立问题。

## 解决方法

1. 重新下载日志里点名的模组，替换旧 jar（常见于下载不完整或解压损坏）。
2. 不需要这个模组的话，暂时移除它。
3. 先重下模组 jar；资源包和存档不用动，问题在 jar 本身。
4. 整合包用户可以直接校验文件，或重新解压整合包。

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

- [Forge / NeoForge 模组加载失败](/error/错误码/mod-loading-failed)
- [区块 NBT 损坏](/error/错误码/chunk-nbt-read-error)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
