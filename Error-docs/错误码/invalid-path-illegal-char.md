---
title: "路径包含非法字符（InvalidPathException）"
fingerprint:
  - "java.nio.file.InvalidPathException: Illegal char"
aliases:
  - "Illegal char <?> at index"
  - "WindowsPathParser"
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
related_mods:
confidence: "high"
status: "reviewed"
---

# 路径包含非法字符（InvalidPathException）

## 问题表现

启动失败：

```text
java.nio.file.InvalidPathException: Illegal char ＜?＞ at index 34: E:\.minecraft2\versions\Prominence? II_ Hasturian Era\Prominence? II_ Hasturian Era.jar
```

## 这类日志属于什么

- 属于文件/文件夹名包含当前系统不允许的字符。
- Windows 不允许 `＜ ＞ : " / \ | ? *` 等字符；从网页/压缩包解压出来的名字常带 `?`。
- 不是模组 bug，改名即可。

## 可能原因

1. 整合包/版本文件夹名带 `?`、`:` 等非法字符。
2. 下载的文件名被浏览器替换/截断。
3. 解压工具生成了非法路径。
4. 启动器实例指向了非法路径。

## 日志定位

1. 复制 `Illegal char` 后面的完整路径。
2. 找到路径中带 `?`、`:` 等字符的文件/文件夹。
3. 确认是版本目录、整合包目录还是游戏目录。

## 排查步骤

1. 关闭启动器。
2. 把非法字符删掉或替换成空格/下划线。
3. 同步修改启动器实例指向的路径。
4. 重新启动验证。
5. 如果整合包自带非法名字，解压前先重命名压缩包/目录。

## 解决方法

### 情况 A：版本/整合包目录

重命名文件夹，去掉 `? : * " ＜ ＞ |`。

### 情况 B：启动器实例

在启动器里重新选择改名后的目录。

### 情况 C：下载文件

重新下载并手动命名，避免浏览器自动加 `?`。

## 还解决不了怎么办


请提供：完整路径、操作系统、启动器、整合包名称。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

