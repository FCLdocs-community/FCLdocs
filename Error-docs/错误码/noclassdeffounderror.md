---
title: "类初始化失败（NoClassDefFoundError）（类依赖）"
fingerprint:
  - "SDL Platform: ~~ERROR~~ NoClassDefFoundError: org<path>"
  - "java.lang.noclassdeffounderror: kotlin/time/instant"
  - "java.lang.noclassdeffounderror: mezz/jei/api/imodplugin"
  - "java.lang.noclassdeffounderror: baritone/api/pathing/goals/goal"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.noclassdeffounderror: com/ccr4ft3r/lightspeed/startup/compat/resourcelocationlookupsupport [in thread \"main\"]"
aliases:
  - "SDL Platform: ~~ERROR~~ NoClassDefFoundError: Could not initialize class org.lwjgl.sdl.SDL"
  - "software: ~~ERROR~~ NoClassDefFoundError: Could not initialize class oshi.software.os.linux.LinuxOperatingSystemFFM"
  - "SDL Platform: ~~ERROR~~ NoClassDefFoundError: Could not initialize class org.lwjgl.system.JNI"
  - "java.lang.noclassdeffounderror: baritone/api/pathing/goals/goal"
  - "java.lang.noclassdeffounderror: kotlin/coroutines/jvm/internal/spillingkt"
  - "java.lang.noclassdeffounderror: could not initialize class org.anti_ad.mc.ipnext.config.configscreensettings"
  - "caused by: java.lang.exceptionininitializererror: exception java.lang.noclassdeffounderror: com/ccr4ft3r/lightspeed/startup/compat/resourcelocationlookupsupport"
  - "java.lang.noclassdeffounderror: could not initialize class dynamic_fps.impl.config.dynamicfpsconfig"
  - "java.lang.noclassdeffounderror: could not initialize class bond.thematic.mod.thematic"
category: "mods"
severity: "crash"
log_type:
  - "fcl"
  - "pcl"
  - "vanilla"
launcher:
  - "FCL"
  - "PCL"
  - "ZL"
mc_version: "26.3-forge"
java_version: "25"
related_mods: []
count: 2355
confidence: "high"
status: "reviewed"
---

# 类加载或初始化失败（NoClassDefFoundError）

## 问题表现

类在初始化或加载时失败，常见于本地库或依赖未就绪。

```text
caused by: java.lang.exceptionininitializererror: exception java.lang.noclassdeffounderror: com/ccr4ft3r/lightspeed/startup/compat/resourcelocationlookupsupport [in thread "main"]
```


## 可能原因

- 类所在的模组或库缺失，或已安装版本没有提供该类。
- 本地库加载失败，导致依赖它的类无法初始化。
- 某个类静态初始化抛错（看 Caused by）。

## 排查方法

- 看缺失/初始化失败的类名，判断所属组件（如 lwjgl/sdl、oshi）。

## 解决方法

1. 展开 Caused by，检查是否有更早的初始化异常或本地库加载错误。
2. 若加载器明确提示缺少前置，按要求安装对应版本。否则结合调用方和模组列表核对类的来源与版本。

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

- [模组与游戏或彼此不兼容（Fabric）](/error/错误码/fabric-incompatible)
- [类初始化失败（NoClassDefFoundError）（系统信息库(oshi)）](/error/错误码/no-class-def-oshi)
- [类初始化失败（NoClassDefFoundError）（SDL / LWJGL）](/error/错误码/no-class-def-sdl-lwjgl)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
