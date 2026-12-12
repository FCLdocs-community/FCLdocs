---
title: "jar / 压缩包损坏（ZipException）"
fingerprint:
  - "java.util.zip.ZipException: zip END header not found"
  - "error: invalid or corrupt jarfile <path>"
  - "java.util.zip.zipexception: zip file is empty"
  - "java.util.zip.ziperror: zip end header not found"
  - "caused by: java.util.zip.zipexception: invalid cen header (bad entry name or comment)"
aliases:
  - "zip END header not found"
  - "corrupt jarfile"
  - "caused by: java.util.zip.zipexception: zip end header not found"
  - "java.util.zip.zipexception: zip end header not found"
  - "error: invalid or corrupt jarfile <path>"
  - "caused by: java.util.zip.zipexception: only deflated entries can have ext descriptor"
  - "caused by: java.util.zip.zipexception: invalid cen header (bad signature)"
  - "java.util.zip.zipexception: zip file is empty"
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
mc_version: "unknown"
java_version: "unknown"
related_mods: []
count: 797
confidence: "high"
status: "reviewed"
---

# jar / 压缩包损坏（ZipException）

## 问题表现

加载时提示压缩包结构损坏（如 zip END header not found）。

```text
caused by: java.util.zip.zipexception: invalid cen header (bad entry name or comment)
```


## 可能原因

- 文件下载中断或复制出错，zip 不完整。

## 排查方法

- 看报错指向的 jar/压缩包。

## 解决方法

1. 删除该文件并重新下载。
2. 确认下载源可用、磁盘空间足够。

## 实战补充（重复/损坏模组）

`ZipException: zip END header not found` 常见于：

1. 模组 jar 下载不完整（大小为 0 或明显偏小）。
2. 同一模组多个版本冲突。
3. 压缩包实际不是 jar。

处理：重新下载该 jar → 删除重复版本 → 确认文件能正常解压。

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

- [模块解析冲突（ResolutionException）](/error/错误码/resolutionexception)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
