import {
  el,
  clear,
  renderSafeTextWithLinks,
  resolveThemedStyle,
} from './dom.js?v=7';
import { icon } from './icons.js?v=7';
import {
  getMonthGrid,
  getDayOfWeek,
  formatJapaneseDayHeader,
  formatTimeRange,
  getEventDateRange,
  eventOccursOnDate,
} from '../dateUtils.js?v=7';
import { getHolidayName } from '../holidays.js?v=7';
import { detectConflicts } from '../conflicts.js?v=7';
import { formatRruleLabel } from '../recurrence.js?v=7';

const WEEKDAYS_SUN = ['日', '月', '火', '水', '木', '金', '土'];
const WEEKDAYS_MON = ['月', '火', '水', '木', '金', '土', '日'];

function resolveEventStyle(event, members, everyoneStyle) {
  const ids = Array.isArray(event.memberIds) ? event.memberIds : [];
  const raw =
    ids.length === 0 || ids.length >= members.length
      ? everyoneStyle
      : members.find((m) => m.id === ids[0]) || everyoneStyle;
  return resolveThemedStyle(raw);
}

function getEventMemberNames(event, members, everyoneStyle) {
  const ids = Array.isArray(event.memberIds) ? event.memberIds : [];
  if (ids.length === 0 || ids.length >= members.length) {
    return everyoneStyle?.name || '全員';
  }
  const names = ids
    .map((id) => members.find((m) => m.id === id)?.name)
    .filter(Boolean);
  return names.length > 0 ? names.join('・') : everyoneStyle?.name || '全員';
}

function sortDayEvents(events) {
  return [...events].sort((a, b) => {
    if (a.allDay && !b.allDay) return -1;
    if (!a.allDay && b.allDay) return 1;
    const msA = Date.parse(a.start);
    const msB = Date.parse(b.start);
    if (Number.isFinite(msA) && Number.isFinite(msB) && msA !== msB) {
      return msA - msB;
    }
    return String(a.start || '').localeCompare(String(b.start || ''));
  });
}

function formatAgendaTimeLabel(event, targetDateKey) {
  const { startKey, endKey } = getEventDateRange(event);
  if (event.allDay) {
    if (startKey && endKey && endKey > startKey) {
      const s = `${Number(startKey.slice(5, 7))}/${Number(startKey.slice(8, 10))}`;
      const e = `${Number(endKey.slice(5, 7))}/${Number(endKey.slice(8, 10))}`;
      return `終日 ${s}–${e}`;
    }
    return '終日';
  }
  const base = formatTimeRange(event).replace('〜', '–');
  if (startKey && endKey && endKey > startKey) {
    const parts = base.split('–');
    if (targetDateKey === endKey) return `前日–${parts[1] || base}`;
    if (targetDateKey === startKey) return `${parts[0] || base}–翌日`;
    return '終日継続';
  }
  return base;
}

function getCategoryMeta(categories, id) {
  if (!Array.isArray(categories)) return null;
  return categories.find((c) => c.id === id) || null;
}

/**
 * Render the Month View (dynamic 5/6-row TimeTree-style labeled grid + slim Selected-Day Agenda).
 * @param {HTMLElement} container
 * @param {object} ctx
 */
