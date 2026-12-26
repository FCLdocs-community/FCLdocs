---
sidebar_position: 4
title: 其它渠道（以ADB安装为例）
description: 用大白话讲清楚什么是 ADB、怎么用 ADB 装 APK
---

:::tip 专有名词
本文涉及到的专有名词：[后缀名](window:/term/后缀名) 、 [包名](window:/term/安卓软件包名) 、 [指令集](window:/term/指令集)
:::

:::note Tip
- 这篇会出现不少专业术语，不过不影响后面教程的理解。
- 如果看不懂，可以直接跳到[下一篇](/docs/电子小白必看/mt管理器的使用/系统文件管理局限性)。
:::

# 其它渠道（如 ADB 安装）

## 除了 QQ、商店、浏览器，还有啥办法

平时装 APK 基本就前面三种渠道。除此之外还有一些偏进阶的办法：

1. **ADB 安装**：用电脑通过命令行装，这篇主要讲它。
2. **第三方安装器**：比如 [SAI](https://github.com/Aefyr/SAI) 用来装拆分的 [APK](window:/term/安装包)，[APKPure 安装器](https://apkpure.net/apk-installer)也能装一些特殊格式。
3. **Root 后用文件管理器直接装**：比如 [Root Explorer](https://www.speedsoftware.co.uk/)。
4. **Recovery 刷入**：把 APK 当系统应用刷进去，比较折腾。
5. **从电脑复制到手机再点开装**：其实就是把文件挪到手机里手动装。

## ADB 是什么

**[ADB](window:/term/ADB)** 全称 Android Debug Bridge，中文叫安卓调试桥。它是 Google 官方提供的一个命令行工具，能让你在电脑上通过 USB 或者 Wi-Fi 控制手机。

你可以把它理解成一根能双向沟通的数据线：电脑发命令，手机执行，再把结果传回来。ADB 能做的事包括装卸载 App、推拉文件、进 shell、截屏录屏、重启、看[日志](window:/term/日志)和[权限](window:/term/权限)等。

:::note 名词解释
**调试**：程序员找 bug、查问题的过程。ADB 本来是用来调试 App 的，但普通用户也能拿它来装 APK、备份文件。
:::

## 用 ADB 装 APK 的步骤

### 第一步：手机打开 USB 调试

1. 打开「设置 → 关于手机」。
2. 连续点「版本号」7 次，直到提示「您已处于开发者模式」。
3. 返回，在「设置 → 系统 → 开发者选项」里（不同品牌位置可能不一样）打开「USB 调试」。
4. 用数据线连电脑，手机弹出「是否允许 USB 调试？」时点「允许」。

### 第二步：电脑装 ADB 工具

[Windows](window:/term/Windows)、Mac、[Linux](window:/term/Linux) 都能装：

- Windows：去 [Android 开发者官网](https://developer.android.com/tools/releases/platform-tools) 下载 `platform-tools`，[解压](window:/term/压缩包)出来。
- Mac：`brew install android-platform-tools`
- Linux：`sudo apt install adb` 或 `sudo dnf install adb`

### 第三步：确认连上了

打开电脑的命令行（Windows 用 cmd，Mac/Linux 用终端），进入 platform-tools 所在[目录](window:/term/文件夹)，输入：

```bash
adb devices
```

如果看到类似下面的结果，说明连上了：

```
List of devices attached
XXXXXXXX	device
```

显示 `unauthorized` 的话，多半是手机上还没点「允许 USB 调试」。

### 第四步：安装 APK

把 APK 放到电脑上，比如 `D:\game.apk`，然后执行：

```bash
adb install D:\game.apk
```

看到 `Success` 就是装好了。

## 常用命令

| 命令 | 作用 |
|------|------|
| `adb devices` | 列出已连接的设备 |
| `adb install <apk路径>` | 安装 APK |
| `adb install -r <apk路径>` | 覆盖安装，保留数据 |
| `adb install -s <apk路径>` | 装到 SD 卡 |
| `adb uninstall <包名>` | 按包名卸载 App |
| `adb push <电脑文件> <手机路径>` | 把电脑文件推到手机 |
| `adb pull <手机文件> <电脑路径>` | 把手机文件拉到电脑 |
| `adb shell` | 进入手机的 shell |
| `adb reboot` | 重启手机 |
| `adb reboot recovery` | 重启进 Recovery |
| `adb reboot bootloader` | 重启进 Bootloader |

## 好处和麻烦的地方

ADB 的好处是：

- 安装时不用给某个 App 开「安装未知应用」权限，相当于绕过了系统安装器的限制。
- 能卸载预装应用，不过有些需要 Root 或者额外授权。
- 可以写脚本批量装几十个 App。
- 连上 Wi-Fi ADB 后不用一直插线。
- 开发者拿它查日志、改设置、跑测试很方便。

麻烦的地方也很明显：

- 得有一台电脑和数据线，当然也可以用无线调试。
- 要开 USB 调试，有的新手找不到开发者选项。
- 得会敲命令，命令打错还可能误删文件或者卸错 App。

所以它属于「知道了更好，不知道也不耽误玩 FCL」的那类工具。真要用到的时候再回来照着做就行。
