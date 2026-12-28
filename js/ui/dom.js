/**
 * Safe DOM construction helpers — strictly zero innerHTML / insertAdjacentHTML.
 * All text is assigned via textContent / Text nodes to eliminate XSS.
 */

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'formaction']);
const UNSAFE_SCHEME_RE = /^(?:javascript|data|vbscript):/i;
const TRAILING_PUNCT_RE = /[.,;:!?)\]}】」』、。）]+$/;

const LIGHT_PALETTE_MAP = Object.freeze({
  '#0B6E99': { color: '#0284C7', solidBg: '#0369A1', solidText: '#FFFFFF', softBg: '#E0F2FE', softText: '#0C4A6E' },
  '#B84714': { color: '#E11D48', solidBg: '#E11D48', solidText: '#FFFFFF', softBg: '#FFE4E6', softText: '#881337' },
  '#157357': { color: '#16A34A', solidBg: '#15803D', solidText: '#FFFFFF', softBg: '#DCFCE7', softText: '#14532D' },
  '#5B4A8A': { color: '#7C3AED', solidBg: '#7C3AED', solidText: '#FFFFFF', softBg: '#F3E8FF', softText: '#4C1D95' },
  '#9E3B67': { color: '#DB2777', solidBg: '#BE185D', solidText: '#FFFFFF', softBg: '#FCE7F3', softText: '#831843' },
  '#8A5D14': { color: '#D97706', solidBg: '#B45309', solidText: '#FFFFFF', softBg: '#FEF3C7', softText: '#78350F' },
});

const DARK_PALETTE_MAP = Object.freeze({
  '#0B6E99': { color: '#38BDF8', solidBg: '#0369A1', solidText: '#FFFFFF', softBg: '#0C2D42', softText: '#BAE6FD' },
  '#B84714': { color: '#FB7185', solidBg: '#BE123C', solidText: '#FFFFFF', softBg: '#3D1521', softText: '#FECDD3' },
  '#157357': { color: '#4ADE80', solidBg: '#15803D', solidText: '#FFFFFF', softBg: '#123322', softText: '#BBF7D0' },
  '#5B4A8A': { color: '#A78BFA', solidBg: '#6D28D9', solidText: '#FFFFFF', softBg: '#2B1D47', softText: '#E9D5FF' },
  '#9E3B67': { color: '#F472B6', solidBg: '#9D174D', solidText: '#FFFFFF', softBg: '#3D152B', softText: '#FBCFE8' },
  '#8A5D14': { color: '#FBBF24', solidBg: '#B45309', solidText: '#FFFFFF', softBg: '#3A280E', softText: '#FDE68A' },
});

/**
 * Resolve WCAG AA/AAA colors for either Light Mode or Dark Mode ([data-theme="dark"]).
 * Prevents light-mode pastel hex inline styles from blinding users in Dark Mode.
 * @param {{ color?: string, softBg?: string, softText?: string }} styleObj
 * @returns {{ color: string, solidBg: string, solidText: string, softBg: string, softText: string }}
 */
export function resolveThemedStyle(styleObj) {
  const base = styleObj || { color: '#5B4A8A', softBg: '#F3E8FF', softText: '#4C1D95' };
  const key = String(base.color || '').toUpperCase();
  const isDark =
    typeof document !== 'undefined' &&
    document.documentElement?.dataset?.theme === 'dark';
  if (!isDark) {
    if (LIGHT_PALETTE_MAP[key]) {
      return LIGHT_PALETTE_MAP[key];
    }
    const c = base.color || '#7C3AED';
    return {
      color: c,
      solidBg: c,
      solidText: '#FFFFFF',
      softBg: base.softBg || '#F3E8FF',
      softText: base.softText || '#4C1D95',
    };
  }
  return (
    DARK_PALETTE_MAP[key] || {
      color: '#A78BFA',
      solidBg: '#6D28D9',
      solidText: '#FFFFFF',
      softBg: '#2B1D47',
      softText: '#E9D5FF',
    }
  );
}

