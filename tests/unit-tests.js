/**
 * Browser-runnable ES module unit test suite for Family Shared Calendar core modules.
 */

import { getHolidayName, isHoliday } from '../js/holidays.js?v=20';
import {
  formatDateKey,
  parseDateKey,
  addDays,
  getMonthGrid,
  formatJapaneseMonth,
  formatJapaneseDayHeader,
  formatTimeRange,
  getEventDateRange,
  eventOccursOnDate,
  toRfc3339Jst,
} from '../js/dateUtils.js?v=20';
import { expandRecurringEvents, formatRruleLabel, parseRrule } from '../js/recurrence.js?v=20';
import { detectConflicts, getPickupEvents } from '../js/conflicts.js?v=20';
import { LocalDemoProvider, validateAndSanitizeEvent } from '../js/providers/localDemoProvider.js?v=20';
import {
  GoogleCalendarProvider,
  ConflictError,
  AuthExpiredError,
  toGoogleEvent,
  fromGoogleEvent,
  parseMemberTagsFromText,
  detectMembersByKeywords,
} from '../js/providers/googleCalendarProvider.js?v=20';
import * as realStorage from '../js/storage.js?v=20';
import { el, renderSafeTextWithLinks, resolveThemedStyle } from '../js/ui/dom.js?v=20';

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    throw new Error(`${msg || 'assertEqual failed'}: expected ${e}, got ${a}`);
  }
}

function createMemoryStorageMock() {
  const events = new Map();
  const outbox = new Map();
  const meta = new Map();
  return {
    async getMeta(k) { return meta.get(k); },
    async setMeta(k, v) { meta.set(k, v); },
    async getAllEvents() { return Array.from(events.values()).map((e) => JSON.parse(JSON.stringify(e))); },
    async putEvent(ev) { events.set(ev.id, JSON.parse(JSON.stringify(ev))); },
    async putEvents(evs) { for (const ev of evs) events.set(ev.id, JSON.parse(JSON.stringify(ev))); },
    async deleteEventRecord(id) { events.delete(id); },
    async clearAllEvents() { events.clear(); },
    async enqueueOutbox(op) {
      const rec = { opId: op.opId || `op_${outbox.size + 1}`, createdAt: new Date().toISOString(), ...op };
      outbox.set(rec.opId, rec);
      return rec;
    },
    async getOutbox() { return Array.from(outbox.values()); },
    async removeOutbox(opId) { outbox.delete(opId); },
    async clearAllLocalData() { events.clear(); outbox.clear(); meta.clear(); },
  };
}

function mockResponse(status, body = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return body; },
    clone() { return mockResponse(status, body); },
  };
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// 1. Holidays (2025-2028)
// ============================================================================
test('holidays: 2025-2028 equinoxes, substitute holidays, and 2026 Silver Week', () => {
  assertEqual(getHolidayName('2025-01-01'), '元日');
  assertEqual(getHolidayName('2025-02-24'), '振替休日');
  assertEqual(getHolidayName('2025-05-06'), '振替休日');
  assertEqual(getHolidayName('2026-09-21'), '敬老の日');
  assertEqual(getHolidayName('2026-09-22'), '国民の休日');
  assertEqual(getHolidayName('2026-09-23'), '秋分の日');
  assertEqual(getHolidayName('2027-03-21'), '春分の日');
  assertEqual(getHolidayName('2027-03-22'), '振替休日');
  assertEqual(getHolidayName('2028-09-22'), '秋分の日');
  assertEqual(isHoliday('2026-09-22'), true);
  assertEqual(isHoliday('2026-12-27'), false);
  assertEqual(getHolidayName('2026-12-27'), null);
});

// ============================================================================
// 2. Date Utils (Asia/Tokyo safe)
// ============================================================================
test('dateUtils: JST midnight boundary does not shift to previous UTC day', () => {
  // 2026-12-26T15:30:00Z === 2026-12-27T00:30:00+09:00 (JST!)
  const earlyJst = new Date('2026-12-26T15:30:00Z');
  assertEqual(formatDateKey(earlyJst), '2026-12-27');
  // 2026-12-26T14:59:59Z === 2026-12-26T23:59:59+09:00 (still Dec 26 JST)
  const lateJst = new Date('2026-12-26T14:59:59Z');
  assertEqual(formatDateKey(lateJst), '2026-12-26');
  assertEqual(formatDateKey(parseDateKey('2026-12-27')), '2026-12-27');
});

test('dateUtils: addDays handles month/year/leap-year boundaries', () => {
  assertEqual(addDays('2026-12-31', 1), '2027-01-01');
  assertEqual(addDays('2028-02-28', 1), '2028-02-29');
  assertEqual(addDays('2028-02-29', 1), '2028-03-01');
  assertEqual(addDays('2027-03-01', -1), '2027-02-28');
});

test('dateUtils: getMonthGrid returns 42 days for Sunday-start and Monday-start', () => {
  // 2026-12-01 is Tuesday (dow=2)
  const sunGrid = getMonthGrid(2026, 12, 0);
  assertEqual(sunGrid.length, 42);
  assertEqual(sunGrid[0], '2026-11-29'); // Sun
  assertEqual(sunGrid[2], '2026-12-01'); // Tue

  const monGrid = getMonthGrid(2026, 12, 1);
  assertEqual(monGrid.length, 42);
  assertEqual(monGrid[0], '2026-11-30'); // Mon
  assertEqual(monGrid[1], '2026-12-01'); // Tue

  assertEqual(formatJapaneseMonth(2026, 12), '2026年12月');
  assertEqual(formatJapaneseDayHeader('2026-12-27'), '12月27日（日）');
});

test('dateUtils: all-day exclusive end.date & timed event formatting', () => {
  const oneDayAllDay = { allDay: true, start: '2026-12-27', end: '2026-12-28' };
  assertEqual(getEventDateRange(oneDayAllDay), { startKey: '2026-12-27', endKey: '2026-12-27' });
  assertEqual(eventOccursOnDate(oneDayAllDay, '2026-12-27'), true);
  assertEqual(eventOccursOnDate(oneDayAllDay, '2026-12-28'), false);
  assertEqual(formatTimeRange(oneDayAllDay), '終日');

  const twoDayTrip = { allDay: true, start: '2026-12-27', end: '2026-12-29' };
  assertEqual(getEventDateRange(twoDayTrip), { startKey: '2026-12-27', endKey: '2026-12-28' });
  assertEqual(eventOccursOnDate(twoDayTrip, '2026-12-28'), true);
  assertEqual(eventOccursOnDate(twoDayTrip, '2026-12-29'), false);

  const timed = {
    allDay: false,
    start: toRfc3339Jst('2026-12-27', '09:00'),
    end: toRfc3339Jst('2026-12-27', '10:30'),
  };
  assertEqual(timed.start, '2026-12-27T09:00:00+09:00');
  assertEqual(formatTimeRange(timed), '09:00〜10:30');
});

