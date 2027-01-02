/**
 * 进程 / 会话分段：把拼接日志拆成可归属的运行会话。
 *
 * 只使用日志里的强边界证据（启动标记、进程退出、hs_err/crash report、
 * 日志文件头）以及用于“同一运行重复导出”的时间/pid 关联；
 * 不凭普通时间戳或文件名单独认定重启。
 */
import { splitLogLines } from './logLines.js';

export const SESSION_KEYS = ['confirmed', 'ambiguous', 'unknown'];

const FILE_HEADER_RE = /^=====\s*([^\r\n]+?\.(?:log|txt))\s*=====\s*$/i;
const HS_ERR_RE = /^\s*#\s*(?:A fatal error has been detected by the Java Runtime Environment:|There is insufficient memory for the Java Runtime Environment|Internal Error \()/i;
const CRASH_REPORT_RE = /---- Minecraft Crash Report ----/;
const EXIT_RE = /(?:OpenJDK exited with code\s*:?\s*(-?(?:0x[\da-f]+|\d+))|Process exited with status:\s*exit (?:code|status):\s*(-?(?:0x[\da-f]+|\d+))|Java Exit code:\s*(-?(?:0x[\da-f]+|\d+))|游戏进程结束[：:]\s*退出码\s*(-?(?:0x[\da-f]+|\d+)))/i;
const PROGRESS_RE = /Sound engine started|logged in with entity id|加入了游戏|joined server|---- Minecraft Crash Report ----|A fatal error has been detected|Unreported exception thrown|Reported exception thrown|Encountered an unexpected exception|Game crashed|Minecraft has crashed!/i;
const ISSUE_RE = /\b(?:Exception|Error)\b|Caused by:|\bFATAL\b|\/ERROR\]|\[ERROR\]|Failed to [a-zA-Z]|Crash Report|Problematic frame|Incompatible mods found|Missing or unsupported|Mod resolution failed/i;

const LAUNCH_RULES = [
  { kind: 'loading-minecraft', re: /Loading Minecraft\s+[\w.+-]+\s+with\s+/i },
  { kind: 'modlauncher-running', re: /ModLauncher running:/i },
  { kind: 'modlauncher-starting', re: /ModLauncher\s+[\w.+~-]+\s+starting:/i },
  { kind: 'launching-target', re: /Launching target\s+['"][^'"]+['"]/i },
  { kind: 'setting-user', re: /\bSetting user:/i },
  { kind: 'starting-server', re: /Starting minecraft server version\s+/i },
];

// 同一次启动里按顺序出现的辅助标记，不应当被当成第二次进程启动。
const LAUNCH_PARENTS = {
  'modlauncher-starting': ['modlauncher-running'],
  'launching-target': ['modlauncher-running', 'modlauncher-starting'],
  'setting-user': ['loading-minecraft', 'modlauncher-running', 'modlauncher-starting', 'launching-target'],
};

function timeOf(line) {
  const m = String(line || '').match(/\b(\d{1,2}:\d{2}:\d{2})\b/);
  return m ? m[1] : '';
}

function launchOf(line) {
  for (const rule of LAUNCH_RULES) {
    if (rule.re.test(line)) return { kind: rule.kind, time: timeOf(line) };
  }
  return null;
}

