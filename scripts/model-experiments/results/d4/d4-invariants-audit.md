# D4.1 事实接口 / 块级证据完整性审查

- 真实 bundle 检查数：20（非 holdout 已知 id；不可读 0）
- 块级证据：119 个（missing_dependencies=6 / jvm_crash=7 / java_exception=101 / mixin_failure=5）；事实 745 条
- 块 sourceLine 越界：0；块范围/成员非法：0；跨 session 块：0；成员节点归属错误：0；重复成员：0
- 关系边：47 条（其中兼容 reports 结构边 8）；未知类型 0；缺 basis 0；缺 sourceLines 0；跨 session 0
- rootCandidates 总数：131；rootCauseAmbiguous 样本：4；标志不一致：0；root 不在候选：0；root 原文回溯失败：0
- 事实接口样本：20；旧扁平字段残留：0；事实读取不一致：0；sourceRaw 行号不一致：0

## 模板对旧扁平字段的剩余依赖

- session_lock 分支已迁移到 getFact：是
- 模板剩余直接读取旧字段数：0（无）
- extractor 剩余旧扁平事实写入数：0（无）

## 失败明细

- 无
