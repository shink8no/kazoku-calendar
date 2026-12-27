/**
 * Crisp solid/minimalist inline SVG icon builder.
 * Strictly zero innerHTML — constructed exclusively via document.createElementNS.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Icon definitions on a 24x24 viewBox.
 * Each entry contains an array of [tag, attrs] primitives.
 */
const ICON_DEFS = Object.freeze({
  settings: {
    mode: 'stroke',
    nodes: [
      ['circle', { cx: '12', cy: '12', r: '3.2' }],
      [
        'path',
        {
          d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
        },
      ],
    ],
  },
  sync: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M21 12a9 9 0 0 0-15.36-6.36L3 8' }],
      ['path', { d: 'M3 3v5h5' }],
      ['path', { d: 'M3 12a9 9 0 0 0 15.36 6.36L21 16' }],
      ['path', { d: 'M16 16h5v5' }],
    ],
  },
  plus: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M12 5v14' }],
      ['path', { d: 'M5 12h14' }],
    ],
  },
  chevronLeft: {
    mode: 'stroke',
    nodes: [['path', { d: 'M15 6l-6 6 6 6' }]],
  },
  chevronRight: {
    mode: 'stroke',
    nodes: [['path', { d: 'M9 6l6 6-6 6' }]],
  },
  chevronDown: {
    mode: 'stroke',
    nodes: [['path', { d: 'M6 9l6 6 6-6' }]],
  },
  user: {
    mode: 'fill',
    nodes: [
      ['circle', { cx: '12', cy: '7.5', r: '4' }],
      ['path', { d: 'M4.5 20a7.5 7.5 0 0 1 15 0v.5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1V20z' }],
    ],
  },
  users: {
    mode: 'fill',
    nodes: [
      ['circle', { cx: '9', cy: '8', r: '3.4' }],
      ['path', { d: 'M2.5 19.5a6.5 6.5 0 0 1 13 0v.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-.5z' }],
      ['circle', { cx: '16.8', cy: '9', r: '2.6' }],
      ['path', { d: 'M16.4 13.4c2.8.3 5.1 2.5 5.1 5.6v.5a1 1 0 0 1-1 1h-3.6v-1c0-2.3-.7-4.3-1.8-5.8.4-.2.8-.3 1.3-.3z' }],
    ],
  },
  calendar: {
    mode: 'stroke',
    nodes: [
      ['rect', { x: '3', y: '4.5', width: '18', height: '16.5', rx: '2.5' }],
      ['path', { d: 'M16 2.5v4' }],
      ['path', { d: 'M8 2.5v4' }],
      ['path', { d: 'M3 10h18' }],
    ],
  },
  clock: {
    mode: 'stroke',
    nodes: [
      ['circle', { cx: '12', cy: '12', r: '9' }],
      ['path', { d: 'M12 7v5l3.2 2' }],
    ],
  },
  alert: {
    mode: 'fill',
    nodes: [
      [
        'path',
        {
          d: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM11 9.5a1 1 0 0 1 2 0v4.2a1 1 0 0 1-2 0V9.5zm1 8.5a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z',
        },
      ],
    ],
  },
  car: {
    mode: 'fill',
    nodes: [
      [
        'path',
        {
          d: 'M5.5 11 7 6.5A2.5 2.5 0 0 1 9.37 5h5.26A2.5 2.5 0 0 1 17 6.5L18.5 11H20a1.5 1.5 0 0 1 1.5 1.5V17a1 1 0 0 1-1 1h-1v1.2a1.3 1.3 0 0 1-2.6 0V18H7.1v1.2a1.3 1.3 0 0 1-2.6 0V18h-1a1 1 0 0 1-1-1v-4.5A1.5 1.5 0 0 1 4 11h1.5zm2.2 0h8.6l-1.1-3.4a.8.8 0 0 0-.76-.6H9.56a.8.8 0 0 0-.76.6L7.7 11zM6.8 15.2a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4zm10.4 0a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4z',
        },
      ],
    ],
  },
  briefcase: {
    mode: 'fill',
    nodes: [
      [
        'path',
        {
          d: 'M9 4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V6h4.5A2.5 2.5 0 0 1 22 8.5v10a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 18.5v-10A2.5 2.5 0 0 1 4.5 6H9V4.5zm1.5 0V6h3V4.5h-3zM2 12.2h20v1.6H2v-1.6z',
        },
      ],
    ],
  },
  medical: {
    mode: 'fill',
    nodes: [
      [
        'path',
        {
          d: 'M10 3h4a1.5 1.5 0 0 1 1.5 1.5v4h4A1.5 1.5 0 0 1 21 10v4a1.5 1.5 0 0 1-1.5 1.5h-4v4A1.5 1.5 0 0 1 14 21h-4a1.5 1.5 0 0 1-1.5-1.5v-4h-4A1.5 1.5 0 0 1 3 14v-4a1.5 1.5 0 0 1 1.5-1.5h4v-4A1.5 1.5 0 0 1 10 3z',
        },
      ],
    ],
  },
  school: {
    mode: 'fill',
    nodes: [
      ['path', { d: 'M12 3 2 8l10 5 8.5-4.25V15h2V8L12 3z' }],
      ['path', { d: 'M6 12v4.3c0 1.5 2.7 3.2 6 3.2s6-1.7 6-3.2V12l-6 3-6-3z' }],
    ],
  },
  cart: {
    mode: 'stroke',
    nodes: [
      ['circle', { cx: '9', cy: '20', r: '1.5', fill: 'currentColor', stroke: 'none' }],
      ['circle', { cx: '18', cy: '20', r: '1.5', fill: 'currentColor', stroke: 'none' }],
      ['path', { d: 'M3 4h2.5l2.2 10.5a1.5 1.5 0 0 0 1.47 1.2h8.66a1.5 1.5 0 0 0 1.46-1.16L21 7.5H6.3' }],
    ],
  },
  tag: {
    mode: 'fill',
    nodes: [
      [
        'path',
        {
          d: 'M3.5 5.5A2 2 0 0 1 5.5 3.5h5.38a2 2 0 0 1 1.41.59l8.12 8.12a2 2 0 0 1 0 2.83l-5.37 5.37a2 2 0 0 1-2.83 0l-8.12-8.12a2 2 0 0 1-.59-1.41V5.5zm4.5 2a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
        },
      ],
    ],
  },
  pin: {
    mode: 'fill',
    nodes: [
      [
        'path',
        {
          d: 'M12 2.5a7 7 0 0 0-7 7c0 4.8 5.6 10.7 6.4 11.5a.85.85 0 0 0 1.2 0c.8-.8 6.4-6.7 6.4-11.5a7 7 0 0 0-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z',
        },
      ],
    ],
  },
  repeat: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M17 2l4 4-4 4' }],
      ['path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' }],
      ['path', { d: 'M7 22l-4-4 4-4' }],
      ['path', { d: 'M21 13v2a4 4 0 0 1-4 4H3' }],
    ],
  },
  trash: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M4 7h16' }],
      ['path', { d: 'M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7' }],
      ['path', { d: 'M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7' }],
      ['path', { d: 'M10 11v6' }],
      ['path', { d: 'M14 11v6' }],
    ],
  },
  copy: {
    mode: 'stroke',
    nodes: [
      ['rect', { x: '9', y: '9', width: '11', height: '11', rx: '2' }],
      ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }],
    ],
  },
  sun: {
    mode: 'stroke',
    nodes: [
      ['circle', { cx: '12', cy: '12', r: '4', fill: 'currentColor' }],
      ['path', { d: 'M12 2.5v2.2' }],
      ['path', { d: 'M12 19.3v2.2' }],
      ['path', { d: 'M4.93 4.93l1.56 1.56' }],
      ['path', { d: 'M17.51 17.51l1.56 1.56' }],
      ['path', { d: 'M2.5 12h2.2' }],
      ['path', { d: 'M19.3 12h2.2' }],
      ['path', { d: 'M4.93 19.07l1.56-1.56' }],
      ['path', { d: 'M17.51 6.49l1.56-1.56' }],
    ],
  },
  moon: {
    mode: 'fill',
    nodes: [
      ['path', { d: 'M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7z' }],
    ],
  },
  check: {
    mode: 'stroke',
    nodes: [['path', { d: 'M4.5 12.5l5 5 10-10' }]],
  },
  x: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M6 6l12 12' }],
      ['path', { d: 'M18 6l-12 12' }],
    ],
  },
  lock: {
    mode: 'fill',
    nodes: [
      ['path', { d: 'M7 10V7.5a5 5 0 0 1 10 0V10h1a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V12a2 2 0 0 1 2-2h1zm2 0h6V7.5a3 3 0 0 0-6 0V10z' }],
    ],
  },
  undo: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M9 14L4 9l5-5' }],
      ['path', { d: 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11' }],
    ],
  },
  upload: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M12 15V4' }],
      ['path', { d: 'M7.5 8.5 12 4l4.5 4.5' }],
      ['path', { d: 'M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3' }],
    ],
  },
  download: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M12 4v11' }],
      ['path', { d: 'M7.5 10.5 12 15l4.5-4.5' }],
      ['path', { d: 'M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3' }],
    ],
  },
  smartphone: {
    mode: 'stroke',
    nodes: [
      ['rect', { x: '6', y: '2.5', width: '12', height: '19', rx: '2.5' }],
      ['path', { d: 'M11 18h2' }],
    ],
  },
  wifiOff: {
    mode: 'stroke',
    nodes: [
      ['path', { d: 'M2 2l20 20' }],
      ['path', { d: 'M8.5 16.5a5 5 0 0 1 7 0' }],
      ['path', { d: 'M5 12.8a10 10 0 0 1 5.17-2.39' }],
      ['path', { d: 'M14.7 10.6a10 10 0 0 1 4.3 2.2' }],
      ['circle', { cx: '12', cy: '19.5', r: '1', fill: 'currentColor', stroke: 'none' }],
    ],
  },
  key: {
    mode: 'stroke',
    nodes: [
      ['circle', { cx: '8', cy: '15', r: '4.5' }],
      ['path', { d: 'M11.3 11.7L20 3' }],
      ['path', { d: 'M16.5 6.5l2.5 2.5' }],
      ['path', { d: 'M19 4l2.2 2.2' }],
    ],
  },
});

