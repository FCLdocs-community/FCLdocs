/**
 * extractor / templates 之间的稳定事实接口（version 1）。
 *
 * 模板只通过 facts 读取日志事实；extractor 不再输出旧扁平事实字段，
 * getFact 也不再回退读取 entities 上的任何旧字段。
 */
import { splitLogLines } from './logLines.js';

export const FACTS_INTERFACE_VERSION = 1;

const BOOLEAN_FACT_DEFS = [
  { key: 'logHasAlwaysPreTouch', re: /AlwaysPreTouch/i },
  { key: 'logHasTieredStop', re: /TieredStopAtLevel/i },
  { key: 'logHasReplayPid', re: /replay_pid/i },
  { key: 'logHasCrashReports', re: /crash-reports/i },
  { key: 'logHasLatestLog', re: /latest\.log/i },
  { key: 'logHasMobileGlues', re: /MobileGlues/i },
  { key: 'logHasModsToml', re: /mods\.toml/i },
  { key: 'logHasFabricModJson', re: /fabric\.mod\.json/i },
  { key: 'logHasFabricApi', re: /fabric-api/i },
  { key: 'logHasLibcSo', re: /libc\.so/i },
  { key: 'logHasKnot', re: /Knot(?:Client|Server)/ },
  { key: 'logHasForgeWord', re: /(?:minecraftforge|neoforged|fml\.(?:neo)?forgeb?Version|neoforge|(?:^|[^A-Za-z])(?:Neo)?Forge(?:$|[^A-Za-z]))/i },
  { key: 'logHasNeoForge', re: /neoforge/i },
  { key: 'logHasFabricLoader', re: /Fabric Loader|net\.fabricmc\.loader/i },
  { key: 'logHasUnsatisfiedLinkError', re: /UnsatisfiedLinkError/ },
  { key: 'logHasFabricLanguageKotlin', re: /fabric-language-kotlin/i },
  { key: 'logHasPortingLib', re: /Porting Lib/i },
];

const SESSION_LOCK_FACT_KEYS = [
  'sessionLock',
  'logHasSessionLock',
  'sessionLockInvalid',
  'sessionLockCls',
  'sessionLockCall',
  'sessionLockBackup',
  'sessionLockServer',
];

export const FACT_KEYS = Object.freeze([
  ...SESSION_LOCK_FACT_KEYS,
  ...BOOLEAN_FACT_DEFS.map((d) => d.key),
  'logHasModMetaFile',
  'logHasInvalidMixin',
]);

function findLine(lines, pattern, prefer = '') {
  if (prefer) {
    const needle = String(prefer).split('.').pop();
    const found = lines.findIndex((line) => String(line).includes(needle));
    if (found >= 0) return { lineNo: found + 1, raw: lines[found] };
  }
  for (let i = 0; i < lines.length; i += 1) {
    if (pattern.test(lines[i])) return { lineNo: i + 1, raw: lines[i] };
  }
  return { lineNo: 0, raw: '' };
}

function pushFact(facts, key, value, source) {
  facts.push({
    key,
    value,
    sourceLine: source.lineNo,
    sourceRaw: source.raw,
    derived: source.lineNo === 0,
    confidence: source.lineNo > 0 ? 0.95 : 0.6,
  });
}

