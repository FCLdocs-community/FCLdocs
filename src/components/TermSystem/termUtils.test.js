import { describe, it, expect } from 'vitest';
import { normalizeTermPath, sanitizeHtml } from './termUtils';

describe('normalizeTermPath（路径穿越防护）', () => {
  it('正常术语路径补全 .md', () => {
    expect(normalizeTermPath('window:/term/存档')).toBe('term/存档.md');
    expect(normalizeTermPath('/term/Java')).toBe('term/Java.md');
    expect(normalizeTermPath('term/Java.md')).toBe('term/Java.md');
  });

  it('去掉锚点（颜色后缀）', () => {
    expect(normalizeTermPath('window:/term/存档#25c2a0')).toBe('term/存档.md');
  });

  it('拒绝不在 term/ 下的路径', () => {
    expect(normalizeTermPath('window:/docs/secret')).toBeNull();
    expect(normalizeTermPath('/etc/passwd')).toBeNull();
    expect(normalizeTermPath('term-not/x')).toBeNull();
  });

  it('拒绝 .. 路径穿越', () => {
    expect(normalizeTermPath('term/../../etc/passwd')).toBeNull();
    expect(normalizeTermPath('term/a/../../../secret.md')).toBeNull();
  });

  it('拒绝编码后的穿越（%2e%2e / %2f）', () => {
    expect(normalizeTermPath('term/%2e%2e/%2e%2e/etc/passwd')).toBeNull();
    expect(normalizeTermPath('term/..%2f..%2fsecret')).toBeNull();
  });

  it('拒绝反斜杠与控制字符', () => {
    expect(normalizeTermPath('term/..\\..\\secret')).toBeNull();
    expect(normalizeTermPath('term/a\u0000b')).toBeNull();
  });

  it('拒绝空段（双斜杠）', () => {
    expect(normalizeTermPath('term//x')).toBeNull();
  });

  it('空值与无效输入返回 null', () => {
    expect(normalizeTermPath('')).toBeNull();
    expect(normalizeTermPath(null)).toBeNull();
  });
});

describe('sanitizeHtml（XSS 清洗）', () => {
  it('移除 script 标签', () => {
    const out = sanitizeHtml('<p>hi</p><script>alert(1)</script>');
    expect(out).toContain('<p>hi</p>');
    expect(out).not.toContain('<script');
  });

  it('移除事件属性（onerror）', () => {
    const out = sanitizeHtml('<img src="x" onerror="alert(1)">');
    expect(out).not.toContain('onerror');
  });

  it('移除 javascript: 协议', () => {
    const out = sanitizeHtml('<a href="javascript:alert(1)">x</a>');
    expect(out.toLowerCase()).not.toContain('javascript:');
  });

  it('保留安全标签与属性', () => {
    const out = sanitizeHtml('<p><strong>粗</strong><a href="https://a.com">链接</a></p>');
    expect(out).toContain('<strong>粗</strong>');
    expect(out).toContain('href="https://a.com"');
  });

  it('保留术语互链 window: 协议', () => {
    const out = sanitizeHtml('<a href="window:/term/存档">存档</a>');
    expect(out).toContain('window:/term/存档');
  });

  it('空输入返回空串', () => {
    expect(sanitizeHtml('')).toBe('');
  });
});