// ============================================================================
// 3. Recurrence Expansion & Safety Guard
// ============================================================================
test('recurrence: WEEKLY, MONTHLY clamping, and max instance safety cap', () => {
  assertEqual(formatRruleLabel(''), '繰り返しなし');
  assertEqual(formatRruleLabel('FREQ=WEEKLY'), '毎週');
  assertEqual(formatRruleLabel('FREQ=MONTHLY'), '毎月');

  const weeklyEv = {
    id: 'rec-1',
    title: 'スイミング',
    allDay: false,
    start: '2026-12-01T16:00:00+09:00',
    end: '2026-12-01T17:00:00+09:00',
    memberIds: ['memberC'],
    rrule: 'FREQ=WEEKLY',
  };
  const weeklyOut = expandRecurringEvents([weeklyEv], '2026-12-01', '2026-12-31');
  assertEqual(weeklyOut.length, 5);
  assertEqual(weeklyOut[0].instanceDate, '2026-12-01');
  assertEqual(weeklyOut[4].instanceDate, '2026-12-29');
  assertEqual(weeklyOut[1].masterId, 'rec-1');
  assertEqual(weeklyOut[1].isRecurringInstance, true);

  // Monthly clamping: Jan 31 -> Feb 28 (non-leap 2027) -> Mar 31
  const monthlyEv = {
    id: 'rec-2',
    title: '家計締め',
    allDay: true,
    start: '2027-01-31',
    end: '2027-02-01',
    memberIds: ['memberA', 'memberB'],
    rrule: 'FREQ=MONTHLY',
  };
  const monthlyOut = expandRecurringEvents([monthlyEv], '2027-01-01', '2027-03-31');
  assertEqual(monthlyOut.map((e) => e.instanceDate), ['2027-01-31', '2027-02-28', '2027-03-31']);

  // Safety cap: daily over 5 years must cap at <= 200 and never hang
  const hugeDaily = {
    id: 'rec-3',
    title: '毎日テスト',
    allDay: true,
    start: '2026-01-01',
    end: '2026-01-02',
    memberIds: ['memberA'],
    rrule: 'FREQ=DAILY',
  };
  const capped = expandRecurringEvents([hugeDaily], '2026-01-01', '2030-12-31');
  assert(capped.length <= 200 && capped.length > 0, `Expected 1..200 instances, got ${capped.length}`);
});

// ============================================================================
// 4. Conflict Detection
// ============================================================================
test('conflicts: same-member overlap detected; different members & touching boundaries ignored', () => {
  const events = [
    {
      id: 'e1',
      title: '会議',
      allDay: false,
      start: '2026-12-27T17:30:00+09:00',
      end: '2026-12-27T19:00:00+09:00',
      memberIds: ['memberA'],
      category: 'work',
    },
    {
      id: 'e2',
      title: 'お迎え',
      allDay: false,
      start: '2026-12-27T18:00:00+09:00',
      end: '2026-12-27T18:30:00+09:00',
      memberIds: ['memberA', 'memberC'],
      category: 'pickup',
    },
    {
      id: 'e3',
      title: '買い物',
      allDay: false,
      start: '2026-12-27T18:00:00+09:00',
      end: '2026-12-27T18:30:00+09:00',
      memberIds: ['memberB'],
      category: 'shopping',
    },
    {
      id: 'e4',
      title: '晩ごはん',
      allDay: false,
      start: '2026-12-27T19:00:00+09:00',
      end: '2026-12-27T20:00:00+09:00',
      memberIds: ['memberA', 'memberB', 'memberC'],
      category: 'event',
    },
    {
      id: 'e5',
      title: '終日予定',
      allDay: true,
      start: '2026-12-27',
      end: '2026-12-28',
      memberIds: ['memberA'],
    },
  ];

  const map = detectConflicts(events, '2026-12-27');
  assertEqual(map.has('e1'), true);
  assertEqual(map.has('e2'), true);
  assertEqual(map.has('e3'), false);
  assertEqual(map.has('e4'), false); // 19:00 touching boundary is NOT a conflict
  assertEqual(map.has('e5'), false); // all-day ignored
  assertEqual(map.get('e1')[0].memberIds, ['memberA']);
  assertEqual(map.get('e1')[0].overlapStart, '18:00');
  assertEqual(map.get('e1')[0].overlapEnd, '18:30');

  const pickups = getPickupEvents(events);
  assertEqual(pickups.length, 1);
  assertEqual(pickups[0].eventId, 'e2');
});

// ============================================================================
// 5. LocalDemoProvider CRUD, Undo, Reset, Export/Import Validation
// ============================================================================
test('LocalDemoProvider: seed, CRUD, undo, reset, and strict JSON import validation', async () => {
  const storage = createMemoryStorageMock();
  const provider = new LocalDemoProvider({ storage, anchorDateKey: '2026-12-27' });

  const initial = await provider.listEvents();
  assert(initial.length >= 15, `Expected seeded events >= 15, got ${initial.length}`);
  assertEqual(provider.canUndo(), false);

  const created = await provider.createEvent({
    title: 'テスト予定',
    allDay: false,
    start: '2026-12-27T12:00:00+09:00',
    end: '2026-12-27T13:00:00+09:00',
    memberIds: ['memberB'],
    category: 'other',
  });
  assertEqual(provider.canUndo(), true);
  assertEqual((await provider.listEvents()).length, initial.length + 1);

  const updated = await provider.updateEvent(created.id, { title: 'テスト予定（更新）' });
  assertEqual(updated.title, 'テスト予定（更新）');

  // Undo update
  assertEqual(await provider.undoLastChange(), true);
  const afterUndoUpdate = (await provider.listEvents()).find((e) => e.id === created.id);
  assertEqual(afterUndoUpdate.title, 'テスト予定');

  // Export & re-import roundtrip
  const exported = await provider.exportJson();
  await provider.deleteEvent(created.id);
  const res = await provider.importJson(exported);
  assertEqual(res.importedCount, initial.length + 1);

  // Strict import validation rejects malformed payloads
  let rejectedBadJson = false;
  try {
    await provider.importJson('{not-json');
  } catch {
    rejectedBadJson = true;
  }
  assert(rejectedBadJson, 'Should reject malformed JSON');

  let rejectedBadDates = false;
  try {
    await provider.importJson({
      events: [{ title: 'Bad', allDay: true, start: '2026-12-28', end: '2026-12-27', memberIds: ['memberA'] }],
    });
  } catch {
    rejectedBadDates = true;
  }
  assert(rejectedBadDates, 'Should reject all-day event where end <= start');

  await provider.resetDemoData('2026-12-27');
  assertEqual((await provider.listEvents()).length, initial.length);
});

// ============================================================================
// 6. GoogleCalendarProvider Mappers & Mocked Fetch (410, 412, 401, 429)
// ============================================================================
test('GoogleCalendarProvider: toGoogleEvent / fromGoogleEvent roundtrip & native fallback', () => {
  const input = {
    title: 'スイミング',
    allDay: false,
    start: '2026-12-27T16:00:00+09:00',
    end: '2026-12-27T17:15:00+09:00',
    memberIds: ['memberB', 'memberC'],
    category: 'school',
    location: '市民プール',
    description: 'ゴーグル持参',
    rrule: 'FREQ=WEEKLY',
  };
  const gPayload = toGoogleEvent(input);
  assertEqual(gPayload.summary, 'スイミング');
  assertEqual(gPayload.start.timeZone, 'Asia/Tokyo');
  assertEqual(gPayload.extendedProperties.shared.members, 'memberB,memberC');
  assertEqual(gPayload.extendedProperties.shared.category, 'school');
  assertEqual(gPayload.extendedProperties.shared.v, '1');
  assertEqual(gPayload.recurrence, ['RRULE:FREQ=WEEKLY']);

  const roundtrip = fromGoogleEvent({ id: 'g1', etag: '"etag-1"', ...gPayload });
  assertEqual(roundtrip.memberIds, ['memberB', 'memberC']);
  assertEqual(roundtrip.category, 'school');
  assertEqual(roundtrip.rrule, 'FREQ=WEEKLY');

  // Native GCal event without extendedProperties defaults to ALL 3 members
  const nativeEvent = fromGoogleEvent({
    id: 'g-native',
    summary: 'ネイティブ作成予定',
    start: { date: '2026-12-27' },
    end: { date: '2026-12-28' },
  });
  assertEqual(nativeEvent.allDay, true);
  assertEqual(nativeEvent.memberIds, ['memberA', 'memberB', 'memberC']);
});

