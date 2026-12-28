/**
 * Lightweight RRULE expansion for Family Shared Calendar.
 * Supports: NONE (empty), DAILY, WEEKLY (incl. BYDAY), MONTHLY, YEARLY
 * with optional INTERVAL, COUNT, UNTIL, EXDATE, and Google Calendar exception overrides/cancellations.
 * Strictly capped to prevent infinite loops on malformed RRULE strings,
 * while fast-forwarding old series so multi-year daily/weekly events never disappear.
 */

import {
  addDays,
  diffDays,
  extractJstDateKey,
  extractJstTime,
  formatDateKey,
  getDayOfWeek,
  getEventDateRange,
  parseDateKey,
  toRfc3339Jst,
} from './dateUtils.js?v=18';

const MAX_INSTANCES_PER_EVENT = 200;
const MAX_STEP_ITERATIONS = 2000;

const BYDAY_TO_DOW = Object.freeze({
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
});

const VALID_FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const ALLOWED_RRULE_KEYS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'WKST', 'BYMONTHDAY', 'BYMONTH']);
const BYDAY_TOKEN_RE = /^([+-]?[1-5])?(SU|MO|TU|WE|TH|FR|SA)$/;

/**
 * Parse a lightweight RRULE string (with or without leading 'RRULE:').
 * Returns null if empty/NONE or invalid.
 * @param {string | null | undefined} rrule
 * @returns {{
 *   freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY',
 *   interval: number,
 *   count: number | null,
 *   untilKey: string | null,
 *   byDay: number[] | null,
 *   raw: string
 * } | null}
 */
export function parseRrule(rrule) {
  if (!rrule || typeof rrule !== 'string') return null;
  const cleaned = rrule.trim().replace(/^RRULE:/i, '');
  if (!cleaned || cleaned.toUpperCase() === 'NONE') return null;
  if (/[\r\n]/.test(cleaned)) return null;

  const parts = cleaned.split(';').filter(Boolean);
  let freq = null;
  let interval = 1;
  let count = null;
  let untilKey = null;
  let byDay = null;
  let byDaySpecs = null;
  let wkst = 1; // RFC 5545 default: MO
  let byMonthDay = null;
  let byMonth = null;

  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) return null;
    const k = part.slice(0, eqIdx).trim().toUpperCase();
    const v = part.slice(eqIdx + 1).trim().toUpperCase();
    if (!v || !ALLOWED_RRULE_KEYS.has(k)) return null;

    if (k === 'FREQ') {
      if (!VALID_FREQS.has(v)) return null;
      freq = v;
    } else if (k === 'INTERVAL') {
      if (!/^\d+$/.test(v)) return null;
      const n = Number.parseInt(v, 10);
      if (!Number.isFinite(n) || n < 1 || n > 366) return null;
      interval = n;
    } else if (k === 'COUNT') {
      if (!/^\d+$/.test(v)) return null;
      const n = Number.parseInt(v, 10);
      if (!Number.isFinite(n) || n < 1) return null;
      count = n;
    } else if (k === 'UNTIL') {
      const mUtc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(v);
      if (mUtc) {
        const d = new Date(`${mUtc[1]}-${mUtc[2]}-${mUtc[3]}T${mUtc[4]}:${mUtc[5]}:${mUtc[6]}Z`);
        if (Number.isNaN(d.getTime())) return null;
        untilKey = formatDateKey(d);
      } else {
        const m1 = /^(\d{4})(\d{2})(\d{2})(?:T\d{6})?$/.exec(v);
        const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
        const m = m1 || m2;
        if (!m) return null;
        const candidate = `${m[1]}-${m[2]}-${m[3]}`;
        try {
          parseDateKey(candidate);
        } catch {
          return null;
        }
        untilKey = candidate;
      }
    } else if (k === 'BYDAY') {
      const tokens = v.split(',').map((t) => t.trim()).filter(Boolean);
      if (tokens.length === 0) return null;
      const dows = [];
      const specs = [];
      for (const tok of tokens) {
        const bm = BYDAY_TOKEN_RE.exec(tok);
        if (!bm) return null;
        const nth = bm[1] ? Number.parseInt(bm[1], 10) : null;
        const dow = BYDAY_TO_DOW[bm[2]];
        dows.push(dow);
        specs.push({ nth, dow });
      }
      byDay = [...new Set(dows)].sort((a, b) => a - b);
      byDaySpecs = specs;
    } else if (k === 'WKST') {
      if (!Object.prototype.hasOwnProperty.call(BYDAY_TO_DOW, v)) return null;
      wkst = BYDAY_TO_DOW[v];
    } else if (k === 'BYMONTHDAY') {
      const tokens = v.split(',').map((t) => t.trim()).filter(Boolean);
      if (tokens.length === 0) return null;
      const mds = [];
      for (const tok of tokens) {
        if (!/^[+-]?\d+$/.test(tok)) return null;
        const n = Number.parseInt(tok, 10);
        if (!Number.isFinite(n) || n === 0 || n < -31 || n > 31) return null;
        mds.push(n);
      }
      byMonthDay = [...new Set(mds)];
    } else if (k === 'BYMONTH') {
      const tokens = v.split(',').map((t) => t.trim()).filter(Boolean);
      if (tokens.length === 0) return null;
      const months = [];
      for (const tok of tokens) {
        if (!/^\d+$/.test(tok)) return null;
        const n = Number.parseInt(tok, 10);
        if (!Number.isFinite(n) || n < 1 || n > 12) return null;
        months.push(n);
      }
      byMonth = [...new Set(months)].sort((a, b) => a - b);
    }
  }

  if (!freq) return null;
  return { freq, interval, count, untilKey, byDay, byDaySpecs, wkst, byMonthDay, byMonth, raw: cleaned };
}