function hsErrInfo(lines, index) {
  const scope = lines.slice(index, Math.min(lines.length, index + 320)).join('\n');
  const pidMatch = scope.match(/\bpid=(\d+)/i);
  const timeLine = scope.match(/^Time:\s*[^\r\n]*?\b(\d{1,2}:\d{2}:\d{2})\b/m);
  const headerTime = scope.match(/^#\s*Time:\s*[^\r\n]*?\b(\d{1,2}:\d{2}:\d{2})\b/m);
  return {
    pid: pidMatch ? pidMatch[1] : '',
    time: (headerTime && headerTime[1]) || (timeLine && timeLine[1]) || '',
  };
}

function crashTimeOf(lines, index) {
  const scope = lines.slice(index, Math.min(lines.length, index + 40)).join('\n');
  const m = scope.match(/^Time:\s*[^\r\n]*?\b(\d{1,2}:\d{2}:\d{2})\b/m);
  return m ? m[1] : '';
}

function canContinueLaunch(session, kind) {
  const parents = LAUNCH_PARENTS[kind];
  if (!parents) return false;
  return parents.some((parent) => session.launchKinds.has(parent));
}

function createRawSession(id, startLine) {
  return {
    id,
    startLine,
    endLine: startLine,
    launchKinds: new Set(),
    launchTimes: new Set(),
    anchorKind: '',
    hasLaunch: false,
    hasHsErr: false,
    hsErrPids: new Set(),
    hsErrTimes: new Set(),
    hasCrashReport: false,
    crashTimes: new Set(),
    hasExit: false,
    exitCodes: [],
    closedByExit: false,
    progressSinceLaunch: false,
    issueCount: 0,
    signals: [],
    sourceFiles: new Set(),
  };
}

function addSignal(session, signal) {
  if (signal && !session.signals.includes(signal)) session.signals.push(signal);
}

function parseCode(raw) {
  const text = String(raw || '');
  const base = /^-?0x/i.test(text) ? 16 : 10;
  const n = Number.parseInt(text, base);
  return Number.isNaN(n) ? null : base === 16 && n > 0x7fffffff ? n - 0x100000000 : n;
}

/**
 * 对日志文本分段。
 * @returns {{
 *   version: string,
 *   sessions: Array<object>,
 *   ambiguities: Array<object>,
 *   lineMeta: Array<{sessionKey: string, sessionId: string|null, sessionStatus: string, sessionCandidates: string[], sourceFile: string}>,
 *   textLength: number
 * }}
 */
export function segmentSessions(text, _opts = {}) {
  const raw = String(text == null ? '' : text);
  const lines = splitLogLines(raw);
  const n = lines.length;
  if (!raw) {
    return { version: 'session-seg-v1', sessions: [], ambiguities: [], lineMeta: [], textLength: 0 };
  }

  const rawSessions = [];
  const owner = new Array(n).fill(null);
  const sourceAt = new Array(n).fill('');
  let currentSource = '';
  let current = null;
  let rawCounter = 0;

  const startSession = (index, init = {}) => {
    rawCounter += 1;
    const s = createRawSession(`session-${rawCounter}`, index + 1);
    Object.assign(s, init);
    rawSessions.push(s);
    current = s;
    return s;
  };

  startSession(0);
  owner[0] = current.id;

  for (let i = 0; i < n; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    const fileHeader = line.match(FILE_HEADER_RE);
    if (fileHeader) {
      currentSource = fileHeader[1].trim();
      sourceAt[i] = currentSource;
      if (current) {
        current.sourceFiles.add(currentSource);
        addSignal(current, 'file-boundary');
      }
      owner[i] = current.id;
      current.endLine = i + 1;
      continue;
    }
    sourceAt[i] = currentSource;

    const launch = launchOf(line);
    const exit = line.match(EXIT_RE);
    const isHsErr = HS_ERR_RE.test(line);
    const hsInfo = isHsErr ? hsErrInfo(lines, i) : null;
    const isCrash = CRASH_REPORT_RE.test(line);
    const crashTime = isCrash ? crashTimeOf(lines, i) : '';

    // ---------- 启动标记 ----------
    if (launch) {
      let attach = true;
      if (current.closedByExit) {
        // 已经明确退出后再次启动：先按新会话处理；只有后续内容重叠证据
        // 才合并为“同一次启动的重复导出”，不能只凭同秒时间戳合并。
        attach = false;
      } else if (current.hasLaunch) {
        if (launch.time && current.launchTimes.has(launch.time) && !current.progressSinceLaunch) {
          addSignal(current, 'duplicate-export');
        } else if (!current.progressSinceLaunch && canContinueLaunch(current, launch.kind)) {
          // 同一次启动过程中的后续标记（ModLauncher -> Launch target -> Setting user）
        } else if (!current.progressSinceLaunch && launch.kind === 'setting-user') {
          // 同一进程可能重复导出 Setting user 行；未发生生命周期事件时仍归同一会话
        } else {
          attach = false;
        }
      } else if (current.hasHsErr || current.hasCrashReport || current.issueCount > 0) {
        // 认证失败常写在 Setting user 之前，是同一次启动的前导；没有进程终止证据时
        // 不能把它切成旧会话，否则真正的 401 会被后台 Realms 警告遮蔽。
        const prelude = lines.slice(current.startLine - 1, i).join('\n');
        const authAt = prelude.search(/InvalidCredentialsException|NotAuthorizedException|(?:HTTP|Status:?)\s*401\b/i);
        const beforeAuth = authAt >= 0 ? prelude.slice(0, authAt) : prelude;
        const authPrelude = launch.kind === 'setting-user' && !current.hasExit && authAt >= 0
          && !/COM exception|Invalid Class Win32_/i.test(beforeAuth)
          && !/---- Minecraft Crash Report ----|A fatal error has been detected|Problematic frame/i.test(prelude);
        if (!authPrelude) attach = false;
        // 报告/实质故障之后出现启动标记：先按新会话处理，后续再用时间/pid 证据合并。
      }
      if (!attach) {
        current.closedByExit = false;
        startSession(i);
        owner[i] = current.id;
        currentSource = currentSource || '';
      } else if (owner[i] == null) {
        owner[i] = current.id;
      }
      current.hasLaunch = true;
      current.launchKinds.add(launch.kind);
      if (!current.anchorKind) current.anchorKind = launch.kind;
      if (launch.time) current.launchTimes.add(launch.time);
      addSignal(current, `launch:${launch.kind}`);
      current.endLine = i + 1;
      if (currentSource) current.sourceFiles.add(currentSource);
      continue;
    }

    // ---------- hs_err / JVM 崩溃报告 ----------
    if (isHsErr) {
      const samePid = hsInfo?.pid && current.hsErrPids.has(hsInfo.pid);
      const differentPid = hsInfo?.pid && current.hsErrPids.size > 0 && !samePid;
      let attach = true;
      if (current.closedByExit && !samePid) attach = false;
      // 不同 pid 的 hs_err 属于不同进程；即使还没有出现启动标记也要切开。
      if (differentPid) attach = false;
      if (!attach) {
        current.closedByExit = false;
        startSession(i);
        owner[i] = current.id;
      } else {
        if (samePid) {
          addSignal(current, 'duplicate-export');
          // 退出码后跟着同一 pid 的 hs_err 副本：后续 Summary/正文仍属于同一崩溃会话
          if (current.closedByExit) current.closedByExit = false;
        }
        if (owner[i] == null) owner[i] = current.id;
      }
      current.hasHsErr = true;
      current.progressSinceLaunch = true;
      if (hsInfo?.pid) current.hsErrPids.add(hsInfo.pid);
      if (hsInfo?.time) {
        current.hsErrTimes.add(hsInfo.time);
        addSignal(current, `hs_err-time:${hsInfo.time}`);
      }
      addSignal(current, 'hs_err');
      current.endLine = i + 1;
      if (currentSource) current.sourceFiles.add(currentSource);
      continue;
    }

    // ---------- 崩溃报告 ----------
    if (isCrash) {
      if (current.closedByExit) {
        current.closedByExit = false;
        startSession(i);
        owner[i] = current.id;
      } else if (owner[i] == null) {
        owner[i] = current.id;
      }
      current.hasCrashReport = true;
      current.progressSinceLaunch = true;
      if (crashTime) current.crashTimes.add(crashTime);
      addSignal(current, 'crash-report');
      current.endLine = i + 1;
      if (currentSource) current.sourceFiles.add(currentSource);
      continue;
    }

    // ---------- 退出码 ----------
    if (exit) {
      if (owner[i] == null) owner[i] = current.id;
      const codeText = exit[1] || exit[2] || exit[3] || exit[4];
      const code = parseCode(codeText);
      current.hasExit = true;
      if (code != null) current.exitCodes.push(code);
      current.closedByExit = true;
      current.progressSinceLaunch = true;
      addSignal(current, 'process-exit');
      current.endLine = i + 1;
      if (currentSource) current.sourceFiles.add(currentSource);
      continue;
    }

    // ---------- 退出后的说明行/空行留在原会话；实质内容另起会话 ----------
    if (current.closedByExit) {
      const launcherCleanupTail = /^(?:(?:\[DEBUG\]|\[[^\]]+\])\s*)?(?:Free done|Going to free args)\b|^▷\s*游戏进程结束/i.test(trimmed);
      // JVM 的致命说明常紧跟在 OpenJDK exited 之后，仍是同一次启动的尾部证据。
      // 若在这里切会话，会丢掉前面的 Invalid maximum heap size 等具体原因。
      const jvmExitTail = /^Error:\s*(?:Could not create the Java Virtual Machine|A fatal exception has occurred\.?\s*Program will exit\.?)/i.test(trimmed);
      const nativeExitTail = /^(?:FORTIFY:|libc\+\+|Aborted|Segmentation fault|#[0-9]+\s+PC\s|Native surface dimensions\b|Switching to new native surface\b|(?:\[[^\]]+\]\s*)?input_bridge\s+nativeSetWindowAttrib\(\))/i.test(trimmed);
      const tailOfCrash = !trimmed || /^#/.test(trimmed) || /^[-=]+/.test(trimmed) || launcherCleanupTail || jvmExitTail || nativeExitTail;
      if (!tailOfCrash) {
        current.closedByExit = false;
        startSession(i);
        owner[i] = current.id;
      }
    }

    if (owner[i] == null) owner[i] = current.id;
    if (PROGRESS_RE.test(line)) {
      current.progressSinceLaunch = true;
      addSignal(current, 'lifecycle');
    }
    if (!current.hasLaunch && ISSUE_RE.test(line)) current.issueCount += 1;
    current.endLine = i + 1;
    if (currentSource) current.sourceFiles.add(currentSource);
  }

  // ---------- 合并重复导出/同一运行的多个文件 ----------
  const parent = new Map(rawSessions.map((s) => [s.id, s.id]));
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = id;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a, b) => {
    if (!a || !b || a === b) return false;
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return false;
    parent.set(rb, ra);
    return true;
  };
  const linesOfRaw = new Map(rawSessions.map((s) => [s.id, []]));
  for (let i = 0; i < n; i += 1) linesOfRaw.get(owner[i])?.push(lines[i]);
  const significantSignatures = (rawId) => {
    const sigs = new Set();
    for (const line of linesOfRaw.get(rawId) || []) {
      if (/^=====/.test(line.trim())) continue;
      const normalized = String(line || '')
        .replace(/^\s*(?:\[[^\]]*\]\s*)+:?\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (normalized.length < 20) continue;
      if (/^(?:openjdk exited|# process exited|java exit code|游戏进程结束)/i.test(normalized)) continue;
      // 启动/正常生命周期样板行不作为“重复导出”的内容重叠证据。
      if (/^(?:loading minecraft .* with|setting user:|sound engine started|modlauncher (?:running:|[\w.+~-]+ starting:)|launching target )/i.test(normalized)) continue;
      sigs.add(normalized);
    }
    return sigs;
  };
  const sigsByRaw = new Map(rawSessions.map((s) => [s.id, significantSignatures(s.id)]));
  const stackSignatures = (rawId) => {
    const frames = new Set();
    for (const line of linesOfRaw.get(rawId) || []) {
      const normalized = String(line || '')
        .replace(/^\s*(?:\[[^\]]*\]\s*)+:?\s*/, '')
        .replace(/\s+/g, ' ')
        .trim();
      const frame = normalized.match(/^at\s+(.+?)(?:\s+~\[[^\]]+\])?$/i);
      if (frame) frames.add(frame[1]);
    }
    return frames;
  };
  const stacksByRaw = new Map(rawSessions.map((s) => [s.id, stackSignatures(s.id)]));

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < rawSessions.length; i += 1) {
      for (let j = i + 1; j < rawSessions.length; j += 1) {
        const a = rawSessions[i];
        const b = rawSessions[j];
        if (find(a.id) === find(b.id)) continue;
        // 同一 hs_err pid 的重复导出
        let samePid = false;
        for (const pid of a.hsErrPids) if (b.hsErrPids.has(pid)) samePid = true;
        if (samePid) { changed = union(a.id, b.id) || changed; continue; }
        // 相同启动时间 + 同类启动标记 + 实质内容重叠：同一轮启动的重复导出。
        // 两个会话都带独立退出码、或内容没有重叠时，按同秒多次重启处理，不合并。
        let sameLaunch = false;
        for (const t of a.launchTimes) if (b.launchTimes.has(t)) sameLaunch = true;
        if (sameLaunch) {
          const sharedKind = Array.from(a.launchKinds).some((k) => b.launchKinds.has(k));
          const sameAnchor = a.anchorKind && a.anchorKind === b.anchorKind;
          const sa = sigsByRaw.get(a.id);
          const sb = sigsByRaw.get(b.id);
          let overlap = false;
          for (const sig of sa) if (sb.has(sig)) { overlap = true; break; }
          if ((sharedKind || sameAnchor) && overlap && !(a.hasExit && b.hasExit)) {
            addSignal(a, 'duplicate-export');
            addSignal(b, 'duplicate-export');
            changed = union(a.id, b.id) || changed;
            continue;
          }
        }
        // 报告文件与日志文件属于同一次运行：pid 互证或时间全部早于崩溃时间
        const pairs = [[a, b], [b, a]];
        for (const [report, log] of pairs) {
          const isReport = (report.hasHsErr || report.hasCrashReport) && report.launchKinds.size === 0;
          const isLog = log.launchKinds.size > 0;
          if (!isReport || !isLog) continue;
          const logText = (linesOfRaw.get(log.id) || []).join('\n');
          const reportFrames = stacksByRaw.get(report.id) || new Set();
          const logFrames = stacksByRaw.get(log.id) || new Set();
          let sharedFrames = 0;
          let sharedDistinctiveFrames = 0;
          for (const frame of reportFrames) {
            if (!logFrames.has(frame)) continue;
            sharedFrames += 1;
            if (!/^(?:java|javax|sun|jdk|net\.minecraft|net\.fabricmc|cpw|mio|org\.spongepowered|org\.objectweb|org\.lwjgl)\./i.test(frame)) sharedDistinctiveFrames += 1;
          }
          const stackProof = sharedFrames >= 2 && sharedDistinctiveFrames >= 1;
          const pids = report.hsErrPids;
          const pidInLog = Array.from(pids).some((pid) => new RegExp(`(?:pid=|hs_err_pid)${pid}\\b`, 'i').test(logText));
          const crashTimes = [...Array.from(report.hsErrTimes), ...Array.from(report.crashTimes)];
          const logTimes = Array.from(logText.matchAll(/\b(\d{1,2}:\d{2}:\d{2})\b/g)).map((m) => m[1]);
          const toSeconds = (hms) => {
            const [h, m, s] = String(hms).split(':').map(Number);
            return h * 3600 + m * 60 + s;
          };
          // 崩溃报告时间戳可能比最后一条日志早 1-3 秒（写入时间取整），允许 3 秒容差；
          // 明显更晚的日志属于后续新运行，不能并入。
          const timeProof = crashTimes.length > 0 && logTimes.length > 0
            && crashTimes.some((ct) => {
              const limit = toSeconds(ct) + 3;
              // 崩溃后的普通 ERROR 仍可能属于同一次运行；归属由不晚于崩溃的启动时间证明。
              const launchProof = Array.from(log.launchTimes).some((time) => toSeconds(time) <= limit);
              return logTimes.every((t) => toSeconds(t) <= limit) || launchProof;
            });
          if (pidInLog || timeProof || stackProof) { changed = union(report.id, log.id) || changed; }
        }
      }
    }
  }

  // ---------- 生成最终会话 ----------
  const groups = new Map();
  for (const s of rawSessions) {
    const root = find(s.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(s);
  }
  const mergedList = Array.from(groups.values()).map((members) => {
    const base = members[0];
    const merged = {
      rawIds: members.map((m) => m.id),
      launchKinds: new Set(),
      launchTimes: new Set(),
      anchorKind: base.anchorKind,
      hasLaunch: false,
      hasHsErr: false,
      hsErrPids: new Set(),
      hsErrTimes: new Set(),
      hasCrashReport: false,
      crashTimes: new Set(),
      hasExit: false,
      exitCodes: [],
      signals: [],
      sourceFiles: new Set(),
      progressSinceLaunch: false,
    };
    let minLine = Infinity;
    let maxLine = 0;
    for (const m of members) {
      for (const k of m.launchKinds) merged.launchKinds.add(k);
      for (const t of m.launchTimes) merged.launchTimes.add(t);
      for (const p of m.hsErrPids) merged.hsErrPids.add(p);
      for (const t of m.hsErrTimes) merged.hsErrTimes.add(t);
      for (const t of m.crashTimes) merged.crashTimes.add(t);
      for (const c of m.exitCodes) merged.exitCodes.push(c);
      for (const s of m.signals) if (s && !merged.signals.includes(s)) merged.signals.push(s);
      for (const f of m.sourceFiles) merged.sourceFiles.add(f);
      merged.hasLaunch = merged.hasLaunch || m.hasLaunch;
      merged.hasHsErr = merged.hasHsErr || m.hasHsErr;
      merged.hasCrashReport = merged.hasCrashReport || m.hasCrashReport;
      merged.hasExit = merged.hasExit || m.hasExit;
      merged.progressSinceLaunch = merged.progressSinceLaunch || m.progressSinceLaunch;
      minLine = Math.min(minLine, m.startLine);
      maxLine = Math.max(maxLine, m.endLine);
    }
    if (!merged.anchorKind && merged.launchKinds.size) merged.anchorKind = Array.from(merged.launchKinds)[0];
    return { ...merged, startLine: minLine, endLine: maxLine, rawRoot: base ? find(base.id) : '' };
  }).sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

  const rootToFinal = new Map();
  const rootToGroup = new Map();
  mergedList.forEach((s, index) => {
    const id = `session-${index + 1}`;
    s.id = id;
    rootToGroup.set(s.rawRoot, s);
    for (const rawId of s.rawIds) rootToFinal.set(rawId, s);
  });

  const lineOwnerFinal = new Array(n).fill(null);
  for (let i = 0; i < n; i += 1) {
    const group = rootToFinal.get(owner[i]);
    if (group) lineOwnerFinal[i] = group;
  }

  // 报告与日志相邻但无证据证明归属：标记歧义，不强行并入。
  const ambiguities = [];
  for (let i = 0; i < mergedList.length - 1; i += 1) {
    const a = mergedList[i];
    const b = mergedList[i + 1];
    const aReport = (a.hasHsErr || a.hasCrashReport) && !a.hasLaunch;
    const bReport = (b.hasHsErr || b.hasCrashReport) && !b.hasLaunch;
    const aLog = a.hasLaunch;
    const bLog = b.hasLaunch;
    // 已经出现明确进程退出的会话是独立结束的会话，不需要再猜它是否属于旁边的报告/日志。
    if (!((aReport && !a.hasExit && bLog && !b.hasExit) || (bReport && !b.hasExit && aLog && !a.hasExit))) continue;
    // 若相邻行之间本来就没有重叠/跳转，且报告与日志已经通过证据合并，不会走到这里。
    ambiguities.push({
      type: 'session_attribution',
      reason: '崩溃报告与启动日志之间没有进程退出/启动或 pid/时间证据证明属于同一次运行',
      sessions: [a.id, b.id],
      lineRanges: [[a.startLine, a.endLine], [b.startLine, b.endLine]],
    });
    a.status = 'ambiguous';
    b.status = 'ambiguous';
    if (!a.ambiguityWith) a.ambiguityWith = [];
    if (!b.ambiguityWith) b.ambiguityWith = [];
    a.ambiguityWith.push(b.id);
    b.ambiguityWith.push(a.id);
  }

  const sessions = mergedList.map((s) => {
    let status = s.status;
    if (!status) {
      if (s.hasLaunch || s.hasHsErr || s.hasCrashReport) status = 'confirmed';
      else status = 'unknown';
    }
    return {
      id: s.id,
      startLine: s.startLine,
      endLine: s.endLine,
      status,
      confidence: status === 'confirmed' ? 0.95 : status === 'ambiguous' ? 0.4 : 0.5,
      anchorKind: s.anchorKind,
      hasLaunch: s.hasLaunch,
      hasHsErr: s.hasHsErr,
      hasCrashReport: s.hasCrashReport,
      hasExit: s.hasExit,
      exitCodes: s.exitCodes,
      hsErrPids: Array.from(s.hsErrPids),
      launchTimes: Array.from(s.launchTimes),
      hsErrTimes: Array.from(s.hsErrTimes),
      crashTimes: Array.from(s.crashTimes),
      sourceFiles: Array.from(s.sourceFiles),
      signals: s.signals,
      ambiguityWith: s.ambiguityWith || [],
    };
  });

  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const lineMeta = lines.map((_, index) => {
    const final = lineOwnerFinal[index];
    const session = final ? sessionById.get(final.id) : null;
    if (!session) {
      return { sessionKey: '', sessionId: null, sessionStatus: 'unknown', sessionCandidates: [], sourceFile: sourceAt[index] || '' };
    }
    const ambiguous = session.status === 'ambiguous';
    const candidates = ambiguous ? [session.id, ...session.ambiguityWith] : [session.id];
    return {
      sessionKey: session.id,
      sessionId: session.status === 'confirmed' ? session.id : null,
      sessionStatus: session.status,
      sessionCandidates: candidates,
      sourceFile: sourceAt[index] || '',
    };
  });

  return {
    version: 'session-seg-v1',
    sessions,
    ambiguities,
    lineMeta,
    textLength: raw.length,
  };
}