test('GoogleCalendarProvider: sync 410 Gone triggers full resync & never mixes forbidden params', async () => {
  const calls = [];
  const storage = createMemoryStorageMock();
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.includes('syncToken=stale-token')) {
      assert(!url.includes('timeMin='), 'syncToken must not be combined with timeMin');
      assert(!url.includes('singleEvents='), 'syncToken must not be combined with singleEvents');
      assert(!url.includes('orderBy='), 'syncToken must not be combined with orderBy');
      return mockResponse(410, { error: { code: 410, message: 'Sync token is no longer valid' } });
    }
    return mockResponse(200, {
      items: [
        {
          id: 'g-full-1',
          summary: '再同期予定',
          start: { date: '2026-12-27' },
          end: { date: '2026-12-28' },
          etag: '"e1"',
        },
      ],
      nextSyncToken: 'fresh-token-2',
    });
  };

  const provider = new GoogleCalendarProvider({
    calendarId: 'family@group.calendar.google.com',
    storage,
    fetchImpl,
  });
  provider._setInMemoryTokenForTest('fake-token', 3600);

  const res = await provider.sync({ timeMin: '2026-12-01T00:00:00+09:00' }, 'stale-token');
  assertEqual(res.fullSync, true);
  assertEqual(res.syncToken, 'fresh-token-2');
  assertEqual(res.events.length, 1);
  assert(calls[0].url.includes('family%40group.calendar.google.com'), 'calendarId must be URL-encoded');
  assertEqual(calls.length, 2);
});

test('GoogleCalendarProvider: updateEvent 412 throws ConflictError with If-Match header', async () => {
  const storage = createMemoryStorageMock();
  let capturedIfMatch = null;
  const fetchImpl = async (url, init) => {
    if (init.method === 'PATCH') {
      capturedIfMatch = init.headers['If-Match'];
      return mockResponse(412, { error: { code: 412 } });
    }
    return mockResponse(200, {
      id: 'ev-1',
      summary: 'サーバー最新',
      start: { date: '2026-12-27' },
      end: { date: '2026-12-28' },
      etag: '"etag-new"',
    });
  };

  const provider = new GoogleCalendarProvider({ storage, fetchImpl });
  provider._setInMemoryTokenForTest('fake-token', 3600);

  let caught = null;
  try {
    await provider.updateEvent('ev-1', { title: '古い編集', allDay: true, start: '2026-12-27', end: '2026-12-28' }, '"etag-old"');
  } catch (err) {
    caught = err;
  }
  assert(caught instanceof ConflictError, 'Expected ConflictError');
  assertEqual(capturedIfMatch, '"etag-old"');
  assertEqual(caught.latestEvent?.title, 'サーバー最新');
});

test('GoogleCalendarProvider: 401 expires token & 429 retries with backoff', async () => {
  const storage = createMemoryStorageMock();

  // 401 test
  const provider401 = new GoogleCalendarProvider({
    storage,
    fetchImpl: async () => mockResponse(401, { error: { code: 401 } }),
  });
  provider401._setInMemoryTokenForTest('expired-tok', 3600);
  let threw401 = false;
  try {
    await provider401.listEvents({});
  } catch (err) {
    threw401 = err instanceof AuthExpiredError;
  }
  assert(threw401, 'Expected AuthExpiredError on 401');
  assertEqual(provider401.getAuthState().status, 'expired');

  // 429 backoff test
  let attempts = 0;
  const provider429 = new GoogleCalendarProvider({
    storage,
    baseRetryDelayMs: 5,
    maxRetries: 2,
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return mockResponse(429, { error: { code: 429 } });
      return mockResponse(200, { items: [] });
    },
  });
  provider429._setInMemoryTokenForTest('ok-tok', 3600);
  const evs = await provider429.listEvents({});
  assertEqual(evs, []);
  assertEqual(attempts, 2);
});

// ============================================================================
// 7. Adversarial Regression Tests (Rounds 1-5 & 11-15)
// ============================================================================
test('regression [R2-2, R3-1, R3-2, R3-3, R4-2]: PATCH union null, signOut wipe, calendar switch, recurring exceptions, pending preservation', async () => {
  // R3-1: PATCH union nullification
  const patchAllDay = toGoogleEvent(
    { title: '終日化', allDay: true, start: '2026-12-27', end: '2026-12-28', memberIds: ['memberA'] },
    { forPatch: true }
  );
  assertEqual(patchAllDay.start.date, '2026-12-27');
  assertEqual(patchAllDay.start.dateTime, null);
  assertEqual(patchAllDay.end.dateTime, null);

  const patchTimed = toGoogleEvent(
    { title: '時刻化', allDay: false, start: '2026-12-27T09:00:00+09:00', end: '2026-12-27T10:00:00+09:00', memberIds: ['memberA'] },
    { forPatch: true }
  );
  assertEqual(patchTimed.start.date, null);
  assertEqual(patchTimed.end.date, null);
  assertEqual(patchTimed.start.timeZone, 'Asia/Tokyo');

  // R3-2 + R4-2 + R2-2: Calendar switch forces full sync, preserves pending ops on same cal, signOut wipes all
  const storage = createMemoryStorageMock();
  await storage.putEvent({
    id: 'pending_offline_1',
    title: 'オフライン作成',
    allDay: true,
    start: '2026-12-27',
    end: '2026-12-28',
    memberIds: ['memberA'],
    syncStatus: 'pending_create',
  });
  await storage.setMeta('lastSyncedCalendarId', 'calA@group.calendar.google.com');

  const provider = new GoogleCalendarProvider({
    calendarId: 'calA@group.calendar.google.com',
    storage,
    fetchImpl: async () => mockResponse(200, {
      items: [
        {
          id: 'master-1',
          summary: '毎週ミーティング',
          start: { dateTime: '2026-12-01T10:00:00+09:00' },
          end: { dateTime: '2026-12-01T11:00:00+09:00' },
          recurrence: ['RRULE:FREQ=WEEKLY'],
        },
        {
          id: 'master-1_20261208',
          status: 'cancelled',
          recurringEventId: 'master-1',
          originalStartTime: { dateTime: '2026-12-08T10:00:00+09:00' },
        },
      ],
      nextSyncToken: 'tok-A',
    }),
  });
  provider._setInMemoryTokenForTest('fake-tok', 3600);

  await provider.sync({});
  const stored = await storage.getAllEvents();
  // Pending offline event preserved across full resync!
  assert(stored.some((e) => e.id === 'pending_offline_1'), 'Pending unsynced event must survive full resync');
  // Cancelled exception tombstone suppresses 2026-12-08 on expandRecurringEvents!
  const expanded = expandRecurringEvents(stored, '2026-12-01', '2026-12-20');
  const masterDates = expanded.filter((e) => e.masterId === 'master-1').map((e) => e.instanceDate);
  assertEqual(masterDates, ['2026-12-01', '2026-12-15']);

  // R2-2: signOut wipes cached events & meta
  await provider.signOut();
  assertEqual((await storage.getAllEvents()).length, 0);
  assertEqual(await storage.getMeta('lastSyncedCalendarId'), null);
});

