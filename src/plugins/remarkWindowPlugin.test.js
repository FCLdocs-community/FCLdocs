import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const remarkTermPlugin = require('./remarkWindowPlugin.js');

// 构造一个包含 [**粗** 和 *斜* `code`](window:/term/测试#25c2a0) 的 MDAST
function buildTree(url) {
  return {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            url,
            children: [
              { type: 'strong', children: [{ type: 'text', value: '粗' }] },
              { type: 'text', value: ' 和 ' },
              { type: 'emphasis', children: [{ type: 'text', value: '斜' }] },
              { type: 'text', value: ' ' },
              { type: 'inlineCode', value: 'code' },
            ],
          },
        ],
      },
    ],
  };
}

function run(url) {
  const tree = buildTree(url);
  remarkTermPlugin()(tree);
  return tree.children[0].children[0];
}

describe('remarkWindowPlugin', () => {
  it('把 window: 链接转换成 TermLink 组件', () => {
    const node = run('window:/term/测试#25c2a0');
    expect(node.type).toBe('mdxJsxTextElement');
    expect(node.name).toBe('TermLink');
    const attrs = Object.fromEntries(node.attributes.map((a) => [a.name, a.value]));
    expect(attrs.path).toBe('/term/测试.md');
    expect(attrs.color).toBe('25c2a0');
  });

  it('保留加粗 / 斜体 / 行内代码等嵌套节点（不再丢失格式）', () => {
    const node = run('window:/term/测试');
    const types = node.children.map((c) => c.type);
    expect(types).toContain('strong');
    expect(types).toContain('emphasis');
    expect(types).toContain('inlineCode');
    // 文本仍然完整
    const text = node.children
      .filter((c) => c.type === 'text')
      .map((c) => c.value)
      .join('');
    expect(text).toContain('和');
  });

  it('非法颜色回退为默认主色变量', () => {
    const node = run('window:/term/测试#zzz');
    const attrs = Object.fromEntries(node.attributes.map((a) => [a.name, a.value]));
    expect(attrs.color).toBe('var(--ifm-color-primary)');
  });

  it('普通外链不受影响', () => {
    const tree = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [{ type: 'link', url: 'https://a.com', children: [{ type: 'text', value: 'a' }] }],
        },
      ],
    };
    remarkTermPlugin()(tree);
    expect(tree.children[0].children[0].type).toBe('link');
  });

  it('链接内嵌套链接/图片被降级为纯文本（避免非法结构）', () => {
    const tree = {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            {
              type: 'link',
              url: 'window:/term/x',
              children: [
                { type: 'text', value: '前' },
                { type: 'image', url: 'a.png', alt: '图' },
              ],
            },
          ],
        },
      ],
    };
    remarkTermPlugin()(tree);
    const node = tree.children[0].children[0];
    expect(node.children.some((c) => c.type === 'image')).toBe(false);
    expect(node.children.some((c) => c.type === 'text' && c.value === '图')).toBe(true);
  });
});
