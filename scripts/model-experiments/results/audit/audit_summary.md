# 人工盲审结论（细粒度）

- 审查样本：75（测试集分层 + 高置信错误补抽，种子 20270102）

| 判定 | 模型 top1 | pipeline top1 |
| --- | --- | --- |
| 细粒度正确 | 26（39.4%） | 51（77.3%） |
| 部分正确（top3 内/家族正确） | 13 | 20 |
| 错误 | 27 | 2 |
| 无法判定/弃权 | 9 | 2 |

参考标签噪声（人工判定参考标签与真实根因不符）：23/66（34.8%）

## 模型错误明细（top1 错误的样本）

- **8** [classification_error] 8wDcDa：真实根因 Iris attachment IAE；模型选 CNFE(1.0，JEI config 次生)
- **TmneMq** [classification_error] 真实根因 AsyncParticles 着色器链接失败(L1668)；模型被依赖缺失文本带偏(1.0)
- **kRhj26** [classification_error] 真实根因 AMD 驱动原生崩溃(atio6axx.dll)；模型选了崩溃报告内的 CNFE(1.0)
- **N2inKk** [classification_error] 真实根因 JVM 原生 SIGSEGV(SymbolTable)；模型选 IAE(1.0，irons_spellbooks 解析错误)
- **WRp2Nw** [classification_error] 真实根因 Missing registry(worldgen/structure)；模型选 model-variant(1.0，被大量 JSON 错误带偏)
- **JZb4HJ** [classification_error] 真实根因 kotlin.time.Instant 缺失；模型选 config 加载错误(1.0)
- **DBCuWg** [classification_error] 日志主体是 JIT 编译转储；模型 java-runtime-broken(0.87)，规则识别 jit-log；真实根因(advancement 解析 or OOM)难定
- **gvjy4s** [classification_error] 实际 mixin 注入失败 WARN+已进世界；模型选 data-parse(0.77)
- **qKXxyb** [classification_error] 真实根因世界 tick NPE；模型选 IAE(0.94)
- **AmsUvr** [classification_error] 真实根因模型层 NPE(punchy_moves)；模型选 IAE+CME(1.0)
- **VmWGdA** [classification_error] WindowInitFailed(双后端失败)；模型 top glgeterror(0.97)，vulkan-backend-init #2 被 crashed 状态惩罚压掉
- **d1A7D4** [classification_error] VK_ERROR_INITIALIZATION_FAILED 设备初始化失败；模型 top glgeterror，vulkan-backend-init #2 同样被压
- **treMQc** [classification_error] VK_ERROR 管线编译失败；模型选 ISE(0.82)，无 vulkan 候选
- **V4ZpTR** [classification_error] 实际 /sys AccessDenied(良性)；模型 glgeterror(0.93) 与场景无关
- **i8Y4Oz** [classification_error] 真实 UnsatisfiedLinkError(SDL)；模型 top access-disk(0.91)，top3 有 unsatisfied-link
- **SOh7bg** [classification_error] libpthread dlopen 失败；模型 top ioexception(0.80)，top3 有 unsatisfied-link
- **FsFd9t** [classification_error] Realms 认证；模型 top glgeterror(0.93)
- **bGLe89** [classification_error] 已进世界后的连接超时；模型 top hs-err(1.0)
- **H7MoZ9** [classification_error] 管线加载失败；模型 top CNFE(1.0)，top3 有 render-pipeline(1.0) 并列
- **SPnMFN** [classification_error] 真实 UnsatisfiedLinkError(libc JNI 符号, voxy/lwjgl)；模型 mod-dep(1.0)，top3 有 native-link-libc-so(0.99)
- **ATlYiC** [classification_error] Realms 认证警告；模型 glgeterror(0.93)
- **Va7wqx** [classification_error] 实际 Mixin 层级缺失(Camera)；模型 shader-compile(0.92) 粗类碰对
- **pST5tB** [classification_error] 实际 Iris ShaderCompileException(共享显存超限)；模型 sockettimeout(1.0)、pipeline access-disk 均错
- **3aIaNG** [classification_error] 实际 super_resolution SPIR-V 编译失败；模型 mixin(0.92) top3 含 shader；pipeline model-variant 也错
- **Jsa87k** [classification_error] 实际 JSON 解析(fabric:type)；模型 glgeterror(0.93)
- **zgDJlW** [classification_error] 模组加载失败(nomindlessshooting)；模型 top UnsupportedOperationException(0.999)，top3 有 mod-loading-failed
- **8wDcDa** [classification_error] 8wDcDa：真实根因 Iris attachment IAE；模型选 CNFE(1.0，JEI config 次生)
