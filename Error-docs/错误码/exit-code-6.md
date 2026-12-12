---
title: "移动端退出码 6（渲染器/原生库初始化失败）"
fingerprint:
  - "exit with 6"
  - "exit code 6"
  - "openjdk exited with code : 6"
aliases:
  - "so 库加载失败"
  - "渲染器初始化失败"
category: "crash"
severity: "crash"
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
confidence: "high"
status: "reviewed"
---

# 移动端退出码 6（渲染器/原生库初始化失败）

## 问题表现

```text
OpenJDK exited with code : 6
```

FCL / Pojav 移动端启动时直接退出，通常没有正常的 Java 异常栈，日志停在渲染器或原生库初始化阶段。

## 这类日志属于什么

- **大多数是渲染器 / 原生库初始化问题，而不是模组冲突。**
- 常见于 Krypton Wrapper（KW），其次是 MobileGlues（MG）、Zink 等渲染器。
- 同一份日志里可能同时出现 `SIGSEGV`、`UnsatisfiedLinkError`、`NoClassDefFoundError`，优先按渲染器处理。
- **例外 1**：如果游戏已经正常玩过，只在**退出世界/关闭游戏**时报 exit 6，且 `Problematic frame` 是 `vulkan.adreno.so`，那是驱动退出崩溃，不是启动初始化问题，见 [移动端原生崩溃（SIGSEGV / SIGABRT）](/error/错误码/sigsegv-sigabrt)。
- **例外 2**：如果 `Problematic frame` 是 `libgl4es_114.so` / `libgl4es.so`，日志同时出现 `Renderer: Holy-GL4ES` 或加载了 Sodium / Iris，属于 Holy-GL4ES 渲染器原生崩溃，见 [Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）](/error/错误码/holy-gl4es-native-crash)。同篇日志前面的 `unable to launch` 只是启动器摘要，不代表没有崩溃堆栈。

## 解决方法

1. 先看日志开头的 Renderer：KW 换 MG，MG 关扩展或换 Zink（FCL 长按“启动”选择渲染器）。
2. 打开手机文件管理，进入 `.minecraft/shaderpacks`，把启用的光影 zip/文件夹移出或删除，再重启。
3. 仍 exit 6 就更新 FCL 和渲染器插件、清渲染器缓存；有 SIGSEGV 时按原生崩溃页的换渲染器顺序排查。

## 第一步：确认当前渲染器

在日志开头找：

```text
Renderer: Krypton Wrapper
Renderer: MobileGlues
Renderer: Zink
```

FCL 默认是 **Krypton Wrapper（KW）**。移动端遇到 exit 6，优先换渲染器，而不是先删模组。

## 处理顺序

### 1. 换渲染器

- **KW**：换成 **MG（MobileGlues）**。在 FCL 长按“启动”选择 MobileGlues。
- **MG**：关闭 MG 所有扩展；按 SoC 调整 ANGLE 后端；仍崩换 Zink。
- **Zink**：换 MG；不换就检查 Mesa / Turnip 驱动版本。
- **LTW**：换 MG 或 KW。
- **Holy-GL4ES**：FCL 设置的 Minecraft 版本上限为 1.21.4。更高版本请切换至支持该版本的渲染器，并核对 Sodium / Iris 的兼容性。
- **VirGL / ANGLE / VGPU**：可切换至设备支持的 MobileGlues、Zink 或 Krypton Wrapper 进行对照。
- 若日志里 `Problematic frame` 明确是 `libgl4es_114.so` / `libgl4es.so`，直接按 [Holy-GL4ES 渲染器原生崩溃](/error/错误码/holy-gl4es-native-crash) 处理。

### 2. 光影与扩展

- 开了光影：先关闭光影和 shaderpacks。
- **有些光影在游戏内关闭后仍会被加载**。如果关了光影还是 exit 6：
  1. 打开手机的文件管理软件；
  2. 进入 `.minecraft/shaderpacks`（或当前版本目录下的 `shaderpacks`）；
  3. 把已启用的光影 ZIP 文件或文件夹**移出该目录**；
  4. 重启游戏。
- Android 常见路径：
  - `/storage/emulated/0/FCL/.minecraft/shaderpacks`
  - `/storage/emulated/0/Android/data/<启动器包名>/files/.minecraft/shaderpacks`
- MG 的 ANGLE 后端：
  - 三星 Exynos / 华为麒麟 / 紫光展锐：**启用**
  - 联发科天玑：建议启用
  - 高通骁龙：保持禁用
- Krypton Wrapper 对光影的支持取决于设备和光影包。出现问题时可先关闭光影测试。

### 3. 换 MG 后仍然 exit 6

按下面顺序排查，并在每次更改后重新启动游戏。

1. **暂时移出启用的光影包后重启，确认退出码是否仍出现。**
   - 用文件管理器进入 `.minecraft/shaderpacks`，把启用的光影 ZIP 文件或文件夹移出。
   - 有些光影在游戏里关掉后仍会被加载。
2. **渲染类模组**
   - 重点看 **Flywheel（飞轮）**：更新到与当前 Create / 游戏版本匹配的版本；仍崩就暂时移除。
   - 其次排查 Sodium、Iris、Embeddium、Oculus、Continuity 等渲染模组。
   - 每次暂时停用一部分渲染模组，结合依赖关系逐步缩小范围。
3. **其它模组**
   - 移除最近安装的模组，确认能启动后再逐个加回。

### 3. 启动器

- 把 FCL 更新到最新版。
- 清理渲染器缓存后重试。

### 4. 同时有 SIGSEGV

如果日志还出现 `SIGSEGV` / `SIGABRT` / `Fatal signal 11`，按
[移动端原生崩溃（SIGSEGV / SIGABRT）](/error/错误码/sigsegv-sigabrt) 处理，
换渲染器的顺序相同。

## 不要做的事

- 不要一上来就删模组：exit 6 多数和模组无关。
- 不要长期使用 VirGL / ANGLE / VGPU。
- 不要混用多个渲染器的 so 文件。

## 还解决不了怎么办


请提供：当前渲染器、设备 SoC、FCL 版本、是否开光影、完整 latest.log 与 crash-report。

> **还是解决不了？** 带上以下信息发到 **QQ 群：743460071**（[点此加群](https://qun.qq.com/universal-share/share?ac=1&authKey=HoBMAE02%2BrrStV%2FvxFJ6a8nEM%2BUN%2Fvvbz1aqnpEdtRTqx0odUWkBmZwRhz56WURe&busi_data=eyJncm91cENvZGUiOiI3NDM0NjAwNzEiLCJ0b2tlbiI6IkxmeGZrVVlsK1dWTWY5THhhdHhHa0dpZFBNSjl3N1hXZWFTZVBLUmNLczZsZUpRcTk2TkZhbWpJTS9jT0tVV1EiLCJ1aW4iOiIzNDQyMzU5NDA3In0%3D&data=R4bgdQ_R5K-gefKWSFI6lfxbK_cAFnltrosrpX6CP5VePsSlburN76vzKTMb-uMaRW2ihLqRk63ijMB7HYqTkA&svctype=4&tempid=h5_group_info)），或提供给 AI 时一并附上：
>
> 1. 日志开头的版本信息（Minecraft、加载器、Java）
> 2. 完整 mods 列表
> 3. 缺失类/方法的完整名字
> 4. 是启动崩溃，还是进入游戏后崩溃
> 5. 完整 latest.log 与崩溃报告
>
> Discord / GitHub Issues 见 [帮助和关于](/SuperDocs/FCL%20启动器选项/帮助和关于)。