/** 取某一条日志行的 session 元数据（lineNo 从 1 开始）。 */
export function sessionMetaForLine(seg, lineNo) {
  if (!seg || !Array.isArray(seg.lineMeta)) return null;
  const meta = seg.lineMeta[Math.max(0, Number(lineNo || 0) - 1)];
  return meta || null;
}

/** 取某一行实际归属的最终会话（不论 confirmed/ambiguous/unknown）。 */
export function sessionKeyForLine(seg, lineNo) {
  const meta = sessionMetaForLine(seg, lineNo);
  return meta?.sessionKey || '';
}

/** 诊断默认只看最后一个会话；旧会话保留为历史证据。 */
export function selectDiagnosticSession(seg) {
  const sessions = seg?.sessions || [];
  if (!sessions.length) return null;
  // 重复导出可能在同一 confirmed 会话范围内留下 unknown 片段；嵌套片段不是独立运行，
  // 不能仅因数组顺序更靠后而把诊断切到缺头缺尾的片段。
  const independent = sessions.filter((s) => s.status !== 'unknown' || !sessions.some((other) => other.id !== s.id
    && other.startLine <= s.startLine && other.endLine >= s.endLine));
  return independent[independent.length - 1] || sessions[sessions.length - 1];
}

/**
 * 只保留指定会话（或诊断会话）的行，其他行替换成空行，行号保持不变。
 * 这样下游按行号定位原文时不会因为切片偏移，也不会读到旧会话内容。
 */
