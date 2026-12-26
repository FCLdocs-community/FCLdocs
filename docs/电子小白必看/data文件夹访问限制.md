---
sidebar_position: 4
title: data 文件夹访问限制
description: 用大白话讲清楚 Android 11 之后为什么 Android/data 文件夹打不开了，以及怎么访问。
---

:::tip 专有名词
本文涉及到的专有名词：[包名](window:/term/安卓软件包名) 、 [Android](window:/term/Android) 、 [文件夹](window:/term/文件夹) 、 [路径](window:/term/路径)
:::

# data 文件夹访问限制

## `Android/data` 里装的是什么？

手机[内部存储](window:/term/存储空间)里有个 `Android/data` [文件夹](window:/term/文件夹)，每个 App 自己的数据基本都放在这儿。比如：

- `Android/data/com.tencent.mm/` 是微信的
- `Android/data/com.miHoYo.Yuanshen/` 是原神的
- `Android/data/com.netease.cloudmusic/` 是网易云音乐的

后面的那一串 `com.xxx.xxx` 就是 App 的**包名**，所以每个 App 的目录都能写成 `Android/data/<包名>/`。

## 为什么 Android 11 之后打不开了？

从 Android 11 开始，Google 加了一个叫「Scoped Storage（分区存储）」的规矩：普通文件管理器不能再随便读取 `Android/data` 了。

以前只要 App 拿到「存储[权限](window:/term/权限)」，就能看到其他 App 放进外部存储的东西。Google 觉得这太宽松，改成每个 App 默认只能碰自己的 `Android/data/<自己包名>/`，别人的数据得经过允许才能看。

实际用起来就是：

- 用第三方文件管理器（比如 ES 文件[浏览器](window:/term/浏览器)、[MT 管理器](https://mt2.cn/)）点进 `Android/data`，可能会看到「无法访问」「需要授权」或者干脆一片空白。MT 管理器会想办法绕过限制，不过只对部分系统有效，所以也有人完全没遇到过这个问题。
- 系统自带的「文件管理」一般能进去，但只能按系统给的那套界面操作，没有以前那么自由。

## 怎么才能访问 `Android/data`？

限制变严了，但办法还是有的。下面按省事程度列出来。

### 用系统自带文件管理器

打开手机自带的「文件管理」，找到 **Android → data** 就能看到各个 App 的文件夹。这个方法最简单，不过有些机型只能浏览，不能随便删改。

### 用 Shizuku 或 Root 给文件管理器提权

让 MT 管理器这类支持 Shizuku 的文件管理器拿到 [ADB](window:/term/ADB) 权限，就能正常访问 `Android/data`；已经 [Root](window:/term/Root) 的手机也可以直接给它 Root 权限。这个方法比较优雅，不用每次都插电脑。

### 连电脑走 USB

把手机插到电脑上，选「文件传输（MTP）」，然后在电脑上打开「此电脑 → 手机内部存储 → Android → data」。电脑走的是 [MTP 协议](window:/term/MTP协议)，基本不受手机这边分区存储的限制，复制、修改、删除都比较方便。

### 用 ADB 命令

[ADB](window:/term/ADB)（Android Debug Bridge，安卓调试桥）也能直接进这个目录，而且没什么限制，就是得会用命令行：

```bash
adb shell
cd /sdcard/Android/data
ls
```

ADB 后面会单独讲。

### 让 App 自己把文件交出来（SAF）

前面几种方法都是文件管理器主动去翻别人的目录。安卓其实还留了另一条路：让 App 主动把文件提供给用户，这就是 [SAF](window:/term/SAF) 框架。比如 FCL、ZL2、Termux 都支持这种方式，文件管理器可以直接向它们要授权，连一些平时外部访问不到的私有文件也能读。

:::note 名词解释
**SAF**：Storage Access Framework，存储访问框架。
:::

## QQ 下载的文件为什么总找不到？

QQ 默认把收到的文件放在 `Android/data/com.tencent.mobileqq/Tencent/QQfile_recv/`。Android 11 之后普通文件管理器打不开这个[路径](window:/term/路径)，所以很多人下完文件就找不着了。

能用的办法有这几个：

1. 插电脑用 USB 去拿，最省事。
2. 用支持 SAF 的文件管理器，比如 MT 管理器。
3. 在 QQ 里点「我的文件」找最近的下载。
4. 把 QQ 的下载位置改到 `Download/` 或 `Documents/`，这两个地方基本不受限制。

## Android 13、14 之后呢？

Android 13 起，应用要读照片、视频、音频得分别申请权限，不再是一个「存储权限」全包了；Android 14 又加了「部分照片访问」，只让你选几张照片给 App 看。

所以新版本 Android 对 `Android/data` 的限制只会越来越多。麻烦是麻烦了点，但确实更安全，算是 Google 在方便和隐私之间做的取舍。

## 顺便说一下 `/storage` 和 `/sdcard`

`/storage/emulated/0` 和 `/sdcard` 是同一个地方，都指向安卓的手机内部存储。前面说的 `Android/data` 完整写出来其实是 `/storage/emulated/0/Android/data`，也就是 `/sdcard/Android/data`。