/**
 * Slice a string safely by Unicode code points (never splitting UTF-16 surrogate pairs).
 * @param {string} str
 * @param {number} maxPoints
 * @returns {string}
 */
export function sliceCodePoints(str, maxPoints) {
  return Array.from(String(str || '')).slice(0, maxPoints).join('');
}

/**
 * Return compact non-color member indicator prefix (e.g. 'パ', 'マ・子', '全').
 * @param {object} event
 * @param {Array<object>} members
 * @param {object} everyoneStyle
 * @returns {string}
 */
export function getMemberShortPrefix(event, members, everyoneStyle) {
  const ids = Array.isArray(event?.memberIds) ? event.memberIds : [];
  if (ids.length === 0 || ids.length >= members.length) {
    return everyoneStyle?.short || '全';
  }
  const shorts = ids
    .map((id) => members.find((m) => m.id === id)?.short)
    .filter(Boolean);
  return shorts.length > 0 ? shorts.join('・') : everyoneStyle?.short || '全';
}

/**
 * Trap Tab / Shift+Tab focus inside a modal dialog panel and focus its first focusable control.
 * @param {HTMLElement} panel
 */
export function activateDialogFocusTrap(panel) {
  if (!panel) return;
  const selector =
    'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const focusables = Array.from(panel.querySelectorAll(selector)).filter(
      (node) => node.offsetParent !== null
    );
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey) {
      if (document.activeElement === first || !panel.contains(document.activeElement)) {
        e.preventDefault();
        last.focus();
      }
    } else if (document.activeElement === last || !panel.contains(document.activeElement)) {
      e.preventDefault();
      first.focus();
    }
  });

  requestAnimationFrame(() => {
    const focusables = Array.from(panel.querySelectorAll(selector)).filter(
      (node) => node.offsetParent !== null
    );
    if (focusables.length > 0) {
      focusables[0].focus();
    } else {
      panel.setAttribute('tabindex', '-1');
      panel.focus();
    }
  });
}

function isSafeUrlAttrValue(val) {
  const normalized = String(val).replace(/[\u0000-\u001F\u007F\s]+/g, '');
  return !UNSAFE_SCHEME_RE.test(normalized);
}

/**
 * Create a DOM element safely.
 * Blocks string event-handler attributes (on*) and unsafe URL schemes on href/src/xlink:href/formaction.
 * @param {string} tag
 * @param {Record<string, any> | null} [attrs]
 * @param {...(Node | string | number | boolean | null | undefined | Array)} children
 * @returns {HTMLElement}
 */
export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'className') {
        node.className = String(value);
      } else if (key === 'style' && typeof value === 'object') {
        for (const [prop, val] of Object.entries(value)) {
          if (val !== null && val !== undefined) {
            if (prop.startsWith('--')) {
              node.style.setProperty(prop, String(val));
            } else {
              node.style[prop] = String(val);
            }
          }
        }
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dKey, dVal] of Object.entries(value)) {
          if (dVal !== null && dVal !== undefined) {
            node.dataset[dKey] = String(dVal);
          }
        }
      } else if (/^on/i.test(key)) {
        // Only attach function listeners; never fall through to setAttribute('onclick', ...)
        if (typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        }
      } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden' || key === 'required' || key === 'readOnly') {
        node[key] = Boolean(value);
      } else if (key === 'value' && ('value' in node)) {
        node.value = String(value);
      } else {
        const lowerKey = key.toLowerCase();
        if (URL_ATTRS.has(lowerKey) && !isSafeUrlAttrValue(value)) {
          continue;
        }
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }

  appendChildren(node, children);
  return node;
}

