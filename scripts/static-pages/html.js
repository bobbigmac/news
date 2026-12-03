export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeAttr(value) {
  return escapeHtml(value)
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function attributeEntries(attributes = {}) {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined && value !== null && value !== false)
    .map(([key, value]) => value === true ? key : `${key}="${escapeAttr(value)}"`);
}

export function attrs(attributes = {}) {
  return attributeEntries(attributes).map(entry => ` ${entry}`).join('');
}

function blockAttrs(attributes = {}) {
  const entries = attributeEntries(attributes);
  if (!entries.length) return '';
  const inline = entries.map(entry => ` ${entry}`).join('');
  if (inline.length <= 120) return inline;
  return `\n${entries.map(entry => `  ${entry}`).join('\n')}\n`;
}

export function tag(name, attributes, content = '') {
  return `<${name}${attrs(attributes)}>${content}</${name}>`;
}

export function indentHtml(html, level = 1) {
  const padding = '  '.repeat(level);
  return String(html).split('\n').map(line => line ? padding + line : line).join('\n');
}

export function wrapElement(name, attributes, content = '') {
  const open = `<${name}${blockAttrs(attributes)}>`;
  if (!content) return `${open}</${name}>`;
  return `${open}\n${indentHtml(content)}\n</${name}>`;
}

export function joinHtml(parts) {
  return parts.filter(Boolean).join('\n');
}

export function safeUrl(url, fallback = '#') {
  const value = String(url || '').trim();
  if (!value) return fallback;
  if (value.startsWith('#') || (value.startsWith('/') && !value.startsWith('//')) || value.startsWith('./') || value.startsWith('../')) {
    return value;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return value;
  } catch {}
  return fallback;
}
