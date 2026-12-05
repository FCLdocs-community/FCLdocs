import DOMPurify from 'dompurify';

/*
 * TermSystem 的纯工具函数（与 React 解耦，便于单元测试）。
 * - normalizeTermPath：严格限制只读取 term/ 下 .md 文件，拒绝路径穿越（审计 T2）
 * - sanitizeHtml：用 DOMPurify 清洗 marked 生成的 HTML，防 XSS（审计 T1）
 */

export const PURIFY_CONFIG = {
  ADD_ATTR: ['checked', 'for', 'target', 'rel', 'name', 'type', 'colspan', 'rowspan', 'align'],
  // 在默认安全协议基础上额外允许术语互链的 window: 协议
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|window):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i,
};

export function sanitizeHtml(html) {
  if (!html) return '';
  if (typeof window === 'undefined' || !DOMPurify.isSupported) return '';
  return DOMPurify.sanitize(html, PURIFY_CONFIG);
}

export function normalizeTermPath(rawPath) {
  let path = String(rawPath || '').trim();
  path = path.replace(/^window:/, '');

  // 先解码，防止 %2e%2e / %2f 等编码绕过
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }

  // 去掉查询串与锚点
  path = path.split('#')[0].split('?')[0];
  // 去掉开头的斜杠
  path = path.replace(/^\/+/, '');

  // 必须位于 term/ 下
  if (!path.startsWith('term/')) return null;

  // 自动补全 .md
  if (!path.endsWith('.md')) path += '.md';

  // 拒绝反斜杠 / NUL / 控制字符
  if (path.includes('\\') || path.includes('\0')) return null;
  for (const ch of path) {
    if (ch.charCodeAt(0) < 0x20) return null;
  }

  // 拒绝空段、.、..（路径穿越）
  const segments = path.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) return null;

  return path;
}
