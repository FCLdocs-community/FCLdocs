#!/usr/bin/env node
/**
 * 构建期生成静态错误索引：扫描 Error-docs/ 下所有带 fingerprint/aliases/keywords 的文档，
 * 输出 static/error-index.json。
 *
 * 只导出用于匹配的元数据，不导出正文。缺少 title/category 的收录项会报错并退出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DOCS_DIR = path.join(ROOT, 'Error-docs');
const OUT_FILE = path.join(ROOT, 'static', 'error-index.json');
const ROUTE_BASE = '/error';

function toArr(v) {
  if (v == null) return [];
  const a = Array.isArray(v) ? v : [v];
  return a
    .map((x) => (typeof x === 'string' ? x.trim() : String(x).trim()))
    .filter((x) => x.length > 0);
}

function uniqCI(list) {
  const seen = new Set();
  const out = [];
  for (const x of list) {
    const k = x.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

const EXC_RE = /([A-Za-z_$][A-Za-z0-9_.$]*?(?:Exception|Error))(?![A-Za-z])/g;
function extractExceptionClasses(list) {
  const set = new Map();
  for (const s of list) {
    let m;
    EXC_RE.lastIndex = 0;
    while ((m = EXC_RE.exec(s)) !== null) {
      const name = m[1].split('.').pop();
      set.set(name.toLowerCase(), name);
    }
  }
  return [...set.values()];
}

function walk(dir, acc = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else if (name.endsWith('.md') || name.endsWith('.mdx')) acc.push(full);
  }
  return acc;
}

function parseFrontmatter(content) {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return {};
  return yaml.load(m[1]) || {};
}

function urlFor(file, data) {
  const rel = path.relative(DOCS_DIR, file).replace(/\\/g, '/').replace(/\.mdx?$/, '');
  if (data && typeof data.slug === 'string') {
    let slug = data.slug.trim();
    if (slug.startsWith('/')) return slug;
    return `${ROUTE_BASE}/${slug}`.replace(/\/{2,}/g, '/');
  }
  let relPath = rel;
  if (relPath === 'index') relPath = '';
  else if (relPath.endsWith('/index')) relPath = relPath.slice(0, -'/index'.length);
  const url = `${ROUTE_BASE}/${relPath}`.replace(/\/{2,}/g, '/');
  return url.replace(/\/$/, '') || ROUTE_BASE;
}

// 从正文里提取可直接展示的解决步骤，避免搜索卡片只给“打开页面”
function extractQuickSteps(content) {
  const sections = ['解决方法', '解决步骤', '处理顺序', '处理', '排查步骤'];
  let body = '';
  for (const name of sections) {
    const re = new RegExp(`^##\\s*${name}\\s*$`, 'm');
    const m = re.exec(content);
    if (!m) continue;
    const start = m.index + m[0].length;
    const rest = content.slice(start);
    const end = rest.search(/^##\s/m);
    body = end >= 0 ? rest.slice(0, end) : rest;
    break;
  }
  if (!body) return [];
  const clean = (line) => line
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const out = [];
  const push = (s) => {
    if (!s || s.length < 6 || s.length > 140) return;
    if (/^[>|#]/.test(s)) return;
    if (!out.includes(s)) out.push(s);
  };
  const lines = body.split(/\r?\n/);

  // 优先编号步骤
  for (const line of lines) {
    const m = line.match(/^\s*\d+[.、]\s+(.+)$/);
    if (m) push(clean(m[1]));
    if (out.length >= 4) break;
  }
  // 其次列表项
  if (out.length < 2) {
    for (const line of lines) {
      const m = line.match(/^\s*[-*]\s+(.+)$/);
      if (m) push(clean(m[1]));
      if (out.length >= 4) break;
    }
  }
  // 最后退化为段落里的完整句子
  if (out.length === 0) {
    let inCode = false;
    for (const line of lines) {
      if (/^\s*```/.test(line)) { inCode = !inCode; continue; }
      if (inCode) continue;
      const s = clean(line);
      if (/^#{1,6}\s/.test(line)) continue;
      if (/[。.!?]$/.test(s)) push(s);
      if (out.length >= 4) break;
    }
  }
  return out.slice(0, 4);
}

function main() {
  if (!fs.existsSync(DOCS_DIR)) {
    console.error(`[error-index] 找不到 error 目录: ${DOCS_DIR}`);
    process.exit(1);
  }
  const files = walk(DOCS_DIR).sort();
  const entries = [];
  const warnings = [];
  const errors = [];

  for (const file of files) {
    let data;
    let content = '';
    try {
      content = fs.readFileSync(file, 'utf8');
      data = parseFrontmatter(content);
    } catch (e) {
      errors.push(`${path.relative(ROOT, file)}: Frontmatter 解析失败 - ${e.message}`);
      continue;
    }
    const fingerprints = uniqCI(
      [...toArr(data.fingerprint), ...toArr(data.fingerprints)].flat()
    );
    const aliases = uniqCI(toArr(data.aliases));
    const keywords = uniqCI(toArr(data.keywords));

    // 普通文档（无任何指纹/别名/关键词）不收录，也不强制补元数据
    if (fingerprints.length === 0 && aliases.length === 0 && keywords.length === 0) {
      continue;
    }

    const rel = path.relative(ROOT, file);
    if (!data.title || typeof data.title !== 'string') {
      errors.push(`${rel}: 收录项缺少 title`);
      continue;
    }
    if (!data.category || typeof data.category !== 'string') {
      errors.push(`${rel}: 收录项缺少 category`);
      continue;
    }

    const exceptionClasses = extractExceptionClasses([...fingerprints, ...aliases]);
    if (exceptionClasses.length === 0) {
      warnings.push(`${rel}: 未能从 fingerprint/aliases 提取异常类名（仍收录）`);
    }

    entries.push({
      id: path.relative(DOCS_DIR, file).replace(/\\/g, '/').replace(/\.mdx?$/, ''),
      title: data.title.trim(),
      category: data.category.trim(),
      url: urlFor(file, data),
      fingerprints,
      aliases,
      keywords,
      exceptionClasses,
      severity: data.severity || null,
      quickSteps: extractQuickSteps(content),
    });
  }

  // 去重（同 id 保底）与排序
  const byId = new Map();
  for (const e of entries) {
    if (!byId.has(e.id)) byId.set(e.id, e);
  }
  const finalEntries = [...byId.values()].sort(
    (a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title)
  );

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  const payload = {
    version: 1,
    generatedAt: new Date().toISOString(),
    count: finalEntries.length,
    entries: finalEntries,
  };
  fs.writeFileSync(OUT_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');

  for (const w of warnings) console.warn(`[error-index] WARN ${w}`);
  if (errors.length) {
    for (const e of errors) console.error(`[error-index] ERROR ${e}`);
    console.error(`[error-index] 生成失败，共 ${errors.length} 个错误。`);
    process.exit(1);
  }
  console.log(
    `[error-index] 已生成 ${finalEntries.length} 条 -> ${path.relative(ROOT, OUT_FILE)}`
  );
}

main();
