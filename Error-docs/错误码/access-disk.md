---
title: "权限或磁盘空间错误"
fingerprint:
  - "caused by: java.nio.file.accessdeniedexception: <path>"
  - "caused by: android.system.errnoexception: open failed: enospc (no space left on device)"
  - "caused by: java.nio.file.accessdeniedexception: <path> mc [forge] bmc4 (1)\\config\\fml.toml"
  - "[render thread/info]: [stderr]: caused by: java.io.ioexception: exec failed, error: 13 (permission denied)"
aliases:
  - "caused by: android.system.errnoexception: open failed: enospc (no space left on device)"
  - "caused by: java.nio.file.accessdeniedexception: <path> mc [forge] bmc4 (1)\\config\\fml.toml"
  - "[render thread/info]: [stderr]: caused by: java.io.ioexception: exec failed, error: 13 (permission denied)"
  - "caused by: java.nio.file.accessdeniedexception: <path>"
category: "access"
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

# 权限或磁盘空间错误

## 问题表现

写入/读取文件失败，安装或运行中断。

```text
[render thread/info]: [stderr]: caused by: java.io.ioexception: exec failed, error: 13 (permission denied)
```


## 可能原因

- 存储权限不足、磁盘已满或目录只读。

## 排查方法

- 看是 Permission denied、No space left 还是只读。

## 解决方法

1. 在系统设置里给 FCL“所有文件访问”权限；清理至少 2～3G 空间；仍失败就把实例换到内置存储的可写目录。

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

- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