test('regression [R3-3]: recurrence supports FREQ=YEARLY, BYDAY=TU,TH, and fast-forwards 6-year-old daily series', () => {
  const yearlyEv = {
    id: 'bday',
    title: '誕生日',
    allDay: true,
    start: '2020-05-10',
    end: '2020-05-11',
    memberIds: ['memberC'],
    rrule: 'FREQ=YEARLY',
  };
  const yearlyOut = expandRecurringEvents([yearlyEv], '2026-01-01', '2026-12-31');
  assertEqual(yearlyOut.map((e) => e.instanceDate), ['2026-05-10']);
  assertEqual(formatRruleLabel('FREQ=YEARLY'), '毎年');

  const oldDaily = {
    id: 'old-daily',
    title: '6年前の毎日予定',
    allDay: true,
    start: '2020-01-01',
    end: '2020-01-02',
    memberIds: ['memberA'],
    rrule: 'FREQ=DAILY',
  };
  const fastForwarded = expandRecurringEvents([oldDaily], '2026-12-27', '2026-12-29');
  assertEqual(fastForwarded.map((e) => e.instanceDate), ['2026-12-27', '2026-12-28', '2026-12-29']);

  const byDayEv = {
    id: 'tu-th',
    title: '火木レッスン',
    allDay: true,
    start: '2026-12-01', // Tue
    end: '2026-12-02',
    memberIds: ['memberC'],
    rrule: 'FREQ=WEEKLY;BYDAY=TU,TH',
  };
  const byDayOut = expandRecurringEvents([byDayEv], '2026-12-01', '2026-12-10');
  assertEqual(byDayOut.map((e) => e.instanceDate), ['2026-12-01', '2026-12-03', '2026-12-08', '2026-12-10']);
});

test('regression [R5-1..R5-4]: LocalDemoProvider rejects invalid dates, 0-duration, bad RRULE, >2MB, and unsafe IDs', async () => {
  const storage = createMemoryStorageMock();
  const provider = new LocalDemoProvider({ storage, anchorDateKey: '2026-12-27' });

  const mustReject = async (payload, label) => {
    let failed = false;
    try {
      await provider.importJson(payload);
    } catch {
      failed = true;
    }
    assert(failed, `Should reject: ${label}`);
  };

  await mustReject({ events: [{ title: 'Crash', allDay: true, start: '9999-12-30', end: '9999-12-31' }] }, 'year > 2100');
  await mustReject({ events: [{ title: 'Feb31', allDay: true, start: '2026-02-31', end: '2026-03-01' }] }, 'non-existent Feb 31');
  await mustReject({ events: [{ title: 'Zero', allDay: false, start: '2026-12-27T10:00:00+09:00', end: '2026-12-27T10:00:00+09:00' }] }, '0-duration timed event');
  await mustReject({ events: [{ title: 'BadRule', allDay: true, start: '2026-12-27', end: '2026-12-28', rrule: 'GARBAGE' }] }, 'invalid rrule');
  await mustReject('x'.repeat(2 * 1024 * 1024 + 10), '>2MB JSON string');

  // Prototype-pollution & collision IDs get regenerated safely, and UTC 'Z' normalizes to +09:00
  await provider.importJson({
    schema: 'family-calendar-v1',
    events: [
      {
        id: '__proto__',
        title: 'Safe\u202ETitle',
        allDay: false,
        start: '2026-12-26T15:30:00Z',
        end: '2026-12-26T16:30:00Z',
        memberIds: ['memberA'],
      },
    ],
  });
  const imported = await provider.listEvents();
  assertEqual(imported.length, 1);
  assert(imported[0].id !== '__proto__', 'Forbidden ID must be regenerated');
  assertEqual(imported[0].title, 'SafeTitle');
  assertEqual(imported[0].start, '2026-12-27T00:30:00+09:00');
  assertEqual(imported[0].end, '2026-12-27T01:30:00+09:00');
});

test('regression [holidays + dateUtils]: 2029-01-01 boundary & non-throwing extractJstDateKey', () => {
  assertEqual(getHolidayName('2029-01-01'), '元日');
  assertEqual(getHolidayName('2026-01-01T00:00:00Z'), null); // strict YYYY-MM-DD
});

// ============================================================================
// 8. Real storage.js Isolation, Outbox Coalescing, flushOutbox & DOM Security
// ============================================================================
test('regression [R19-1, R20-1]: real storage.js demo_events isolation, outbox coalescing, and flushOutbox cleanup', async () => {
  await realStorage.clearAllLocalData();

  // Cross-mode store isolation: demo_events vs events
  await realStorage.putDemoEvent({ id: 'd1', title: 'デモ予定' });
  await realStorage.putEvent({ id: 'g1', title: 'Google予定' });
  assertEqual((await realStorage.getAllDemoEvents()).map((e) => e.id), ['d1']);
  assertEqual((await realStorage.getAllEvents()).map((e) => e.id), ['g1']);

  // Outbox coalescing: create + update => merged create; create + delete => dropped
  await realStorage.enqueueOutbox({ type: 'create', tempId: 'pending_1', calendarId: 'calA', payload: { title: 'v1' } });
  await realStorage.enqueueOutbox({ type: 'update', eventId: 'pending_1', calendarId: 'calA', payload: { title: 'v2' } });
  let ops = await realStorage.getOutbox();
  assertEqual(ops.length, 1);
  assertEqual(ops[0].type, 'create');
  assertEqual(ops[0].payload.title, 'v2');

  await realStorage.enqueueOutbox({ type: 'delete', eventId: 'pending_1', calendarId: 'calA' });
  assertEqual((await realStorage.getOutbox()).length, 0);

  // update + delete preserves original server etag
  await realStorage.enqueueOutbox({ type: 'update', eventId: 'g1', calendarId: 'calA', etag: '"e1"', payload: { title: 'u1' } });
  await realStorage.enqueueOutbox({ type: 'delete', eventId: 'g1', calendarId: 'calA', etag: '"e2"' });
  ops = await realStorage.getOutbox();
  assertEqual(ops.length, 1);
  assertEqual(ops[0].type, 'delete');
  assertEqual(ops[0].etag, '"e1"');

  // flushOutbox permanent 404 cleans up both outbox AND pending_* event in STORE_EVENTS
  await realStorage.clearOutbox();
  await realStorage.putEvent({ id: 'pending_dead', title: '失敗予定', syncStatus: 'pending_create' });
  await realStorage.enqueueOutbox({
    type: 'create',
    tempId: 'pending_dead',
    calendarId: 'calX@group.calendar.google.com',
    payload: { title: '失敗予定', allDay: true, start: '2026-12-27', end: '2026-12-28', memberIds: ['memberA'] },
  });
  let requestedUrl = '';
  const provider = new GoogleCalendarProvider({
    calendarId: 'calY@group.calendar.google.com',
    storage: realStorage,
    fetchImpl: async (url) => {
      requestedUrl = url;
      return mockResponse(400, { error: { code: 400 } });
    },
  });
  provider._setInMemoryTokenForTest('tok', 3600);
  const flushed = await provider.flushOutbox();
  assert(requestedUrl.includes('calX%40group.calendar.google.com'), 'flushOutbox must route to op.calendarId');
  assertEqual(flushed.failed.length, 1);
  assertEqual(flushed.failed[0].permanent, true);
  assertEqual((await realStorage.getOutbox()).length, 0);
  assert(!(await realStorage.getAllEvents()).some((e) => e.id === 'pending_dead'), 'Permanent failed create must be removed from STORE_EVENTS');

  // deleteMetaByPrefix
  await realStorage.setMeta('syncToken:cal1', 't1');
  await realStorage.setMeta('syncToken:cal2', 't2');
  await realStorage.setMeta('theme', 'light');
  await realStorage.deleteMetaByPrefix('syncToken:');
  assertEqual(await realStorage.getMeta('syncToken:cal1'), undefined);
  assertEqual(await realStorage.getMeta('syncToken:cal2'), undefined);
  assertEqual(await realStorage.getMeta('theme'), 'light');

  await realStorage.clearAllLocalData();
});

