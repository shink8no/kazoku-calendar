/**
 * GoogleCalendarProvider: Real Google Calendar API v3 + GIS Token Client implementation.
 *
 * Design:
 * - Option A: 1 shared family calendar + extendedProperties.shared { members, category, v: '1' } + colorId
 * - In-memory-only OAuth access token (NEVER persisted to localStorage or IndexedDB)
 * - Minimal scopes: calendar.events + calendar.calendarlist.readonly
 * - Handles 410 Gone (full resync), 412 Precondition Failed (ConflictError), 401 (expired),
 *   403/429 exponential backoff with jitter & Retry-After, PATCH union nullification,
 *   calendar-switch isolation, recurring exception tombstones, and sign-out privacy wipe.
 */

import * as defaultStorage from '../storage.js?v=19';
import { addDays, formatDateKey } from '../dateUtils.js?v=19';
import { CATEGORIES, DEFAULT_MEMBERS } from './demoSeedData.js?v=19';

export const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';
export const GOOGLE_OAUTH_SCOPES =
  'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly';

const CLIENT_ID_RE = /^[0-9]+-[a-z0-9_.-]+\.apps\.googleusercontent\.com$/i;
const ALL_MEMBERS = ['memberA', 'memberB', 'memberC'];
const VALID_MEMBER_SET = new Set(ALL_MEMBERS);
const VALID_CATEGORY_SET = new Set(CATEGORIES.map((c) => c.id));
const MAX_EXTENDED_PROP_VALUE_LEN = 1024;
const SIGN_IN_TIMEOUT_MS = 120000;

// Google Calendar event colorId mapping (1..11)
const MEMBER_COLOR_ID = {
  memberA: '9', // Blueberry
  memberB: '6', // Tangerine
  memberC: '10', // Basil
  all: '3', // Grape
};

/**
 * Typed error thrown on HTTP 412 Precondition Failed (ETag mismatch).
 */
export class ConflictError extends Error {
  /**
   * @param {string} message
   * @param {object | null} [latestEvent=null]
   */
  constructor(message = '他のメンバーによって予定が更新されました', latestEvent = null) {
    super(message);
    this.name = 'ConflictError';
    this.status = 412;
    this.latestEvent = latestEvent;
  }
}

/**
 * Typed error thrown on HTTP 401 Unauthorized (token expired/revoked).
 */
export class AuthExpiredError extends Error {
  constructor(message = 'Googleの認証期限が切れました。再接続してください。') {
    super(message);
    this.name = 'AuthExpiredError';
    this.status = 401;
  }
}

/**
 * Pure mapper: FamilyEvent input -> Google Calendar API v3 event payload.
 * When `options.forPatch` is true, explicitly nullifies the opposite start/end union field
 * (`dateTime: null` or `date: null`) so toggling All-Day <-> Timed succeeds via HTTP PATCH.
 *
 * @param {object} eventInput
 * @param {{ forPatch?: boolean }} [options]
 * @returns {object}
 */
export function toGoogleEvent(eventInput, options = {}) {
  const forPatch = Boolean(options.forPatch);
  const memberIds = Array.isArray(eventInput.memberIds)
    ? [...new Set(eventInput.memberIds.filter((m) => VALID_MEMBER_SET.has(m)))]
    : [...ALL_MEMBERS];
  const effectiveMembers = memberIds.length > 0 ? memberIds : [...ALL_MEMBERS];
  const isAll = effectiveMembers.length === ALL_MEMBERS.length;

  const colorId = isAll
    ? MEMBER_COLOR_ID.all
    : effectiveMembers.length === 1
      ? MEMBER_COLOR_ID[effectiveMembers[0]] || MEMBER_COLOR_ID.all
      : MEMBER_COLOR_ID.all;

  const safeCategory = VALID_CATEGORY_SET.has(eventInput.category)
    ? eventInput.category
    : 'other';

  const sliceCp = (val, max) => Array.from(String(val || '')).slice(0, max).join('');
  const body = {
    summary: sliceCp(eventInput.title, 1024),
    location: sliceCp(eventInput.location, 1024),
    description: sliceCp(eventInput.description, 8192),
    colorId,
    extendedProperties: {
      shared: {
        members: (isAll ? 'ALL' : effectiveMembers.join(',')).slice(0, MAX_EXTENDED_PROP_VALUE_LEN),
        category: safeCategory.slice(0, MAX_EXTENDED_PROP_VALUE_LEN),
        v: '1',
      },
    },
  };

  if (eventInput.allDay) {
    body.start = forPatch
      ? { date: eventInput.start, dateTime: null, timeZone: null }
      : { date: eventInput.start };
    body.end = forPatch
      ? { date: eventInput.end, dateTime: null, timeZone: null }
      : { date: eventInput.end };
  } else {
    body.start = forPatch
      ? { dateTime: eventInput.start, timeZone: 'Asia/Tokyo', date: null }
      : { dateTime: eventInput.start, timeZone: 'Asia/Tokyo' };
    body.end = forPatch
      ? { dateTime: eventInput.end, timeZone: 'Asia/Tokyo', date: null }
      : { dateTime: eventInput.end, timeZone: 'Asia/Tokyo' };
  }

  // Preserve EXDATE lines alongside RRULE if present
  const exdateLines = Array.isArray(eventInput.exdateLines)
    ? eventInput.exdateLines.filter((l) => typeof l === 'string' && /^EXDATE/i.test(l))
    : [];

  if (eventInput.rrule && typeof eventInput.rrule === 'string' && eventInput.rrule.trim()) {
    const clean = eventInput.rrule.trim().replace(/^RRULE:/i, '');
    body.recurrence = [`RRULE:${clean}`, ...exdateLines];
  } else if (eventInput.rrule === '') {
    body.recurrence = [];
  }

  return body;
}

/**
 * Parse extendedProperties.shared.members back into MemberId[] when explicitly present and valid.
 * Returns null if missing, empty, or containing no valid member tokens.
 * @param {string | undefined | null} rawMembers
 * @returns {string[] | null}
 */
