---
sidebar_position: 3
title: 通过 QQ 下载
description: 用大白话讲清楚 QQ 下载的 APK 在哪、为什么要重命名后缀、怎么改后缀名装上。
---

:::tip 专有名词
本文涉及到的专有名词：[后缀名](window:/term/后缀名) 、 [SAF](window:/term/SAF) 、 [下载](window:/term/下载)
:::

# 通过 QQ 下载

## QQ 把文件下载到哪了

别人用 QQ 发给你一个 APK，你点接收之后，文件默认会存到手机[内部存储](window:/term/存储空间)的这个地方：

```
Android/data/com.tencent.mobileqq/Tencent/QQfile_recv/
```

这个[路径](window:/term/路径)在 `Android/data` [文件夹](window:/term/文件夹)下面，而 Android 11 之后普通文件管理器已经打不开 `Android/data` 了，所以很多人下完文件就找不到它在哪。

:::note 路径拆解
- `Android/data/`：所有 App 数据的根目录
- `com.tencent.mobileqq/`：QQ 的[包名](window:/term/安卓软件包名)
- `Tencent/QQfile_recv/`：QQ 自己定的接收文件目录
:::

## 怎么找到下载的文件

### 在 QQ 里直接找

打开 QQ，点左上角头像 →「我的文件」→「最近文件」或者「已下载」，能看到刚收到的文件。长按文件，可以选「保存到手机」或者「用其他应用打开」。

保存到手机的话，QQ 一般会把它复制到 `Download/QQ/` 或 `Documents/QQ/`，这些地方普通文件管理器能直接进去。

### 用支持 SAF 的文件管理器

用 [MT 管理器](https://mt2.cn) 这类支持 [SAF](window:/term/SAF) 的工具，按路径 `Android/data/com.tencent.mobileqq/Tencent/QQfile_recv/` 进去。第一次会弹授权窗，同意之后就能访问了。

### 连电脑取

手机插电脑，选文件传输模式，在电脑上打开 `此电脑\手机内部存储\Android\data\com.tencent.mobileqq\Tencent\QQfile_recv\`，把文件复制出来。这个方法最直接。

## 为什么 QQ 下的 APK 装不上

常见原因有三个。

### 后缀名被改了

QQ 为了安全，有时会把 `.apk` 重命名，在后面再加一段。比如：

- `游戏.apk` 变成 `游戏.apk.1`
- `游戏.apk` 变成 `游戏.apk.rename`
- `游戏.apk` 变成 `游戏.apk.bak`

这时系统看到的后缀就不是 `.apk` 了，自然认不出它是安装包。把它改回 `.apk` 就行。

### 没有「安装未知应用」权限

[Android](window:/term/Android) 8.0 以后，每个 App 要装别的应用，都得单独给它开权限。

点安装时如果弹出「为了您的安全，您的手机不允许安装来自此来源的应用」，点「设置」，把「允许来自此来源的应用」打开，再回去重新点安装。

### 文件还在 `Android/data` 里

QQ 下载的文件默认在受限目录里，有些手机的安装器读不到。可以先把 APK 复制到 `Download/` 或 `Documents/`，再从那里点安装。

## 怎么改后缀名

手机上可以用 MT 管理器或者系统文件管理器：

1. 找到文件，长按选择「重命名」。
2. 把 `游戏.apk.1` 改成 `游戏.apk`，也就是删掉最后多出来的 `.1`。
3. 确认后点文件安装。

如果在电脑上改，先记得打开显示文件扩展名：Windows 默认隐藏后缀，你看到的「游戏.apk」可能实际上是「游戏.apk.1」。改完再复制回手机安装。

:::warning 注意
改后缀名只是把名字改对，文件内容没变。如果文件本身下载不完整或者损坏，改完也装不上，重新下一遍试试。
:::

## 从下载到安装的完整流程

1. 在 QQ 里点接收，文件下到 `Android/data/com.tencent.mobileqq/Tencent/QQfile_recv/`。
2. 用 QQ 的「我的文件」、MT 管理器或者电脑找到它。
3. 看文件名，如果是 `.apk.1`、`.apk.rename` 这类，改回 `.apk`。
4. 把 APK 复制到 `Download/` 或 `Documents/`，避开 Android 11 的限制。
5. 给 QQ 或文件管理器开「安装未知应用」权限。
6. 点 APK，按提示安装。

如果 QQ 里传的是 FCL 安装包，装好之后记得按《首次使用》给它开存储权限。
