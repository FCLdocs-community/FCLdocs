#!/usr/bin/env node
/**
 * 汇总人工盲审结论（由人工阅读 70 个 bundle 原文后逐条判定，判定记录见
 * results/audit/audit_notes.md）。输出 audit_summary.json + audit_summary.md。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const AUDIT_DIR = path.join(here, 'results/audit');

// 人工判读结论表（key: bundle；m=模型 top1 细粒度判定，p=pipeline 细粒度判定，
// ref=参考标签质量，kind=模型错误类型，note=补充）
// m/p 取值: correct(细粒度正确) | partial(家族正确/前3含正确标签/语义可辩护) | wrong(错误) | unclear
const V = {
  TmneMq: { m: 'wrong', p: 'correct', ref: 'noise', kind: 'classification_error', note: '真实根因 AsyncParticles 着色器链接失败(L1668)；模型被依赖缺失文本带偏(1.0)' },
  kRhj26: { m: 'wrong', p: 'correct', ref: 'noise', kind: 'classification_error', note: '真实根因 AMD 驱动原生崩溃(atio6axx.dll)；模型选了崩溃报告内的 CNFE(1.0)' },
  k2MGSO: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: '模型 hs-err 正确；参考标签取自资源包警告行' },
  V6CKFP: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'Polydium 缺 oneconfigv1' },
  id43Eo: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'Lucky Block 缺 fabric' },
  W5nZRR: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'Forge 缺多前置' },
  b4IZUv: { m: 'partial', p: 'correct', ref: 'noise', kind: 'none', note: '管线加载失败+Vulkan 设备能力缺失；render-pipeline-missing/vulkan 候选均合理，参考标签过粗' },
  kfeUAc: { m: 'partial', p: 'correct', ref: 'noise', kind: 'none', note: '同 b4IZUv 家族' },
  N2inKk: { m: 'wrong', p: 'correct', ref: 'noise', kind: 'classification_error', note: '真实根因 JVM 原生 SIGSEGV(SymbolTable)；模型选 IAE(1.0，irons_spellbooks 解析错误)' },
  8: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '8wDcDa：真实根因 Iris attachment IAE；模型选 CNFE(1.0，JEI config 次生)' },
  WRp2Nw: { m: 'wrong', p: 'partial', ref: 'ok', kind: 'classification_error', note: '真实根因 Missing registry(worldgen/structure)；模型选 model-variant(1.0，被大量 JSON 错误带偏)' },
  VRH0Im: { m: 'partial', p: 'partial', ref: 'noise', kind: 'none', note: '缺 Kotlin 运行时；模型 mod-dep 可辩护，理想页 kotlin-adapter-missing' },
  JZb4HJ: { m: 'wrong', p: 'partial', ref: 'ok', kind: 'classification_error', note: '真实根因 kotlin.time.Instant 缺失；模型选 config 加载错误(1.0)' },
  DBCuWg: { m: 'wrong', p: 'partial', ref: 'noise', kind: 'classification_error', note: '日志主体是 JIT 编译转储；模型 java-runtime-broken(0.87)，规则识别 jit-log；真实根因(advancement 解析 or OOM)难定' },
  '73ENlt': { m: 'unclear', p: 'partial', ref: 'ok', kind: 'none', note: '日志截断；模型低置信 0.40 尚属保守' },
  kPQh88: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: '原生 OOM 正确；参考标签取自 JSON 错误' },
  av7XnS: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'Zoomify 缺 YACL' },
  S5LU4n: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'Forge 缺前置' },
  RovSde: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'Combine 缺 fabric-language-kotlin' },
  HwWyDo: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: 'Ticking entity StackOverflow；参考标签缺失(其他/未知)' },
  YPuB1z: { m: 'partial', p: 'partial', ref: 'ok', kind: 'none', note: 'launched 状态下的数据解析警告' },
  TP0VNr: { m: 'correct', p: 'partial', ref: 'ok', kind: 'none', note: '模型弃权(空 top3)，保守正确' },
  CSFa34: { m: 'partial', p: 'correct', ref: 'ok', kind: 'none', note: 'gl4es 原生 SIGSEGV；hs-err 细粒度可辩护，粗类错位' },
  aK02wa: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: 'NVIDIA 驱动原生崩溃；参考标签 OpenGL/GLFW 过粗' },
  pqI7dN: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: '同 aK02wa' },
  loEe6u: { m: 'partial', p: 'partial', ref: 'ok', kind: 'none', note: '粗类对；细粒度 fence 失败更优(通用 ISE 页欠佳)' },
  '1WcRat': { m: 'partial', p: 'partial', ref: 'ok', kind: 'none', note: '粗类对；1.8 GeckoLib/模组冲突，通用 IAE 页欠佳' },
  gvjy4s: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '实际 mixin 注入失败 WARN+已进世界；模型选 data-parse(0.77)' },
  hSsdMF: { m: 'partial', p: 'correct', ref: 'noise', kind: 'none', note: 'CNFE malilib(i18nConfig)；模型 mod-loading 家族可辩护' },
  jWd4St: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: 'classnotfound-bootstraplauncher 精确命中；参考标签错' },
  C3tVsI: { m: 'unclear', p: 'partial', ref: 'ok', kind: 'none', note: '日志截断' },
  vwNs0M: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'exploitpreventer MixinApplyError' },
  '6Sp2dr': { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'worldpreview Redirect 冲突' },
  KKUqs0: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'punchy_moves InjectionError' },
  '9a5k5C': { m: 'partial', p: 'correct', ref: 'ok', kind: 'none', note: '移动端 exit 6；模型 top exceptionininitializererror，top3 有 exit-code-6(0.93)' },
  A2n9NA: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'JVM 代理缺失' },
  fXKpZ2: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: '同上' },
  ImKEmV: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: 'zip-end-header 正确；参考标签过粗' },
  gBrMqc: { m: 'correct', p: 'partial', ref: 'ok', kind: 'none', note: '模型弃权' },
  M5Kkeq: { m: 'partial', p: 'correct', ref: 'noise', kind: 'none', note: 'top1 并列 mod-dep/resolution 排序取错；实际 ResolutionException' },
  qKXxyb: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '真实根因世界 tick NPE；模型选 IAE(0.94)' },
  AmsUvr: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '真实根因模型层 NPE(punchy_moves)；模型选 IAE+CME(1.0)' },
  AWEJVR: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'Rendering Block Entity NPE' },
  FbiHzL: { m: 'partial', p: 'correct', ref: 'noise', kind: 'none', note: 'JEI CNFE(mixin shadow 重映射)；参考标签 网络连接 错' },
  SFsdP0: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: 'jvm.dll 原生崩溃；参考标签 网络连接 错' },
  LgutOF: { m: 'unclear', p: 'correct', ref: 'ok', kind: 'none', note: '模型低置信 0.46；pipeline 弃权，均保守' },
  VmWGdA: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: 'WindowInitFailed(双后端失败)；模型 top glgeterror(0.97)，vulkan-backend-init #2 被 crashed 状态惩罚压掉' },
  d1A7D4: { m: 'wrong', p: 'partial', ref: 'ok', kind: 'classification_error', note: 'VK_ERROR_INITIALIZATION_FAILED 设备初始化失败；模型 top glgeterror，vulkan-backend-init #2 同样被压' },
  treMQc: { m: 'wrong', p: 'partial', ref: 'ok', kind: 'classification_error', note: 'VK_ERROR 管线编译失败；模型选 ISE(0.82)，无 vulkan 候选' },
  QX0Vd6: { m: 'unclear', p: 'partial', ref: 'ok', kind: 'none', note: 'exit 1 无最终异常' },
  V4ZpTR: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '实际 /sys AccessDenied(良性)；模型 glgeterror(0.93) 与场景无关' },
  Zydoh1: { m: 'partial', p: 'correct', ref: 'ok', kind: 'none', note: 'NoSuchFile vs AccessDenied 家族近' },
  '0BNmXW': { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: 'd3dcompiler_47.dll 加载失败' },
  i8Y4Oz: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '真实 UnsatisfiedLinkError(SDL)；模型 top access-disk(0.91)，top3 有 unsatisfied-link' },
  SOh7bg: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: 'libpthread dlopen 失败；模型 top ioexception(0.80)，top3 有 unsatisfied-link' },
  FsFd9t: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: 'Realms 认证；模型 top glgeterror(0.93)' },
  bGLe89: { m: 'wrong', p: 'correct', ref: 'noise', kind: 'classification_error', note: '已进世界后的连接超时；模型 top hs-err(1.0)' },
  wnFLiR: { m: 'unclear', p: 'partial', ref: 'ok', kind: 'none', note: '日志截断' },
  H7MoZ9: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '管线加载失败；模型 top CNFE(1.0)，top3 有 render-pipeline(1.0) 并列' },
  SPnMFN: { m: 'wrong', p: 'partial', ref: 'ok', kind: 'classification_error', note: '真实 UnsatisfiedLinkError(libc JNI 符号, voxy/lwjgl)；模型 mod-dep(1.0)，top3 有 native-link-libc-so(0.99)' },
  JRcC7Q: { m: 'correct', p: 'correct', ref: 'ok', kind: 'none', note: '关闭看门狗' },
  whnVR0: { m: 'unclear', p: 'partial', ref: 'ok', kind: 'none', note: '混合日志(配方错误+已进世界+非零退出码)' },
  ATlYiC: { m: 'wrong', p: 'correct', ref: 'noise', kind: 'classification_error', note: 'Realms 认证警告；模型 glgeterror(0.93)' },
  '8Of2an': { m: 'partial', p: 'partial', ref: 'ok', kind: 'none', note: '模型 jsonsyntax(0.61) 粗类对' },
  Va7wqx: { m: 'wrong', p: 'correct', ref: 'noise', kind: 'classification_error', note: '实际 Mixin 层级缺失(Camera)；模型 shader-compile(0.92) 粗类碰对' },
  pST5tB: { m: 'wrong', p: 'wrong', ref: 'ok', kind: 'classification_error', note: '实际 Iris ShaderCompileException(共享显存超限)；模型 sockettimeout(1.0)、pipeline access-disk 均错' },
  '3aIaNG': { m: 'wrong', p: 'wrong', ref: 'ok', kind: 'classification_error', note: '实际 super_resolution SPIR-V 编译失败；模型 mixin(0.92) top3 含 shader；pipeline model-variant 也错' },
  DX341f: { m: 'unclear', p: 'unclear', ref: 'ok', kind: 'none', note: 'bundle 混合多次运行(hs_err 单独文件+latest 继续游玩)；按单一日志评估有数据缺陷' },
  Jsa87k: { m: 'wrong', p: 'partial', ref: 'ok', kind: 'classification_error', note: '实际 JSON 解析(fabric:type)；模型 glgeterror(0.93)' },
  zmrsPf: { m: 'unclear', p: 'unclear', ref: 'ok', kind: 'none', note: '同 DX341f' },
  zgDJlW: { m: 'wrong', p: 'correct', ref: 'ok', kind: 'classification_error', note: '模组加载失败(nomindlessshooting)；模型 top UnsupportedOperationException(0.999)，top3 有 mod-loading-failed' },
  n94ilg: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: '缺 creativecore；参考标签把依赖缺失归入模组加载' },
  eQgNkH: { m: 'correct', p: 'correct', ref: 'noise', kind: 'none', note: '缺 citadel；同上' },
  '1sT2qt': { m: 'unclear', p: 'partial', ref: 'ok', kind: 'none', note: '11MB 混合日志；已进世界+配方解析错误' },
};
// 上面 key '8' 的修正写法歧义说明：'8' 代表 8wDcDa（对象字面量数字键简写）
V['8wDcDa'] = V['8'];

const audit = [];
for (const [id, v] of Object.entries(V)) audit.push({ id, ...v });

function stat(field, value) {
  return audit.filter((x) => x[field] === value).length;
}
const decided = audit.filter((x) => x.m !== 'unclear');
const summary = {
  reviewed: audit.length,
  decidedModelTop1: decided.length,
  abstainedOrUnclear: audit.length - decided.length,
  modelFine: {
    correct: stat('m', 'correct'),
    partial: stat('m', 'partial'),
    wrong: stat('m', 'wrong'),
  },
  pipelineFine: {
    correct: stat('p', 'correct'),
    partial: stat('p', 'partial'),
    wrong: stat('p', 'wrong'),
    unclear: stat('p', 'unclear'),
  },
  modelErrorKinds: audit.reduce((m, x) => { if (x.kind !== 'none') m[x.kind] = (m[x.kind] || 0) + 1; return m; }, {}),
  referenceNoiseCount: stat('ref', 'noise'),
  referenceNoiseRateOnDecided: decided.length ? stat('ref', 'noise') / decided.length : null,
  notes: [
    '细粒度判定基准：人工阅读 bundle 原文（含 hs_err/crash report/latest 多文件）后确定真实根因。',
    'ref=noise 表示参考标签与真实根因明显不符或缺失，粗一致率因此被低估。',
    'partial 表示正确标签在 top3 内或语义家族正确但非最优页。',
    'bundle 混合多次运行的样本（DX341f/zmrsPf）标记 unclear，是数据组织层面的缺陷，不是模型缺陷。',
  ],
};

fs.mkdirSync(AUDIT_DIR, { recursive: true });
fs.writeFileSync(path.join(AUDIT_DIR, 'audit_summary.json'), JSON.stringify({ summary, audit }, null, 1) + '\n');

const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : '-');
const md = ['# 人工盲审结论（细粒度）', '', `- 审查样本：${audit.length}（测试集分层 + 高置信错误补抽，种子 20270102）`, '',
  '| 判定 | 模型 top1 | pipeline top1 |', '| --- | --- | --- |',
  `| 细粒度正确 | ${summary.modelFine.correct}（${pct(summary.modelFine.correct, decided.length)}） | ${summary.pipelineFine.correct}（${pct(summary.pipelineFine.correct, decided.length)}） |`,
  `| 部分正确（top3 内/家族正确） | ${summary.modelFine.partial} | ${summary.pipelineFine.partial} |`,
  `| 错误 | ${summary.modelFine.wrong} | ${summary.pipelineFine.wrong} |`,
  `| 无法判定/弃权 | ${summary.abstainedOrUnclear} | ${summary.pipelineFine.unclear} |`, '',
  `参考标签噪声（人工判定参考标签与真实根因不符）：${summary.referenceNoiseCount}/${decided.length}（${pct(summary.referenceNoiseCount, decided.length)}）`, '',
  '## 模型错误明细（top1 错误的样本）', ''];
for (const a of audit.filter((x) => x.m === 'wrong')) {
  md.push(`- **${a.id}** [${a.kind}] ${a.note}`);
}
fs.writeFileSync(path.join(AUDIT_DIR, 'audit_summary.md'), md.join('\n') + '\n');
console.log(JSON.stringify(summary, null, 1));
