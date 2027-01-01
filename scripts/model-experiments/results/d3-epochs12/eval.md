# 真实日志基准评估（d3-epochs12）

- 生成时间：2027-01-02T02:15:10.901Z
- 模型：architecture=evidence-chain-v1 dim=16384 labels=154 sha256=708c5a8d5ba3b30c…
- 模型目录：scripts/model-experiments/d3/model-epochs12，meta sha256=bf9b6a177b742e26…
- 数据：split=test 冻结样本 data/eval_test_frozen.json，分类 265/284，跳过 19
- 参考标签：21 类粗类别（弱参考，非人工金标）；其他/未知 不计入一致率

## 一致率（粗类别对齐）

| 视图 | n | Top-1 | Top-3 | Macro-P | Macro-R | Macro-F1 | Weighted-F1 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| model-only | 248 | 28.6% | 51.2% | 26.5% | 26.0% | 22.9% | 24.9% |
| pipeline | 248 | 35.9% | - | 36.0% | 33.2% | 32.1% | 34.6% |

## 置信度分组（model-only）

| 分数区间 | n | 正确 | 一致率 |
| --- | --- | --- | --- |
| 0.00-0.50 | 6 | 2 | 33.3% |
| 0.50-0.70 | 11 | 2 | 18.2% |
| 0.70-0.85 | 18 | 1 | 5.6% |
| 0.85-0.95 | 41 | 7 | 17.1% |
| 0.95-1.00 | 172 | 59 | 34.3% |

## 高置信错误（model score ≥ 0.85 且粗类不一致）：147 条

- TmneMq 参考=资源/数据错误 预测=mod-dependency-missing score=1.000 top3=mod-dependency-missing/exceptionininitializererror/npe-render
- kPQh88 参考=资源/数据错误 预测=out-of-memory-native score=1.000 top3=out-of-memory-native/mixin-apply-failed/connection-refused
- LWzGBk 参考=资源/数据错误 预测=indexoutofboundsexception score=0.998 top3=indexoutofboundsexception/concurrentmodificationexception/null-pointer-exception
- TMEwji 参考=资源/数据错误 预测=illegalstateexception score=0.923 top3=illegalstateexception/unsupported-class-version/shader-compile-failed
- WUtDZV 参考=资源/数据错误 预测=mod-dependency-missing score=0.988 top3=mod-dependency-missing/exceptionininitializererror/npe-render
- hovB79 参考=资源/数据错误 预测=connection-refused score=0.982 top3=connection-refused/data-parse-general/sockettimeoutexception
- tIjFUW 参考=资源/数据错误 预测=glgeterror score=0.942 top3=glgeterror/http-401/exceptionininitializererror
- kRhj26 参考=资源/数据错误 预测=classnotfoundexception score=1.000 top3=classnotfoundexception/hs-err-access-violation/kotlin-adapter-missing
- k2MGSO 参考=资源/数据错误 预测=hs-err-access-violation score=1.000 top3=hs-err-access-violation/jsonsyntaxexception/sockettimeoutexception
- pqI7dN 参考=OpenGL/GLFW 预测=hs-err-access-violation score=1.000 top3=hs-err-access-violation/npe-render/sigsegv-sigabrt
- bes2pn 参考=OpenGL/GLFW 预测=hs-err-access-violation score=0.990 top3=hs-err-access-violation/sigsegv-sigabrt/npe-render
- OdNVbP 参考=OpenGL/GLFW 预测=hs-err-access-violation score=0.990 top3=hs-err-access-violation/sigsegv-sigabrt/exit-code-6
- b4IZUv 参考=OpenGL/GLFW 预测=render-pipeline-missing score=1.000 top3=render-pipeline-missing/vulkan-missing-feature/exceptionininitializererror
- aK02wa 参考=OpenGL/GLFW 预测=hs-err-access-violation score=1.000 top3=hs-err-access-violation/modelblockdefinition-missingvariantexception/mixin-apply-failed
- kfeUAc 参考=OpenGL/GLFW 预测=render-pipeline-missing score=1.000 top3=render-pipeline-missing/vulkan-missing-feature/exceptionininitializererror

## 错误归因：pipeline 粗类错误 159/248；model-only 粗类错误 177/248；无原文支持模组归属 0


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
- OpenGL/GLFW -> crash日志: 9
- 模组不兼容 -> 启动/文件: 9
- Java虚拟机 -> Java虚拟机: 9
- 运行时异常 -> 运行时异常: 8
- 空指针(NPE) -> 空指针(NPE): 8
- Vulkan -> 运行时异常: 7
- Vulkan -> OpenGL/GLFW: 5
- 资源/数据错误 -> Java虚拟机: 4
- 网络连接 -> crash日志: 4
- 账号认证 -> 账号认证: 4
- 资源/数据错误 -> 网络连接: 3
