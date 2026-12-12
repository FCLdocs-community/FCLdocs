---
title: "classpath 里有重复的 ASM（duplicate ASM classes）"
fingerprint:
  - "java.lang.IllegalStateException: duplicate ASM classes found on classpath"
aliases:
  - "duplicate ASM classes found on classpath"
category: "launcher"
severity: "blocking"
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

# classpath 里有重复的 ASM（duplicate ASM classes）

## 问题表现

启动时 Fabric Loader 直接拒绝：

```text
java.lang.IllegalStateException: duplicate ASM classes found on classpath:
jar:file:.../asm/9.10.1/asm-9.10.1.jar!/org/objectweb/asm/ClassReader.class,
jar:file:.../asm-all/5.0.4/asm-all-5.0.4.jar!/org/objectweb/asm/ClassReader.class
```

## 这类日志属于什么

- 运行库目录里同时有两套 ASM：新版 `asm-9.x` 和旧版 `asm-all-5.0.4`。
- Fabric Loader 不允许同一个类出现两次，于是在初始化阶段直接退出。
- 常见于旧启动器、手动拼 libraries、或旧版本 JSON 没有清理旧依赖。

## 解决方法

1. 删除旧版 `asm-all-5.0.4.jar`（`libraries/org/ow2/asm/asm-all/5.0.4`）。
2. 或在 FCL 里重新安装该版本、更新 FCL，让 `libraries` 重新生成。
3. 问题是运行库重复，不用删模组。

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

- [Fabric Loader 太旧（读不了 Java 25 类）](/error/错误码/fabric-loader-too-old)
- [Fabric Loader 未初始化](/error/错误码/fabric-loader-not-initialized)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
