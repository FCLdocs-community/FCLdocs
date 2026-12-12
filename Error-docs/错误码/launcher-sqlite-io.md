---
title: "启动器数据库损坏（SQLite disk I/O error）"
fingerprint:
  - "android.database.sqlite.SQLiteDiskIOException: disk I/O error (code 4874 SQLITE_IOERR_SHMSIZE)"
  - "while compiling: PRAGMA journal_mode"
aliases:
  - "SQLITE_IOERR_SHMSIZE"
  - "启动器闪退 SQLite"
  - "PRAGMA journal_mode 失败"
category: "launcher"
severity: "crash"
log_type:
  - "fcl"
launcher:
  - "FCL"
mc_version: "unknown"
java_version: "unknown"
related_mods: []
confidence: "high"
status: "reviewed"
---

# 启动器数据库损坏（SQLite disk I/O error）

## 问题表现

FCL 启动器自己还没进游戏就退出，会话日志只有一段 Android SQLite 堆栈：

```text
android.database.sqlite.SQLiteDiskIOException: disk I/O error (code 4874 SQLITE_IOERR_SHMSIZE): , while compiling: PRAGMA journal_mode
	at android.database.sqlite.SQLiteConnection.nativePrepareStatement(Native Method)
```

说明启动器的数据库（Room/SQLite）在写入或打开时失败，常见于存储空间不足、外置卡只读或数据库文件损坏。

## 解决方法

1. 先看手机存储是否已满，腾出至少 2～3G 空间。
2. 设置 → 应用 → FCL → 存储，先清“缓存”；不行再清“存储空间”（会丢启动器设置，存档先另备份）。
3. 把 FCL 的 `.minecraft` 目录移到内置存储其它路径，避开被系统只读挂载的外置卡。
4. 重启手机后再打开启动器；仍报同一错误就重装 FCL。
