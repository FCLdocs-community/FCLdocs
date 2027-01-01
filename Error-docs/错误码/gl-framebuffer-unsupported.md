---
title: "帧缓冲不支持（GL_FRAMEBUFFER_UNSUPPORTED）"
fingerprint:
  - "java.lang.runtimeexception: gl_framebuffer_unsupported"
  - "gl_framebuffer_unsupported"
aliases:
  - "GL_FRAMEBUFFER_UNSUPPORTED"
keywords:
  - "framebuffer"
  - "stencil"
category: "render"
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
related_mods:
  - "tacz"
confidence: "high"
status: "reviewed"
---

# 帧缓冲不支持（GL_FRAMEBUFFER_UNSUPPORTED）

## 问题表现

游戏运行中崩溃：

```text
java.lang.RuntimeException: GL_FRAMEBUFFER_UNSUPPORTED
	at com.mojang.blaze3d.pipeline.RenderTarget.checkStatus(RenderTarget.java:167)
	at com.mojang.blaze3d.pipeline.RenderTarget.enableStencil(RenderTarget.java:284)
	at com.tacz.guns.util.RenderHelper.enableItemEntityStencilTest(RenderHelper.java:68)
```

## 这类日志属于什么

- 模组要求带模板缓冲（stencil）的帧缓冲，当前渲染器/驱动创建失败。
- 常见于 Krypton Wrapper 或部分 GLES 驱动，触发方多为 TACZ 的枪械渲染。

## 解决方法

1. 把渲染器从 Krypton 换成 MobileGlues（MG），重启后再试。
2. 仍崩就更新 TACZ 到与当前 Minecraft 和渲染器匹配的版本。
3. 不需要 TACZ 的话，移除它。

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

- [帧缓冲附件不完整（GL_FRAMEBUFFER_INCOMPLETE_ATTACHMENT）](/error/错误码/gl-framebuffer-incomplete-attachment)
- [OpenGL / GLFW 错误](/error/错误码/opengl-general)
- [GL 调用报错（glGetError）](/error/错误码/glgeterror)
