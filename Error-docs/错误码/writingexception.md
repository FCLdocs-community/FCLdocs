---
title: "配置写入失败（WritingException: An I/O error occured）"
fingerprint: "com.electronwill.nightconfig.core.io.WritingException: An I<path> error occured"
aliases:
  - "com.electronwill.nightconfig.core.io.WritingException: Failed to write (REPLACE_ATOMIC) the config to: <path> #.#.#\\save"
  - "com.electronwill.nightconfig.core.io.WritingException: Failed to write (REPLACE_ATOMIC) the config to: <path> #.#.#\\save"
  - "com.electronwill.nightconfig.core.io.WritingException: Failed to write (REPLACE_ATOMIC) the config to: <path> era PRO\\sa"
category: "file"
severity: "blocking"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "1.20.1"
java_version: "17"
related_mods:
count: 51
confidence: "high"
status: "reviewed"
---

# 配置写入失败（WritingException: An I/O error occured）

## 问题表现

启动或保存配置时崩溃：

```text
com.electronwill.nightconfig.core.io.WritingException: An I/O error occured
com.electronwill.nightconfig.core.io.WritingException: Failed to write (REPLACE_ATOMIC) the config to: ...\serverconfig\openpartiesandclaims-server.toml
```

## 这类日志属于什么

- 属于配置文件写入失败：权限、磁盘空间、只读目录、文件被占用。
- `Failed to write ...` 后面的路径就是写不进去的文件。
- 常见于服务端 `serverconfig`、整合包目录被同步盘锁定、手机存储权限。

## 可能原因

1. 目录只读/没有写权限。
2. 磁盘空间不足。
3. 另一个游戏/编辑器占用了配置文件。
4. 云同步（OneDrive 等）锁文件。
5. 路径过长或含特殊字符。

## 日志定位

1. 复制 `Failed to write` 后面的路径。
2. 检查该文件/目录是否可写。
3. 看磁盘剩余空间。
4. 确认没有第二个实例在运行。

## 排查步骤

1. 关闭所有游戏/编辑器/同步盘。
2. 检查目录权限，取消只读。
3. 清理磁盘空间。
4. 备份后删除该配置文件，让游戏重建。
5. 仍失败时把游戏目录移到本地非同步盘。

## 解决方法

### 情况 A：权限/只读

给游戏目录写权限，取消只读。

### 情况 B：文件占用

关闭占用程序，或重启后再启动。

### 情况 C：配置损坏

删除对应配置文件重建。

## 还解决不了怎么办


请提供：完整路径、操作系统、磁盘空间、是否使用同步盘、完整日志。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