function parseExplicitMembersProp(rawMembers) {
  if (!rawMembers || typeof rawMembers !== 'string') return null;
  const trimmed = rawMembers.trim();
  if (!trimmed) return null;
  if (trimmed.toUpperCase() === 'ALL') return [...ALL_MEMBERS];

  const mapShort = { A: 'memberA', B: 'memberB', C: 'memberC' };
  const parsed = trimmed
    .split(',')
    .map((s) => s.trim())
    .map((s) => mapShort[s.toUpperCase()] || s)
    .filter((s) => VALID_MEMBER_SET.has(s));

  if (parsed.length === 0) return null;
  const uniqueSet = new Set(parsed);
  return ALL_MEMBERS.filter((id) => uniqueSet.has(id));
}

const BUILTIN_MEMBER_ALIASES = Object.freeze({
  パパ: ['memberA'],
  父: ['memberA'],
  お父さん: ['memberA'],
  おとうさん: ['memberA'],
  a: ['memberA'],
  membera: ['memberA'],
  ママ: ['memberB'],
  母: ['memberB'],
  お母さん: ['memberB'],
  おかあさん: ['memberB'],
  b: ['memberB'],
  memberb: ['memberB'],
  子ども: ['memberC'],
  子供: ['memberC'],
  こども: ['memberC'],
  キッズ: ['memberC'],
  c: ['memberC'],
  memberc: ['memberC'],
  全員: ALL_MEMBERS,
  家族: ALL_MEMBERS,
  みんな: ALL_MEMBERS,
  all: ALL_MEMBERS,
});

function buildMemberAliasLookup(members) {
  const lookup = new Map();
  for (const [k, ids] of Object.entries(BUILTIN_MEMBER_ALIASES)) {
    lookup.set(k.toLowerCase(), ids);
  }
  const activeMembers =
    Array.isArray(members) && members.length > 0 ? members : DEFAULT_MEMBERS;
  for (const m of activeMembers) {
    if (!m || !VALID_MEMBER_SET.has(m.id)) continue;
    const nameKey = String(m.name || '').trim().toLowerCase();
    if (nameKey) lookup.set(nameKey, [m.id]);
    const shortKey = String(m.short || '').trim().toLowerCase();
    if (shortKey) lookup.set(shortKey, [m.id]);
  }
  return lookup;
}

