---
title: "手动触发的调试崩溃（F3+C / Ctrl+F3+C）"
fingerprint:
  - "java.lang.error: manually triggered debug crash"
  - "manually triggered debug crash"
aliases:
  - "F3+C"
  - "Ctrl+F3+C"
category: "debug"
severity: "warning"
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

# 手动触发的调试崩溃（F3+C / Ctrl+F3+C）

## 问题表现

```text
java.lang.Error: Manually triggered debug crash
```

或：

```text
A fatal error has been detected by the Java Runtime Environment:
EXCEPTION_ACCESS_VIOLATION
```

崩溃前聊天框会出现“F3+C 已被按下”和约 8 秒倒计时。

## 这类日志属于什么

- 这是 Minecraft 自带的调试功能，不是 Bug。
- **F3+C**：抛出未捕获的 `java.lang.Error`，生成 `hs_err_pidXXXX.log`。
- **Ctrl+F3+C**：直接在原生层触发空指针，生成 `hs_err_pidXXXX.log`。
- 不会损坏存档。

## 处理

1. 不需要修复，正常重启游戏即可。
2. 删除游戏目录下生成的 `hs_err_pidXXXX.log`。
3. F3+C 的正常功能是复制坐标，点按即可，不要长按超过 10 秒，注意别按到 Ctrl。


## 还解决不了怎么办


请提供：完整堆栈（`Math.floorDiv` 下面的模组行）、复现场景、配置改动。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。
