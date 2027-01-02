/**
 * 证据链聚合分类：逐条给证据链节点打分，再按现场上下文与因果顺序聚合。
 * 模型只给出主题概率；根因由证据链关系 + 模型得分共同决定。
 */

import { buildEvidenceChain, extractScene, selectRootCause, collectCandidateNodes } from "../evidenceChain.js";
import { scopeTextToSession, segmentSessions, selectDiagnosticSession } from "../sessions.js";
import { classifyLine } from "./hash.js";

const SEV_RANK = { crash: 3, blocking: 3, degraded: 2, warning: 1, unknown: 0 };
const SPECIFIC_OF = {
  classnotfoundexception: ["classnotfound-", "no-class-def"],
  "null-pointer-exception": ["npe-"],
  illegalstateexception: ["illegal-state"],
  illegalargumentexception: ["illegal-arg"],
  runtimeexception: ["shader-", "render-pipeline"],
  noclassdeffounderror: ["no-class-def"],
  "unsatisfied-link-error": ["native-link-"],
  vulkan: ["gpudevicelossexception"],
};
const LIB_LABEL = {
  "libc.so.6": "native-link-libc-so",
  "liblwjgl.so": "native-link-liblwjgl-so",
  "liblwjgl.dylib": "native-link-liblwjgl-so",
  "libsdl3.so": "native-link-libsdl3-so",
  "libdbus-1.so": "native-link-libdbus-1-so",
  "libdbus-1.so.3": "native-link-libdbus-1-so",
  "vulkan-1.dll": "native-link-vulkan-1-dll",
  "d3dcompiler_47.dll": "native-link-d3dcompiler-47-dll",
};
const EXIT_LABELS = { 6: "exit-code-6", 137: "exit-code-137", 139: "exit-code-139" };
// 这些标签的页面静态严重度是 warning，但日志已明确崩溃时它们本身就是致命启动/渲染失败，
// 不能再套用“warning 在 crashed 日志里减 0.5”的通用惩罚。
const CRASHED_WARNING_EXEMPT = new Set(["vulkan-backend-init-warning"]);
const GENERIC = new Set([
  "classnotfoundexception",
  "null-pointer-exception",
  "illegalstateexception",
  "illegalargumentexception",
  "runtimeexception",
  "noclassdeffounderror",
  "unsatisfied-link-error",
  "mod-loading-failed",
]);