test('regression [R20-2, R20-3, R17-1]: WKST=MO biweekly SA/SU, exception masterId, clearUndoHistory', async () => {
  // Biweekly weekend starting Sat 2026-12-26 MUST include Sun 2026-12-27!
  const weekendEv = {
    id: 'wknd',
    title: '隔週土日',
    allDay: true,
    start: '2026-12-26',
    end: '2026-12-27',
    memberIds: ['memberA'],
    rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,SU',
  };
  const out = expandRecurringEvents([weekendEv], '2026-12-26', '2027-01-12');
  assertEqual(out.map((e) => e.instanceDate), ['2026-12-26', '2026-12-27', '2027-01-09', '2027-01-10']);

  // Standalone Google exception preserves its own id as masterId
  const excEv = {
    id: 'master-1_20261210',
    recurringEventId: 'master-1',
    originalStartTime: '2026-12-08T10:00:00+09:00',
    title: '振替会議',
    allDay: false,
    start: '2026-12-10T10:00:00+09:00',
    end: '2026-12-10T11:00:00+09:00',
    memberIds: ['memberA'],
  };
  const excOut = expandRecurringEvents([excEv], '2026-12-01', '2026-12-31');
  assertEqual(excOut[0].masterId, 'master-1_20261210');

  // clearUndoHistory clears undo stack
  const storage = createMemoryStorageMock();
  const demo = new LocalDemoProvider({ storage, anchorDateKey: '2026-12-27' });
  await demo.createEvent({ title: '一時', allDay: true, start: '2026-12-27', end: '2026-12-28', memberIds: ['memberA'] });
  assertEqual(demo.canUndo(), true);
  demo.clearUndoHistory();
  assertEqual(demo.canUndo(), false);
});

test('regression [R19-2]: js/ui/dom.js blocks XSS attributes/schemes & strips trailing JP punctuation', () => {
  if (typeof document === 'undefined') return;
  const badLink = el('a', { href: 'javascript:alert(1)', onclick: 'alert(1)' }, 'bad');
  assertEqual(badLink.getAttribute('href'), null);
  assertEqual(badLink.getAttribute('onclick'), null);

  const box = el('div');
  renderSafeTextWithLinks(box, '詳細（https://example.com/menu）と https://user:pass@evil.example/');
  const anchors = box.querySelectorAll('a');
  assertEqual(anchors.length, 1);
  assertEqual(anchors[0].getAttribute('href'), 'https://example.com/menu');
  assert(box.textContent.includes('）と'), 'Trailing Japanese closing paren must remain text');

  const styled = resolveThemedStyle({ color: '#0B6E99', softBg: '#EBF5FA', softText: '#0B5577' });
  assert(typeof styled.color === 'string' && styled.color.startsWith('#'));
});

test('regression [R6-1, R6-3, R7-1, R7-2, R8-3]: UTC Z EXDATE/UNTIL -> JST, MONTHLY BYDAY=2TU, strict toRfc3339Jst, empty memberIds conflict', () => {
  // R6-3: toRfc3339Jst rejects invalid dates and out-of-range times
  let badDateRejected = false;
  try { toRfc3339Jst('2026-02-31', '09:00'); } catch { badDateRejected = true; }
  assert(badDateRejected, 'toRfc3339Jst must reject 2026-02-31');

  let badTimeRejected = false;
  try { toRfc3339Jst('2026-12-27', '24:00'); } catch { badTimeRejected = true; }
  assert(badTimeRejected, 'toRfc3339Jst must reject 24:00');

  // R7-1: 20270101T230000Z === 2027-01-02T08:00:00+09:00 (JST!)
  const gEv = fromGoogleEvent({
    id: 'morning-trash',
    summary: '朝ゴミ出し',
    start: { dateTime: '2027-01-01T08:00:00+09:00' },
    end: { dateTime: '2027-01-01T08:20:00+09:00' },
    recurrence: [
      'RRULE:FREQ=DAILY;UNTIL=20270102T230000Z', // 2027-01-03 08:00 JST
      'EXDATE:20270101T230000Z',                // excludes 2027-01-02 JST!
    ],
  });
  assertEqual(gEv.exdates, ['2027-01-02']);
  const expanded = expandRecurringEvents([gEv], '2027-01-01', '2027-01-05');
  assertEqual(expanded.map((e) => e.instanceDate), ['2027-01-01', '2027-01-03']);

  // R7-2: MONTHLY BYDAY=2TU (2nd Tuesday of Jan & Feb 2027: Jan 12, Feb 9)
  const monthly2Tu = {
    id: 'm2tu',
    title: '第2火曜',
    allDay: true,
    start: '2027-01-12',
    end: '2027-01-13',
    memberIds: ['memberB'],
    rrule: 'FREQ=MONTHLY;BYDAY=2TU',
  };
  const m2Out = expandRecurringEvents([monthly2Tu], '2027-01-01', '2027-02-28');
  assertEqual(m2Out.map((e) => e.instanceDate), ['2027-01-12', '2027-02-09']);

  // R8-3: empty memberIds treated as 全員 for conflict detection
  const cMap = detectConflicts([
    { id: 'c1', title: 'A', allDay: false, start: '2026-12-27T10:00:00+09:00', end: '2026-12-27T11:00:00+09:00', memberIds: [] },
    { id: 'c2', title: 'B', allDay: false, start: '2026-12-27T10:30:00+09:00', end: '2026-12-27T11:30:00+09:00', memberIds: ['memberA'] },
  ], '2026-12-27');
  assertEqual(cMap.has('c1'), true);
  assertEqual(cMap.has('c2'), true);
});

