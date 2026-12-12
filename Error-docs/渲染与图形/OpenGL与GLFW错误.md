---
sidebar_position: 2
title: OpenGL 与 GLFW 错误
---

# OpenGL 与 GLFW 错误

## 症状

进游戏黑屏、花屏或直接崩溃，日志里出现：

```text
GLFW error 65542: ...
Failed to create GL context
```

或大量：

```text
OpenGL debug message: id=50, source=API, type=ERROR, severity=HIGH,
message='Error:glEnable::<cap> is not one of the accepted values'
```

或 `GL_INVALID_ENUM` / `GL_INVALID_VALUE` / `glTexImage2D` 报错。

## 关于 glGetError / GL 错误码

日志里有时会出现：

```text
glGetError() always return GL_NOERROR
```

这是模组/渲染器在查询 OpenGL 错误码，但一直拿不到具体错误（多见于某些后端不支持细粒度错误上报）。**本身通常不致命**，只在伴随花屏/黑屏/崩溃时才算问题；排查仍按渲染器与驱动匹配来处理。

## 原因

- 渲染器/图形库与设备 GPU 不匹配。
- 光影或优化模组调用了当前驱动不支持的特性。
- 缺少或加载了错误的 GL/GLES 库（`libGL`、`Mesa`、ANGLE 等）。
- `GLFW error` 一般是**创建 GL 上下文/请求的 OpenGL API 不可用**，常见于渲染器或驱动不匹配。

:::note GLFW 错误码含义
`GLFW error 65542` = `GLFW_API_UNAVAILABLE`（0x00010006），意思是**设备/驱动不提供请求的 OpenGL 版本或 API**，不是窗口没建出来。类似的还有 `65543`（`GLFW_VERSION_UNAVAILABLE`，版本不够）。看到这类错误优先换渲染器或换驱动。
:::

## 解决办法

1. 先换渲染器测试（FCL 内置的定位不同）：
   - **Krypton Wrapper**（默认，均衡，兼容到 26.2）
   - **MobileGlues**（无版本上限，26.x、跑光影）
   - **Holy-GL4ES**（老版本/低配求稳，上限约 1.21.4）
   - **VGPU**（1.16.5 及更早的远古版本）
   - **Zink**（OpenGL→Vulkan，依赖 Vulkan 驱动质量）
2. 关掉光影、删掉最近加的优化/渲染模组再启动。
3. 用原版 + 同一渲染器验证：原版正常说明是模组/光影问题。
4. `OpenGL debug message ... severity=HIGH` 如果伴随崩溃才需要处理；只有零星 WARN 而游戏正常时可不理会。
