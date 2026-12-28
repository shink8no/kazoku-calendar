/**
 * LocalDemoProvider: 100% local, zero-network CalendarProvider backed by IndexedDB
 * ('demo_events' store in js/storage.js, strictly isolated from Google Calendar cache).
 * Supports serialized CRUD, undo stack, demo data reset, and strictly validated JSON export/import.
 */

import * as defaultStorage from '../storage.js?v=15';
import { createDemoSeedEvents, CATEGORIES } from './demoSeedData.js?v=15';
import {
  extractJstDateKey,
  extractJstTime,
  getEventDateRange,
  getTodayJstKey,
  parseDateKey,
  toRfc3339Jst,
} from '../dateUtils.js?v=15';
import { parseRrule } from '../recurrence.js?v=15';

const VALID_MEMBER_IDS = new Set(['memberA', 'memberB', 'memberC']);
const VALID_CATEGORIES = new Set(CATEGORIES.map((c) => c.id));
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const SAFE_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

const MAX_UNDO_STEPS = 25;
const MAX_IMPORT_EVENTS = 1000;
const MAX_IMPORT_BYTES = 2 * 1024 * 1024; // 2 MB
const MIN_YEAR = 1970;
const MAX_YEAR = 2100;

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
// Strip ASCII control chars (except \n and \t) and Unicode BiDi override chars
const UNSAFE_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u202A-\u202E\u2066-\u2069]/g;

function sanitizeText(val, maxLen = 200) {
  if (typeof val !== 'string') return '';
  return Array.from(val.replace(UNSAFE_CHARS_RE, '').trim()).slice(0, maxLen).join('');
}

