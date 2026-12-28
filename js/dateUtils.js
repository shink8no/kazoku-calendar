/**
 * Asia/Tokyo (+09:00) safe date utilities.
 * Never relies on UTC Date#toISOString().slice(0, 10) for JST calendar dates.
 */

const JST_TIMEZONE = 'Asia/Tokyo';
const JST_OFFSET = '+09:00';
const WEEKDAY_JA = ['日', '月', '火', '水', '木', '金', '土'];
const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Format a Date instance into 'YYYY-MM-DD' in Asia/Tokyo timezone.
 * @param {Date} date
 * @returns {string}
 */
export function formatDateKey(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw new RangeError('Invalid date passed to formatDateKey');
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: JST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

/**
 * Get today's 'YYYY-MM-DD' date key in Asia/Tokyo timezone.
 * @param {Date} [now=new Date()]
 * @returns {string}
 */
export function getTodayJstKey(now = new Date()) {
  return formatDateKey(now);
}

/**
 * Parse a 'YYYY-MM-DD' date key into a Date representing midnight JST (00:00:00+09:00).
 * @param {string} key
 * @returns {Date}
 */
export function parseDateKey(key) {
  const m = typeof key === 'string' ? DATE_KEY_RE.exec(key.trim()) : null;
  if (!m) {
    throw new RangeError(`Invalid date key: ${key}`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00${JST_OFFSET}`);
  // Validate calendar rollover (e.g. 2026-02-31)
  if (Number.isNaN(d.getTime()) || formatDateKey(d) !== `${pad2(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`) {
    throw new RangeError(`Non-existent calendar date: ${key}`);
  }
  return d;
}

/**
 * Return the day of week (0=Sun .. 6=Sat) for a 'YYYY-MM-DD' date key.
 * Computed in pure UTC calendar arithmetic so local machine TZ cannot interfere.
 * @param {string} key
 * @returns {number}
 */
export function getDayOfWeek(key) {
  const m = DATE_KEY_RE.exec(key);
  if (!m) throw new RangeError(`Invalid date key: ${key}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}

/**
 * Add n days (positive or negative) to a 'YYYY-MM-DD' date key.
 * Uses UTC calendar arithmetic to avoid DST/TZ issues completely.
 * @param {string} key
 * @param {number} n
 * @returns {string}
 */
export function addDays(key, n) {
  const m = DATE_KEY_RE.exec(key);
  if (!m) throw new RangeError(`Invalid date key: ${key}`);
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(n)));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/**
 * Return difference in whole calendar days (keyB - keyA).
 * @param {string} keyA
 * @param {string} keyB
 * @returns {number}
 */
export function diffDays(keyA, keyB) {
  const a = DATE_KEY_RE.exec(keyA);
  const b = DATE_KEY_RE.exec(keyB);
  if (!a || !b) throw new RangeError(`Invalid date keys: ${keyA}, ${keyB}`);
  const msA = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const msB = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((msB - msA) / 86400000);
}

/**
 * Return 42 'YYYY-MM-DD' date keys (6 rows x 7 cols) for a month calendar grid.
 * @param {number} year - e.g. 2026
 * @param {number} month - 1-indexed (1=Jan .. 12=Dec)
 * @param {0 | 1} [weekStart=0] - 0=Sunday, 1=Monday
 * @returns {string[]}
 */
export function getMonthGrid(year, month, weekStart = 0) {
  const firstKey = `${year}-${pad2(month)}-01`;
  const firstDow = getDayOfWeek(firstKey); // 0=Sun..6=Sat
  const offset = (firstDow - weekStart + 7) % 7;
  const gridStart = addDays(firstKey, -offset);
  const keys = [];
  for (let i = 0; i < 42; i++) {
    keys.push(addDays(gridStart, i));
  }
  return keys;
}

/**
 * Format Japanese month header, e.g. "2026年12月".
 * @param {number} year
 * @param {number} month - 1-indexed (1..12)
 * @returns {string}
 */
export function formatJapaneseMonth(year, month) {
  return `${year}年${month}月`;
}

/**
 * Format Japanese day header, e.g. "12月27日（日）".
 * @param {string} dateKey
 * @returns {string}
 */
export function formatJapaneseDayHeader(dateKey) {
  const m = DATE_KEY_RE.exec(dateKey);
  if (!m) return dateKey;
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dow = getDayOfWeek(dateKey);
  return `${month}月${day}日（${WEEKDAY_JA[dow]}）`;
}

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Format compact English month header, e.g. 'Dec 2026'.
 */
export function formatShortEnMonth(year, month) {
  const label = MONTHS_EN[(Number(month) || 1) - 1] || String(month);
  return `${label} ${year}`;
}

/**
 * Format compact English day header, e.g. 'Mon, Dec 28' (or "Mon, Jan 2 '27" when year differs).
 */
export function formatShortEnDayHeader(dateKey, currentYearStr = '') {
  const m = DATE_KEY_RE.exec(dateKey);
  if (!m) return dateKey;
  const year = m[1];
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dow = getDayOfWeek(dateKey);
  const monLabel = MONTHS_EN[month - 1] || String(month);
  const base = `${WEEKDAYS_EN[dow]}, ${monLabel} ${day}`;
  if (currentYearStr && year !== currentYearStr) {
    return `${base} '${year.slice(2)}`;
  }
  return base;
}

/**
 * Format compact English date range for Timeline header, e.g. 'Dec 28–30' or 'Dec 30–Jan 1'.
 */
export function formatShortEnRange(startKey, endKey, currentYearStr = '') {
  const sm = DATE_KEY_RE.exec(startKey);
  const em = DATE_KEY_RE.exec(endKey);
  if (!sm || !em) return `${startKey}–${endKey}`;
  const sY = sm[1];
  const eY = em[1];
  const sMon = MONTHS_EN[Number(sm[2]) - 1];
  const eMon = MONTHS_EN[Number(em[2]) - 1];
  const sD = Number(sm[3]);
  const eD = Number(em[3]);

  if (sY !== eY) {
    return `${sMon} ${sD}–${eMon} ${eD}`;
  }
  const rangeStr = sm[2] === em[2] ? `${sMon} ${sD}–${eD}` : `${sMon} ${sD}–${eMon} ${eD}`;
  if (currentYearStr && sY !== currentYearStr) {
    return `${rangeStr} '${sY.slice(2)}`;
  }
  return rangeStr;
}

/**
 * Extract JST 'HH:MM' from an RFC3339 datetime string.
 * @param {string} isoStr
 * @returns {string}
 */
export function extractJstTime(isoStr) {
  if (!isoStr || typeof isoStr !== 'string') return '00:00';
  // Fast path if already +09:00
  const m = /T(\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?\+09:00$/.exec(isoStr);
  if (m) return `${m[1]}:${m[2]}`;
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '00:00';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: JST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  let hh = '00';
  let mm = '00';
  for (const p of parts) {
    if (p.type === 'hour') hh = p.value === '24' ? '00' : p.value;
    if (p.type === 'minute') mm = p.value;
  }
  return `${hh}:${mm}`;
}

/**
 * Extract JST 'YYYY-MM-DD' from either a date key or an RFC3339 timestamp.
 * Safely returns '' on invalid/unparseable inputs instead of throwing.
 * @param {string} value
 * @returns {string}
 */
export function extractJstDateKey(value) {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (DATE_KEY_RE.test(trimmed)) return trimmed;
  const m = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?\+09:00$/.exec(trimmed);
  if (m) return m[1];
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return formatDateKey(d);
  } catch {
    return '';
  }
}

/**
 * Format an event's time range for UI display, e.g. "終日" or "09:00〜10:30".
 * @param {object} event
 * @returns {string}
 */
export function formatTimeRange(event) {
  if (!event) return '';
  if (event.allDay) return '終日';
  const startTime = extractJstTime(event.start);
  const endTime = extractJstTime(event.end);
  return `${startTime}〜${endTime}`;
}

/**
 * Convert a JST dateKey ('YYYY-MM-DD') and time ('HH:MM' or 'HH:MM:SS') into RFC3339 '+09:00'.
 * Validates calendar date via parseDateKey and enforces 00:00:00..23:59:59.
 * @param {string} dateKey
 * @param {string} timeStr
 * @returns {string}
 */
export function toRfc3339Jst(dateKey, timeStr = '00:00') {
  parseDateKey(dateKey);
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(timeStr).trim());
  if (!t) {
    throw new RangeError(`Invalid time string: ${timeStr}`);
  }
  const hNum = Number(t[1]);
  const mNum = Number(t[2]);
  const sNum = t[3] ? Number(t[3]) : 0;
  if (hNum < 0 || hNum > 23 || mNum < 0 || mNum > 59 || sNum < 0 || sNum > 59) {
    throw new RangeError(`Out-of-range time string: ${timeStr}`);
  }
  return `${dateKey}T${pad2(hNum)}:${pad2(mNum)}:${pad2(sNum)}${JST_OFFSET}`;
}

/**
 * Return inclusive startKey and inclusive endKey for an event in JST.
 * Properly handles Google Calendar's EXCLUSIVE end.date for all-day events!
 * Also handles timed events ending exactly at 00:00 of the next day (inclusive end = previous day).
 * @param {object} event
 * @returns {{ startKey: string, endKey: string }}
 */
export function getEventDateRange(event) {
  if (!event || !event.start) {
    return { startKey: '', endKey: '' };
  }
  if (event.allDay) {
    const startKey = extractJstDateKey(event.start);
    const rawEndKey = event.end ? extractJstDateKey(event.end) : addDays(startKey, 1);
    // All-day end is EXCLUSIVE (e.g. start='2026-12-27', end='2026-12-28' => inclusive endKey='2026-12-27')
    const inclusiveEnd = rawEndKey > startKey ? addDays(rawEndKey, -1) : startKey;
    return { startKey, endKey: inclusiveEnd };
  }

  const startKey = extractJstDateKey(event.start);
  if (!event.end) {
    return { startKey, endKey: startKey };
  }
  const endDateKey = extractJstDateKey(event.end);
  const endTime = extractJstTime(event.end);
  // If a timed event ends exactly at 00:00 on a later day (e.g. 22:00 -> next day 00:00),
  // it does not spill visually into the next day.
  if (endDateKey > startKey && endTime === '00:00') {
    return { startKey, endKey: addDays(endDateKey, -1) };
  }
  return { startKey, endKey: endDateKey >= startKey ? endDateKey : startKey };
}

/**
 * Check if an event occurs on the given JST 'YYYY-MM-DD' dateKey.
 * @param {object} event
 * @param {string} dateKey
 * @returns {boolean}
 */
export function eventOccursOnDate(event, dateKey) {
  if (!event || !dateKey) return false;
  const { startKey, endKey } = getEventDateRange(event);
  if (!startKey || !endKey) return false;
  return dateKey >= startKey && dateKey <= endKey;
}

/**
 * Return minutes from midnight (0..1440) for a timed event clamped to a specific JST dateKey.
 * Useful for timeline positioning and conflict detection on a given day.
 * @param {object} event
 * @param {string} dateKey
 * @returns {{ startMin: number, endMin: number } | null}
 */
export function getTimedEventMinutesOnDate(event, dateKey) {
  if (!event || event.allDay) return null;
  if (!eventOccursOnDate(event, dateKey)) return null;

  const dayStartMs = new Date(`${dateKey}T00:00:00${JST_OFFSET}`).getTime();
  const dayEndMs = dayStartMs + 24 * 60 * 60 * 1000;
  const evStartMs = new Date(event.start).getTime();
  const evEndMs = new Date(event.end).getTime();
  if (Number.isNaN(evStartMs) || Number.isNaN(evEndMs)) return null;

  const clampedStart = Math.max(evStartMs, dayStartMs);
  const clampedEnd = Math.min(evEndMs, dayEndMs);
  if (clampedEnd <= clampedStart) return null;

  return {
    startMin: Math.round((clampedStart - dayStartMs) / 60000),
    endMin: Math.round((clampedEnd - dayStartMs) / 60000),
  };
}