function appendChildren(parent, items) {
  for (const item of items) {
    if (item === null || item === undefined || item === false || item === true) continue;
    if (Array.isArray(item)) {
      appendChildren(parent, item);
    } else if (item instanceof Node) {
      parent.appendChild(item);
    } else {
      parent.appendChild(document.createTextNode(String(item)));
    }
  }
}

/**
 * Remove all child nodes safely.
 * @param {Node} node
 */
export function clear(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

const URL_REGEX = /(https?:\/\/[^\s<>"'`\u3000（）【】「」『』《》〈〉、。]+)/g;

/**
 * Clean harmless Google Calendar HTML markup (e.g. <b>, <br>, <p>, <a href="...">)
 * into readable plain text purely via string transforms (zero DOM HTML parsing / zero XSS).
 * @param {string} raw
 * @returns {string}
 */
export function cleanHtmlDescriptionToPlainText(raw) {
  if (!raw) return '';
  let s = String(raw).replace(/\r\n?/g, '\n');

  // Convert safe <a href="https?://...">label</a> into readable text + URL
  s = s.replace(
    /<a\b[^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, url, label) => {
      const cleanLabel = String(label || '').replace(/<[^>]+>/g, '').trim();
      if (!cleanLabel || cleanLabel === url) return url;
      return `${cleanLabel} (${url})`;
    }
  );

  // Convert block/line-break HTML tags to newlines
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(?:p|div|li|tr|h[1-6])>\s*<(?:p|div|li|tr|h[1-6])(?:\s[^>]*)?>/gi, '\n');
  s = s.replace(/<\/(?:p|div|tr|h[1-6])>/gi, '\n');
  s = s.replace(/<li(?:\s[^>]*)?>/gi, '・');
  s = s.replace(/<\/li>/gi, '\n');

  // Strip common formatting wrapper tags from Google Calendar descriptions
  s = s.replace(
    /<\/?(?:b|strong|i|em|u|s|p|div|span|ul|ol|font|small|big|sub|sup|html|body|a)(?:\s[^>]*)?>/gi,
    ''
  );

  // Decode common HTML entities
  s = s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');

  return s.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Render untrusted text into container, converting ONLY valid http:/https: URLs
 * (without userinfo credentials and with trailing Japanese/ASCII punctuation stripped)
 * into safe external links with rel="noopener noreferrer" target="_blank".
 * @param {HTMLElement} container
 * @param {string} text
 */
export function renderSafeTextWithLinks(container, text) {
  clear(container);
  if (!text) return;
  const str = cleanHtmlDescriptionToPlainText(text);
  if (!str) return;
  const lines = str.split('\n');

  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) {
      container.appendChild(document.createElement('br'));
    }
    let lastIndex = 0;
    URL_REGEX.lastIndex = 0;
    let match;
    while ((match = URL_REGEX.exec(line)) !== null) {
      if (match.index > lastIndex) {
        container.appendChild(document.createTextNode(line.slice(lastIndex, match.index)));
      }
      const rawMatch = match[0];
      const strippedTrail = rawMatch.match(TRAILING_PUNCT_RE)?.[0] || '';
      const candidateUrl = strippedTrail
        ? rawMatch.slice(0, rawMatch.length - strippedTrail.length)
        : rawMatch;

      let validUrl = null;
      try {
        const parsed = new URL(candidateUrl);
        if (
          (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
          !parsed.username &&
          !parsed.password
        ) {
          validUrl = parsed.href;
        }
      } catch {
        validUrl = null;
      }

      if (validUrl) {
        const a = document.createElement('a');
        a.href = validUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.className = 'safe-ext-link';
        a.textContent = candidateUrl;
        container.appendChild(a);
        if (strippedTrail) {
          container.appendChild(document.createTextNode(strippedTrail));
        }
      } else {
        container.appendChild(document.createTextNode(rawMatch));
      }
      lastIndex = match.index + rawMatch.length;
    }
    if (lastIndex < line.length) {
      container.appendChild(document.createTextNode(line.slice(lastIndex)));
    }
  });
}
