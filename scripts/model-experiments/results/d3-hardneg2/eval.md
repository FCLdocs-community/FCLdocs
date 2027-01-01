# 真实日志基准评估（d3-hardneg2）

- 生成时间：2027-01-02T02:12:23.070Z
- 模型：architecture=evidence-chain-v1 dim=16384 labels=154 sha256=f9ac53704efa1140…
- 模型目录：scripts/model-experiments/d3/model-hardneg2，meta sha256=9303c94057ca2b9c…
- 数据：split=test 冻结样本 data/eval_test_frozen.json，分类 265/284，跳过 19
- 参考标签：21 类粗类别（弱参考，非人工金标）；其他/未知 不计入一致率

## 一致率（粗类别对齐）

| 视图 | n | Top-1 | Top-3 | Macro-P | Macro-R | Macro-F1 | Weighted-F1 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| model-only | 247 | 30.8% | 53.4% | 31.5% | 27.9% | 25.3% | 27.5% |
| pipeline | 248 | 35.9% | - | 36.0% | 33.2% | 32.1% | 34.6% |

## 置信度分组（model-only）

| 分数区间 | n | 正确 | 一致率 |
| --- | --- | --- | --- |
| 0.00-0.50 | 2 | 0 | 0.0% |
| 0.50-0.70 | 5 | 1 | 20.0% |
| 0.70-0.85 | 22 | 3 | 13.6% |
| 0.85-0.95 | 27 | 6 | 22.2% |
| 0.95-1.00 | 191 | 66 | 34.6% |

## 高置信错误（model score ≥ 0.85 且粗类不一致）：146 条

- TmneMq 参考=资源/数据错误 预测=mod-dependency-missing score=1.000 top3=mod-dependency-missing/npe-render/exceptionininitializererror
- kPQh88 参考=资源/数据错误 预测=out-of-memory-native score=1.000 top3=out-of-memory-native/mixin-apply-failed/data-parse-general
- LWzGBk 参考=资源/数据错误 预测=indexoutofboundsexception score=0.997 top3=indexoutofboundsexception/data-parse-general/concurrentmodificationexception
- TMEwji 参考=资源/数据错误 预测=illegalstateexception score=0.919 top3=illegalstateexception/unsupported-class-version/shader-compile-failed
- WUtDZV 参考=资源/数据错误 预测=mod-dependency-missing score=0.979 top3=mod-dependency-missing/npe-render/exceptionininitializererror
- hovB79 参考=资源/数据错误 预测=connection-refused score=0.981 top3=connection-refused/data-parse-general/sockettimeoutexception
- tIjFUW 参考=资源/数据错误 预测=glgeterror score=1.000 top3=glgeterror/http-401/data-parse-general
- kRhj26 参考=资源/数据错误 预测=classnotfoundexception score=1.000 top3=classnotfoundexception/hs-err-access-violation/kotlin-adapter-missing
- k2MGSO 参考=资源/数据错误 预测=hs-err-access-violation score=1.000 top3=hs-err-access-violation/jsonsyntaxexception/sockettimeoutexception
- pqI7dN 参考=OpenGL/GLFW 预测=hs-err-access-violation score=1.000 top3=hs-err-access-violation/npe-render/sigsegv-sigabrt
- bes2pn 参考=OpenGL/GLFW 预测=hs-err-access-violation score=0.986 top3=hs-err-access-violation/sigsegv-sigabrt/npe-render
- OdNVbP 参考=OpenGL/GLFW 预测=hs-err-access-violation score=0.986 top3=hs-err-access-violation/sigsegv-sigabrt/exit-code-6
- b4IZUv 参考=OpenGL/GLFW 预测=render-pipeline-missing score=1.000 top3=render-pipeline-missing/vulkan-missing-feature/exceptionininitializererror
- aK02wa 参考=OpenGL/GLFW 预测=hs-err-access-violation score=0.999 top3=hs-err-access-violation/npe-render/connection-refused
- kfeUAc 参考=OpenGL/GLFW 预测=render-pipeline-missing score=1.000 top3=render-pipeline-missing/vulkan-missing-feature/exceptionininitializererror

## 错误归因：pipeline 粗类错误 159/248；model-only 粗类错误 171/247；无原文支持模组归属 0


## 未知检出：未知样本 14，pipeline 弃权 12，pipeline 断言页面 2


## 忠实度：root 可回溯 246/265；证据不支持 0；模组归属无原文支持 0

## pipeline 混淆（Top-15）

- 模组依赖 -> 模组依赖: 13
- 启动/文件 -> 模组不兼容: 12
- mixin -> mixin: 11
- 模组加载(FML/Forge) -> 模组依赖: 11
- Java虚拟机 -> Java虚拟机: 10
- OpenGL/GLFW -> crash日志: 9
- 运行时异常 -> 运行时异常: 9
- 本地库(native) -> 本地库(native): 9
- 空指针(NPE) -> 空指针(NPE): 8
- 账号认证 -> 账号认证: 8
- Vulkan -> 运行时异常: 8
- 模组不兼容 -> (none): 6
- crash日志 -> 本地库(native): 5
- 资源包/JSON -> crash日志: 5
- Vulkan -> OpenGL/GLFW: 5

## model-only 混淆（Top-15）

- 模组依赖 -> 模组依赖: 15
- mixin -> mixin: 13
- 启动/文件 -> 模组不兼容: 11
- 模组加载(FML/Forge) -> 模组依赖: 11
- 模组不兼容 -> 启动/文件: 10
- Java虚拟机 -> Java虚拟机: 9
- OpenGL/GLFW -> crash日志: 8
- 运行时异常 -> 运行时异常: 8
- 空指针(NPE) -> 空指针(NPE): 8
- Vulkan -> 运行时异常: 7
- 账号认证 -> 账号认证: 6
- 账号认证 -> OpenGL/GLFW: 5
- 资源/数据错误 -> Java虚拟机: 4
- 空指针(NPE) -> 运行时异常: 4
- 网络连接 -> crash日志: 4