function assertValidIsoDateTimeLiteral(isoStr, label) {
  const m = ISO_DATETIME_RE.exec(isoStr);
  if (!m) {
    throw new Error(`${label}の日時形式が不正です`);
  }
  assertValidCalendarDateKey(m[1], label);
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  const ss = m[4] !== undefined ? Number(m[4]) : 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
    throw new Error(`${label}の時刻が不正です`);
  }
  if (m[5]) {
    const tzH = Number(m[6]);
    const tzM = Number(m[7]);
    if (tzH < 0 || tzH > 23 || tzM < 0 || tzM > 59) {
      throw new Error(`${label}のタイムゾーンオフセットが不正です`);
    }
  }
}

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `local_${crypto.randomUUID()}`;
  }
  return `local_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function assertValidCalendarDateKey(key, label) {
  const m = DATE_KEY_RE.exec(key);
  if (!m) {
    throw new Error(`${label}の日付形式が不正です (YYYY-MM-DD)`);
  }
  const year = Number(m[1]);
  if (year < MIN_YEAR || year > MAX_YEAR) {
    throw new Error(`${label}の年は ${MIN_YEAR}〜${MAX_YEAR} の範囲で指定してください`);
  }
  try {
    parseDateKey(key);
  } catch {
    throw new Error(`${label}に存在しない日付が指定されています (${key})`);
  }
}

function isSafePreservedId(id) {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (!SAFE_ID_RE.test(trimmed)) return false;
  if (FORBIDDEN_IDS.has(trimmed)) return false;
  if (trimmed.startsWith('pending_')) return false;
  if (trimmed.includes('__')) return false;
  return true;
}

/**
 * Validate, canonicalize, and sanitize an incoming event object. Throws an Error if invalid.
 * @param {object} raw
 * @param {object} [opts]
 * @returns {object}
 */
export function validateAndSanitizeEvent(raw, opts = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('イベントデータが不正です');
  }

  const title = sanitizeText(raw.title, 120);
  if (!title) {
    throw new Error('タイトルを入力してください');
  }

  const allDay = Boolean(raw.allDay);
  let start = typeof raw.start === 'string' ? raw.start.trim() : '';
  let end = typeof raw.end === 'string' ? raw.end.trim() : '';

  if (allDay) {
    assertValidCalendarDateKey(start, '開始日');
    assertValidCalendarDateKey(end, '終了日');
    if (end <= start) {
      throw new Error('終了日は開始日より後の日付にしてください');
    }
  } else {
    assertValidIsoDateTimeLiteral(start, '開始日時');
    assertValidIsoDateTimeLiteral(end, '終了日時');
    const startMs = new Date(start).getTime();
    const endMs = new Date(end).getTime();
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      throw new Error('日時が不正です');
    }
    if (endMs <= startMs) {
      throw new Error('終了時刻は開始時刻より後にしてください');
    }
    // Canonicalize timed timestamps to Asia/Tokyo (+09:00) for consistent chronological sorting
    const startKey = extractJstDateKey(start);
    const endKey = extractJstDateKey(end);
    assertValidCalendarDateKey(startKey, '開始日時');
    assertValidCalendarDateKey(endKey, '終了日時');
    start = toRfc3339Jst(startKey, extractJstTime(start));
    end = toRfc3339Jst(endKey, extractJstTime(end));
    // Re-check after minute-precision canonicalization so sub-minute events cannot collapse to 0-duration
    if (new Date(end).getTime() <= new Date(start).getTime()) {
      throw new Error('終了時刻は開始時刻より1分以上後にしてください');
    }
  }

  const rawMembers = Array.isArray(raw.memberIds) ? raw.memberIds : ['memberA', 'memberB', 'memberC'];
  const memberIds = [...new Set(rawMembers.filter((m) => VALID_MEMBER_IDS.has(m)))];
  if (memberIds.length === 0) {
    memberIds.push('memberA', 'memberB', 'memberC');
  }

  const category = VALID_CATEGORIES.has(raw.category) ? raw.category : 'other';

  let rrule = '';
  if (raw.rrule !== undefined && raw.rrule !== null && String(raw.rrule).trim() !== '') {
    const rawRruleStr = String(raw.rrule).trim().slice(0, 120);
    if (rawRruleStr.toUpperCase() !== 'NONE') {
      const parsedRrule = parseRrule(rawRruleStr);
      if (!parsedRrule) {
        throw new Error(`繰り返しルール (RRULE) が不正です: ${rawRruleStr}`);
      }
      rrule = parsedRrule.raw;
    }
  }

  const id = opts.preserveId && isSafePreservedId(raw.id)
    ? raw.id.trim()
    : generateId();

  const sanitizedEvent = {
    id,
    title,
    start,
    end,
    allDay,
    memberIds,
    category,
    location: sanitizeText(raw.location, 160),
    description: sanitizeText(raw.description, 1000),
    rrule,
    etag: typeof raw.etag === 'string' ? sanitizeText(raw.etag, 120) : `"local-${Date.now()}"`,
    syncStatus: 'synced',
    updatedAt:
      typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt))
        ? raw.updatedAt
        : new Date().toISOString(),
  };

  if (rrule) {
    if (Array.isArray(raw.exdates) && raw.exdates.length > 0) {
      const validExdates = [];
      for (const ex of raw.exdates) {
        if (typeof ex === 'string' && DATE_KEY_RE.test(ex.trim())) {
          const trimmed = ex.trim();
          try {
            parseDateKey(trimmed);
            validExdates.push(trimmed);
          } catch {
            // ignore invalid exdate
          }
        }
      }
      if (validExdates.length > 0) sanitizedEvent.exdates = [...new Set(validExdates)];
    }
    if (Array.isArray(raw.exdateLines) && raw.exdateLines.length > 0) {
      const validLines = raw.exdateLines
        .filter((l) => typeof l === 'string' && /^EXDATE(?:[;:][^\r\n]+)$/i.test(l.trim()))
        .map((l) => sanitizeText(l, 200));
      if (validLines.length > 0) sanitizedEvent.exdateLines = validLines;
    }
  }

  return sanitizedEvent;
}

export class LocalDemoProvider {
  /**
   * @param {{ storage?: typeof defaultStorage, anchorDateKey?: string }} [options]
   */
  constructor(options = {}) {
    this.mode = 'local-demo';
    this.storage = options.storage || defaultStorage;
    this.anchorDateKey = options.anchorDateKey || null;
    this._undoStack = [];
    this._initialized = false;
    this._mutex = Promise.resolve();
  }

  /**
   * Serialize mutating operations so rapid double-taps cannot interleave IndexedDB transactions.
   */
  _enqueue(fn) {
    const run = this._mutex.then(fn, fn);
    this._mutex = run.then(() => {}, () => {});
    return run;
  }

  // Use dedicated demo_events store when available (backward compatible with custom test mocks)
  _getAll() {
    return typeof this.storage.getAllDemoEvents === 'function'
      ? this.storage.getAllDemoEvents()
      : this.storage.getAllEvents();
  }

  _putOne(ev) {
    return typeof this.storage.putDemoEvent === 'function'
      ? this.storage.putDemoEvent(ev)
      : this.storage.putEvent(ev);
  }

  _putMany(evs) {
    return typeof this.storage.putDemoEvents === 'function'
      ? this.storage.putDemoEvents(evs)
      : this.storage.putEvents(evs);
  }

  _deleteOne(id) {
    return typeof this.storage.deleteDemoEventRecord === 'function'
      ? this.storage.deleteDemoEventRecord(id)
      : this.storage.deleteEventRecord(id);
  }

  async _replaceAll(evs) {
    if (typeof this.storage.replaceAllDemoEvents === 'function') {
      await this.storage.replaceAllDemoEvents(evs);
      return;
    }
    if (typeof this.storage.clearAllDemoEvents === 'function') {
      await this.storage.clearAllDemoEvents();
      if (evs.length > 0) await this.storage.putDemoEvents(evs);
      return;
    }
    await this.storage.clearAllEvents();
    if (evs.length > 0) await this.storage.putEvents(evs);
  }

  getAuthState() {
    return {
      mode: this.mode,
      status: 'ready',
    };
  }

  async _ensureSeeded() {
    if (this._initialized) return;
    const seeded = await this.storage.getMeta('demoSeeded');
    const existing = await this._getAll();
    if (!seeded && existing.length === 0) {
      const seed = createDemoSeedEvents(this.anchorDateKey || getTodayJstKey());
      await this._putMany(seed);
      await this.storage.setMeta('demoSeeded', true);
    }
    this._initialized = true;
  }

  async _pushUndoSnapshot() {
    const current = await this._getAll();
    this._undoStack.push(JSON.parse(JSON.stringify(current)));
    if (this._undoStack.length > MAX_UNDO_STEPS) {
      this._undoStack.shift();
    }
  }

  canUndo() {
    return this._undoStack.length > 0;
  }

  /**
   * Clear in-memory undo stack & re-seed flag (called on full local data wipe).
   */
  clearUndoHistory() {
    this._undoStack = [];
    this._initialized = false;
  }

  undoLastChange() {
    return this._enqueue(async () => {
      if (this._undoStack.length === 0) return false;
      const snapshot = this._undoStack.pop();
      await this._replaceAll(snapshot);
      return true;
    });
  }

  /**
   * List events overlapping optional range { timeMin, timeMax }.
   * Recurring events are returned as master events (caller expands via recurrence.js).
   * @param {{ timeMin?: string, timeMax?: string }} [range]
   * @returns {Promise<Array<object>>}
   */
  async listEvents(range) {
    await this._ensureSeeded();
    const all = await this._getAll();
    if (!range || (!range.timeMin && !range.timeMax)) {
      return all;
    }
    const minKey = range.timeMin ? extractJstDateKey(range.timeMin) : '0000-01-01';
    const maxKey = range.timeMax ? extractJstDateKey(range.timeMax) : '9999-12-31';

    return all.filter((ev) => {
      if (ev.rrule) {
        const { startKey } = getEventDateRange(ev);
        return startKey <= maxKey;
      }
      const { startKey, endKey } = getEventDateRange(ev);
      return endKey >= minKey && startKey <= maxKey;
    });
  }

  async sync(range) {
    const events = await this.listEvents(range);
    return { events, fullSync: true };
  }

  createEvent(input) {
    return this._enqueue(async () => {
      await this._ensureSeeded();
      await this._pushUndoSnapshot();
      const ev = validateAndSanitizeEvent(input, { preserveId: false });
      ev.updatedAt = new Date().toISOString();
      ev.etag = `"local-${Date.now()}-1"`;
      await this._putOne(ev);
      return ev;
    });
  }

  updateEvent(id, patch) {
    return this._enqueue(async () => {
      await this._ensureSeeded();
      const all = await this._getAll();
      const existing = all.find((e) => e.id === id);
      if (!existing) {
        throw new Error(`予定が見つかりません: ${id}`);
      }
      await this._pushUndoSnapshot();
      const merged = {
        ...existing,
        ...patch,
        id: existing.id,
        updatedAt: new Date().toISOString(),
        etag: `"local-${Date.now()}"`,
      };
      const sanitized = validateAndSanitizeEvent(merged, { preserveId: true });
      await this._putOne(sanitized);
      return sanitized;
    });
  }

  deleteEvent(id) {
    return this._enqueue(async () => {
      await this._ensureSeeded();
      const all = await this._getAll();
      const exists = all.some((e) => e.id === id);
      if (!exists) return;
      await this._pushUndoSnapshot();
      await this._deleteOne(id);
    });
  }

  resetDemoData(anchorDateKey) {
    return this._enqueue(async () => {
      await this._ensureSeeded();
      await this._pushUndoSnapshot();
      const seed = createDemoSeedEvents(anchorDateKey || this.anchorDateKey || getTodayJstKey());
      await this._replaceAll(seed);
      await this.storage.setMeta('demoSeeded', true);
      return seed;
    });
  }

  async exportJson() {
    await this._ensureSeeded();
    const events = await this._getAll();
    const payload = {
      schema: 'family-calendar-v1',
      exportedAt: new Date().toISOString(),
      events,
    };
    return JSON.stringify(payload, null, 2);
  }

  /**
   * Strictly validate & import JSON backup (accepts JSON string or parsed object).
   * Enforces 2MB size limit before JSON.parse, checks prototype-pollution safety,
   * validates calendar dates/RRULEs, and replaces demo events atomically (undoable).
   * @param {string | object} jsonInput
   * @returns {Promise<{ importedCount: number }>}
   */
  importJson(jsonInput) {
    return this._enqueue(async () => {
      let parsed;
      if (typeof jsonInput === 'string') {
        const byteLen =
          typeof TextEncoder !== 'undefined'
            ? new TextEncoder().encode(jsonInput).byteLength
            : jsonInput.length * 2;
        if (byteLen > MAX_IMPORT_BYTES) {
          throw new Error('インポートファイルが大きすぎます（上限2MB）');
        }
        try {
          parsed = JSON.parse(jsonInput);
        } catch {
          throw new Error('JSONの形式が正しくありません');
        }
      } else if (jsonInput && typeof jsonInput === 'object') {
        parsed = jsonInput;
      } else {
        throw new Error('インポートデータが不正です');
      }

      let rawEvents;
      if (Array.isArray(parsed)) {
        rawEvents = parsed;
      } else if (parsed && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'events')) {
        if (
          Object.prototype.hasOwnProperty.call(parsed, 'schema') &&
          parsed.schema !== 'family-calendar-v1'
        ) {
          throw new Error(`未対応のスキーマ形式です: ${String(parsed.schema)}`);
        }
        rawEvents = parsed.events;
      } else {
        throw new Error('events配列が見つかりません');
      }

      if (!Array.isArray(rawEvents)) {
        throw new Error('events配列が見つかりません');
      }
      if (rawEvents.length > MAX_IMPORT_EVENTS) {
        throw new Error(`インポート件数が上限(${MAX_IMPORT_EVENTS}件)を超えています`);
      }

      const seenIds = new Set();
      const validated = [];
      for (let i = 0; i < rawEvents.length; i++) {
        const ev = validateAndSanitizeEvent(rawEvents[i], { preserveId: true });
        if (seenIds.has(ev.id)) {
          ev.id = generateId();
        }
        seenIds.add(ev.id);
        validated.push(ev);
      }

      await this._ensureSeeded();
      await this._pushUndoSnapshot();
      await this._replaceAll(validated);
      await this.storage.setMeta('demoSeeded', true);
      return { importedCount: validated.length };
    });
  }
}