function parseSessionLockFrames(text) {
  const lockMatch = text.match(/\bsession\.lock\b/i);
  const noLongerValid = /Lock is no longer valid/i.test(text);
  if (!noLongerValid) return { lockMatch, noLongerValid, frames: [] };
  const li = text.search(/Lock is no longer valid/);
  const lt = li >= 0 ? text.slice(li, li + 1500) : '';
  const frames = Array.from(lt.matchAll(/at\s+(?:knot\/\/)?(net\.minecraft\.[\w.$]+)\.([\w$<>]+)\(/g))
    .map((x) => ({ cls: x[1], m: x[2] }))
    .filter((x) => !/\.Mouse$|ClickableWidget|ParentElement/.test(x.cls));
  return { lockMatch, noLongerValid, frames };
}

function buildSessionLockFacts(facts, lines, text, entities) {
  const context = entities.type === 'session_lock';
  const lockMatch = text.match(/\bsession\.lock\b/i);
  if (context && lockMatch) {
    pushFact(facts, 'sessionLock', lockMatch[0], findLine(lines, /\bsession\.lock\b/i));
  }
  if (/session\.lock/i.test(text)) {
    pushFact(facts, 'logHasSessionLock', true, findLine(lines, /session\.lock/i));
  }
  if (!context) return;
  const parsed = parseSessionLockFrames(text);
  if (parsed.noLongerValid) {
    pushFact(facts, 'sessionLockInvalid', true, findLine(lines, /Lock is no longer valid|Failed to check session lock/i));
  }
  if (parsed.frames.length) {
    const first = parsed.frames[0];
    pushFact(facts, 'sessionLockCls', first.cls, findLine(lines, /Lock is no longer valid|Failed to check session lock|session\.lock/i, first.cls));
    const call = parsed.frames.map((x) => `${x.cls.split('.').pop()}${x.m && x.m !== '<init>' ? `.${x.m}` : ''}`).slice(0, 3).join(' → ');
    pushFact(facts, 'sessionLockCall', call, findLine(lines, /Lock is no longer valid|Failed to check session lock|session\.lock/i, first.cls));
    if (parsed.frames.some((x) => /createBackup|backupLevel|BackupPromptScreen/i.test(`${x.cls}.${x.m}`))) {
      pushFact(facts, 'sessionLockBackup', true, findLine(lines, /createBackup|backupLevel|BackupPromptScreen|Lock is no longer valid|session\.lock/i));
    }
    if (parsed.frames.some((x) => /IntegratedServer/.test(x.cls) || /createPlayerStorage|checkLock/.test(x.m))) {
      pushFact(facts, 'sessionLockServer', true, findLine(lines, /IntegratedServer|createPlayerStorage|checkLock|Lock is no longer valid|session\.lock/i));
    }
  }
}

function computeInvalidMixinValue(lines, text, entities) {
  let value = /InvalidMixinException/i.test(text);
  // 复刻 extractor 对最终 Mixin 现场的特殊处理，结果只写入事实字段。
  let finalCrashIdx = -1;
  for (const m of text.matchAll(/^(?!.*(?:Scroll up|!!!)).*---- Minecraft Crash Report ----[ \t]*$/gm)) {
    const candidate = text.slice(m.index, m.index + 12000);
    if (/Description:[^\n]*\n[\s\S]{0,6000}?(?:[\w$]+\.)*(?:Exception|Error)\b/i.test(candidate)) finalCrashIdx = m.index;
  }
  const finalCrash = finalCrashIdx >= 0 ? text.slice(finalCrashIdx) : '';
  const finalMixinCaused = Array.from((finalCrash || text).matchAll(/Caused by:\s*(?:org\.spongepowered\.asm\.mixin(?:\.[\w$]+)*\.)?MixinApplyError:\s*Mixin\s*\[([\w.${}-]+\.json):([\w.$]+)\s+from mod\s+([\w.-]+?)(?=\s|->|@|\[|$)\]/gi)).pop();
  if (finalMixinCaused) {
    const scope = (finalCrash || text).slice(finalMixinCaused.index, finalMixinCaused.index + 16000);
    value = /(?:InvalidMixinException|InvalidInjectionException):\s*([^\n]+)/i.test(scope);
  }
  if (/MixinInitialisationError:\s*Required mixin config\s+[\w.$-]+\.json\s+requires mixin subsystem version\s+[\d.]+/i.test(text)) {
    value = true;
  }
  const fatalMixinPrepare = Array.from(text.matchAll(/\[[^\]\n]*FATAL[^\]\n]*\]:\s*Mixin prepare for mod\s+([\w.-]+)\s+failed preparing\s+([\w.$-]+)\s+in\s+([\w.${}-]+\.json):\s*([^\n]+)/gi)).pop();
  const hasHsErr = /#\s*A fatal error has been detected by the Java Runtime Environment|#\s*(?:SIGSEGV|SIGILL|SIGABRT|SIGBUS)\s*\(0x|Problematic frame:\s*\n#/i.test(text);
  if (fatalMixinPrepare && !(hasHsErr || (entities.internalError && entities.jitCompiler))) value = true;
  return {
    value,
    source: findLine(lines, /InvalidMixinException/i),
  };
}

/**
 * 从日志原文构造稳定事实列表；不读取任何 extractor 旧扁平事实字段。
 * 每条事实都带来源行（无法定位时 sourceLine=0 且保留 derived 标记）。
 */
