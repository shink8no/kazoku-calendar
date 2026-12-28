/**
 * Same-member time overlap detection + pickup/handoff insights.
 * Only inspects timed events (all-day events are ignored).
 * Handles midnight-crossing events safely by clamping to the target date.
 */

import {
  addDays,
  extractJstDateKey,
  getEventDateRange,
  getTimedEventMinutesOnDate,
} from './dateUtils.js?v=14';

function formatMinutes(min) {
  const clamped = Math.max(0, Math.min(1440, Math.round(min)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Detect same-member time overlaps among events occurring on a date.
 * When `dateKey` is omitted, compares events per shared calendar date across each event's span.
 * @param {Array<object>} eventsOnDate - Events occurring on the target date(s)
 * @param {string} [dateKey] - Optional explicit 'YYYY-MM-DD' date key
 * @returns {Map<string, Array<{ otherEventId: string, otherTitle: string, memberIds: string[], overlapStart: string, overlapEnd: string }>>}
 */
const ALL_MEMBERS = ['memberA', 'memberB', 'memberC'];
const MAX_SPAN_DAYS_FOR_CONFLICT = 366;

export function detectConflicts(eventsOnDate, dateKey) {
  const conflicts = new Map();
  if (!Array.isArray(eventsOnDate) || eventsOnDate.length < 2) {
    return conflicts;
  }

  const candidateDates = new Set();
  if (dateKey) {
    candidateDates.add(dateKey);
  } else {
    for (const ev of eventsOnDate) {
      if (!ev || ev.allDay || !ev.id) continue;
      const { startKey, endKey } = getEventDateRange(ev);
      if (!startKey) continue;
      const effectiveEnd = endKey && endKey >= startKey ? endKey : startKey;
      let cur = startKey;
      let steps = 0;
      while (cur <= effectiveEnd && steps < MAX_SPAN_DAYS_FOR_CONFLICT) {
        candidateDates.add(cur);
        if (cur === effectiveEnd) break;
        cur = addDays(cur, 1);
        steps += 1;
      }
    }
  }

  const seenPairs = new Set();

  for (const targetDate of candidateDates) {
    const timed = [];
    for (const ev of eventsOnDate) {
      if (!ev || ev.allDay || !ev.id) continue;
      const rawMembers = Array.isArray(ev.memberIds) && ev.memberIds.length > 0
        ? ev.memberIds
        : ALL_MEMBERS;

      const range = getTimedEventMinutesOnDate(ev, targetDate);
      if (!range) continue;

      timed.push({
        event: ev,
        members: new Set(rawMembers),
        startMin: range.startMin,
        endMin: range.endMin,
      });
    }

    for (let i = 0; i < timed.length; i++) {
      for (let j = i + 1; j < timed.length; j++) {
        const a = timed[i];
        const b = timed[j];

        // Overlap iff max(start) < min(end) — touching boundaries (e.g. 10:00 and 10:00) are NOT conflicts
        const overlapStartMin = Math.max(a.startMin, b.startMin);
        const overlapEndMin = Math.min(a.endMin, b.endMin);
        if (overlapStartMin >= overlapEndMin) continue;

        const sharedMembers = [];
        for (const m of a.members) {
          if (b.members.has(m)) sharedMembers.push(m);
        }
        if (sharedMembers.length === 0) continue;

        const overlapStart = formatMinutes(overlapStartMin);
        const overlapEnd = formatMinutes(overlapEndMin);
        const pairKey = `${targetDate}|${a.event.id}|${b.event.id}|${overlapStart}|${overlapEnd}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        if (!conflicts.has(a.event.id)) conflicts.set(a.event.id, []);
        if (!conflicts.has(b.event.id)) conflicts.set(b.event.id, []);

        conflicts.get(a.event.id).push({
          otherEventId: b.event.id,
          otherTitle: b.event.title || '',
          memberIds: sharedMembers,
          overlapStart,
          overlapEnd,
        });

        conflicts.get(b.event.id).push({
          otherEventId: a.event.id,
          otherTitle: a.event.title || '',
          memberIds: sharedMembers,
          overlapStart,
          overlapEnd,
        });
      }
    }
  }

  return conflicts;
}

/**
 * Return pickup/handoff insight summary for a day's events (e.g., who handles pickup).
 * @param {Array<object>} eventsOnDate
 * @returns {Array<{ eventId: string, title: string, memberIds: string[], start: string, end: string }>}
 */
export function getPickupEvents(eventsOnDate) {
  if (!Array.isArray(eventsOnDate)) return [];
  return eventsOnDate
    .filter((ev) => ev && ev.category === 'pickup')
    .map((ev) => ({
      eventId: ev.id,
      title: ev.title,
      memberIds: Array.isArray(ev.memberIds) ? [...ev.memberIds] : [],
      start: ev.start,
      end: ev.end,
    }));
}
