/**
 * 块级证据：把有明确起止结构的多行错误组织成一个证据单元，
 * 同时保留原始行级证据与每条事实的来源行。
 *
 * 块边界只依据明确的错误结构，不做“相邻行都算一块”的模糊合并。
 */
import { splitLogLines } from './logLines.js';
import { segmentSessions, sessionMetaForLine } from './sessions.js';

function stripLogPrefix(line) {
  return String(line || '').replace(/^\s*(?:\[[^\]]*\]\s*)+:?\s*/, '');
}

function coreOf(line) {
  return stripLogPrefix(line).trim();
}

function sameLineSession(seg, idx, startKey) {
  if (!seg?.lineMeta?.[idx]) return true;
  const key = seg.lineMeta[idx].sessionKey || '';
  return !startKey || !key || key === startKey;
}

function exceptionHeaderParts(line) {
  const c = coreOf(line);
  if (/^at\s+/.test(c)) return null;
  const m = c.match(/^(?:(Caused by|Suppressed):\s*)?((?:[a-z_$][\w$]*\.)+[A-Z][\w$]*(?:Exception|Error|Throwable)|[A-Z][\w$]*(?:Exception|Error|Throwable))(?:\s*:\s*(.*)|\s+(?:at\s+.*)?|$)/);
  if (!m) return null;
  return { kind: m[1] || '', fullClass: m[2], simpleClass: m[2].split('.').pop(), message: (m[3] || '').trim() };
}