/**
 * Format a human-readable Japanese label for an RRULE string.
 * @param {string | null | undefined} rrule
 * @returns {string}
 */
export function formatRruleLabel(rrule) {
  const parsed = parseRrule(rrule);
  if (!parsed) return '繰り返しなし';
  if (parsed.interval === 1) {
    if (parsed.freq === 'DAILY') return '毎日';
    if (parsed.freq === 'WEEKLY') return '毎週';
    if (parsed.freq === 'MONTHLY') return '毎月';
    if (parsed.freq === 'YEARLY') return '毎年';
  }
  const unit =
    parsed.freq === 'DAILY'
      ? '日'
      : parsed.freq === 'WEEKLY'
        ? '週'
        : parsed.freq === 'MONTHLY'
          ? 'か月'
          : '年';
  return `${parsed.interval}${unit}ごと`;
}

function getNthWeekdayInMonth(year, month, dow, nth) {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (nth > 0) {
    const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    const firstMatchDay = 1 + ((dow - firstDow + 7) % 7);
    const day = firstMatchDay + (nth - 1) * 7;
    if (day > daysInMonth) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const lastDow = new Date(Date.UTC(year, month - 1, daysInMonth)).getUTCDay();
  const lastMatchDay = daysInMonth - ((lastDow - dow + 7) % 7);
  const day = lastMatchDay + (nth + 1) * 7;
  if (day < 1) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function resolveMonthByDayKeys(targetYear, targetMonth, byDaySpecs) {
  const keys = [];
  for (const spec of byDaySpecs) {
    if (spec.nth !== null) {
      const k = getNthWeekdayInMonth(targetYear, targetMonth, spec.dow, spec.nth);
      if (k) keys.push(k);
    } else {
      for (let n = 1; n <= 5; n++) {
        const k = getNthWeekdayInMonth(targetYear, targetMonth, spec.dow, n);
        if (k) keys.push(k);
      }
    }
  }
  return [...new Set(keys)].sort();
}

function resolveMonthDayKeys(targetYear, targetMonth, byMonthDay) {
  const daysInMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const keys = [];
  for (const md of byMonthDay) {
    const day = md > 0 ? md : daysInMonth + 1 + md;
    if (day >= 1 && day <= daysInMonth) {
      keys.push(
        `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      );
    }
  }
  return [...new Set(keys)].sort();
}

function resolveClampedDayInMonth(targetYear, targetMonth, baseDay) {
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(baseDay, lastDay);
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Add months to a 'YYYY-MM-DD' key while clamping day-of-month to the target month's last day
 * (e.g. Jan 31 + 1 month => Feb 28/29).
 */
function addMonthsClamped(baseKey, monthsToAdd) {
  const [y, m, d] = baseKey.split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDay);
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Shift an event to start on targetStartKey while preserving its exact duration (all-day or timed).
 */
function buildInstance(event, targetStartKey) {
  if (event.allDay) {
    const origStartKey = extractJstDateKey(event.start);
    const origEndKey = event.end ? extractJstDateKey(event.end) : addDays(origStartKey, 1);
    const spanDays = Math.max(1, diffDays(origStartKey, origEndKey));
    return {
      ...event,
      id: `${event.id}__${targetStartKey}`,
      masterId: event.id,
      instanceDate: targetStartKey,
      isRecurringInstance: true,
      start: targetStartKey,
      end: addDays(targetStartKey, spanDays),
    };
  }

  const startMs = new Date(event.start).getTime();
  const endMs = new Date(event.end).getTime();
  const durationMs = Number.isFinite(endMs - startMs) && endMs > startMs ? endMs - startMs : 3600000;
  const startTime = extractJstTime(event.start);
  const newStartIso = toRfc3339Jst(targetStartKey, startTime);
  const newEndDate = new Date(new Date(newStartIso).getTime() + durationMs);
  const newEndKey = extractJstDateKey(newEndDate.toISOString());
  const newEndTime = extractJstTime(newEndDate.toISOString());
  const newEndIso = toRfc3339Jst(newEndKey, newEndTime);

  return {
    ...event,
    id: `${event.id}__${targetStartKey}`,
    masterId: event.id,
    instanceDate: targetStartKey,
    isRecurringInstance: true,
    start: newStartIso,
    end: newEndIso,
  };
}

/**
 * Collect date keys suppressed on each master recurring event from:
 * - Exception instances (rescheduled or cancelled) referencing recurringEventId + originalStartTime
 * - Master event's own `exdates` array (EXDATE date keys)
 */
function buildSuppressedDatesMap(events) {
  const map = new Map(); // masterId -> Set<YYYY-MM-DD>
  const addSuppressed = (masterId, dateKey) => {
    if (!masterId || !dateKey) return;
    if (!map.has(masterId)) map.set(masterId, new Set());
    map.get(masterId).add(dateKey);
  };

  for (const ev of events) {
    if (!ev) continue;
    if (ev.recurringEventId && ev.originalStartTime) {
      const origKey = extractJstDateKey(ev.originalStartTime);
      if (origKey) addSuppressed(ev.recurringEventId, origKey);
    }
    if (Array.isArray(ev.exdates)) {
      for (const ex of ev.exdates) {
        const k = extractJstDateKey(ex);
        if (k) addSuppressed(ev.id, k);
      }
    }
  }
  return map;
}

/**
 * Expand recurring events within [rangeStartKey, rangeEndKey] (inclusive YYYY-MM-DD).
 * Non-recurring events (and rescheduled recurring exceptions) are passed through if they overlap the range.
 * Cancelled tombstones (status === 'cancelled') suppress their master occurrence and are never rendered.
 *
 * @param {Array<object>} events
 * @param {string} rangeStartKey
 * @param {string} rangeEndKey
 * @returns {Array<object>}
 */
export function expandRecurringEvents(events, rangeStartKey, rangeEndKey) {
  if (!Array.isArray(events) || !rangeStartKey || !rangeEndKey || rangeEndKey < rangeStartKey) {
    return [];
  }

  const suppressedByMaster = buildSuppressedDatesMap(events);
  const result = [];

  for (const ev of events) {
    if (!ev || ev.status === 'cancelled' || !ev.start) continue;

    const parsed = parseRrule(ev.rrule);
    const { startKey: evStartKey, endKey: evEndKey } = getEventDateRange(ev);
    if (!evStartKey || !evEndKey) continue;

    if (!parsed) {
      if (evEndKey >= rangeStartKey && evStartKey <= rangeEndKey) {
        result.push({
          ...ev,
          instanceDate: evStartKey,
          isRecurringInstance: Boolean(ev.recurringEventId),
          // Standalone Google exception items edit their own exception ID, not the master RRULE
          masterId: ev.id,
        });
      }
      continue;
    }

    if (evStartKey > rangeEndKey) continue;

    const spanInclusiveDays = Math.max(0, diffDays(evStartKey, evEndKey));
    const effectiveUntil =
      parsed.untilKey && parsed.untilKey < rangeEndKey ? parsed.untilKey : rangeEndKey;
    const suppressedSet = suppressedByMaster.get(ev.id);

    let emitted = 0;

    // Fast-forward startStep when no COUNT is set and evStartKey is far before rangeStartKey
    let startStep = 0;
    const lookbackStart = addDays(rangeStartKey, -spanInclusiveDays);
    if (parsed.count === null && evStartKey < lookbackStart) {
      const gapDays = diffDays(evStartKey, lookbackStart);
      if (parsed.freq === 'DAILY') {
        startStep = Math.max(0, Math.floor(gapDays / parsed.interval) - 1);
      } else if (parsed.freq === 'WEEKLY') {
        startStep = Math.max(0, Math.floor(gapDays / (7 * parsed.interval)) - 1);
      } else if (parsed.freq === 'MONTHLY') {
        const [sy, sm] = evStartKey.split('-').map(Number);
        const [ry, rm] = lookbackStart.split('-').map(Number);
        const gapMonths = (ry - sy) * 12 + (rm - sm);
        startStep = Math.max(0, Math.floor(gapMonths / parsed.interval) - 1);
      } else if (parsed.freq === 'YEARLY') {
        const sy = Number(evStartKey.slice(0, 4));
        const ry = Number(lookbackStart.slice(0, 4));
        startStep = Math.max(0, Math.floor((ry - sy) / parsed.interval) - 1);
      }
    }

    let occurrenceCount = 0;

    for (let iter = 0; iter < MAX_STEP_ITERATIONS && emitted < MAX_INSTANCES_PER_EVENT; iter++) {
      const step = startStep + iter;
      let candidateKeys = [];

      if (parsed.freq === 'DAILY') {
        const k = addDays(evStartKey, step * parsed.interval);
        if (k > effectiveUntil) break;
        const monthNum = Number(k.slice(5, 7));
        const dayNum = Number(k.slice(8, 10));
        const matchMonth = !parsed.byMonth || parsed.byMonth.includes(monthNum);
        const matchDay = !parsed.byDay || parsed.byDay.includes(getDayOfWeek(k));
        let matchMonthDay = true;
        if (parsed.byMonthDay) {
          const yNum = Number(k.slice(0, 4));
          const allowed = resolveMonthDayKeys(yNum, monthNum, parsed.byMonthDay);
          matchMonthDay = allowed.includes(k);
        }
        if (matchMonth && matchDay && matchMonthDay) {
          candidateKeys = [k];
        }
      } else if (parsed.freq === 'WEEKLY') {
        const wkst = parsed.wkst;
        if (parsed.byDay && parsed.byDay.length > 0) {
          const baseDow = getDayOfWeek(evStartKey);
          const offsetFromWkst = (baseDow - wkst + 7) % 7;
          const weekStart = addDays(evStartKey, -offsetFromWkst + step * 7 * parsed.interval);
          if (weekStart > effectiveUntil) break;
          const ordered = [...parsed.byDay].sort(
            (a, b) => ((a - wkst + 7) % 7) - ((b - wkst + 7) % 7)
          );
          for (const dow of ordered) {
            const dayOffset = (dow - wkst + 7) % 7;
            const k = addDays(weekStart, dayOffset);
            if (k < evStartKey) continue;
            if (parsed.byMonth && !parsed.byMonth.includes(Number(k.slice(5, 7)))) continue;
            candidateKeys.push(k);
          }
        } else {
          const k = addDays(evStartKey, step * 7 * parsed.interval);
          if (k > effectiveUntil) break;
          if (!parsed.byMonth || parsed.byMonth.includes(Number(k.slice(5, 7)))) {
            candidateKeys = [k];
          }
        }
      } else if (parsed.freq === 'MONTHLY') {
        const [sy, sm] = evStartKey.split('-').map(Number);
        const totalMonths = sy * 12 + (sm - 1) + step * parsed.interval;
        const targetYear = Math.floor(totalMonths / 12);
        const targetMonth = (totalMonths % 12) + 1;
        const monthFirstKey = `${targetYear}-${String(targetMonth).padStart(2, '0')}-01`;
        if (monthFirstKey > effectiveUntil) break;

        if (!parsed.byMonth || parsed.byMonth.includes(targetMonth)) {
          if (parsed.byDaySpecs && parsed.byDaySpecs.length > 0) {
            let keys = resolveMonthByDayKeys(targetYear, targetMonth, parsed.byDaySpecs);
            if (parsed.byMonthDay && parsed.byMonthDay.length > 0) {
              const mdSet = new Set(resolveMonthDayKeys(targetYear, targetMonth, parsed.byMonthDay));
              keys = keys.filter((k) => mdSet.has(k));
            }
            candidateKeys = keys.filter((k) => k >= evStartKey);
          } else if (parsed.byMonthDay && parsed.byMonthDay.length > 0) {
            candidateKeys = resolveMonthDayKeys(targetYear, targetMonth, parsed.byMonthDay).filter(
              (k) => k >= evStartKey
            );
          } else {
            candidateKeys = [addMonthsClamped(evStartKey, step * parsed.interval)];
          }
        }
      } else if (parsed.freq === 'YEARLY') {
        const [sy, sm, sd] = evStartKey.split('-').map(Number);
        const targetYear = sy + step * parsed.interval;
        if (`${targetYear}-01-01` > effectiveUntil) break;

        const targetMonths = parsed.byMonth && parsed.byMonth.length > 0 ? parsed.byMonth : [sm];
        const collected = [];
        for (const targetMonth of targetMonths) {
          if (parsed.byDaySpecs && parsed.byDaySpecs.length > 0) {
            let keys = resolveMonthByDayKeys(targetYear, targetMonth, parsed.byDaySpecs);
            if (parsed.byMonthDay && parsed.byMonthDay.length > 0) {
              const mdSet = new Set(resolveMonthDayKeys(targetYear, targetMonth, parsed.byMonthDay));
              keys = keys.filter((k) => mdSet.has(k));
            }
            collected.push(...keys);
          } else if (parsed.byMonthDay && parsed.byMonthDay.length > 0) {
            collected.push(...resolveMonthDayKeys(targetYear, targetMonth, parsed.byMonthDay));
          } else {
            collected.push(resolveClampedDayInMonth(targetYear, targetMonth, sd));
          }
        }
        candidateKeys = [...new Set(collected)].filter((k) => k >= evStartKey).sort();
      }

      if (candidateKeys.length === 0) continue;
      if (candidateKeys[0] > effectiveUntil) break;

      let hitLimit = false;
      for (const currentKey of candidateKeys) {
        if (currentKey > effectiveUntil) {
          hitLimit = true;
          break;
        }
        occurrenceCount += 1;
        if (parsed.count !== null && occurrenceCount > parsed.count) {
          hitLimit = true;
          break;
        }
        if (emitted >= MAX_INSTANCES_PER_EVENT) {
          hitLimit = true;
          break;
        }
        if (suppressedSet && suppressedSet.has(currentKey)) {
          continue;
        }

        const currentEndKey = addDays(currentKey, spanInclusiveDays);
        if (currentEndKey >= rangeStartKey && currentKey <= rangeEndKey) {
          result.push(buildInstance(ev, currentKey));
          emitted += 1;
        }
      }
      if (hitLimit) break;
    }
  }

  return result;
}