const BRACKET_TAG_TOKEN_SPLIT_RE = /[・,、/／&＆+＋\s\u3000]+/;
const BRACKET_TAG_GLOBAL_RE = /\[([^\]]+)\]|【([^】]+)】/g;
const LEADING_BRACKET_TAG_RE = /^\s*(?:\[([^\]]+)\]|【([^】]+)】)\s*/;
const HASHTAG_RE = /(?:^|[\s\u3000])(?:#|＃)([^\s\u3000#＃,、。・/／\[\]【】()（）]+)/g;

function resolvePureBracketMemberTokens(content, lookup) {
  const tokens = String(content || '')
    .split(BRACKET_TAG_TOKEN_SPLIT_RE)
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;

  const matched = new Set();
  for (const tok of tokens) {
    const ids = lookup.get(tok.toLowerCase());
    if (!ids) return null;
    for (const id of ids) matched.add(id);
  }
  return matched.size > 0 ? ALL_MEMBERS.filter((id) => matched.has(id)) : null;
}

/**
 * Parse member tags from a Google Calendar event's summary (title) and description.
 * - Priority 1: Bracketed tags `[...]` or `【...】` in `summary` (title).
 *   If a pure member-tag bracket prefix is at the very start of `summary` and a non-empty
 *   title remains after stripping, strips the leading bracket prefix from `cleanTitle`.
 * - Priority 2: Bracketed tags `[...]` / `【...】` or `#tag` / `＃tag` in `description`.
 * - Matches both dynamic customized `members` (`m.name`, `m.short`) and built-in Japanese aliases.
 *
 * @param {string} [summary='']
 * @param {string} [description='']
 * @param {Array<object>} [members=DEFAULT_MEMBERS]
 * @returns {{ memberIds: string[] | null, cleanTitle: string }}
 */
export const MEMBER_KEYWORD_RULES = Object.freeze([
  {
    id: 'memberA', // shinsuke
    jpKeywords: ['しんすけ', 'シンスケ'],
    latinKeywords: ['shinsuke'],
  },
  {
    id: 'memberB', // 真理
    jpKeywords: ['真理', 'まり', 'マリ'],
    latinKeywords: ['mari'],
  },
  {
    id: 'memberC', // 壮介
    jpKeywords: ['壮介', '宗介', 'そうすけ', 'ソウスケ'],
    latinKeywords: ['sosuke', 'sousuke'],
  },
]);

const COMPILED_MEMBER_KEYWORD_RULES = MEMBER_KEYWORD_RULES.map((rule) => ({
  id: rule.id,
  jpKeywords: rule.jpKeywords.map((kw) => kw.toLowerCase()),
  latinRegexes: rule.latinKeywords.map(
    (kw) => new RegExp(`(?:^|[^a-z])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z])`, 'i')
  ),
}));

/**
 * Case-insensitively detect family members from free text in summary & description.
 * - Matches all specified Japanese & Latin keywords for 真理 (memberB), 壮介 (memberC), shinsuke (memberA).
 * - Multiple matched members are all assigned (multi-member array).
 * - Returns null when no keyword matches (caller falls back to default / ALL).
 *
 * @param {string} [summary='']
 * @param {string} [description='']
 * @returns {string[] | null}
 */
export function detectMembersByKeywords(summary = '', description = '') {
  const combined = `${summary || ''}\n${description || ''}`;
  if (!combined.trim()) return null;
  const lower = combined.toLowerCase();

  const matched = new Set();
  for (const rule of COMPILED_MEMBER_KEYWORD_RULES) {
    let hit = false;
    for (const kw of rule.jpKeywords) {
      if (lower.includes(kw)) {
        hit = true;
        break;
      }
    }
    if (!hit) {
      for (const re of rule.latinRegexes) {
        if (re.test(combined)) {
          hit = true;
          break;
        }
      }
    }
    if (hit) matched.add(rule.id);
  }

  return matched.size > 0 ? ALL_MEMBERS.filter((id) => matched.has(id)) : null;
}

export function parseMemberTagsFromText(summary = '', description = '', members = DEFAULT_MEMBERS) {
  const rawSummary = typeof summary === 'string' ? summary : String(summary || '');
  const rawDescription = typeof description === 'string' ? description : String(description || '');
  const lookup = buildMemberAliasLookup(members);

  // 1. Check bracketed tags in summary (title) first
  const titleMatched = new Set();
  BRACKET_TAG_GLOBAL_RE.lastIndex = 0;
  let m;
  while ((m = BRACKET_TAG_GLOBAL_RE.exec(rawSummary)) !== null) {
    const inner = m[1] !== undefined ? m[1] : m[2];
    const resolved = resolvePureBracketMemberTokens(inner, lookup);
    if (resolved) {
      for (const id of resolved) titleMatched.add(id);
    }
  }

  if (titleMatched.size > 0) {
    let cleanTitle = rawSummary;
    // Strip one or more leading pure member-tag brackets cleanly if a non-empty title remains
    let candidate = rawSummary;
    while (true) {
      const lead = LEADING_BRACKET_TAG_RE.exec(candidate);
      if (!lead) break;
      const inner = lead[1] !== undefined ? lead[1] : lead[2];
      if (!resolvePureBracketMemberTokens(inner, lookup)) break;
      candidate = candidate.slice(lead[0].length);
    }
    if (candidate.trim().length > 0) {
      cleanTitle = candidate.trim();
    }
    return {
      memberIds: ALL_MEMBERS.filter((id) => titleMatched.has(id)),
      cleanTitle,
    };
  }

  // 2. Check description: bracketed tags and #hashtags
  if (rawDescription) {
    const descMatched = new Set();

    BRACKET_TAG_GLOBAL_RE.lastIndex = 0;
    while ((m = BRACKET_TAG_GLOBAL_RE.exec(rawDescription)) !== null) {
      const inner = m[1] !== undefined ? m[1] : m[2];
      const resolved = resolvePureBracketMemberTokens(inner, lookup);
      if (resolved) {
        for (const id of resolved) descMatched.add(id);
      }
    }

    HASHTAG_RE.lastIndex = 0;
    while ((m = HASHTAG_RE.exec(rawDescription)) !== null) {
      const ids = lookup.get(String(m[1] || '').toLowerCase());
      if (ids) {
        for (const id of ids) descMatched.add(id);
      }
    }

    if (descMatched.size > 0) {
      return {
        memberIds: ALL_MEMBERS.filter((id) => descMatched.has(id)),
        cleanTitle: rawSummary,
      };
    }
  }

  return {
    memberIds: null,
    cleanTitle: rawSummary,
  };
}

function parseExdatesFromRecurrence(recurrence) {
  const exdates = [];
  const exdateLines = [];
  if (!Array.isArray(recurrence)) return { exdates, exdateLines };

  for (const line of recurrence) {
    if (typeof line !== 'string' || !/^EXDATE/i.test(line)) continue;
    exdateLines.push(line);
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const rawVals = line.slice(colonIdx + 1).split(',');
    for (const val of rawVals) {
      const trimmed = val.trim();
      // Convert UTC Z timestamps to Asia/Tokyo date key to prevent 00:00-08:59 JST off-by-one
      const mUtc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(trimmed);
      if (mUtc) {
        const d = new Date(`${mUtc[1]}-${mUtc[2]}-${mUtc[3]}T${mUtc[4]}:${mUtc[5]}:${mUtc[6]}Z`);
        if (!Number.isNaN(d.getTime())) {
          exdates.push(formatDateKey(d));
          continue;
        }
      }
      const m = /^(\d{4})(\d{2})(\d{2})/.exec(trimmed);
      if (m) exdates.push(`${m[1]}-${m[2]}-${m[3]}`);
    }
  }
  return { exdates, exdateLines };
}

/**
 * Pure mapper: Google Calendar API v3 event resource -> FamilyEvent.
 * Preserves recurringEventId, originalStartTime, and EXDATEs for accurate exception handling.
 * Member resolution priority:
 *   1. extendedProperties.shared.members (when present & valid)
 *   2. Member tags in summary (`[パパ]`, `【ママ・子ども】`, etc.) or description (`#子ども`, `[パパ]`)
 *   3. options.defaultMemberIds (e.g. extra calendar mapped to a specific member)
 *   4. ALL_MEMBERS
 *
 * @param {object} gEvent
 * @param {{ members?: Array<object>, defaultMemberIds?: string[] }} [options]
 * @returns {object}
 */
export function fromGoogleEvent(gEvent, options = {}) {
  const shared = gEvent?.extendedProperties?.shared || {};
  const priv = gEvent?.extendedProperties?.private || {};
  const isAllDay = Boolean(gEvent?.start?.date && !gEvent?.start?.dateTime);
  const start = isAllDay ? gEvent.start.date : (gEvent?.start?.dateTime || '');
  let end;
  if (isAllDay) {
    if (gEvent?.end?.date && gEvent.end.date > start) {
      end = gEvent.end.date;
    } else if (start) {
      end = addDays(start, 1);
    } else {
      end = '';
    }
  } else {
    end = gEvent?.end?.dateTime || start;
  }

  let rrule = '';
  if (Array.isArray(gEvent?.recurrence)) {
    const ruleLine = gEvent.recurrence.find((line) => typeof line === 'string' && /^RRULE:/i.test(line));
    if (ruleLine) rrule = ruleLine.replace(/^RRULE:/i, '');
  }
  const { exdates, exdateLines } = parseExdatesFromRecurrence(gEvent?.recurrence);

  const originalStartTime =
    gEvent?.originalStartTime?.date || gEvent?.originalStartTime?.dateTime || '';

  const rawSummary = gEvent?.summary || '';
  const rawDescription = gEvent?.description || '';
  const members =
    Array.isArray(options?.members) && options.members.length > 0
      ? options.members
      : DEFAULT_MEMBERS;

  const explicitMembers =
    parseExplicitMembersProp(shared.members) || parseExplicitMembersProp(priv.members);
  const hasExplicitGoogleMembers = Boolean(explicitMembers);
  let memberIds = explicitMembers;
  let title = rawSummary || '(無題)';

  if (!memberIds) {
    const parsedTags = parseMemberTagsFromText(rawSummary, rawDescription, members);
    if (parsedTags.memberIds) {
      memberIds = parsedTags.memberIds;
      title = parsedTags.cleanTitle || rawSummary || '(無題)';
    } else {
      const keywordMembers = detectMembersByKeywords(rawSummary, rawDescription);
      if (keywordMembers) {
        memberIds = keywordMembers;
      } else if (Array.isArray(options?.defaultMemberIds) && options.defaultMemberIds.length > 0) {
        const validDefaults = new Set(
          options.defaultMemberIds.filter((id) => VALID_MEMBER_SET.has(id))
        );
        memberIds =
          validDefaults.size > 0
            ? ALL_MEMBERS.filter((id) => validDefaults.has(id))
            : [...ALL_MEMBERS];
      } else {
        memberIds = [...ALL_MEMBERS];
      }
    }
  }

  return {
    id: gEvent.id,
    title,
    start,
    end,
    allDay: isAllDay,
    memberIds,
    ...(hasExplicitGoogleMembers ? { hasExplicitGoogleMembers: true } : {}),
    category: VALID_CATEGORY_SET.has(shared.category) ? shared.category : 'other',
    location: gEvent.location || '',
    description: rawDescription,
    rrule,
    ...(exdates.length > 0 ? { exdates, exdateLines } : {}),
    ...(gEvent?.recurringEventId ? { recurringEventId: gEvent.recurringEventId } : {}),
    ...(originalStartTime ? { originalStartTime } : {}),
    etag: gEvent.etag || '',
    status: gEvent.status || 'confirmed',
    syncStatus: 'synced',
    updatedAt: gEvent.updated || new Date().toISOString(),
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(res) {
  const hdr = res?.headers?.get ? res.headers.get('Retry-After') : null;
  if (!hdr) return null;
  const secs = Number(hdr);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, 30000);
  const ts = Date.parse(hdr);
  if (!Number.isNaN(ts)) return Math.max(0, Math.min(ts - Date.now(), 30000));
  return null;
}

export class GoogleCalendarProvider {
  /**
   * @param {{
   *   clientId?: string,
   *   calendarId?: string,
   *   storage?: typeof defaultStorage,
   *   fetchImpl?: typeof fetch,
   *   baseRetryDelayMs?: number,
   *   maxRetries?: number,
   *   onAuthChange?: (state: object) => void
   * }} [options]
   */
  constructor(options = {}) {
    this.mode = 'google-calendar';
    this.storage = options.storage || defaultStorage;
    this.fetchImpl = options.fetchImpl || ((...args) => globalThis.fetch(...args));
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 300;
    this.maxRetries = options.maxRetries ?? 3;
    this.onAuthChange = options.onAuthChange || null;

    this._clientId = options.clientId || '';
    this._calendarId = options.calendarId || 'primary';
    this._members =
      Array.isArray(options.members) && options.members.length > 0
        ? options.members.map((m) => ({ ...m }))
        : DEFAULT_MEMBERS.map((m) => ({ ...m }));
    this._extraCalendars = this._normalizeExtraCalendars(options.extraCalendars);

    // Strictly in-memory OAuth token (NEVER persisted to localStorage / IndexedDB)
    this._accessToken = null;
    this._tokenExpiresAt = 0;
    this._hasConsentedOnce = false;

    this._tokenClient = null;
    this._pendingSignInResolve = null;
    this._pendingSignInReject = null;
    this._pendingSignInTimer = null;

    this._authState = {
      mode: this.mode,
      status: 'signed-out',
      expiresAt: 0,
      error: null,
    };
  }

  _setAuthState(patch) {
    this._authState = { ...this._authState, ...patch, mode: this.mode };
    if (typeof this.onAuthChange === 'function') {
      try {
        this.onAuthChange(this.getAuthState());
      } catch {
        // ignore listener errors
      }
    }
  }

  getAuthState() {
    if (this._accessToken && this._tokenExpiresAt > 0 && Date.now() >= this._tokenExpiresAt) {
      this._accessToken = null;
      this._tokenExpiresAt = 0;
      // Notify listeners on clock-based expiry
      this._setAuthState({
        status: 'expired',
        expiresAt: 0,
      });
    }
    return { ...this._authState };
  }

  setCalendarId(calendarId) {
    this._calendarId = calendarId || 'primary';
  }

  getCalendarId() {
    return this._calendarId;
  }

  setMembers(members) {
    if (Array.isArray(members) && members.length > 0) {
      this._members = members.map((m) => ({ ...m }));
    } else {
      this._members = DEFAULT_MEMBERS.map((m) => ({ ...m }));
    }
  }

  getMembers() {
    return this._members.map((m) => ({ ...m }));
  }

  _normalizeExtraCalendars(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const memberId = VALID_MEMBER_SET.has(item.memberId) ? item.memberId : 'all';
      out.push({
        id,
        summary: String(item.summary || id),
        memberId,
        ...(item.primary ? { primary: true } : {}),
      });
    }
    return out;
  }

  setExtraCalendars(list) {
    this._extraCalendars = this._normalizeExtraCalendars(list);
  }

  getExtraCalendars() {
    return this._extraCalendars.map((c) => ({ ...c }));
  }

  /**
   * Inject an in-memory access token (primarily for unit tests).
   */
  _setInMemoryTokenForTest(token, expiresInSec = 3600) {
    this._accessToken = token;
    this._tokenExpiresAt = token ? Date.now() + expiresInSec * 1000 : 0;
    if (token) this._hasConsentedOnce = true;
    this._setAuthState({
      status: token ? 'signed-in' : 'signed-out',
      expiresAt: this._tokenExpiresAt,
      error: null,
    });
  }

  _clearPendingSignIn() {
    if (this._pendingSignInTimer) {
      clearTimeout(this._pendingSignInTimer);
      this._pendingSignInTimer = null;
    }
    this._pendingSignInResolve = null;
    this._pendingSignInReject = null;
  }

  /**
   * Initialize Google Identity Services (GIS) Token Client.
   * Call eagerly after GIS script is loaded so signIn() can run synchronously in a click handler.
   * @param {string} clientId
   */
  initGis(clientId) {
    const trimmed = String(clientId || '').trim();
    if (!trimmed) {
      throw new Error('Google OAuth Client ID を入力してください');
    }
    if (!CLIENT_ID_RE.test(trimmed)) {
      throw new Error('Client ID の形式が正しくありません（末尾が .apps.googleusercontent.com の文字列）');
    }
    this._clientId = trimmed;

    const oauth2 = globalThis.google?.accounts?.oauth2;
    if (!oauth2 || typeof oauth2.initTokenClient !== 'function') {
      throw new Error('Google Identity Services (GIS) スクリプトが読み込まれていません');
    }

    this._tokenClient = oauth2.initTokenClient({
      client_id: this._clientId,
      scope: GOOGLE_OAUTH_SCOPES,
      callback: (resp) => {
        const resolve = this._pendingSignInResolve;
        const reject = this._pendingSignInReject;
        this._clearPendingSignIn();

        if (resp && resp.access_token) {
          const expiresIn = Number(resp.expires_in) || 3600;
          this._accessToken = resp.access_token;
          this._hasConsentedOnce = true;
          this._tokenExpiresAt = Date.now() + Math.max(60, expiresIn - 60) * 1000;
          this._setAuthState({
            status: 'signed-in',
            expiresAt: this._tokenExpiresAt,
            error: null,
          });
          if (resolve) resolve(this.getAuthState());
        } else {
          const errMsg = resp?.error_description || resp?.error || 'Google認証に失敗しました';
          this._setAuthState({ status: 'error', error: errMsg });
          if (reject) reject(new Error(errMsg));
        }
      },
      error_callback: (err) => {
        const reject = this._pendingSignInReject;
        this._clearPendingSignIn();
        const errMsg = err?.message || err?.type || 'ポップアップがブロックされたかキャンセルされました';
        this._setAuthState({ status: 'error', error: errMsg });
        if (reject) reject(new Error(errMsg));
      },
    });
  }

  /**
   * Trigger GIS OAuth token request.
   * Calls requestAccessToken() SYNCHRONOUSLY so iOS Safari preserves the user gesture.
   * Defaults prompt to '' so returning users skip the unverified-app warning screen.
   * @param {{ prompt?: '' | 'consent' | 'select_account' }} [options]
   * @returns {Promise<object>}
   */
  signIn(options = {}) {
    if (!this._tokenClient) {
      if (this._clientId) {
        this.initGis(this._clientId);
      } else {
        return Promise.reject(new Error('先にClient IDを設定し、GISを初期化してください'));
      }
    }

    // Reject any prior hanging sign-in promise cleanly
    if (this._pendingSignInReject) {
      const prevReject = this._pendingSignInReject;
      this._clearPendingSignIn();
      prevReject(new Error('新しい認証リクエストによりキャンセルされました'));
    }

    const prompt = options.prompt !== undefined ? options.prompt : '';

    return new Promise((resolve, reject) => {
      this._pendingSignInResolve = resolve;
      this._pendingSignInReject = reject;
      this._pendingSignInTimer = setTimeout(() => {
        const r = this._pendingSignInReject;
        this._clearPendingSignIn();
        if (r) r(new Error('認証がタイムアウトしました。ポップアップが閉じられた可能性があります。'));
      }, SIGN_IN_TIMEOUT_MS);

      // Synchronous call within click gesture
      this._tokenClient.requestAccessToken({ prompt });
    });
  }

  /**
   * Sign out, revoke token, and wipe all cached Google Calendar events, outbox, and calendar metadata.
   */
  async signOut() {
    const tokenToRevoke = this._accessToken;
    this._accessToken = null;
    this._tokenExpiresAt = 0;
    this._clearPendingSignIn();
    this._setAuthState({ status: 'signed-out', expiresAt: 0, error: null });

    const prevCalId = this._calendarId;
    this._calendarId = 'primary';
    this._extraCalendars = [];

    // Privacy wipe of Google-synced local data
    try {
      await this.storage.clearAllEvents();
      if (typeof this.storage.clearOutbox === 'function') {
        await this.storage.clearOutbox();
      } else {
        const ops = await this.storage.getOutbox();
        for (const op of ops) await this.storage.removeOutbox(op.opId);
      }
      await this.storage.setMeta(`syncToken:${prevCalId}`, null);
      if (typeof this.storage.deleteMetaByPrefix === 'function') {
        await this.storage.deleteMetaByPrefix('syncToken:');
      }
      await this.storage.setMeta('lastSyncedCalendarId', null);
      await this.storage.setMeta('googleCalendarId', 'primary');
      await this.storage.setMeta('googleCalendars', []);
      await this.storage.setMeta('googleExtraCalendars', []);
      await this.storage.setMeta('googleExtraEvents', []);
    } catch {
      // ignore storage cleanup errors during sign-out
    }

    const oauth2 = globalThis.google?.accounts?.oauth2;
    if (tokenToRevoke && oauth2 && typeof oauth2.revoke === 'function') {
      await new Promise((resolve) => {
        try {
          oauth2.revoke(tokenToRevoke, () => resolve());
        } catch {
          resolve();
        }
      });
    }
  }

  _requireToken() {
    const state = this.getAuthState();
    if (!this._accessToken || state.status === 'expired') {
      this._setAuthState({ status: 'expired', expiresAt: 0 });
      throw new AuthExpiredError();
    }
    return this._accessToken;
  }

  /**
   * Authenticated fetch with 401 handling and 403/429 exponential backoff + jitter + Retry-After.
   */
  async _apiFetch(path, init = {}) {
    const token = this._requireToken();
    const url = path.startsWith('http') ? path : `${GOOGLE_CALENDAR_API_BASE}${path}`;
    const headers = {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    };

    let attempt = 0;
    while (true) {
      const res = await this.fetchImpl(url, { ...init, headers });

      if (res.status === 401) {
        this._accessToken = null;
        this._tokenExpiresAt = 0;
        this._setAuthState({ status: 'expired', expiresAt: 0, error: 'トークンの有効期限が切れました' });
        throw new AuthExpiredError();
      }

      if ((res.status === 429 || res.status === 403) && attempt < this.maxRetries) {
        let shouldRetry = res.status === 429;
        if (res.status === 403) {
          try {
            const clone = typeof res.clone === 'function' ? res.clone() : res;
            const errBody = await clone.json();
            const reason = errBody?.error?.errors?.[0]?.reason || '';
            shouldRetry =
              reason === 'rateLimitExceeded' ||
              reason === 'userRateLimitExceeded' ||
              reason === 'quotaExceeded';
          } catch {
            shouldRetry = false;
          }
        }
        if (shouldRetry) {
          const retryAfterMs = parseRetryAfterMs(res);
          const jitter = Math.floor(Math.random() * Math.max(1, this.baseRetryDelayMs));
          const delay = retryAfterMs !== null
            ? retryAfterMs
            : this.baseRetryDelayMs * Math.pow(2, attempt) + jitter;
          attempt += 1;
          await sleep(delay);
          continue;
        }
      }

      return res;
    }
  }

  /**
   * List calendars accessible to the signed-in user (both writable shared calendars
   * and read-only subscribed calendars such as company/work calendars).
   */
  async listCalendars() {
    const res = await this._apiFetch('/users/me/calendarList?minAccessRole=reader');
    if (!res.ok) {
      throw new Error(`カレンダー一覧の取得に失敗しました (${res.status})`);
    }
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    return items.map((c) => ({
      id: c.id,
      summary: c.summary || c.id,
      primary: Boolean(c.primary),
      accessRole: c.accessRole || 'reader',
      backgroundColor: c.backgroundColor || '#0B6E99',
    }));
  }

  /**
   * Fetch read-only events from configured extra calendars (e.g. company/work calendars).
   * - Excludes the primary selected shared family calendar to prevent duplicates.
   * - Prefixes event IDs with `ext_${calIndex}_${item.id}` so they never collide with primary IDs.
   * - Handles per-calendar 403/404 gracefully without failing the whole sync.
   * - Caches results in storage meta key `googleExtraEvents` (never touching `events`/`demo_events`/`outbox`).
   *
   * @param {{ timeMin?: string, timeMax?: string }} [range]
   * @returns {Promise<{ events: Array<object>, warnings: Array<{ calendarId: string, summary: string, status: number, message: string }> }>}
   */
  async fetchExtraCalendarEvents(range = {}) {
    const targets = this._extraCalendars.filter(
      (cal) =>
        cal.id &&
        cal.id !== this._calendarId &&
        !(this._calendarId === 'primary' && cal.primary)
    );
    const events = [];
    const warnings = [];

    for (let calIndex = 0; calIndex < targets.length; calIndex += 1) {
      const cal = targets[calIndex];
      const calIdEnc = encodeURIComponent(cal.id);
      const defaultMemberIds =
        cal.memberId === 'all' || !VALID_MEMBER_SET.has(cal.memberId)
          ? [...ALL_MEMBERS]
          : [cal.memberId];

      let pageToken = null;
      let failed = false;

      do {
        const params = new URLSearchParams();
        params.set('singleEvents', 'true');
        params.set('maxResults', '2500');
        if (range.timeMin) params.set('timeMin', range.timeMin);
        if (range.timeMax) params.set('timeMax', range.timeMax);
        if (pageToken) params.set('pageToken', pageToken);

        const res = await this._apiFetch(`/calendars/${calIdEnc}/events?${params.toString()}`);
        if (res.status === 403 || res.status === 404 || !res.ok) {
          warnings.push({
            calendarId: cal.id,
            summary: cal.summary || cal.id,
            status: res.status,
            message: `${cal.summary || cal.id} を取得できませんでした (${res.status})`,
          });
          failed = true;
          break;
        }
        const data = await res.json();
        for (const item of data.items || []) {
          if (!item || item.status === 'cancelled' || !item.id) continue;
          const mapped = fromGoogleEvent(item, {
            members: this._members,
            defaultMemberIds,
          });
          mapped.id = `ext_${calIndex}_${item.id}`;
          mapped.readOnly = true;
          mapped.sourceCalendarId = cal.id;
          mapped.sourceCalendarName = cal.summary || cal.id;
          mapped.rrule = '';
          delete mapped.recurringEventId;
          delete mapped.originalStartTime;
          delete mapped.exdates;
          delete mapped.exdateLines;
          events.push(mapped);
        }
        pageToken = data.nextPageToken || null;
      } while (pageToken && !failed);
    }

    await this.storage.setMeta('googleExtraEvents', events);
    return { events, warnings };
  }

  /**
   * List events within a date range (expanded via singleEvents=true, ordered by startTime).
   */
  async listEvents(range = {}) {
    const calId = encodeURIComponent(this._calendarId);
    const params = new URLSearchParams();
    params.set('singleEvents', 'true');
    params.set('orderBy', 'startTime');
    params.set('maxResults', '2500');
    if (range.timeMin) params.set('timeMin', range.timeMin);
    if (range.timeMax) params.set('timeMax', range.timeMax);

    const events = [];
    let pageToken = null;
    do {
      if (pageToken) params.set('pageToken', pageToken);
      const res = await this._apiFetch(`/calendars/${calId}/events?${params.toString()}`);
      if (!res.ok) {
        throw new Error(`予定の取得に失敗しました (${res.status})`);
      }
      const data = await res.json();
      for (const item of data.items || []) {
        if (item.status !== 'cancelled') {
          events.push(fromGoogleEvent(item, { members: this._members }));
        }
      }
      pageToken = data.nextPageToken || null;
    } while (pageToken);

    return events;
  }

  /**
   * Sync events using syncToken if provided, with automatic 410 Gone full-resync fallback.
   * - Never combines syncToken with timeMin/timeMax/singleEvents/orderBy (forbidden by Google API).
   * - Detects calendar switch via lastSyncedCalendarId and forces a clean full sync.
   * - Preserves cancelled recurring exception tombstones so recurrence.js suppresses deleted occurrences.
   * - Preserves local unsynced (syncStatus !== 'synced') optimistic events across full resync.
   */
  async sync(range = {}, syncToken) {
    const calId = encodeURIComponent(this._calendarId);
    const lastSyncedCal = await this.storage.getMeta('lastSyncedCalendarId');
    const switchedCalendar = Boolean(lastSyncedCal && lastSyncedCal !== this._calendarId);
    const effectiveSyncToken = switchedCalendar ? null : syncToken;

    const fetchPages = async (useSyncToken) => {
      const items = [];
      const deletedIds = [];
      const cancelledExceptions = [];
      let pageToken = null;
      let nextSyncToken;

      do {
        const params = new URLSearchParams();
        params.set('maxResults', '2500');
        if (useSyncToken) {
          // Strict rule: ONLY syncToken (+ pageToken, maxResults) — NO timeMin/timeMax/singleEvents/orderBy
          params.set('syncToken', useSyncToken);
        } else {
          // Never bake timeMax into a syncToken scope (otherwise future years stop syncing forever!)
          if (range.timeMin) params.set('timeMin', range.timeMin);
        }
        if (pageToken) params.set('pageToken', pageToken);

        const res = await this._apiFetch(`/calendars/${calId}/events?${params.toString()}`);
        if (res.status === 410 && useSyncToken) {
          return { gone: true };
        }
        if (!res.ok) {
          throw new Error(`同期に失敗しました (${res.status})`);
        }
        const data = await res.json();
        for (const item of data.items || []) {
          if (item.status === 'cancelled') {
            if (item.recurringEventId && item.originalStartTime) {
              // Keep cancelled exception tombstone so expandRecurringEvents suppresses that date
              cancelledExceptions.push(fromGoogleEvent(item, { members: this._members }));
            } else if (item.id) {
              deletedIds.push(item.id);
            }
          } else {
            items.push(fromGoogleEvent(item, { members: this._members }));
          }
        }
        pageToken = data.nextPageToken || null;
        if (!pageToken && data.nextSyncToken) {
          nextSyncToken = data.nextSyncToken;
        }
      } while (pageToken);

      return { gone: false, items, deletedIds, cancelledExceptions, nextSyncToken };
    };

    const existingLocal = await this.storage.getAllEvents();
    const existingLocalMap = new Map(
      existingLocal.filter((e) => e && e.id).map((e) => [e.id, e])
    );

    const preserveManualMembers = (incomingList) =>
      incomingList.map((ev) => {
        if (!ev || ev.hasExplicitGoogleMembers) return ev;
        const prev = existingLocalMap.get(ev.id);
        if (prev && prev.manualMembers && Array.isArray(prev.memberIds) && prev.memberIds.length > 0) {
          return { ...ev, memberIds: [...prev.memberIds], manualMembers: true };
        }
        return ev;
      });

    if (effectiveSyncToken) {
      const inc = await fetchPages(effectiveSyncToken);
      if (!inc.gone) {
        const protectedItems = preserveManualMembers(inc.items);
        const toPut = [...protectedItems, ...inc.cancelledExceptions];
        if (toPut.length > 0) await this.storage.putEvents(toPut);
        for (const delId of inc.deletedIds) {
          await this.storage.deleteEventRecord(delId);
        }
        if (inc.nextSyncToken) {
          await this.storage.setMeta(`syncToken:${this._calendarId}`, inc.nextSyncToken);
        }
        await this.storage.setMeta('lastSyncedCalendarId', this._calendarId);
        return {
          events: protectedItems,
          deletedIds: inc.deletedIds,
          syncToken: inc.nextSyncToken,
          fullSync: false,
        };
      }
      // 410 Gone: discard stale syncToken and run full sync below
      await this.storage.setMeta(`syncToken:${this._calendarId}`, null);
    }

    const full = await fetchPages(null);
    // Preserve any local unsynced optimistic events that still have a pending outbox op for THIS calendar
    const outboxOps = await this.storage.getOutbox();
    const activePendingIds = new Set(
      outboxOps
        .filter((op) => (op.calendarId || this._calendarId) === this._calendarId)
        .map((op) => op.tempId || op.eventId)
        .filter(Boolean)
    );
    const pendingLocal = existingLocal.filter(
      (e) =>
        e &&
        e.syncStatus &&
        e.syncStatus !== 'synced' &&
        (activePendingIds.size === 0 ? !switchedCalendar : activePendingIds.has(e.id))
    );
    const protectedFullItems = preserveManualMembers(full.items);
    const merged = [...protectedFullItems, ...full.cancelledExceptions];
    const serverIds = new Set(merged.map((e) => e.id));
    for (const p of pendingLocal) {
      if (!serverIds.has(p.id)) {
        merged.push(p);
      } else {
        // Keep local pending_update over stale server snapshot until outbox flushes
        const idx = merged.findIndex((e) => e.id === p.id);
        if (idx >= 0) merged[idx] = p;
      }
    }

    if (typeof this.storage.replaceAllEvents === 'function') {
      await this.storage.replaceAllEvents(merged);
    } else {
      await this.storage.clearAllEvents();
      if (merged.length > 0) await this.storage.putEvents(merged);
    }

    if (full.nextSyncToken) {
      await this.storage.setMeta(`syncToken:${this._calendarId}`, full.nextSyncToken);
    }
    await this.storage.setMeta('lastSyncedCalendarId', this._calendarId);
    return {
      events: full.items,
      deletedIds: full.deletedIds,
      syncToken: full.nextSyncToken,
      fullSync: true,
    };
  }

  async createEvent(input, calendarIdOverride) {
    const targetCal = calendarIdOverride || this._calendarId;
    const calId = encodeURIComponent(targetCal);
    const payload = toGoogleEvent(input, { forPatch: false });
    const res = await this._apiFetch(`/calendars/${calId}/events`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = new Error(`予定の作成に失敗しました (${res.status})`);
      err.status = res.status;
      throw err;
    }
    const created = fromGoogleEvent(await res.json(), { members: this._members });
    if (targetCal === this._calendarId) {
      await this.storage.putEvent(created);
    }
    return created;
  }

  async updateEvent(id, patch, etag, calendarIdOverride) {
    const targetCal = calendarIdOverride || this._calendarId;
    const calId = encodeURIComponent(targetCal);
    const evId = encodeURIComponent(id);
    const payload = toGoogleEvent(patch, { forPatch: true });
    const headers = {};
    if (etag) {
      headers['If-Match'] = etag;
    }

    let res = await this._apiFetch(`/calendars/${calId}/events/${evId}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify(payload),
    });

    // External-organizer invited events (e.g. Google Appointment Schedule) reject full PATCH with 403.
    // Retry a safe attendee-allowed PATCH (colorId + extendedProperties.private) so member tagging still syncs!
    if (res.status === 403 && payload.extendedProperties?.shared) {
      const privatePayload = {
        ...(payload.colorId ? { colorId: payload.colorId } : {}),
        extendedProperties: {
          private: payload.extendedProperties.shared,
        },
      };
      const fallbackRes = await this._apiFetch(`/calendars/${calId}/events/${evId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(privatePayload),
      });
      if (fallbackRes.ok || fallbackRes.status === 412) {
        res = fallbackRes;
      }
    }

    if (res.status === 412) {
      let latest = null;
      try {
        const latestRes = await this._apiFetch(`/calendars/${calId}/events/${evId}`);
        if (latestRes.ok) {
          latest = fromGoogleEvent(await latestRes.json(), { members: this._members });
          if (targetCal === this._calendarId) {
            await this.storage.putEvent(latest);
          }
        }
      } catch {
        // ignore secondary fetch failure
      }
      throw new ConflictError('他のメンバーによって予定が更新されました（競合）', latest);
    }

    if (!res.ok) {
      const err = new Error(`予定の更新に失敗しました (${res.status})`);
      err.status = res.status;
      throw err;
    }

    const updated = {
      ...fromGoogleEvent(await res.json(), { members: this._members }),
      manualMembers: true,
    };
    if (targetCal === this._calendarId) {
      await this.storage.putEvent(updated);
    }
    return updated;
  }

  /**
   * Apply keyword-based member auto-assignment to existing already-synced Google events
   * stored in IndexedDB that are still on the default All-members assignment and have NOT
   * been manually edited by the user.
   *
   * @returns {Promise<{ updatedCount: number }>}
   */
  async reclassifyExistingEvents() {
    const existing = await this.storage.getAllEvents();
    const toUpdate = [];
    for (const ev of existing) {
      if (!ev || ev.status === 'cancelled' || ev.manualMembers || ev.hasExplicitGoogleMembers) {
        continue;
      }
      const ids = Array.isArray(ev.memberIds) ? ev.memberIds : [];
      const isDefaultAll = ids.length === 0 || ids.length >= ALL_MEMBERS.length;
      if (!isDefaultAll) continue;

      const detected = detectMembersByKeywords(ev.title, ev.description);
      if (detected && detected.length > 0 && detected.length < ALL_MEMBERS.length) {
        toUpdate.push({
          ...ev,
          memberIds: detected,
        });
      }
    }
    if (toUpdate.length > 0) {
      await this.storage.putEvents(toUpdate);
    }
    return { updatedCount: toUpdate.length };
  }

  async deleteEvent(id, etag, calendarIdOverride) {
    const targetCal = calendarIdOverride || this._calendarId;
    const calId = encodeURIComponent(targetCal);
    const evId = encodeURIComponent(id);
    const headers = {};
    if (etag) headers['If-Match'] = etag;

    const res = await this._apiFetch(`/calendars/${calId}/events/${evId}`, {
      method: 'DELETE',
      headers,
    });

    if (res.status === 412) {
      // Check if another member already deleted this event on the server
      try {
        const latestRes = await this._apiFetch(`/calendars/${calId}/events/${evId}`);
        if (latestRes.status === 404 || latestRes.status === 410) {
          if (targetCal === this._calendarId) await this.storage.deleteEventRecord(id);
          return;
        }
        if (latestRes.ok) {
          const latest = fromGoogleEvent(await latestRes.json(), { members: this._members });
          if (latest.status === 'cancelled') {
            if (targetCal === this._calendarId) await this.storage.deleteEventRecord(id);
            return;
          }
          if (targetCal === this._calendarId) await this.storage.putEvent(latest);
          throw new ConflictError('他のメンバーによって予定が更新されています', latest);
        }
      } catch (err) {
        if (err instanceof ConflictError) throw err;
      }
      throw new ConflictError('他のメンバーによって予定が更新されています');
    }

    if (!res.ok && res.status !== 404 && res.status !== 410) {
      const err = new Error(`予定の削除に失敗しました (${res.status})`);
      err.status = res.status;
      throw err;
    }
    if (targetCal === this._calendarId) {
      await this.storage.deleteEventRecord(id);
    }
  }

  /**
   * Replay queued offline operations in FIFO order, respecting each op's original calendarId.
   * Permanently unrecoverable 400/404/410/412 ops are pruned so they cannot poison the queue.
   * @returns {Promise<{ flushed: number, failed: Array<{ opId: string, error: string, permanent?: boolean }> }>}
   */
  async flushOutbox() {
    const ops = await this.storage.getOutbox();
    let flushed = 0;
    const failed = [];

    for (const op of ops) {
      const targetCal = op.calendarId || this._calendarId;
      try {
        if (op.type === 'create') {
          await this.createEvent(op.payload, targetCal);
          if (op.tempId) await this.storage.deleteEventRecord(op.tempId);
        } else if (op.type === 'update') {
          await this.updateEvent(op.eventId, op.payload, op.etag, targetCal);
        } else if (op.type === 'delete') {
          await this.deleteEvent(op.eventId, op.etag, targetCal);
        }
        await this.storage.removeOutbox(op.opId);
        flushed += 1;
      } catch (err) {
        const status = err?.status;
        const isPermanent =
          status === 400 || status === 403 || status === 404 || status === 410 || status === 412;
        if (isPermanent) {
          await this.storage.removeOutbox(op.opId);
          // Clean up stale optimistic pending_* record so it cannot become an immortal ghost in STORE_EVENTS
          try {
            if (op.type === 'create' && op.tempId) {
              await this.storage.deleteEventRecord(op.tempId);
            } else if ((status === 404 || status === 410) && op.eventId) {
              await this.storage.deleteEventRecord(op.eventId);
            } else if (
              op.type === 'update' &&
              (status === 400 || status === 403 || status === 412) &&
              op.eventId
            ) {
              let reconciled = Boolean(err instanceof ConflictError && err.latestEvent);
              if (!reconciled && targetCal === this._calendarId) {
                try {
                  const latestRes = await this._apiFetch(
                    `/calendars/${encodeURIComponent(targetCal)}/events/${encodeURIComponent(op.eventId)}`
                  );
                  if (latestRes.ok) {
                    const latest = fromGoogleEvent(await latestRes.json(), { members: this._members });
                    await this.storage.putEvent(latest);
                    reconciled = true;
                  } else if (latestRes.status === 404 || latestRes.status === 410) {
                    await this.storage.deleteEventRecord(op.eventId);
                    reconciled = true;
                  }
                } catch {
                  // fall back to clearing syncToken below
                }
              }
              if (!reconciled) {
                await this.storage.setMeta(`syncToken:${targetCal}`, null);
              }
            }
          } catch {
            // ignore cleanup errors
          }
        }
        failed.push({ opId: op.opId, error: err?.message || String(err), permanent: isPermanent });
        if (err instanceof AuthExpiredError) {
          break;
        }
      }
    }

    return { flushed, failed };
  }
}
