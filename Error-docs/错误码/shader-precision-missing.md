---
title: "Sodium 着色器缺少默认精度（no default precision defined）"
fingerprint:
  - "Shader compilation log for sodium:blocks/block_layer_opaque.fsh"
  - "no default precision defined for function 'linear_fog_value'"
  - "java.lang.RuntimeException: Shader compilation failed, see log for details"
  - "net.caffeinemc.mods.sodium.client.gl.shader.GlShader.<init>(GlShader.java:37)"
aliases:
  - "S0033"
  - "no default precision defined"
  - "linear_fog_value"
  - "block_layer_opaque.fsh"
  - "Shader compilation failed, see log for details"
category: "shader"
severity: "crash"
log_type: [fcl, pcl, vanilla]
launcher: [FCL, PCL, ZL]
mc_version: "1.21.11"
java_version: "21"
related_mods: [sodium, iris, quickskin, sodium_extra]
count: 1
confidence: "high"
status: "reviewed"
---

# Sodium 着色器缺少默认精度（no default precision defined）

## 问题表现

进入世界渲染区块时崩溃，日志类似：

```text
[Render thread/WARN]: Shader compilation log for sodium:blocks/block_layer_opaque.fsh: 1:4: S0033: no default precision defined for function 'linear_fog_value'
[Render thread/WARN]: Include table: [_root, sodium:include/fog.glsl, sodium:include/chunk_material.glsl]
java.lang.RuntimeException: Shader compilation failed, see log for details
  at net.caffeinemc.mods.sodium.client.gl.shader.GlShader.<init>(GlShader.java:37)
  at net.caffeinemc.mods.sodium.client.render.chunk.ShaderChunkRenderer.createShader(ShaderChunkRenderer.java:55)
```

## 这类日志属于什么

这是 **Sodium 核心区块着色器的 GLSL 精度声明问题**，不是空指针异常。

- `no default precision defined` 表示着色器使用了浮点函数，但没有声明默认精度。
- `linear_fog_value` 位于 Sodium 的 `fog.glsl` 包含文件中。
- 失败发生在 `ShaderChunkRenderer.compileProgram`，说明是 Sodium 区块渲染程序没有编译成功。
- 日志还显示 `Loaded Shaderpack: (off)`，因此不是启用光影包后才出现的问题。

## 可能原因

1. Sodium 构建与当前游戏或渲染后端不兼容。
2. Sodium 的 `fog.glsl` 与当前渲染器/GLSL 翻译方式的组合有问题。
3. Iris、Sodium Extra、QuickSkin 等兼容或替换模组与 Sodium 版本不配套。
4. 其他模组修改了 Sodium 的着色器包含流程。

## 排查步骤

1. 确认是否未开启光影包；本页针对 `Shaderpack: (off)` 仍崩溃的情况。
2. 更新或回退 Sodium 到明确支持当前 Minecraft 版本的构建。
3. 在备份实例中暂时移除 Iris、Sodium Extra、QuickSkin，逐个测试是否恢复。
4. 检查是否有其他模组修改 Sodium 的 fog 或区块着色器。
5. 换用设备支持且版本匹配的渲染器测试，例如更新后的 MobileGlues 或 Zink。
6. 不要手动给游戏 jar 或模组 jar 添加 `precision` 声明作为正式修复；这可能导致其他渲染错误。
7. 仍复现时，向 Sodium 或相关模组作者提供完整编译日志和版本列表。

## 相关页面

- [着色器编译 / 链接失败（光影通用）](/error/错误码/shader-compile-failed)
- [必需着色器加载失败（渲染后端能力 / GLSL 翻译问题）](/error/错误码/required-shader-backend-capability)
- [空指针崩溃（通用）](/error/错误码/null-pointer-exception)