/** 去掉时间戳/线程前缀后的行签名，用于抑制重复行刷分（不改变模型输入特征）。 */
function nodeSignature(line) {
  return String(line || '')
    .replace(/^\s*(?:\[[^\]]*\]\s*)+:?\s*/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function compactNode(n) {
  if (!n) return null;
  return {
    id: n.id,
    lineNo: n.lineNo,
    kind: n.kind,
    stage: n.stage,
    severity: n.severity,
    role: n.role,
    actor: n.actor,
    exception: n.exception,
    causeDepth: n.causeDepth,
    sessionId: n.sessionId ?? null,
    sessionStatus: n.sessionStatus || 'unknown',
    sessionKey: n.sessionKey || '',
    sourceFile: n.sourceFile || '',
    raw: String(n.raw || ''),
  };
}

/** 证据链节点过多时，优先让模型看因果异常与致命证据，控制低端机耗时。 */
function selectScoredNodes(nodes, maxNodes) {
  if (!maxNodes || nodes.length <= maxNodes) return nodes;
  const scored = nodes.filter((n) => n.role !== 'noise');
  if (scored.length <= maxNodes) return scored;
  // collectCandidateNodes 已按 根因/Caused by > 异常 > ERROR > 普通 排过序，
  // 这里保留这个优先级，再补上真实因果链里最深节点。
  const picked = new Map();
  for (const n of nodes) {
    if (picked.size >= maxNodes) break;
    if (n.role === 'noise') continue;
    picked.set(n.id, n);
  }
  const byCause = nodes.filter((n) => n.role !== 'noise').sort((a, b) => (b.causeDepth || 0) - (a.causeDepth || 0));
  for (const n of byCause) {
    if (picked.size >= maxNodes) break;
    if (!picked.has(n.id)) picked.set(n.id, n);
  }
  return Array.from(picked.values());
}

/** 整份日志：构造现场与证据链，逐节点分类后聚合 */
export function classifyLog(model, text, opts = {}) {
  const limit = opts.limit || 100;
  const minProb = opts.minProb || 0.25;
  const maxModelNodes = opts.maxModelNodes == null ? 24 : opts.maxModelNodes;
  const rawText = String(text == null ? '' : text);
  const seg = opts.sessions || segmentSessions(rawText);
  const diag = opts.diagnosticSession || selectDiagnosticSession(seg);
  const diagKey = opts.diagnosticSessionId || diag?.id || '';
  const multiSession = (seg.sessions || []).length > 1;
  // 诊断相关信号只看当前会话；旧会话只作为证据链历史保留，不能影响本轮分类上下文。
  const scopedText = multiSession && diagKey ? scopeTextToSession(rawText, seg, diagKey) : rawText;
  const scene = extractScene(scopedText);
  const candidateNodes = collectCandidateNodes(rawText, limit, { sessions: seg, diagnosticSession: diag });
  const chain = buildEvidenceChain(rawText, { nodes: candidateNodes, sessions: seg, diagnosticSession: diag, limit });
  // 未指定诊断入口时，报告与日志无法消歧就不能擅自把报告当成本轮根因；
  // 页面/批量流水线显式选定入口后仍可按完整证据诊断。
  if (!opts.diagnosticSession && chain.sessionAmbiguity?.unresolved) chain.rootCause = null;
  // 模型只对诊断会话内的节点打分，避免旧会话高分节点压过本轮结果。
  const diagnosticNodes = diagKey
    ? chain.nodes.filter((n) => !n.sessionKey || n.sessionKey === diagKey)
    : chain.nodes;
  const nodesToScore = selectScoredNodes(diagnosticNodes, maxModelNodes);
  const acc = new Map(); // id -> {max, hits(unique signatures), supports, meta}
  const nodeScores = new Map();
  const seenSignatures = new Set();
  let scoredCount = 0;
  for (const node of nodesToScore) {
    const line = node.raw;
    // 同一消息重复打印（例如崩溃报告里反复出现的次生异常）只评分一次，
    // 不再按出现次数累计得分。
    const signature = nodeSignature(line) || `node:${node.id}`;
    if (seenSignatures.has(signature)) continue;
    seenSignatures.add(signature);
    scoredCount += 1;
    // 根因行加分；能力探测行（~~ERROR~~）通常是环境告警，降权
    const bonus = /^caused by:/i.test(line) ? 0.08 : 0;
    const probe = /~~ERROR~~/.test(line);
    const warnLine = /\/WARN\]/i.test(line);
    const ranked = classifyLine(model, line, 5);
    if (ranked[0]) {
      nodeScores.set(node.id, { ...ranked[0], calibrated: false, scoreKind: "uncalibrated-model-score" });
    }
    for (const r of ranked) {
      if (r.prob < minProb) continue;
      const cur = acc.get(r.id) || { ...r, max: 0, hits: 0, supports: new Set() };
      if (!cur.supports) cur.supports = new Set();
      cur.supports.add(signature);
      cur.hits = cur.supports.size;
      const crashSev = r.severity === "crash" || r.severity === "blocking";
      const warnPenalty = warnLine && crashSev ? 0.15 : 0;
      const s = Math.max(0, r.prob + bonus - (probe ? 0.25 : 0) - warnPenalty);
      cur.max = Math.max(cur.max, s);
      acc.set(r.id, cur);
    }
  }
  // 现场上下文：已启动 / 崩溃 / 正常退出
  const crashed =
    opts.outcome === "crashed" ||
    scene.hasCrashReport ||
    scene.hasHsErr ||
    /Mod Loading has failed|OpenJDK exited with code|Game crashed|hs_err_pid/i.test(scopedText);
  const libMatch = scopedText.match(/library "([^"]+)"[^\n]{0,60}?not found/i);
  if (libMatch) {
    const libLabel = LIB_LABEL[libMatch[1].toLowerCase()];
    const meta = libLabel && model.labels.find((l) => l.id === libLabel);
    if (meta) {
      const cur = acc.get(libLabel);
      if (cur) cur.max = Math.min(1, cur.max + 0.2);
      else acc.set(libLabel, { ...meta, max: 0.72, hits: 1, prob: 0.72 });
    }
  }
  // 缺失依赖信号：和 matcher 一样优先具体依赖结论。
  const depSignal =
    /missing or unsupported mandatory dependencies|which is missing|\bcurrently,\s*[\w.-]+\s+is not installed\b|实际版本:\s*['"]?\[?MISSING/i.test(scopedText) ||
    scopedText.split(/\r?\n/).some((l) => /需要[^\n]*但没有安装它/i.test(l));
  if (depSignal) {
    const depMeta = model.labels.find((l) => l.id === "mod-dependency-missing");
    if (depMeta) {
      const cur = acc.get("mod-dependency-missing");
      if (cur) cur.max = Math.min(1, cur.max + 0.15);
      else acc.set("mod-dependency-missing", { ...depMeta, max: 0.72, hits: 1, prob: 0.72 });
    }
  }
  // 只用崩溃帧定位 Holy-GL4ES，避免把 Krypton 的 libng_gl4es.so 或普通加载日志当作崩溃。
  const frame = scopedText.match(/Problematic frame:[^\r\n]*(?:\r?\n[^\r\n]*){0,2}/i);
  const holySignal = !!frame && /\blibgl4es(?:_114)?\.so\b/i.test(frame[0]) &&
    /SIGSEGV|SIGABRT|A fatal error has been detected/i.test(scopedText);
  if (holySignal) {
    const meta = model.labels.find((l) => l.id === "holy-gl4es-native-crash");
    if (meta) {
      const cur = acc.get(meta.id);
      if (cur) cur.max = Math.max(cur.max, 0.9);
      else acc.set(meta.id, { ...meta, max: 0.9, hits: 1, prob: 0.9 });
    }
  }
  // 退出码必须精确匹配：-3/134/0/1 等不能被当成 exit 6/137/139
  const exitMatch = scopedText.match(/openjdk exited with code\s*:\s*(-?\d+)|exit with (\d+)|exit code\s*:?\s*(-?\d+)/i);
  const exitCode = exitMatch ? Number(exitMatch[1] || exitMatch[2] || exitMatch[3]) : null;
  for (const [lid, cur] of acc) {
    if (!lid.startsWith("exit-code-")) continue;
    if (exitCode != null && EXIT_LABELS[exitCode] === lid) {
      cur.max = Math.min(1, cur.max + 0.15);
    } else {
      cur.max = Math.max(0, cur.max - 0.45);
    }
  }
  if (exitCode != null && EXIT_LABELS[exitCode] && !acc.has(EXIT_LABELS[exitCode])) {
    const m2 = model.labels.find((l) => l.id === EXIT_LABELS[exitCode]);
    if (m2) acc.set(EXIT_LABELS[exitCode], { ...m2, max: 0.7, hits: 1, prob: 0.7 });
  }
  // 有明确原生崩溃时，退出码只是结果，不该压过根因
  if (acc.has("sigsegv-sigabrt") || acc.has("hs-err-access-violation")) {
    for (const [lid, cur] of acc) {
      if (lid.startsWith("exit-code-")) cur.max = Math.max(0, cur.max - 0.15);
    }
  }
  const accIds = Array.from(acc.keys());
  const launched =
    opts.outcome === "launched" ||
    scene.launched ||
    /logged in with entity id|加入了游戏|joined (?:the )?(?:server|game)|joined server|at\s+net\.minecraft\.client\.network\.ClientPlayNetworkHandler\.(?:onGameJoin|handleServerPlayReady)\(/i.test(scopedText);
  const results = Array.from(acc.values())
    .map(({ supports, ...r }) => {
      // 只为“不同消息”提供最多 0.006 的辅助支持分；重复行不再叠加分数。
      let score = r.max + 0.002 * Math.min(supports ? supports.size : (r.hits || 0), 3);
      if (crashed) {
        const rank = SEV_RANK[r.severity] || 0;
        if (rank <= 1 && !CRASHED_WARNING_EXEMPT.has(r.id)) score -= 0.5;
        else if (rank === 2) score -= 0.2;
      } else if (launched) {
        // 已经进世界：崩溃级/阻塞级不应压在警告前面
        const rank = SEV_RANK[r.severity] || 0;
        if (rank >= 3) score -= 0.4;
        else if (rank === 2) score -= 0.1;
      }
      if (GENERIC.has(r.id)) score -= 0.06;
      const fam = SPECIFIC_OF[r.id];
      if (fam && accIds.some((x) => x !== r.id && fam.some((p) => x.startsWith(p)))) {
        score -= 0.1;
      }
      if (depSignal && r.id === "mod-dependency-missing") score += 0.2;
      if (holySignal && r.id === "holy-gl4es-native-crash") score += 1;
      return {
        ...r,
        score,
        max: Math.min(1, Math.max(0, score)),
        calibrated: false,
        scoreKind: "uncalibrated-model-score",
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.top || 3);
  const warnOnlyMixin = !crashed && !launched
    && /(?:^|\n)[^\n]*\/WARN\][^\n]*Mixin apply failed[^\n]*(?:\n|$)/i.test(scopedText)
    && !/(?:MixinApplyError|MixinTransformerError|Critical injection failure[^\n]*\n[\s\S]*?(?:Exception|Error))[\s\S]*?(?:FATAL|Unreported exception thrown|ReportedException\s*:)/i.test(scopedText);
  // 页面严重度描述本次日志结果：最终已经崩溃时，不能仍把根因页标成“警告/降级”。
  if (crashed) {
    for (const result of results) {
      // 这两类页面描述的是启动阻塞的文件问题，不是“游戏运行中崩溃”。
      if (['ioexception', 'zip-end-header'].includes(result.id)) result.severity = 'blocking';
      else if ((SEV_RANK[result.severity] || 0) < 3) result.severity = 'crash';
    }
  } else if (warnOnlyMixin) {
    // 标签静态严重度是 crash，但加载器只记录 WARN 且进程未失败时，页面必须随本次结果降级。
    for (const result of results) {
      if (result.id === 'mixin-apply-failed') result.severity = 'warning';
    }
  } else if (!crashed && !launched
      && /Legacy Connector:[\s\S]*InaccessibleObjectException/i.test(scopedText)
      && !/Minecraft Crash Report|Preparing crash report|Unreported exception thrown|ReportedException\s*:|A fatal error has been detected|hs_err_pid|\[(?:main\/)?FATAL\]/i.test(scopedText)) {
    // Legacy Connector 明确捕获反射失败并继续运行；静态标签不能把本次结果写成已崩溃。
    for (const result of results) {
      if (result.id === 'runtimeexception') result.severity = 'warning';
    }
  }
  const topLabel = results[0]?.id || '';
  const rootNode = !opts.diagnosticSession && chain.sessionAmbiguity?.unresolved
    ? null : selectRootCause(chain, nodeScores, topLabel);
  const keyIds = new Set(chain.keyNodes.map((n) => n.id));
  if (rootNode) keyIds.add(rootNode.id);
  const keyEdges = chain.edges.filter((e) => keyIds.has(e.from) && keyIds.has(e.to)).slice(0, 20);
  const evidenceChain = {
    version: chain.version,
    scene,
    rootCause: compactNode(rootNode),
    rootCandidates: (chain.rootCandidates || []).map(compactNode),
    rootCauseAmbiguous: Boolean(chain.rootCauseAmbiguous),
    keyNodes: chain.keyNodes.map(compactNode),
    secondaryIssues: (chain.secondaryIssues || []).map(compactNode),
    edges: keyEdges,
    relations: chain.edges || [],
    blocks: chain.blocks || [],
    sessions: chain.sessions || [],
    sessionSegmentation: chain.sessionSegmentation,
    sessionAmbiguity: chain.sessionAmbiguity || null,
  };
  return {
    candidates: chain.nodes.length,
    scoredNodes: scoredCount,
    modelScoring: {
      candidateNodes: nodesToScore.length,
      scoredNodes: scoredCount,
      skippedDuplicateNodes: Math.max(0, nodesToScore.length - scoredCount),
      calibrated: false,
      scoreKind: "uncalibrated-model-score",
    },
    results,
    rootCause: evidenceChain.rootCause,
    evidenceChain,
    evidenceNodes: chain.nodes,
  };
}