export function renderMonthView(container, ctx) {
  const {
    year,
    month,
    weekStart,
    todayKey,
    selectedDateKey,
    events,
    allEvents,
    members,
    everyoneStyle,
    categories,
    onSelectDate,
    onOpenEvent,
    onQuickAdd,
    onPrevMonth,
    onNextMonth,
    slideDirection,
  } = ctx;

  clear(container);

  const rawGridKeys = getMonthGrid(year, month, weekStart);
  const currentMonthPrefix = `${year}-${String(month).padStart(2, '0')}-`;
  const needsSixRows = rawGridKeys.slice(35).some((k) => k.startsWith(currentMonthPrefix));
  const gridKeys = needsSixRows ? rawGridKeys : rawGridKeys.slice(0, 35);
  const rowCount = needsSixRows ? 6 : 5;
  const weekdays = weekStart === 1 ? WEEKDAYS_MON : WEEKDAYS_SUN;

  // Group both visible events and full unfiltered events (for cross-member conflict detection)
  const conflictSource = Array.isArray(allEvents) ? allEvents : events;
  const eventsByDate = new Map();
  const allEventsByDate = new Map();
  for (const key of gridKeys) {
    eventsByDate.set(key, []);
    allEventsByDate.set(key, []);
  }
  for (const ev of events) {
    for (const key of gridKeys) {
      if (eventOccursOnDate(ev, key)) {
        eventsByDate.get(key).push(ev);
      }
    }
  }
  for (const ev of conflictSource) {
    for (const key of gridKeys) {
      if (eventOccursOnDate(ev, key)) {
        allEventsByDate.get(key).push(ev);
      }
    }
  }

  const gridWrap = el('section', {
    className: 'month-grid-wrap',
    'aria-label': '月間カレンダー',
  });

  // Weekday headers
  const weekdayRow = el(
    'div',
    { className: 'weekday-row', 'aria-hidden': 'true' },
    weekdays.map((label) => {
      const cls =
        label === '土'
          ? 'weekday-cell is-sat'
          : label === '日'
            ? 'weekday-cell is-sun'
            : 'weekday-cell';
      return el('div', { className: cls }, label);
    })
  );
  gridWrap.appendChild(weekdayRow);

  // Dynamic 35 (5-row) or 42 (6-row) Day Cells
  const gridClasses = ['month-grid', `rows-${rowCount}`];
  if (slideDirection === 'next') gridClasses.push('is-slide-next');
  else if (slideDirection === 'prev') gridClasses.push('is-slide-prev');

  const grid = el('div', {
    className: gridClasses.join(' '),
    style: { '--month-rows': String(rowCount) },
  });

  // Smooth, iOS Safari-safe horizontal month swipe gesture on .month-grid-wrap / .month-grid
  let touchStartX = 0;
  let touchStartY = 0;
  let touchIntent = null; // null | 'horizontal' | 'vertical'
  let swipeAborted = false;
  let suppressClickUntil = 0;
  const prefersReducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const resetDragPreview = () => {
    grid.style.transform = '';
    grid.classList.remove('is-dragging');
  };

  gridWrap.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        touchIntent = null;
        swipeAborted = false;
        suppressClickUntil = 0;
      } else {
        swipeAborted = true;
        touchIntent = null;
        resetDragPreview();
      }
    },
    { passive: true }
  );

  gridWrap.addEventListener(
    'touchmove',
    (e) => {
      if (swipeAborted) return;
      if (e.touches.length !== 1) {
        swipeAborted = true;
        touchIntent = null;
        resetDragPreview();
        return;
      }
      const dx = e.touches[0].clientX - touchStartX;
      const dy = e.touches[0].clientY - touchStartY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (!touchIntent) {
        if (absX < 10 && absY < 10) return;
        if (absX > absY * 1.15) {
          touchIntent = 'horizontal';
        } else {
          touchIntent = 'vertical';
          swipeAborted = true;
          return;
        }
      }

      if (touchIntent === 'horizontal') {
        // Lock horizontal swipe so iOS Safari does not hijack back/forward or vertical bounce
        if (e.cancelable) e.preventDefault();
        if (!prefersReducedMotion) {
          const damped = Math.max(-44, Math.min(44, dx * 0.32));
          grid.classList.add('is-dragging');
          grid.style.transform = `translate3d(${damped.toFixed(1)}px, 0, 0)`;
        }
      }
    },
    { passive: false }
  );

  gridWrap.addEventListener(
    'touchcancel',
    () => {
      swipeAborted = true;
      touchIntent = null;
      resetDragPreview();
    },
    { passive: true }
  );

  gridWrap.addEventListener(
    'touchend',
    (e) => {
      const wasHorizontal = touchIntent === 'horizontal';
      touchIntent = null;
      resetDragPreview();

      if (swipeAborted || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (absX >= 40 && absX > absY * 1.25) {
        suppressClickUntil = Date.now() + 350;
        if (dx < 0) onNextMonth();
        else onPrevMonth();
      } else if (wasHorizontal && absX >= 10) {
        suppressClickUntil = Date.now() + 350;
      }
    },
    { passive: true }
  );

  for (const dateKey of gridKeys) {
    const dayEvents = sortDayEvents(eventsByDate.get(dateKey) || []);
    const allDayEvents = allEventsByDate.get(dateKey) || dayEvents;
    const allConflicts = detectConflicts(allDayEvents, dateKey);
    const hasVisibleConflict = dayEvents.some((ev) => allConflicts.has(ev.id));
    const holidayName = getHolidayName(dateKey);
    const dow = getDayOfWeek(dateKey);
    const isOutside = !dateKey.startsWith(currentMonthPrefix);
    const isToday = dateKey === todayKey;
    const isSelected = dateKey === selectedDateKey;
    const dayNum = Number(dateKey.slice(8, 10));

    const cellClasses = ['day-cell'];
    if (isOutside) cellClasses.push('is-outside');
    if (isToday) cellClasses.push('is-today');
    if (isSelected) cellClasses.push('is-selected');
    if (holidayName) cellClasses.push('is-holiday');
    else if (dow === 0) cellClasses.push('is-sun');
    else if (dow === 6) cellClasses.push('is-sat');

    // TimeTree-style colored text pills budgeted inside 3 slots (mobile) / 4 slots (desktop)
    // so the +N overflow badge never pushes past the cell height on 6-row months.
    const pills = [];
    const totalEvents = dayEvents.length;
    const mobilePillCap = totalEvents > 3 ? 2 : totalEvents;
    const desktopPillCap = totalEvents > 4 ? 3 : totalEvents;
    const renderCount = Math.max(mobilePillCap, desktopPillCap);

    for (let i = 0; i < renderCount; i++) {
      const ev = dayEvents[i];
      const st = resolveEventStyle(ev, members, everyoneStyle);
      const { startKey, endKey } = getEventDateRange(ev);
      const isSolid = Boolean(ev.allDay || (startKey && endKey && endKey > startKey));
      const pillClasses = ['day-mini-pill', isSolid ? 'is-allday' : 'is-timed'];
      if (i >= mobilePillCap) pillClasses.push('is-desktop-extra-pill');

      pills.push(
        el(
          'span',
          {
            className: pillClasses.join(' '),
            style: {
              '--ev-color': st.color,
              '--ev-solid-bg': st.solidBg,
              '--ev-solid-text': st.solidText,
              '--ev-soft': st.softBg,
              '--ev-text': st.softText,
            },
          },
          ev.title
        )
      );
    }

    if (totalEvents > 3) {
      pills.push(
        el(
          'span',
          { className: 'day-more-badge is-mobile-more' },
          `+${totalEvents - mobilePillCap}`
        )
      );
    }
    if (totalEvents > 4) {
      pills.push(
        el(
          'span',
          { className: 'day-more-badge is-desktop-more' },
          `+${totalEvents - desktopPillCap}`
        )
      );
    }

    // Build accessible summary including member names (since visual pills omit [パ] prefix)
    const eventAriaSummary =
      dayEvents.length > 0
        ? ` ${dayEvents
            .slice(0, 3)
            .map((ev) => `${getEventMemberNames(ev, members, everyoneStyle)} ${ev.title}`)
            .join('、')}`
        : '';

    const cell = el(
      'button',
      {
        type: 'button',
        className: cellClasses.join(' '),
        'aria-label': `${formatJapaneseDayHeader(dateKey)}${holidayName ? ' ' + holidayName : ''} 予定${dayEvents.length}件${eventAriaSummary}`,
        'aria-pressed': isSelected ? 'true' : 'false',
        onClick: (e) => {
          if (Date.now() < suppressClickUntil) {
            suppressClickUntil = 0;
            e.preventDefault();
            return;
          }
          onSelectDate(dateKey);
        },
      },
      el(
        'div',
        { className: 'day-num-row' },
        el('span', { className: 'day-num' }, String(dayNum)),
        holidayName ? el('span', { className: 'day-holiday-label' }, holidayName) : null,
        hasVisibleConflict
          ? el('span', { className: 'day-conflict-dot', title: '予定の重複あり', 'aria-hidden': 'true' }, icon('alert', { size: 10 }))
          : null
      ),
      el('div', { className: 'day-pills', 'aria-hidden': 'true' }, pills)
    );

    grid.appendChild(cell);
  }

  gridWrap.appendChild(grid);

  // Selected-Day Agenda Drawer directly below (compact ~32–35% on mobile, 300px right column on desktop)
  const selectedEvents = sortDayEvents(
    events.filter((ev) => eventOccursOnDate(ev, selectedDateKey))
  );
  const selectedAllEvents = conflictSource.filter((ev) => eventOccursOnDate(ev, selectedDateKey));
  const selectedConflicts = detectConflicts(selectedAllEvents, selectedDateKey);
  const selectedVisiblePairKeys = new Set();
  for (const ev of selectedEvents) {
    for (const c of selectedConflicts.get(ev.id) || []) {
      const pairKey = [ev.id, c.otherEventId].sort().join('||');
      selectedVisiblePairKeys.add(pairKey);
    }
  }
  const selectedHoliday = getHolidayName(selectedDateKey);
  const selectedDow = getDayOfWeek(selectedDateKey);

  const titleClasses = ['agenda-date-title'];
  if (selectedHoliday) titleClasses.push('is-holiday');
  else if (selectedDow === 0) titleClasses.push('is-sun');
  else if (selectedDow === 6) titleClasses.push('is-sat');

  const conflictPairCount = selectedVisiblePairKeys.size;
  const agendaPanel = el(
    'section',
    { className: 'agenda-panel', 'aria-label': '選択日の予定一覧' },
    el(
      'div',
      { className: 'agenda-header' },
      el(
        'div',
        { className: 'agenda-date-block' },
        el('h2', { className: titleClasses.join(' ') }, formatJapaneseDayHeader(selectedDateKey)),
        selectedHoliday ? el('span', { className: 'agenda-holiday-badge' }, selectedHoliday) : null,
        el('span', { className: 'agenda-count-chip' }, `${selectedEvents.length}件`),
        conflictPairCount > 0
          ? el(
              'span',
              { className: 'agenda-conflict-inline', role: 'alert' },
              icon('alert', { size: 11 }),
              `重複${conflictPairCount}件`
            )
          : null
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'agenda-quick-add',
          onClick: () => onQuickAdd(selectedDateKey),
        },
        icon('plus', { size: 12 }),
        '追加'
      )
    )
  );

  const agendaList = el('div', { className: 'agenda-list' });
  const themedEveryone = resolveThemedStyle(everyoneStyle);

  if (selectedEvents.length === 0) {
    agendaList.appendChild(
      el('div', { className: 'empty-state' }, 'この日の予定はありません。「追加」から登録できます。')
    );
  } else {
    for (const ev of selectedEvents) {
      const style = resolveEventStyle(ev, members, everyoneStyle);
      const evConflicts = selectedConflicts.get(ev.id) || [];
      const cat = getCategoryMeta(categories, ev.category);
      const ids = Array.isArray(ev.memberIds) ? ev.memberIds : [];
      const isEveryone = ids.length === 0 || ids.length >= members.length;

      const tags = [];
      if (isEveryone) {
        tags.push(
          el(
            'span',
            {
              className: 'agenda-member-pill',
              style: { '--badge-soft': themedEveryone.softBg, '--badge-text': themedEveryone.softText },
            },
            everyoneStyle.name
          )
        );
      } else {
        for (const id of ids) {
          const m = members.find((mem) => mem.id === id);
          if (!m) continue;
          const tm = resolveThemedStyle(m);
          tags.push(
            el(
              'span',
              {
                className: 'agenda-member-pill',
                style: { '--badge-soft': tm.softBg, '--badge-text': tm.softText },
              },
              m.name
            )
          );
        }
      }

      if (evConflicts.length > 0) {
        tags.push(
          el(
            'span',
            { className: 'agenda-conflict-chip', title: '予定の重複あり', 'aria-label': '重複あり' },
            icon('alert', { size: 11 })
          )
        );
      }
      if (ev.syncStatus && ev.syncStatus !== 'synced') {
        tags.push(el('span', { className: 'sync-pending-pill' }, '未同期'));
      }

      // Line 2 (only rendered if location / repeat / memo / conflict detail exists)
      const subParts = [];
      if (ev.location) {
        subParts.push(
          el('span', { className: 'agenda-sub-item' }, icon('pin', { size: 11 }), ev.location)
        );
      }
      if (ev.rrule) {
        subParts.push(
          el('span', { className: 'agenda-sub-item' }, icon('repeat', { size: 11 }), formatRruleLabel(ev.rrule))
        );
      }
      if (cat && cat.id === 'pickup') {
        subParts.push(
          el('span', { className: 'agenda-sub-item' }, icon('car', { size: 11 }), cat.label)
        );
      }
      if (evConflicts.length > 0) {
        const conflictSummary = evConflicts
          .map((c) => {
            const names = c.memberIds
              .map((id) => members.find((m) => m.id === id)?.name || id)
              .join('・');
            return `${names} ${c.overlapStart}–${c.overlapEnd}「${c.otherTitle}」と重複`;
          })
          .join(' / ');
        subParts.push(el('span', { className: 'agenda-sub-conflict' }, conflictSummary));
      }
      if (ev.description) {
        const descSpan = el('span', { className: 'agenda-sub-desc' });
        renderSafeTextWithLinks(descSpan, ev.description);
        subParts.push(descSpan);
      }

      const row = el(
        'div',
        {
          role: 'button',
          tabindex: '0',
          className: `agenda-row${evConflicts.length > 0 ? ' has-conflict' : ''}`,
          style: { '--ev-color': style.color, cursor: 'pointer' },
          onClick: (e) => {
            if (e.target && typeof e.target.closest === 'function' && e.target.closest('a')) {
              return;
            }
            onOpenEvent(ev);
          },
          onKeydown: (e) => {
            if (e.target && typeof e.target.closest === 'function' && e.target.closest('a')) {
              return;
            }
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenEvent(ev);
            }
          },
        },
        el(
          'div',
          { className: 'agenda-row-main' },
          el('span', { className: 'agenda-row-time' }, formatAgendaTimeLabel(ev, selectedDateKey)),
          el('span', { className: 'agenda-row-title' }, ev.title),
          el('div', { className: 'agenda-row-tags' }, tags)
        ),
        subParts.length > 0 ? el('div', { className: 'agenda-row-sub' }, subParts) : null
      );

      agendaList.appendChild(row);
    }
  }

  agendaPanel.appendChild(agendaList);

  const layout = el('div', { className: 'month-layout' }, gridWrap, agendaPanel);
  container.appendChild(layout);
}