test('regression [R6-3, R7-1, R8-1, R8-2]: signOut reset, flushOutbox 400 reconcile, date rollover/sub-min/surrogate, WKST/BYMONTHDAY/BYMONTH, overnight conflict', async () => {
  // R6-3a: signOut resets calendarId & googleCalendarId to 'primary'
  const mem = createMemoryStorageMock();
  await mem.setMeta('googleCalendarId', 'family@group.calendar.google.com');
  const gp = new GoogleCalendarProvider({ calendarId: 'family@group.calendar.google.com', storage: mem });
  gp._setInMemoryTokenForTest('tok', 3600);
  await gp.signOut();
  assertEqual(gp._calendarId, 'primary');
  assertEqual(await mem.getMeta('googleCalendarId'), 'primary');

  // R6-3b: flushOutbox on permanent 400 update fetches server snapshot instead of stamping rejected local payload as synced
  const mem2 = createMemoryStorageMock();
  await mem2.putEvent({ id: 'ev1', title: 'RejectedLocal', syncStatus: 'pending_update', memberIds: ['memberA'] });
  await mem2.enqueueOutbox({
    type: 'update',
    calendarId: 'primary',
    eventId: 'ev1',
    etag: '"e1"',
    payload: { title: 'RejectedLocal', allDay: true, start: '2026-12-27', end: '2026-12-28', memberIds: ['memberA'] },
  });
  let callNum = 0;
  const gp2 = new GoogleCalendarProvider({
    calendarId: 'primary',
    storage: mem2,
    fetchImpl: async (_url, init) => {
      callNum += 1;
      if (init?.method === 'PATCH') return mockResponse(400, { error: { code: 400 } });
      return mockResponse(200, {
        id: 'ev1',
        summary: 'ServerAuthoritative',
        etag: '"e2"',
        start: { date: '2026-12-27' },
        end: { date: '2026-12-28' },
      });
    },
  });
  gp2._setInMemoryTokenForTest('tok', 3600);
  await gp2.flushOutbox();
  const storedAfter400 = await mem2.getAllEvents();
  assertEqual(storedAfter400[0].title, 'ServerAuthoritative');
  assertEqual(storedAfter400[0].etag, '"e2"');
  assertEqual(callNum, 2);

  // R7-1a: non-leap Feb 29 UTC timestamp must be rejected (no silent V8 rollover to Mar 1)
  let rolloverRejected = false;
  try {
    validateAndSanitizeEvent({
      title: 'BadFeb29',
      allDay: false,
      start: '2026-02-29T10:00:00Z',
      end: '2026-02-29T11:00:00Z',
    });
  } catch {
    rolloverRejected = true;
  }
  assert(rolloverRejected, '2026-02-29T10:00:00Z must be rejected');

  // R7-1b: sub-minute timed event must be rejected after minute-precision canonicalization
  let subMinRejected = false;
  try {
    validateAndSanitizeEvent({
      title: 'SubMin',
      allDay: false,
      start: '2026-12-27T10:00:00+09:00',
      end: '2026-12-27T10:00:30+09:00',
    });
  } catch {
    subMinRejected = true;
  }
  assert(subMinRejected, 'Sub-minute event collapsing to 0-duration must be rejected');

  // R7-1c: surrogate pair at 120-char boundary must not produce a lone surrogate
  const longEmoji = validateAndSanitizeEvent({
    title: 'あ'.repeat(119) + '𠮷',
    allDay: true,
    start: '2026-12-27',
    end: '2026-12-28',
  });
  assertEqual(Array.from(longEmoji.title).length, 120);
  assert(longEmoji.title.endsWith('𠮷'), 'Surrogate pair must remain intact');

  // R7-1d: preserve valid exdates/exdateLines when rrule is set
  const withEx = validateAndSanitizeEvent({
    title: 'Recurring',
    allDay: true,
    start: '2026-12-27',
    end: '2026-12-28',
    rrule: 'FREQ=DAILY',
    exdates: ['2026-12-29'],
    exdateLines: ['EXDATE;VALUE=DATE:20261229'],
  });
  assertEqual(withEx.exdates, ['2026-12-29']);
  assertEqual(withEx.exdateLines, ['EXDATE;VALUE=DATE:20261229']);

  // R8-1: WKST, BYMONTHDAY (positive & negative), BYMONTH + YEARLY BYDAY
  assertEqual(parseRrule('FREQ=MONTHLY;BYMONTHDAY=0'), null);
  assertEqual(parseRrule('FREQ=YEARLY;BYMONTH=13'), null);
  assertEqual(parseRrule('FREQ=WEEKLY;WKST=XX'), null);

  const md15 = expandRecurringEvents(
    [{ id: 'md15', title: '15日', allDay: true, start: '2028-01-31', end: '2028-02-01', memberIds: ['memberA'], rrule: 'FREQ=MONTHLY;BYMONTHDAY=15' }],
    '2028-01-01',
    '2028-04-30'
  );
  assertEqual(md15.map((e) => e.instanceDate), ['2028-02-15', '2028-03-15', '2028-04-15']);

  const mdNeg1 = expandRecurringEvents(
    [{ id: 'mdn1', title: '月末', allDay: true, start: '2028-01-31', end: '2028-02-01', memberIds: ['memberA'], rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1' }],
    '2028-01-01',
    '2028-03-31'
  );
  assertEqual(mdNeg1.map((e) => e.instanceDate), ['2028-01-31', '2028-02-29', '2028-03-31']);

  const mothersDay = expandRecurringEvents(
    [{ id: 'md', title: '母の日', allDay: true, start: '2026-01-01', end: '2026-01-02', memberIds: ['memberB'], rrule: 'FREQ=YEARLY;BYMONTH=5;BYDAY=2SU' }],
    '2026-01-01',
    '2027-12-31'
  );
  assertEqual(mothersDay.map((e) => e.instanceDate), ['2026-05-10', '2027-05-09']);

  const wkstSu = expandRecurringEvents(
    [{ id: 'ws', title: 'WKST=SU', allDay: true, start: '2026-12-26', end: '2026-12-27', memberIds: ['memberA'], rrule: 'FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SA,SU' }],
    '2026-12-26',
    '2027-01-12'
  );
  assertEqual(wkstSu.map((e) => e.instanceDate), ['2026-12-26', '2027-01-03', '2027-01-09']);

  // R8-2: detectConflicts without dateKey compares per shared calendar date on overnight events
  const overnight = {
    id: 'ov1',
    title: '夜勤',
    allDay: false,
    start: '2026-12-27T22:00:00+09:00',
    end: '2026-12-28T06:00:00+09:00',
    memberIds: ['memberA'],
  };
  const earlyNext = {
    id: 'ov2',
    title: '早朝',
    allDay: false,
    start: '2026-12-28T05:00:00+09:00',
    end: '2026-12-28T07:00:00+09:00',
    memberIds: ['memberA'],
  };
  const lateNext = {
    id: 'ov3',
    title: '翌晩',
    allDay: false,
    start: '2026-12-28T22:30:00+09:00',
    end: '2026-12-28T23:30:00+09:00',
    memberIds: ['memberA'],
  };
  const cOvernightReal = detectConflicts([overnight, earlyNext]);
  assertEqual(cOvernightReal.size, 2);
  const cOvernightFalse = detectConflicts([overnight, lateNext]);
  assertEqual(cOvernightFalse.size, 0);
});

// ============================================================================
// 9. Auto Color-Coding Tag Parsing & Multi-Calendar Read-Only Display
// ============================================================================
test('tag parsing: [パパ], 【ママ・子ども】, [パパ, 子ども], [A], [全員], #子ども, custom names, and prefix stripping', () => {
  // Leading bracket prefix stripped cleanly when non-empty title remains
  const t1 = parseMemberTagsFromText('[パパ] 歯医者', '');
  assertEqual(t1.memberIds, ['memberA']);
  assertEqual(t1.cleanTitle, '歯医者');

  // Full-width brackets with multiple members separated by ・
  const t2 = parseMemberTagsFromText('【ママ・子ども】ピアノ発表会', '');
  assertEqual(t2.memberIds, ['memberB', 'memberC']);
  assertEqual(t2.cleanTitle, 'ピアノ発表会');

  // Comma-separated members
  const t3 = parseMemberTagsFromText('[パパ, 子ども] 公園サッカー', '');
  assertEqual(t3.memberIds, ['memberA', 'memberC']);
  assertEqual(t3.cleanTitle, '公園サッカー');

  // Short alias [A] and [全員]
  const t4 = parseMemberTagsFromText('[A] 出張', '');
  assertEqual(t4.memberIds, ['memberA']);
  assertEqual(t4.cleanTitle, '出張');

  const t5 = parseMemberTagsFromText('[全員] 家族旅行', '');
  assertEqual(t5.memberIds, ['memberA', 'memberB', 'memberC']);
  assertEqual(t5.cleanTitle, '家族旅行');

  // Pure tag-only title keeps original title (never becomes empty)
  const tOnly = parseMemberTagsFromText('[パパ]', '');
  assertEqual(tOnly.memberIds, ['memberA']);
  assertEqual(tOnly.cleanTitle, '[パパ]');

  // Non-member bracket is NOT stripped and does NOT match
  const tNonMember = parseMemberTagsFromText('[重要] 定例ミーティング', '');
  assertEqual(tNonMember.memberIds, null);
  assertEqual(tNonMember.cleanTitle, '[重要] 定例ミーティング');

  // Description #tag parsing (leaves description intact)
  const tDesc = parseMemberTagsFromText('小児科検診', '持ち物：母子手帳 #子ども');
  assertEqual(tDesc.memberIds, ['memberC']);
  assertEqual(tDesc.cleanTitle, '小児科検診');

  // Description bracket tag parsing
  const tDescBracket = parseMemberTagsFromText('ランチ', '場所：駅前カフェ 【ママ】');
  assertEqual(tDescBracket.memberIds, ['memberB']);
  assertEqual(tDescBracket.cleanTitle, 'ランチ');

  // Custom renamed members (both full name & short name) + built-in aliases still work
  const customMembers = [
    { id: 'memberA', name: '太郎', short: '太' },
    { id: 'memberB', name: '花子', short: '花' },
    { id: 'memberC', name: 'ゆうた', short: 'ゆ' },
  ];
  const tCustom1 = parseMemberTagsFromText('[太郎] ゴルフ', '', customMembers);
  assertEqual(tCustom1.memberIds, ['memberA']);
  assertEqual(tCustom1.cleanTitle, 'ゴルフ');

  const tCustom2 = parseMemberTagsFromText('運動会', 'お弁当あり #花子 #ゆうた', customMembers);
  assertEqual(tCustom2.memberIds, ['memberB', 'memberC']);
  assertEqual(tCustom2.cleanTitle, '運動会');

  const tCustomAlias = parseMemberTagsFromText('[パパ] 美容院', '', customMembers);
  assertEqual(tCustomAlias.memberIds, ['memberA']);
  assertEqual(tCustomAlias.cleanTitle, '美容院');

  // fromGoogleEvent priority: extendedProperties.shared.members > tag parsing > defaultMemberIds > ALL
  const evExtProp = fromGoogleEvent({
    id: 'prio-1',
    summary: '[パパ] 歯医者',
    start: { date: '2026-12-27' },
    end: { date: '2026-12-28' },
    extendedProperties: { shared: { members: 'memberB' } },
  });
  assertEqual(evExtProp.memberIds, ['memberB']);
  assertEqual(evExtProp.title, '[パパ] 歯医者');

  const evTag = fromGoogleEvent({
    id: 'prio-2',
    summary: '[パパ] 歯医者',
    description: '診察券持参',
    start: { date: '2026-12-27' },
    end: { date: '2026-12-28' },
  }, { defaultMemberIds: ['memberB'] });
  assertEqual(evTag.memberIds, ['memberA']);
  assertEqual(evTag.title, '歯医者');
  assertEqual(evTag.description, '診察券持参');

  const evDefault = fromGoogleEvent({
    id: 'prio-3',
    summary: '週次定例',
    start: { date: '2026-12-27' },
    end: { date: '2026-12-28' },
  }, { defaultMemberIds: ['memberA'] });
  assertEqual(evDefault.memberIds, ['memberA']);
  assertEqual(evDefault.title, '週次定例');
});

test('multi-calendar: extraCalendars fetch, read-only mapping, primary dedup, 403/404 tolerance, isolation & signOut cleanup', async () => {
  const storage = createMemoryStorageMock();
  const requestedUrls = [];

  const fetchImpl = async (url) => {
    requestedUrls.push(url);
    if (url.includes('work%40company.example')) {
      return mockResponse(200, {
        items: [
          {
            id: 'same-id-as-primary',
            summary: 'プロダクト定例',
            start: { dateTime: '2026-12-27T10:00:00+09:00' },
            end: { dateTime: '2026-12-27T11:00:00+09:00' },
            description: '会議室A',
          },
          {
            id: 'work-2',
            summary: '[ママ] 会社ファミデー',
            start: { date: '2026-12-28' },
            end: { date: '2026-12-29' },
          },
          {
            id: 'work-cancelled',
            status: 'cancelled',
            summary: '中止',
          },
        ],
      });
    }
    if (url.includes('forbidden%40company.example')) {
      return mockResponse(403, { error: { code: 403, errors: [{ reason: 'forbidden' }] } });
    }
    if (url.includes('missing%40company.example')) {
      return mockResponse(404, { error: { code: 404 } });
    }
    return mockResponse(200, { items: [] });
  };

  const provider = new GoogleCalendarProvider({
    calendarId: 'family@group.calendar.google.com',
    storage,
    fetchImpl,
  });
  provider._setInMemoryTokenForTest('tok', 3600);
  provider.setExtraCalendars([
    // Main shared calendar included by accident -> must be excluded to prevent duplicates!
    { id: 'family@group.calendar.google.com', summary: '家族共有', memberId: 'all' },
    { id: 'work@company.example', summary: '会社カレンダー', memberId: 'memberA' },
    { id: 'forbidden@company.example', summary: '閲覧不可カレンダー', memberId: 'memberB' },
    { id: 'missing@company.example', summary: '削除済みカレンダー', memberId: 'all' },
  ]);

  const { events, warnings } = await provider.fetchExtraCalendarEvents({
    timeMin: '2026-12-01T00:00:00+09:00',
    timeMax: '2026-12-31T23:59:59+09:00',
  });

  // Main calendar must NOT be fetched in fetchExtraCalendarEvents
  assert(!requestedUrls.some((u) => u.includes('family%40group.calendar.google.com')), 'Primary calendar must be excluded');
  assertEqual(warnings.length, 2);
  assertEqual(warnings.map((w) => w.status), [403, 404]);
  assertEqual(events.length, 2);

  // Event 1: prefixed ID, readOnly, source metadata, assigned memberA via extra calendar mapping
  assertEqual(events[0].id, 'ext_0_same-id-as-primary');
  assertEqual(events[0].readOnly, true);
  assertEqual(events[0].sourceCalendarId, 'work@company.example');
  assertEqual(events[0].sourceCalendarName, '会社カレンダー');
  assertEqual(events[0].memberIds, ['memberA']);
  assertEqual(events[0].title, 'プロダクト定例');

  // Event 2: explicit [ママ] tag overrides extra calendar defaultMemberIds & strips leading tag
  assertEqual(events[1].id, 'ext_0_work-2');
  assertEqual(events[1].readOnly, true);
  assertEqual(events[1].memberIds, ['memberB']);
  assertEqual(events[1].title, '会社ファミデー');

  // Isolation: cached in meta 'googleExtraEvents' ONLY — never contaminates events store or outbox
  const cachedExtra = await storage.getMeta('googleExtraEvents');
  assertEqual(cachedExtra.length, 2);
  assertEqual((await storage.getAllEvents()).length, 0);
  assertEqual((await storage.getOutbox()).length, 0);

  // signOut wipes both googleExtraCalendars and googleExtraEvents
  await provider.signOut();
  assertEqual(provider.getExtraCalendars(), []);
  assertEqual(await storage.getMeta('googleExtraCalendars'), []);
  assertEqual(await storage.getMeta('googleExtraEvents'), []);
});

test('regression [ext-rec, primary-alias]: extra-calendar recurringEventId never suppresses primary recurring master; primary alias excluded', async () => {
  const storage = createMemoryStorageMock();
  const fetchedUrls = [];
  const provider = new GoogleCalendarProvider({
    calendarId: 'primary',
    storage,
    fetchImpl: async (url) => {
      fetchedUrls.push(url);
      return mockResponse(200, {
        items: [
          {
            id: 'shared_rec_1_20261208T010000Z',
            recurringEventId: 'shared_rec_1',
            originalStartTime: { dateTime: '2026-12-08T10:00:00+09:00' },
            summary: '共有定例（会社側コピー）',
            start: { dateTime: '2026-12-08T10:00:00+09:00' },
            end: { dateTime: '2026-12-08T11:00:00+09:00' },
          },
        ],
      });
    },
  });
  provider._setInMemoryTokenForTest('tok', 3600);
  provider.setExtraCalendars([
    { id: 'taro@gmail.com', summary: '太郎メイン', memberId: 'memberA', primary: true },
    { id: 'work@company.example', summary: '会社', memberId: 'memberA' },
  ]);

  const { events: extraEvents } = await provider.fetchExtraCalendarEvents({
    timeMin: '2026-12-01T00:00:00+09:00',
    timeMax: '2026-12-31T23:59:59+09:00',
  });

  // Primary-aliased calendar excluded when calendarId === 'primary'
  assertEqual(fetchedUrls.length, 1);
  assert(!fetchedUrls[0].includes('taro%40gmail.com'), 'primary-aliased calendar must be excluded');
  assertEqual(extraEvents.length, 1);
  assertEqual(extraEvents[0].recurringEventId, undefined);
  assertEqual(extraEvents[0].originalStartTime, undefined);

  // Primary recurring master with same base ID 'shared_rec_1' must NOT be suppressed on 2026-12-08!
  const primaryMaster = {
    id: 'shared_rec_1',
    title: '家族定例',
    allDay: false,
    start: '2026-12-01T10:00:00+09:00',
    end: '2026-12-01T11:00:00+09:00',
    memberIds: ['memberA', 'memberB'],
    rrule: 'FREQ=WEEKLY',
  };
  const expanded = expandRecurringEvents([primaryMaster, ...extraEvents], '2026-12-01', '2026-12-20');
  const primaryDates = expanded
    .filter((e) => e.masterId === 'shared_rec_1')
    .map((e) => e.instanceDate);
  assertEqual(primaryDates, ['2026-12-01', '2026-12-08', '2026-12-15']);
  assert(expanded.some((e) => e.readOnly && e.id === 'ext_0_shared_rec_1_20261208T010000Z'));
});

test('googleCalendarProvider: keyword auto-assignment, multi-member, manual protection & existing reclassify', async () => {
  // 1. Case-insensitive keyword detection across summary & description
  assertEqual(detectMembersByKeywords('真理の歯医者', ''), ['memberB']);
  assertEqual(detectMembersByKeywords('ランチ', 'まりさんと待ち合わせ'), ['memberB']);
  assertEqual(detectMembersByKeywords('マリ美容院', ''), ['memberB']);
  assertEqual(detectMembersByKeywords('Dinner with MARI', ''), ['memberB']);

  assertEqual(detectMembersByKeywords('壮介 スイミング', ''), ['memberC']);
  assertEqual(detectMembersByKeywords('宗介 定期検診', ''), ['memberC']);
  assertEqual(detectMembersByKeywords('そうすけお迎え', ''), ['memberC']);
  assertEqual(detectMembersByKeywords('ソウスケ英語', ''), ['memberC']);
  assertEqual(detectMembersByKeywords('Sosuke soccer', ''), ['memberC']);
  assertEqual(detectMembersByKeywords('Pick up SOUSUKE', ''), ['memberC']);

  assertEqual(detectMembersByKeywords('45 min with Erica (Shinsuke Kawano)', ''), ['memberA']);
  assertEqual(detectMembersByKeywords('しんすけ通院', ''), ['memberA']);
  assertEqual(detectMembersByKeywords('メモ', 'シンスケ担当'), ['memberA']);

  // 2. Non-matching & English false-positive boundary check
  assertEqual(detectMembersByKeywords('定例ミーティング', 'Marine hotel reservation'), null);

  // 3. Multiple members matched -> assign all matched members
  assertEqual(detectMembersByKeywords('真理と壮介の小児科', ''), ['memberB', 'memberC']);
  assertEqual(detectMembersByKeywords('Shinsuke & Mari 打ち合わせ', 'そうすけ同伴'), [
    'memberA',
    'memberB',
    'memberC',
  ]);

  // 4. fromGoogleEvent uses keywords when no explicit extendedProperties / bracket tag,
  //    but respects explicit extendedProperties.shared.members when manually set
  const autoEv = fromGoogleEvent({
    id: 'kw-1',
    summary: '壮介 ダンス発表会',
    start: { date: '2026-12-28' },
    end: { date: '2026-12-29' },
  });
  assertEqual(autoEv.memberIds, ['memberC']);

  const manualProtectedEv = fromGoogleEvent({
    id: 'kw-2',
    summary: '壮介 ダンス発表会',
    start: { date: '2026-12-28' },
    end: { date: '2026-12-29' },
    extendedProperties: { shared: { members: 'memberA' } },
  });
  assertEqual(manualProtectedEv.memberIds, ['memberA']);
  assertEqual(manualProtectedEv.hasExplicitGoogleMembers, true);

  // 5. Re-sync preserves local manualMembers flag even if server event lacks extendedProperties,
  //    and reclassifyExistingEvents updates existing default-ALL synced events without touching manual ones
  const memStore = new Map();
  const metaStore = new Map();
  const fakeStorage = {
    getAllEvents: async () => Array.from(memStore.values()),
    putEvent: async (e) => memStore.set(e.id, e),
    putEvents: async (list) => list.forEach((e) => memStore.set(e.id, e)),
    replaceAllEvents: async (list) => {
      memStore.clear();
      list.forEach((e) => memStore.set(e.id, e));
    },
    deleteEventRecord: async (id) => memStore.delete(id),
    getOutbox: async () => [],
    getMeta: async (k) => metaStore.get(k),
    setMeta: async (k, v) => metaStore.set(k, v),
  };

  memStore.set('existing-1', {
    id: 'existing-1',
    title: '真理 病院',
    description: '',
    memberIds: ['memberA', 'memberB', 'memberC'],
    syncStatus: 'synced',
  });
  memStore.set('existing-manual', {
    id: 'existing-manual',
    title: '壮介 英語',
    description: '',
    memberIds: ['memberA'],
    manualMembers: true,
    syncStatus: 'synced',
  });

  const provider = new GoogleCalendarProvider({
    storageImpl: fakeStorage,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        items: [
          {
            id: 'existing-manual',
            summary: '壮介 英語',
            start: { date: '2026-12-28' },
            end: { date: '2026-12-29' },
          },
        ],
        nextSyncToken: 'tok-kw',
      }),
    }),
  });
  provider._setInMemoryTokenForTest('fake-token');

  const reclass = await provider.reclassifyExistingEvents();
  assertEqual(reclass.updatedCount, 1);
  assertEqual(memStore.get('existing-1').memberIds, ['memberB']);
  assertEqual(memStore.get('existing-manual').memberIds, ['memberA']);

  // Full re-sync must still protect existing-manual's memberIds (memberA) over keyword match (memberC)
  await provider.sync({});
  assertEqual(memStore.get('existing-manual').memberIds, ['memberA']);
  assertEqual(memStore.get('existing-manual').manualMembers, true);
});

// ============================================================================
// Runner
// ============================================================================
export async function runAllTests() {
  const results = [];
  for (const t of tests) {
    const start = performance.now();
    try {
      await t.fn();
      results.push({ name: t.name, pass: true, durationMs: Math.round(performance.now() - start) });
    } catch (err) {
      results.push({
        name: t.name,
        pass: false,
        error: err?.message || String(err),
        durationMs: Math.round(performance.now() - start),
      });
    }
  }
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  return { total: results.length, passed, failed, results };
}
