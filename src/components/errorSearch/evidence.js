/**
 * 通用日志证据提取层。
 *
 * 只做“日志里明确出现的信息”的抽取，不判断根因。
 * 每个字段尽量带 sourceLine，供卡片与评测追溯；无法确认时留空。
 */

const MAX_MESSAGE = 220;

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*[A-Za-z]/g;

function clean(s) {
  return String(s == null ? '' : s).replace(ANSI_RE, '').replace(/\s+/g, ' ').trim();
}

function cut(s, n = MAX_MESSAGE) {
  const v = clean(s);
  return v.length > n ? `${v.slice(0, n)}…` : v;
}

/** 提取异常链：优先 Caused by，其次普通 Exception/Error 行，保留上下文行。 */
function extractExceptions(lines) {
  const out = [];
  // 从异常行往后找第一条非 JDK 栈帧（跳过 java./jdk./sun. 开头的行），用于给无 message 的异常补定位
  const firstFrameAfter = (idx) => {
    for (let j = idx + 1; j < lines.length && j < idx + 80; j += 1) {
      const l = lines[j];
      if (/^\s*Caused by:/.test(l)) break;
      const fm = l.match(/^\s*at\s+(?:[\w.$]+\/\/)?([\w.$]+)\(/);
      if (!fm) continue;
      const full = fm[1];
      if (/^(?:java|jdk|sun|com\.sun|kotlin|scala)\./.test(full)) continue;
      return full;
    }
    return null;
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const caused = line.match(/^\s*Caused by:\s*((?:[\w$]+\.)+[\w$]+(?:Exception|Error|Throwable))(?::\s*(.*))?$/);
    const plain = line.match(/^\s*((?:[\w$]+\.)+[\w$]+(?:Exception|Error|Throwable))(?::\s*(.*))?$/);
    const simple = line.match(/\b([A-Z][\w$]*(?:Exception|Error)):\s*(.*)$/);
    const m = caused || plain;
    if (m) {
      out.push({
        type: m[1].split('.').pop(),
        fullType: m[1],
        message: cut(m[2] || ''),
        causedBy: Boolean(caused),
        sourceLine: i + 1,
        context: cut(line),
        confidence: caused ? 0.95 : 0.7,
        frame: firstFrameAfter(i),
      });
      continue;
    }
    if (simple && !/^\s*at\s/.test(line)) {
      out.push({
        type: simple[1],
        fullType: simple[1],
        message: cut(simple[2]),
        causedBy: false,
        sourceLine: i + 1,
        context: cut(line),
        confidence: 0.55,
        frame: firstFrameAfter(i),
      });
    }
  }
  return out.slice(0, 40);
}

/** 文件/路径：只接受和异常/加载失败同一条或紧邻行的路径。 */
function extractFiles(lines) {
  const out = [];
  const push = (file, reason, lineNo, confidence) => {
    const f = clean(file).replace(/^["']|["']$/g, '');
    if (!f) return;
    if (out.some((x) => x.file === f && x.reason === reason)) return;
    out.push({ file: f, reason, sourceLine: lineNo + 1, confidence });
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let m;
    if ((m = line.match(/Error analyzing \[([^\]]+)\]:[\s\S]{0,240}?(zip file is empty|ZipException)/i))) {
      push(m[1], 'zip', i, 0.98);
    } else if ((m = line.match(/(?:ZipException|Zip file).{0,80}?\[([^\]]+\.(?:jar|zip))\]/i))) {
      push(m[1], 'zip', i, 0.9);
    } else if ((m = line.match(/Failed to locate library:\s*([^\s\]]+)/i))) {
      push(m[1], 'native', i, 0.9);
    } else if ((m = line.match(/Mod file:\s*(\S+\.jar)/i))) {
      push(m[1], 'mod', i, 0.85);
    } else if ((m = line.match(/Can't load library:\s*(.+)$/i))) {
      push(m[1], 'native', i, 0.9);
    }
    // ZipException 的路径常常在上一行/下一行
    if (/zip file is empty|ZipException/i.test(line)) {
      for (const j of [i - 1, i + 1]) {
        if (j < 0 || j >= lines.length) continue;
        const p = lines[j].match(/\[([^\]]+\.(?:jar|zip))\]/i) || lines[j].match(/([A-Za-z]:\\[^\n]+?\.(?:jar|zip))/i);
        if (p) push(p[1], 'zip', j, 0.8);
      }
    }
  }
  return out.slice(0, 20);
}

/** 数值：只提取有明确单位的原始值。 */
function extractNumbers(text) {
  const nums = {};
  const xmx = text.match(/-Xmx(\d+)([MG])/i);
  if (xmx) nums.xmxMB = xmx[2].toUpperCase() === 'G' ? Number(xmx[1]) * 1024 : Number(xmx[1]);
  const alloc = text.match(/(?:mmap|malloc)[^\n]{0,40}?failed[^\n]{0,40}?(\d+)\s*bytes/i)
    || text.match(/failed to allocate\s+(\d+)\s*bytes/i);
  if (alloc) nums.allocBytes = Number(alloc[1]);
  const major = text.match(/class file (?:version|major version)\s+(\d+)/i);
  if (major) nums.classFileMajor = Number(major[1]);
  const java = text.match(/(?:Java Version|JRE version):\s*([^\n]+)/i) || text.match(/java version "([^"]+)"/i);
  if (java) nums.javaVersion = cut(java[1], 60);
  const exit = text.match(/OpenJDK exited with code\s*:\s*(-?\d+)|exit(?:ed)? with code\s*:?\s*(-?\d+)/i);
  if (exit) nums.exitCode = Number(exit[1] || exit[2]);
  return nums;
}