function isExceptionContinuation(line, nextCore = '') {
  const raw = String(line || '');
  if (!raw.trim()) return Boolean(nextCore && (/^(?:Caused by:|Suppressed:|at\s|\.\.\.\s*\d+\s+more)/.test(nextCore)));
  const c = coreOf(raw);
  if (/^at\s+/.test(c)) return true;
  if (/^\.\.\.\s*\d+\s+more$/.test(c)) return true;
  if (/^(?:Caused by|Suppressed):/.test(c)) return true;
  // 续行通常带缩进且没有新的日志前缀；日志前缀行只在明确异常续行时保留
  if (/^\s+\S/.test(raw) && !/^\s*\[/.test(raw) && !/^(?:at\s|\.\.\.|Caused by|Suppressed)/.test(c)) {
    return !/^\s*----/.test(raw);
  }
  return false;
}

function isMixinContinuation(line, nextCore = '') {
  const raw = String(line || '');
  if (!raw.trim()) return false;
  const c = coreOf(raw);
  if (/^(?:Mixin|Target|Reason|Config|Class|Method|Descriptor|Injection|Priority|Handler|Import)\s*[:=]/.test(c)) return true;
  if (/^(?:at\s|Caused by:|Suppressed:|\.\.\.\s*\d+\s+more)/.test(c)) return true;
  if (/^(?:from mod|Mixin config|MixinApplyError|MixinTransformerError|MixinPreProcessorException|InvalidMixinException|InvalidInjectionException|InvalidAccessorException|Critical injection failure|The issue is likely caused by)/i.test(c)) return true;
  if (/^(?:org\.spongepowered|com\.llamalad7|net\.minecraft|java\.|javax\.)/.test(c)) return true;
  if (/^TRANSFORMER\/|^~\[/.test(c)) return true;
  if (/mixin apply failed|injection point|was not found|could not find|failed to inject/i.test(c)) return true;
  if (/^\s+\S/.test(raw) && !/^\s*\[/.test(raw)) return true;
  if (nextCore && /^(?:Mixin|Target|Reason)\s*:/.test(nextCore)) return true;
  return false;
}

function isDependencyContinuation(line) {
  const raw = String(line || '');
  if (!raw.trim()) return false;
  const c = coreOf(raw);
  if (/^(?:Mod ID:|Requested by:|Expected range:|Actual version:|Failure message:|More details:|A potential solution|Currently,|Fix:|Immediate reason:|Reason:)/i.test(c)) return true;
  if (/^(?:Install|Remove|Replace|Update|Add|Delete)\b/i.test(c)) return true;
  if (/^(?:Mod|Mod File|Mod List)\b/i.test(c)) return true;
  if (/^(?:at\s|Caused by:|Suppressed:|\.\.\.\s*\d+\s+more)/.test(c)) return true;
  if (/^(?:net\.fabricmc|net\.minecraftforge|net\.neoforged|org\.quiltmc|java\.|javax\.)/.test(c)) return true;
  if (/^(?:HARD_DEP|ROOT_FORCELOAD|\[HARD_DEP|Incompatible mods found|Mod resolution|which is missing|is not installed|requires\b|depends\b|is incompatible|conflicts with|version)/i.test(c)) return true;
  if (/^[-*•]\s+/.test(c)) return true;
  if (/^\s+\S/.test(raw) && !/^\s*\[/.test(raw)) return true;
  return false;
}

function collectBlockLines(lines, seg, start, maxScan, isContinuation) {
  const startKey = seg?.lineMeta?.[start]?.sessionKey || '';
  let end = start;
  for (let i = start + 1; i < Math.min(lines.length, start + maxScan); i += 1) {
    if (!sameLineSession(seg, i, startKey)) break;
    const line = lines[i];
    if (!line.trim()) {
      // 空行后如果直接是新的错误结构，仍属于同一块的情况交给 continuation 判定
      const next = i + 1;
      if (next < lines.length && sameLineSession(seg, next, startKey)
          && isContinuation(lines[next], coreOf(lines[next + 1] || ''))) {
        end = next;
        continue;
      }
      break;
    }
    if (isContinuation(line, coreOf(lines[i + 1] || ''))) {
      end = i;
    } else {
      break;
    }
  }
  return end;
}

function addFact(facts, key, value, sourceLine) {
  if (value == null || value === '') return;
  const text = String(value).trim();
  if (!text) return;
  if (facts.some((f) => f.key === key && f.value === text && f.sourceLine === sourceLine)) return;
  facts.push({ key, value: text, sourceLine });
}

function makeBase(lines, seg, start, end, kind, confidence, extra = {}) {
  const meta = sessionMetaForLine(seg, start + 1) || {};
  const members = [];
  for (let i = start; i <= end; i += 1) members.push(i + 1);
  return {
    blockId: '',
    kind,
    startLine: start + 1,
    endLine: end + 1,
    members,
    facts: [],
    sessionKey: meta.sessionKey || '',
    sessionId: meta.sessionId ?? null,
    sessionStatus: meta.sessionStatus || 'unknown',
    sessionCandidates: meta.sessionCandidates || [],
    sourceFile: meta.sourceFile || '',
    confidence,
    ...extra,
  };
}

function extractMixinFacts(lines, start, end, facts) {
  for (let i = start; i <= end; i += 1) {
    const raw = lines[i];
    const c = coreOf(raw);
    const lineNo = i + 1;
    let m = c.match(/\bMixin:\s*(.+)$/i) || c.match(/Mixin apply failed\s+([\w.$/-]+)/i) || c.match(/Mixin \[([^\]]+)\]/i);
    if (m) addFact(facts, 'mixin', m[1], lineNo);
    m = c.match(/\bTarget:\s*(.+)$/i) || c.match(/Mixin target\s+([\w.$/]+)/i) || c.match(/target\s+([\w.$/]+)\s+(?:from|in|was)/i);
    if (m) addFact(facts, 'target', m[1], lineNo);
    m = c.match(/\bReason:\s*(.+)$/i) || c.match(/Injection point not found[^\n]*/i) || c.match(/Critical injection failure:\s*(.+)$/i);
    if (m) addFact(facts, 'reason', m[1] ?? m[0], lineNo);
    m = c.match(/\bfrom mod\s+([\w.-]+?)(?=\s|->|@|\[|$)/i) || c.match(/Mod ID:\s*['"]?([\w.-]+)/i) || c.match(/from\s+"?([\w.-]+)"?\s+\(([^)]+)\)/i);
    if (m) addFact(facts, 'mod', m[1], lineNo);
    m = c.match(/([\w.-]+(?:\.mixins?)?\.json)(?::([\w.$]+))?/i);
    if (m) addFact(facts, 'config', m[0], lineNo);
    const ex = exceptionHeaderParts(raw);
    if (ex) {
      if (!facts.some((f) => f.key === 'exception')) addFact(facts, 'exception', ex.simpleClass, lineNo);
      if (ex.message) addFact(facts, 'exceptionMessage', ex.message, lineNo);
    }
  }
}

function extractDependencyFacts(lines, start, end, facts) {
  for (let i = start; i <= end; i += 1) {
    const raw = lines[i];
    const c = coreOf(raw);
    const lineNo = i + 1;
    let m = c.match(/Mod ID:\s*['"]?([\w.-]+)['"]?,\s*Requested by:\s*['"]?([\w.-]+)['"]?,\s*Expected range:\s*['"]?([^'"]+)['"]?,\s*Actual version:\s*['"]?([^'"]+)['"]?/i)
      || c.match(/Mod ID:\s*['"]?([\w.-]+)/i);
    if (m) {
      if (m.length >= 5) {
        addFact(facts, 'dependency', JSON.stringify({
          id: m[1], requestedBy: m[2], expectedRange: m[3], actualVersion: m[4],
        }), lineNo);
      } else {
        addFact(facts, 'mod', m[1], lineNo);
      }
    }
    m = c.match(/Requested by:\s*['"]?([\w.-]+)/i);
    if (m) addFact(facts, 'requestedBy', m[1], lineNo);
    m = c.match(/Mod '([^']+)'\s*\(([\w.-]+)\)\s*([\w.+-]+)?\s*requires[^\n]*?of\s+([\w.-]+),\s*which is missing/i);
    if (m) addFact(facts, 'requirement', JSON.stringify({ modName: m[1], modId: m[2], version: m[3] || '', requires: m[4] }), lineNo);
    m = c.match(/([\w.-]+)\s+requires\s+[^\n]*?of\s+([\w.-]+),\s*which is missing/i);
    if (m) addFact(facts, 'missingRequirement', `${m[1]} -> ${m[2]}`, lineNo);
    m = c.match(/Install\s+([\w.+-]+),\s*version\s+([^\s]+)\s+or later/i);
    if (m) addFact(facts, 'installSuggestion', `${m[1]} ${m[2]}`, lineNo);
    if (/Incompatible mods found|Some of your mods are incompatible|Mod resolution (?:failed|encountered)/i.test(c)) {
      addFact(facts, 'failure', c, lineNo);
    }
    const ex = exceptionHeaderParts(raw);
    if (ex && !facts.some((f) => f.key === 'exception')) addFact(facts, 'exception', ex.simpleClass, lineNo);
  }
}

function extractExceptionFacts(lines, start, end, facts) {
  let causeCount = 0;
  let suppressedCount = 0;
  for (let i = start; i <= end; i += 1) {
    const raw = lines[i];
    const c = coreOf(raw);
    const lineNo = i + 1;
    const ex = exceptionHeaderParts(raw);
    if (ex) {
      if (ex.kind === 'Caused by') {
        causeCount += 1;
        addFact(facts, 'cause', `${ex.fullClass}${ex.message ? `: ${ex.message}` : ''}`, lineNo);
      } else if (ex.kind === 'Suppressed') {
        suppressedCount += 1;
        addFact(facts, 'suppressed', `${ex.fullClass}${ex.message ? `: ${ex.message}` : ''}`, lineNo);
      } else if (!facts.some((f) => f.key === 'exception')) {
        addFact(facts, 'exception', ex.fullClass, lineNo);
        addFact(facts, 'simpleException', ex.simpleClass, lineNo);
        addFact(facts, 'message', ex.message, lineNo);
      }
    }
    const frame = c.match(/^at\s+(?:[\w.-]+\/\/?)?([\w.$]+)\.[\w$<>]+\(/);
    if (frame && !facts.some((f) => f.key === 'topFrame')) {
      const full = frame[1];
      if (!/^(?:java|javax|jdk|sun|com\.sun)\./.test(full)) addFact(facts, 'topFrame', full, lineNo);
    }
  }
  if (causeCount) addFact(facts, 'causeCount', String(causeCount), start + 1);
  if (suppressedCount) addFact(facts, 'suppressedCount', String(suppressedCount), start + 1);
}

function extractJvmCrashFacts(lines, start, end, facts) {
  let section = '';
  for (let i = start; i <= end; i += 1) {
    const raw = lines[i];
    const lineNo = i + 1;
    const line = String(raw || '').trim();
    if (/^#\s*A fatal error has been detected/i.test(line)) addFact(facts, 'fatalHeader', line.replace(/^#\s*/, ''), lineNo);
    const sig = line.match(/^#\s*(SIGSEGV|SIGILL|SIGABRT|SIGBUS)\b/i);
    if (sig) addFact(facts, 'signal', sig[1].toUpperCase(), lineNo);
    if (/EXCEPTION_ACCESS_VIOLATION/i.test(line)) addFact(facts, 'exception', 'EXCEPTION_ACCESS_VIOLATION', lineNo);
    const pid = line.match(/\bpid=(\d+)/i);
    if (pid) addFact(facts, 'pid', pid[1], lineNo);
    if (/^#?\s*Problematic frame:/i.test(line)) { section = 'problematic'; continue; }
    if (/^#?\s*Native frames:/i.test(line)) { section = 'native'; continue; }
    if (/^#?\s*Java frames:/i.test(line)) { section = 'java'; continue; }
    if (/^#?\s*Signal Handlers:/i.test(line)) { section = ''; continue; }
    if (section === 'problematic') {
      const frame = line.match(/^#\s*([A-Za-z])\s+(.+)$/);
      if (frame) {
        addFact(facts, 'problematicFrameKind', frame[1], lineNo);
        addFact(facts, 'problematicFrame', frame[2].trim(), lineNo);
        const module = frame[2].match(/\[([^\]+]+)(?:\+0x[0-9a-f]+)?\]/i);
        if (module) addFact(facts, 'problematicModule', module[1], lineNo);
        section = '';
      }
    } else if (section === 'native' || section === 'java') {
      const frame = line.match(/^(?:#\s*)?([A-Za-z])\s+(.+)$/);
      if (frame) {
        if (section === 'native' && !facts.some((f) => f.key === 'nativeFrame')) {
          addFact(facts, 'nativeFrameKind', frame[1], lineNo);
          addFact(facts, 'nativeFrame', frame[2].trim(), lineNo);
        }
        if (section === 'java' && !facts.some((f) => f.key === 'javaFrame')) {
          addFact(facts, 'javaFrameKind', frame[1], lineNo);
          addFact(facts, 'javaFrame', frame[2].trim(), lineNo);
        }
      }
    }
    if (/There is insufficient memory for the Java Runtime Environment/i.test(line)
        || /Native memory allocation \((?:mmap|malloc)\) failed/i.test(line)) {
      addFact(facts, 'oomDetail', line, lineNo);
    }
    const alloc = line.match(/Native memory allocation \((mmap|malloc)\) failed to (?:map|allocate)\s+(\d+)\s*bytes/i);
    if (alloc) addFact(facts, 'allocBytes', alloc[2], lineNo);
    const xmx = line.match(/-Xmx(\d+)([MG])/i);
    if (xmx) addFact(facts, 'xmx', `${xmx[1]}${xmx[2]}`, lineNo);
    const internal = line.match(/^#\s*Internal Error \(([^)]+)\)/i);
    if (internal) addFact(facts, 'internalError', internal[1], lineNo);
    const fatal = line.match(/^#\s*fatal error:\s*(.+)$/i);
    if (fatal) addFact(facts, 'fatalError', fatal[1], lineNo);
  }
}

/**
 * 抽取块级证据。只覆盖具有明确结构边界的错误类型。
 */
export function extractEvidenceBlocks(text, opts = {}) {
  const raw = String(text == null ? '' : text);
  const lines = splitLogLines(raw);
  const seg = opts.sessions || segmentSessions(raw);
  const blocks = [];
  let blockCounter = 0;
  const pushBlock = (start, end, kind, confidence, extractor, extra = {}) => {
    const block = makeBase(lines, seg, start, end, kind, confidence, extra);
    blockCounter += 1;
    block.blockId = `block-${blockCounter}`;
    extractor(lines, start, end, block.facts);
    blocks.push(block);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const c = coreOf(rawLine);
    if (!c) continue;

    // 1) Mixin 失败块
    if (/Mixin apply failed|Critical injection failure|Mixin transformation of .* failed|InvalidInjectionException|MixinApplyError|InvalidMixinException|MixinTransformerError/i.test(c)) {
      const end = collectBlockLines(lines, seg, i, 40, isMixinContinuation);
      pushBlock(i, end, 'mixin_failure', 0.95, extractMixinFacts);
      i = end;
      continue;
    }

    // 2) 缺失依赖/模组冲突块
    if (/Missing or unsupported mandatory dependencies:?|Incompatible mods found!?|Mod resolution (?:failed|encountered an incompatible mod set)/i.test(c)) {
      const end = collectBlockLines(lines, seg, i, 80, isDependencyContinuation);
      pushBlock(i, end, 'missing_dependencies', 0.93, extractDependencyFacts);
      i = end;
      continue;
    }

    // 3) JVM 原生崩溃 / Internal Error 块
    if (/^#\s*(?:A fatal error has been detected by the Java Runtime Environment|There is insufficient memory for the Java Runtime Environment)/i.test(rawLine.trim())
        || /^#\s*Internal Error \(/i.test(rawLine.trim())) {
      const kind = /^#\s*Internal Error \(/i.test(rawLine.trim()) ? 'jvm_internal_error' : 'jvm_crash';
      const startSession = seg?.lineMeta?.[i]?.sessionKey || '';
      let end = i;
      for (let j = i + 1; j < Math.min(lines.length, i + 260); j += 1) {
        if (!sameLineSession(seg, j, startSession)) break;
        const line = lines[j].trim();
        if (/^=====/.test(line)) break;
        if (/^#\s*A fatal error has been detected by the Java Runtime Environment/i.test(line)) break;
        if (/(?:OpenJDK exited with code|Process exited with status|Java Exit code)/i.test(line)) { end = j; break; }
        end = j;
      }
      pushBlock(i, end, kind, kind === 'jvm_crash' ? 0.98 : 0.95, extractJvmCrashFacts);
      i = end;
      continue;
    }

    // 4) 加载器启动失败报告块
    if (/^---- (?:Quilt|Fabric) Loader: Failed to load ----/i.test(rawLine.trim())) {
      const end = collectBlockLines(lines, seg, i, 60, (line) => {
        const c = coreOf(line);
        if (!c) return false;
        return /^(?:at\s|Caused by:|Suppressed:|\.\.\.|net\.fabricmc|net\.minecraftforge|net\.neoforged|Mod ID|Reason|Failure|Fix|Install|Mixin|Mixin apply|Mod resolution)/.test(c)
          || /^\s+\S/.test(line);
      });
      pushBlock(i, end, 'loader_failed', 0.9, (ls, s, e, facts) => {
        extractDependencyFacts(ls, s, e, facts);
        extractMixinFacts(ls, s, e, facts);
      });
      i = end;
      continue;
    }

    // 5) Java 异常及 stack trace 块（成员行仍由候选行级节点保留）
    const ex = exceptionHeaderParts(rawLine);
    if (ex) {
      const end = collectBlockLines(lines, seg, i, 120, isExceptionContinuation);
      // 只有一行孤立异常也可以成块；有明确 stack trace/Caused by 时置信度更高
      const confidence = end > i ? 0.92 : 0.75;
      pushBlock(i, end, 'java_exception', confidence, extractExceptionFacts);
      i = end;
      continue;
    }
  }

  return blocks;
}