export function buildFactInterface({ entities = {}, text = '', chain = null, sessions = [], relations = [], ambiguities = [] } = {}) {
  const raw = String(text == null ? '' : text);
  const lines = splitLogLines(raw);
  const facts = [];

  buildSessionLockFacts(facts, lines, raw, entities);

  for (const def of BOOLEAN_FACT_DEFS) {
    if (def.re.test(raw)) pushFact(facts, def.key, true, findLine(lines, def.re));
  }
  if (facts.some((f) => f.key === 'logHasModsToml') || facts.some((f) => f.key === 'logHasFabricModJson')) {
    pushFact(facts, 'logHasModMetaFile', true, findLine(lines, /mods\.toml|fabric\.mod\.json/i));
  }
  const invalidMixin = computeInvalidMixinValue(lines, raw, entities);
  if (invalidMixin.value) pushFact(facts, 'logHasInvalidMixin', true, invalidMixin.source);

  // 保持与历史事实顺序一致：session/boolean 定义顺序不要求严格，但把 invalidMixin 放在末尾更稳定。
  const evidence = [];
  const chainNodes = chain?.nodes || [];
  for (const node of chainNodes) {
    evidence.push({
      kind: 'node',
      refId: node.id,
      lineNo: node.lineNo,
      sourceLine: node.lineNo,
      raw: node.raw || '',
      nodeKind: node.kind || '',
      severity: node.severity || '',
      role: node.role || '',
      sessionKey: node.sessionKey || '',
      sessionId: node.sessionId ?? null,
      sessionStatus: node.sessionStatus || 'unknown',
      sessionCandidates: node.sessionCandidates || [],
      sourceFile: node.sourceFile || '',
    });
  }
  for (const block of chain?.blocks || []) {
    evidence.push({
      kind: 'block',
      refId: block.blockId,
      blockKind: block.kind,
      startLine: block.startLine,
      endLine: block.endLine,
      sourceLine: block.startLine,
      members: block.members || [],
      facts: block.facts || [],
      sessionKey: block.sessionKey || '',
      sessionId: block.sessionId ?? null,
      sessionStatus: block.sessionStatus || 'unknown',
      sessionCandidates: block.sessionCandidates || [],
      sourceFile: block.sourceFile || '',
      confidence: block.confidence,
    });
  }
  return {
    version: FACTS_INTERFACE_VERSION,
    facts,
    evidence,
    sessions: Array.isArray(sessions) ? sessions : [],
    relations: Array.isArray(relations) ? relations : [],
    ambiguities: Array.isArray(ambiguities) ? ambiguities : [],
  };
}

/** 用证据链/会话信息补全已构造的事实接口，不改变既有事实。 */
export function enrichFactInterface(sheet, { chain, sessions, relations, ambiguities } = {}) {
  const base = sheet && sheet.version === FACTS_INTERFACE_VERSION
    ? sheet
    : { version: FACTS_INTERFACE_VERSION, facts: [], evidence: [], sessions: [], relations: [], ambiguities: [] };
  const rebuilt = buildFactInterface({
    entities: {},
    text: '',
    chain,
    sessions: sessions ?? base.sessions,
    relations: relations ?? base.relations,
    ambiguities: ambiguities ?? base.ambiguities,
  });
  return {
    ...base,
    evidence: rebuilt.evidence.length ? rebuilt.evidence : base.evidence,
    sessions: rebuilt.sessions.length ? rebuilt.sessions : base.sessions,
    relations: rebuilt.relations.length ? rebuilt.relations : base.relations,
    ambiguities: rebuilt.ambiguities.length ? rebuilt.ambiguities : base.ambiguities,
  };
}

/** 模板读取事实：只从 Facts Schema 读取，缺失时使用调用方默认值。 */
export function getFact(entities, key, fallback) {
  const sheet = entities?.factInterface;
  if (sheet && sheet.version === FACTS_INTERFACE_VERSION && Array.isArray(sheet.facts)) {
    const found = sheet.facts.find((fact) => fact.key === key);
    if (found) return found.value;
  }
  return fallback;
}

/** 取某条事实的来源行，便于断言与追溯。 */
export function getFactSource(entities, key) {
  const sheet = entities?.factInterface;
  if (!sheet || sheet.version !== FACTS_INTERFACE_VERSION || !Array.isArray(sheet.facts)) return null;
  const found = sheet.facts.find((fact) => fact.key === key);
  if (!found) return null;
  return { lineNo: found.sourceLine, raw: found.sourceRaw, derived: found.derived };
}