const CATEGORY_ICON_MAP = Object.freeze({
  school: 'school',
  medical: 'medical',
  pickup: 'car',
  shopping: 'cart',
  work: 'briefcase',
  event: 'calendar',
  other: 'tag',
});

/**
 * Create a crisp inline SVG icon element via createElementNS (zero innerHTML).
 * @param {string} name
 * @param {{ size?: number, className?: string, strokeWidth?: number, ariaLabel?: string }} [opts]
 * @returns {SVGSVGElement}
 */
export function icon(name, opts = {}) {
  const def = ICON_DEFS[name] || ICON_DEFS.tag;
  const size = Number.isFinite(opts.size) ? opts.size : 16;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('class', opts.className ? `ui-icon ${opts.className}` : 'ui-icon');
  svg.setAttribute('focusable', 'false');

  if (opts.ariaLabel) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', opts.ariaLabel);
  } else {
    svg.setAttribute('aria-hidden', 'true');
  }

  if (def.mode === 'fill') {
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('stroke', 'none');
  } else {
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(opts.strokeWidth || 2.1));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
  }

  for (const [tag, attrs] of def.nodes) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, String(v));
    }
    svg.appendChild(child);
  }

  return svg;
}

/**
 * Return the appropriate system vector icon for a category id.
 * @param {string} categoryId
 * @param {{ size?: number, className?: string }} [opts]
 * @returns {SVGSVGElement}
 */
export function categoryIcon(categoryId, opts = {}) {
  return icon(CATEGORY_ICON_MAP[categoryId] || 'tag', opts);
}
