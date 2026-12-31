---
title: "JVM / 本地库崩溃（hs_err）"
fingerprint:
  - "A fatal error has been detected by the Java Runtime Environment: ... siginfo: EXCEPTION_ACCESS_VIOLATION ..."
  - "# a fatal error has been detected by the java runtime environment:"
  - "# exception_access_violation ( <hex> ) at pc= <hex> , pid=#, tid=#"
  - "siginfo: exception_access_violation ( <hex> ), reading address <hex>"
  - "siginfo: exception_access_violation ( ＜hex＞ ), data execution prevention violation at address ＜hex＞"
aliases:
  - "EXCEPTION_ACCESS_VIOLATION"
  - "hs_err"
  - "A fatal error has been detected"
  - "siginfo: exception_access_violation ( <hex> ), data execution prevention violation at address <hex>"
  - "# a fatal error has been detected by the java runtime environment:"
  - "siginfo: exception_access_violation ( <hex> ), reading address <hex>"
  - "# exception_access_violation ( <hex> ) at pc= <hex> , pid=#, tid=#"
  - "# exception_access_violation ( <hex> ) at pc= <hex> , pid=#, tid= <hex>"
  - "siginfo: exception_access_violation ( <hex> ), writing address <hex>"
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
count: 1026
confidence: "high"
status: "reviewed"
---

# JVM / 本地库崩溃（hs_err）

## 问题表现

虚拟机或本地库层崩溃，生成 hs_err 日志。

```text
siginfo: exception_access_violation ( ＜hex＞ ), data execution prevention violation at address ＜hex＞
```


## 可能原因

- 渲染驱动、native 模组或 JVM 参数导致。

## 实战补充（Problematic frame 指向 vulkan.adreno.so）

如果 `Problematic frame` 是 `vulkan.adreno.so`，并且崩溃发生在**退出世界/关闭游戏**时、退出码为 6：

- 这是 Adreno Vulkan 驱动在回收渲染资源时崩了，存档通常已保存；
- 处理：在 FCL 版本设置 → 渲染 → 图形后端选 `opengl`；先关光影测试；
- 不要删模组，与模组无关。

详见 [移动端原生崩溃（SIGSEGV / SIGABRT）](/error/错误码/sigsegv-sigabrt)。

## 实战补充（Problematic frame 指向 libgl4es / Holy-GL4ES）

如果日志开头是 `Renderer: Holy-GL4ES`，`Problematic frame` 指向 `libgl4es_114.so` / `libgl4es.so`，并常伴随 `SIGSEGV` 与退出码 6：

- 这是渲染器自带的 gl4es 原生库崩溃，不是普通模组 Java 异常，也不是存档损坏。
- FCL 将 Holy-GL4ES 的版本上限设为 Minecraft 1.21.4，并会对部分 Sodium / Embeddium 组合发出兼容性提示。可换用支持当前版本的 MobileGlues，仍崩溃时再用 Zink 或 Krypton Wrapper 对照。
- 换 MG 后仍崩，先关闭光影并移出 `shaderpacks`，再暂时移除 Sodium / Iris 验证；能进后再逐个加回并换成适配当前游戏和渲染器的版本。
- 启动器摘要和账号认证警告本身无法确定原生崩溃原因。请结合 hs_err 中的 Problematic frame 和异常栈定位。

详见 [Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）](/error/错误码/holy-gl4es-native-crash)。

## 实战补充（Problematic frame 指向 jemalloc.dll）

hs_err 里是：

```text
Problematic frame:
# C  [jemalloc.dll+0x7cf0]
```

`jemalloc.dll` 是 Windows 上的原生内存分配器，崩溃发生在 JVM 外的分配环节，不是某个模组的 Java 异常。常见于分配内存开得太大、系统内存不够，或额外 JVM 参数（如 `-XX:+AlwaysPreTouch`）放大了占用。

处理：

1. 把实例分配内存调小，别把物理内存几乎全给游戏，给系统留 2G 以上。
2. 启动器里的额外 JVM 参数恢复默认，先去掉 `-XX:+AlwaysPreTouch`。
3. 更新 Java 与启动器后重试。
4. 还崩就暂时移出光影和渲染类模组，再逐个加回。

## 实战补充（Problematic frame 指向 jvm.dll，C2 CompilerThread）

hs_err 里是：

```text
Current thread ... JavaThread "C2 CompilerThread6" ...
Current CompileTask:
C2:6249 9345 4 jdk.internal.classfile.impl.StackCounter::<init> (2420 bytes)
Problematic frame:
# V  [jvm.dll+0x9ba187]
```

崩溃发生在 Java 的 JIT 编译器线程，但**线程名只能说明崩溃位置，不能证明模组无关**。`Current CompileTask` 才是进一步分流的依据：

- 任务指向完整的模组类名：先按类名确认所属模组或依赖，更新到匹配版本，或临时移出后验证。
- 任务指向 `jdk.*` 等 JDK 内部类：优先把 Java 更新到同版本最新补丁版或稳定 LTS。
- 任务指向原版类：也要考虑 Mixin、光影和渲染改写的影响，不能直接排除模组。
- 任务只有 `din::a` 这类混淆名称：无法据此判断所属模组，先回退最近新增或更新的模组并逐个加回。

通用处理顺序：

1. 按上面的编译任务分流；证据不足时不要直接认定是 Java 或硬件问题。
2. 启动器里的额外 JVM 参数恢复默认。
3. 需要验证 JIT 影响时，临时加 `-XX:TieredStopAtLevel=1` 只启用 C1；仍复现再用 `-Xint` 只跑解释器做对照（性能会下降）。
4. 隔离模组后仍复现，再更新 Java、关闭内存 XMP / CPU 超频并检查系统稳定性。
5. 仍然复现就带完整 hs_err、模组列表和最近改动记录去找整合包作者或在群里反馈。

## 排查方法

- 看 hs_err 的 Problematic frame。

## 解决方法

1. 按 Problematic frame 找到出问题的 dll/so，先换渲染器（MG / KW / Zink）；手机端不能单独换 GPU 驱动，更新系统版本或换设备。
2. 去掉 native 模组，恢复默认 JVM 参数。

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

- [类初始化失败（ExceptionInInitializerError）](/error/错误码/exceptionininitializererror)
- [主线程卡死（Watchdog）](/error/错误码/watchdog-shutdown)
- [Holy-GL4ES（gl4es）渲染器原生崩溃（SIGSEGV）](/error/错误码/holy-gl4es-native-crash)
- [类型转换失败（ClassCastException）](/error/错误码/classcastexception)
- 也可参考 [错误速查](/error/错误速查) 与相关分类页面。
