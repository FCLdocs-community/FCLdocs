const { visit } = require('unist-util-visit');

/*
 * 把 Markdown 中形如 [文本](window:/term/xxx#颜色) 的链接转换为 <TermLink> 组件。
 *
 * 关键修复（审计 R1）：不再用 child.value 拼接纯文本，而是完整保留原始
 * MDAST 子节点（strong / emphasis / inlineCode 等），交给 MDX 正常渲染，
 * 因此链接里的加粗、斜体、行内代码不会丢失。
 */

// 链接文本里若再嵌套链接/图片，属于非法结构，这里将其降级为纯文本，避免生成非法 DOM。
function sanitizeChildren(children) {
  return children.map((child) => {
    if (child.type === 'link' || child.type === 'image' || child.type === 'imageReference') {
      return { type: 'text', value: child.alt || child.title || '' };
    }
    if (child.children) {
      return { ...child, children: sanitizeChildren(child.children) };
    }
    return child;
  });
}

function remarkTermPlugin() {
  return (tree) => {
    visit(tree, 'link', (node, index, parent) => {
      if (!parent || index == null) return;
      if (!node.url || !node.url.startsWith('window:')) return;

      const raw = node.url.replace(/^window:/, '');

      // 最后一个 # 后面是颜色 hex
      const hashIndex = raw.lastIndexOf('#');
      let path;
      let color;

      if (hashIndex === -1) {
        path = raw;
        color = 'var(--ifm-color-primary)';
      } else {
        path = raw.slice(0, hashIndex);
        color = raw.slice(hashIndex + 1);

        // 校验是否是 6 位 hex（兼容带 # 和不带 #）
        const hexRegex = /^#?[0-9a-fA-F]{6}$/;
        if (!hexRegex.test(color)) {
          // 不是有效颜色，回退
          path = raw;
          color = 'var(--ifm-color-primary)';
        }
      }

      // 自动补全 .md
      const mdPath = path.endsWith('.md') ? path : `${path}.md`;

      const jsxNode = {
        type: 'mdxJsxTextElement',
        name: 'TermLink',
        attributes: [
          { type: 'mdxJsxAttribute', name: 'path', value: mdPath },
          { type: 'mdxJsxAttribute', name: 'color', value: color },
        ],
        // 保留原始子节点结构（文本 / 加粗 / 斜体 / 行内代码…）
        children: sanitizeChildren(node.children || []),
      };

      parent.children.splice(index, 1, jsxNode);
      return index;
    });
  };
}

module.exports = remarkTermPlugin;