export function scopeTextToSession(text, seg, sessionKey = '') {
  const raw = String(text == null ? '' : text);
  if (!seg || !matchAnySession(seg, sessionKey)) return raw;
  const target = sessionKey || selectDiagnosticSession(seg)?.id || '';
  if (!target) return raw;
  const lines = splitLogLines(raw);
  let removed = false;
  const out = lines.map((line, index) => {
    if (seg.lineMeta[index]?.sessionKey === target) return line;
    removed = true;
    return '';
  });
  return removed ? out.join('\n') : raw;
}

function matchAnySession(seg, sessionKey) {
  if (!sessionKey) return true;
  return (seg.sessions || []).some((s) => s.id === sessionKey);
}

/** 会话摘要，供证据链输出与测试断言。 */
export function summarizeSessions(seg) {
  return {
    count: seg?.sessions?.length || 0,
    ambiguous: Boolean(seg?.ambiguities?.length),
    sessions: (seg?.sessions || []).map((s) => ({
      id: s.id,
      startLine: s.startLine,
      endLine: s.endLine,
      status: s.status,
      anchorKind: s.anchorKind,
      hasLaunch: s.hasLaunch,
      hasHsErr: s.hasHsErr,
      hasCrashReport: s.hasCrashReport,
      hasExit: s.hasExit,
      exitCodes: s.exitCodes,
      sourceFiles: s.sourceFiles,
    })),
    ambiguities: seg?.ambiguities || [],
  };
}
