---
title: "启动器界面弹窗失效（BadTokenException）"
fingerprint:
  - "android.view.windowmanager$badtokenexception: unable to add window -- token"
  - "unable to add window -- token android.os.binderproxy@"
  - "com.tungsten.fcl.ui.download.version.versioninstallinfopage.alertfailuremessage"
aliases:
  - "android.view.WindowManager$BadTokenException: Unable to add window"
  - "Unable to add window -- token android.os.BinderProxy is not valid; is your activity running?"
keywords:
  - "badtokenexception"
  - "unable to add window"
  - "is your activity running"
  - "VersionInstallInfoPage"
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

# 启动器界面弹窗失效（BadTokenException）

## 问题表现

日志不是 Minecraft 的，而是 FCL 启动器自己的 Android 堆栈：

```text
android.view.WindowManager$BadTokenException: Unable to add window -- token android.os.BinderProxy@95d476f is not valid; is your activity running?
	at android.view.ViewRootImpl.setView(ViewRootImpl.java:1831)
	at android.app.Dialog.show(Dialog.java:370)
	at com.tungsten.fcl.ui.download.version.VersionInstallInfoPage.alertFailureMessage(VersionInstallInfoPage.java:333)
	at com.tungsten.fcl.ui.download.modpack.ModpackInstaller$1.lambda$onStop$4(ModpackInstaller.java:87)
```

## 这类日志属于什么

- 启动器在下载/安装整合包结束后，想弹一个结果对话框。
- 这时原来的 Activity 已经不可用（被销毁、退到后台、或用户已经离开下载页），Android 拒绝把窗口挂到这个失效的 token 上。
- 这是启动器自身的界面生命周期问题，和游戏、模组、存档都没有关系。

## 可能原因

1. 安装/下载过程中返回桌面、下拉通知栏，或反复切换页面。
2. 启动器版本较旧，弹窗没有判断 Activity 是否还活着。
3. 系统省电策略在后台销毁了启动器页面。
4. 下载任务在启动器重启后继续回调旧页面。

## 排查步骤

1. 完全退出启动器（包括后台卡片），重新打开。
2. 重新执行一次下载/安装，过程中不要离开启动器。
3. 把 FCL 更新到最新版，旧版的下载弹窗更容易触发这个错误。
4. 仍然复现就清掉启动器的下载缓存，换一个目录重试。

## 注意

- 这个堆栈里没有 Minecraft 的类，删模组、换 Java、换渲染器都不会解决。
- 安装本身可能已经完成，先回版本列表确认，不要重复下载。
- 反馈时附上完整堆栈和 Android 版本。

## 还解决不了怎么办

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的启动器版本、设备与 Android 版本
> 2. 完整 `BadTokenException` 堆栈
> 3. 当时在下载/安装什么（整合包名、来源）
> 4. 是否退到过后台或切换过页面
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。

## 相关问题

- [FCL 启动器自身崩溃（JVMActivity / Android Surface）](/error/错误码/fcl-launcher-crash)
- [启动器数据库 I/O 错误（SQLite）](/error/错误码/launcher-sqlite-io)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
