---
title: "FCL 启动器自身崩溃（JVMActivity / Android Surface）"
fingerprint:
  - "NoSuchMethodError: No virtual method clearFrameRate()V in class Landroid/view/Surface;"
aliases:
  - "com.tungsten.fcl.activity.JVMActivity.clearSurfaceFrameRate"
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

# FCL 启动器自身崩溃（JVMActivity / Android Surface）

## 问题表现

日志不是 Minecraft 的，而是 FCL 自己的 Java 堆栈：

```text
java.lang.NoSuchMethodError: No virtual method clearFrameRate()V in class Landroid/view/Surface;
	at com.mio.util.DisplayUtil$0.m(D8$$SyntheticClass:0)
	at com.tungsten.fcl.activity.JVMActivity.clearSurfaceFrameRate(JVMActivity.java:246)
	at com.tungsten.fcl.activity.JVMActivity.applyMaxRefreshRatePolicy(JVMActivity.java:181)
```

## 这类日志属于什么

- FCL 在调用 Android `Surface.clearFrameRate()` 时，发现当前系统的 `Surface` 没有这个方法。
- 这是启动器自身的兼容问题，和模组、渲染器、存档都没有关系。

## 解决方法

1. 把 FCL 更新到已修复的版本：新版只在 Android 14（API 34）调用 `clearFrameRate`，Android 13 会改成 `setFrameRate(0)`。
2. 旧版临时规避：把游戏菜单里的“请求最高刷新率”**打开**。旧版关闭该选项时会调用 `clearSurfaceFrameRate`，反而触发这个崩溃。
3. 这是启动器自身崩溃，保留堆栈反馈；删模组、换渲染器都不会影响它。
4. 反馈时附上这段堆栈。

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

- [启动器拉起游戏失败（unable to launch，exit code 1）](/error/错误码/launcher-launch-failed)
- [移动端退出码 6（渲染器/原生库初始化失败）](/error/错误码/exit-code-6)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