function extractRender(text) {
  const r = {};
  if (/iris/i.test(text)) r.iris = true;
  if (/oculus/i.test(text)) r.oculus = true;
  if (/sodium/i.test(text)) r.sodium = true;
  const att = text.match(/no attachment group for\s+["']?([\w-]+)/i);
  if (att) r.attachment = att[1];
  const renderer = text.match(/^Renderer:\s*([^\n]+)/im);
  if (renderer) r.renderer = clean(renderer[1]);
  return r;
}

function extractJvmSpecial(text) {
  const out = {};
  const internal = text.match(/#\s*Internal Error \(([^)]+)\)[^\n]*\n?(?:#\s*fatal error:\s*([^\n]+))?/i);
  if (internal) {
    out.internalError = cut(`${internal[1]}${internal[2] ? `: ${internal[2]}` : ''}`);
    out.sourceLine = 1;
  }
  const illegalClass = text.match(/#\s*fatal error:\s*([^\n]*Illegal class file[^\n]*)/i);
  if (illegalClass) out.illegalClass = cut(illegalClass[1]);
  const signal = text.match(/#\s*(SIGILL|SIGSEGV|SIGABRT|SIGBUS)\b/i);
  if (signal) out.signal = signal[1].toUpperCase();
  const frame = text.match(/Problematic frame:\s*\n#\s*([A-Za-z])\s*([^\n]+)/);
  if (frame) {
    out.frame = cut(frame[2].trim());
    out.frameKind = frame[1];
  }
  return out;
}

export function extractEvidence(text) {
  const raw = String(text == null ? '' : text);
  const lines = raw.split(/\r?\n/);
  const exceptions = extractExceptions(lines);
  const files = extractFiles(lines);
  const numbers = extractNumbers(raw);
  const render = extractRender(raw);
  const jvm = extractJvmSpecial(raw);
  const ev = { exceptions, files, numbers, render, jvm };

  // 只保留与某个具体异常/文件/渲染错误关联的证据
  ev.hasConcrete = Boolean(
    exceptions.length ||
    files.length ||
    jvm.internalError ||
    jvm.illegalClass ||
    jvm.signal ||
    jvm.frame ||
    render.attachment
  );
  return ev;
}

/** 为卡片生成有依据的简短证据；没有依据时返回空字符串。 */
export function summarizeEvidence(pageId, ev) {
  if (!ev) return '';
  const id = String(pageId || '');
  const jvm = ev.jvm || {};
  const nums = ev.numbers || {};
  const render = ev.render || {};

  if (/hs-err|sigsegv|native-crash|jvm/.test(id)) {
    if (jvm.internalError) return `JVM 内部错误：${jvm.internalError}`;
    if (jvm.illegalClass) return `JVM 无法校验 class 文件：${jvm.illegalClass}`;
    if (jvm.signal || jvm.frame) {
      return `原生崩溃${jvm.signal ? `（${jvm.signal}）` : ''}${jvm.frame ? `，崩溃帧：${jvm.frame}` : ''}`;
    }
  }

  if (/out-of-memory-native|out-of-memory-heap/.test(id)) {
    if (nums.allocBytes) return `原生内存分配失败：一次请求 ${nums.allocBytes} 字节`;
    if (nums.xmxMB) return `Java 堆上限 ${nums.xmxMB}M，堆已被用完`;
  }

  if (/zip/.test(id) && ev.files.length) {
    const f = ev.files.find((x) => x.reason === 'zip');
    if (f) return `${f.file} 读取失败：zip 文件为空或已损坏`;
  }

  if (render.attachment) {
    return `Iris / 渲染层缺少 attachment group：${render.attachment}`;
  }

  const want = [
    ['null-pointer', 'NullPointerException'],
    ['classnotfound', 'ClassNotFoundException'],
    ['nosuchfield', 'NoSuchField'],
    ['nosuchmethod', 'NoSuchMethod'],
    ['illegalargument', 'IllegalArgumentException'],
    ['illegalstate', 'IllegalStateException'],
    ['outofmemory', 'OutOfMemoryError'],
    ['zip', 'ZipException'],
    ['indexoutofbounds', 'IndexOutOfBoundsException'],
    ['nosuchelement', 'NoSuchElementException'],
  ].find(([p]) => id.includes(p));
  if (want) {
    const hit = ev.exceptions.find((x) => x.type.includes(want[1]));
    if (hit) {
      let msg = hit.message || '';
      const opens = (msg.match(/\(/g) || []).length;
      const closes = (msg.match(/\)/g) || []).length;
      while (closes > opens && msg.endsWith(')')) msg = msg.slice(0, -1).trim();
      if (msg) return `${hit.type}：${msg}`;
      return hit.frame ? `${hit.type}（${hit.frame}）` : hit.type;
    }
  }

  return '';
}
