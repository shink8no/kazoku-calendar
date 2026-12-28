import { el, clear, resolveThemedStyle } from './dom.js?v=20';
import { icon } from './icons.js?v=20';
import {
  addDays,
  getDayOfWeek,
  formatTimeRange,
  getEventDateRange,
  eventOccursOnDate,
  getTimedEventMinutesOnDate,
} from '../dateUtils.js?v=20';
import { getHolidayName } from '../holidays.js?v=20';
import { detectConflicts } from '../conflicts.js?v=20';

const WEEKDAY_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const HOUR_HEIGHT = 38; // matches --hour-height in styles.css
const DAY_TOTAL_HEIGHT = 24 * HOUR_HEIGHT;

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

export function getCurrentJstMinutes() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Tokyo',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date());
  let hh = 0;
  let mm = 0;
  for (const p of parts) {
    if (p.type === 'hour') hh = p.value === '24' ? 0 : Number(p.value);
    if (p.type === 'minute') mm = Number(p.value);
  }
  return hh * 60 + mm;
}

/**
 * Partition overlapping timed events into connected overlap clusters so transitive
 * overlaps share one cluster-wide totalCols and never physically collide.
 */
function layoutTimedBlocks(timedItems) {
  const sorted = [...timedItems].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const clusters = [];
  let currentCluster = [];
  let clusterEnd = -1;

  for (const item of sorted) {
    if (currentCluster.length === 0 || item.startMin < clusterEnd) {
      currentCluster.push(item);
      clusterEnd = Math.max(clusterEnd, item.endMin);
    } else {
      clusters.push(currentCluster);
      currentCluster = [item];
      clusterEnd = item.endMin;
    }
  }
  if (currentCluster.length > 0) clusters.push(currentCluster);

  const result = [];
  for (const cluster of clusters) {
    const placed = [];
    let maxCol = 0;
    for (const item of cluster) {
      let col = 0;
      while (
        placed.some(
          (p) => p.col === col && p.startMin < item.endMin && p.endMin > item.startMin
        )
      ) {
        col += 1;
      }
      placed.push({ ...item, col });
      if (col > maxCol) maxCol = col;
    }
    const totalCols = maxCol + 1;
    for (const p of placed) {
      result.push({ ...p, totalCols });
    }
  }

  return result;
}

/**
 * Render 3-Day (default on mobile) / 7-Day vertical hourly timeline view.
 * @param {HTMLElement} container
 * @param {object} ctx
 */
export function renderTimelineView(container, ctx) {
  const {
    startDateKey,
    dayCount,
    todayKey,
    events,
    allEvents,
    members,
    everyoneStyle,
    shouldScrollToMorning,
    onChangeDayCount,
    onOpenEvent,
    onQuickAddAtTime,
    onPrevRange,
    onNextRange,
  } = ctx;

  clear(container);

  const days = [];
  for (let i = 0; i < dayCount; i++) {
    days.push(addDays(startDateKey, i));
  }

  // Toolbar: 3日 / 7日 toggle
  const toolbar = el(
    'div',
    { className: 'timeline-toolbar' },
    el(
      'div',
      { className: 'segmented-control', role: 'group', 'aria-label': '表示日数' },
      el(
        'button',
        {
          type: 'button',
          className: `segmented-btn${dayCount === 3 ? ' is-active' : ''}`,
          'aria-pressed': dayCount === 3 ? 'true' : 'false',
          onClick: () => onChangeDayCount(3),
        },
        '3D'
      ),
      el(
        'button',
        {
          type: 'button',
          className: `segmented-btn${dayCount === 7 ? ' is-active' : ''}`,
          'aria-pressed': dayCount === 7 ? 'true' : 'false',
          onClick: () => onChangeDayCount(7),
        },
        '7D'
      )
    ),
    el('span', { className: 'timeline-hint' }, 'Tap slot to add')
  );

  // Swipe support (aborts on multi-touch / vertical scroll / touchcancel)
  let touchStartX = 0;
  let touchStartY = 0;
  let swipeAborted = false;

  const wrapper = el('div', {
    className: 'timeline-wrapper',
    style: { '--day-cols': String(dayCount) },
    onTouchstart: (e) => {
      if (e.touches.length === 1) {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
        swipeAborted = false;
      } else {
        swipeAborted = true;
      }
    },
    onTouchmove: (e) => {
      if (swipeAborted) return;
      if (e.touches.length !== 1) {
        swipeAborted = true;
        return;
      }
      if (Math.abs(e.touches[0].clientY - touchStartY) > 18) swipeAborted = true;
    },
    onTouchcancel: () => {
      swipeAborted = true;
    },
    onTouchend: (e) => {
      if (swipeAborted || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - touchStartX;
      const dy = e.changedTouches[0].clientY - touchStartY;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        if (dx < 0) onNextRange();
        else onPrevRange();
      }
    },
  });

  // Sticky Top Group (Day Headers + Pinned All-Day Lane together)
  const dayHeaderRow = el(
    'div',
    { className: 'timeline-day-headers' },
    el('div', { className: 'timeline-corner' }, 'JST'),
    days.map((dateKey) => {
      const dow = getDayOfWeek(dateKey);
      const holiday = getHolidayName(dateKey);
      const cls = ['timeline-day-head'];
      if (dateKey === todayKey) cls.push('is-today');
      if (holiday) cls.push('is-holiday');
      else if (dow === 0) cls.push('is-sun');
      else if (dow === 6) cls.push('is-sat');

      return el(
        'div',
        { className: cls.join(' '), title: holiday || '' },
        el('span', { className: 'timeline-day-dow' }, WEEKDAY_EN[dow]),
        el('span', { className: 'timeline-day-num' }, String(Number(dateKey.slice(8, 10))))
      );
    })
  );

  const alldayRow = el(
    'div',
    { className: 'timeline-allday-row' },
    el('div', { className: 'timeline-allday-label' }, 'All'),
    days.map((dateKey) => {
      const alldayEvents = events.filter((ev) => ev.allDay && eventOccursOnDate(ev, dateKey));
      return el(
        'div',
        { className: 'timeline-allday-cell' },
        alldayEvents.map((ev) => {
          const st = resolveEventStyle(ev, members, everyoneStyle);
          const memberNames = getEventMemberNames(ev, members, everyoneStyle);
          return el(
            'button',
            {
              type: 'button',
              className: 'timeline-allday-pill',
              'aria-label': `終日 ${memberNames} ${ev.title}`,
              style: {
                '--ev-color': st.color,
                '--ev-solid-bg': st.solidBg,
                '--ev-solid-text': st.solidText,
                '--ev-soft': st.softBg,
                '--ev-text': st.softText,
              },
              onClick: () => onOpenEvent(ev),
            },
            ev.title
          );
        })
      );
    })
  );

  wrapper.appendChild(el('div', { className: 'timeline-sticky-top' }, dayHeaderRow, alldayRow));

  // Hourly Grid Body
  const hoursCol = el('div', { className: 'timeline-hours-col' });
  for (let h = 0; h < 24; h++) {
    hoursCol.appendChild(
      el('div', { className: 'timeline-hour-label' }, `${String(h).padStart(2, '0')}:00`)
    );
  }

  const nowMin = getCurrentJstMinutes();
  const body = el('div', { className: 'timeline-body' }, hoursCol);

  const conflictSource = Array.isArray(allEvents) ? allEvents : events;

  for (const dateKey of days) {
    const dayEvents = events.filter((ev) => !ev.allDay && eventOccursOnDate(ev, dateKey));
    const allTimedDayEvents = conflictSource.filter(
      (ev) => !ev.allDay && eventOccursOnDate(ev, dateKey)
    );
    const conflicts = detectConflicts(allTimedDayEvents, dateKey);

    const col = el('div', { className: 'timeline-day-col' });

    // Clickable empty hour slots
    for (let h = 0; h < 24; h++) {
      const hourStr = `${String(h).padStart(2, '0')}:00`;
      col.appendChild(
        el('button', {
          type: 'button',
          className: 'timeline-hour-slot',
          'aria-label': `${dateKey} ${hourStr} に予定を追加`,
          onClick: () => onQuickAddAtTime(dateKey, hourStr),
        })
      );
    }

    // Current time line ('今')
    if (dateKey === todayKey) {
      const topPx = Math.min(DAY_TOTAL_HEIGHT - 2, (nowMin / 60) * HOUR_HEIGHT);
      col.appendChild(
        el(
          'div',
          { className: 'now-indicator', dataset: { nowLine: 'true' }, style: { top: `${topPx}px` } },
          el('span', { className: 'now-indicator-badge' }, 'NOW')
        )
      );
    }

    // Timed event blocks
    const timedItems = [];
    for (const ev of dayEvents) {
      const range = getTimedEventMinutesOnDate(ev, dateKey);
      if (!range) continue;
      timedItems.push({ event: ev, startMin: range.startMin, endMin: range.endMin });
    }

    const laidOut = layoutTimedBlocks(timedItems);
    for (const item of laidOut) {
      const { event: ev, startMin, endMin, col: laneCol, totalCols } = item;
      const st = resolveEventStyle(ev, members, everyoneStyle);
      const hasConflict = conflicts.has(ev.id);
      const rawTop = (startMin / 60) * HOUR_HEIGHT;
      const heightPx = Math.max(19, ((endMin - startMin) / 60) * HOUR_HEIGHT - 2);
      const topPx = Math.min(rawTop, Math.max(0, DAY_TOTAL_HEIGHT - heightPx));

      // In narrow 7-day mode, cap visual splitting to cascading overlap so blocks stay tappable
      let leftCss;
      let widthCss;
      if (dayCount === 7 && totalCols > 1) {
        const offsetPx = Math.min(laneCol * 5, 14);
        leftCss = `${2 + offsetPx}px`;
        widthCss = `calc(100% - ${4 + offsetPx}px)`;
      } else {
        const widthPct = 100 / totalCols;
        const leftPct = laneCol * widthPct;
        leftCss = `calc(${leftPct}% + 2px)`;
        widthCss = `calc(${widthPct}% - 4px)`;
      }

      const memberNames = getEventMemberNames(ev, members, everyoneStyle);
      const { startKey, endKey } = getEventDateRange(ev);
      const baseTime = formatTimeRange(ev);
      const timeLabel =
        startKey && endKey && endKey > startKey
          ? dateKey === endKey
            ? `前日〜${baseTime.split('〜')[1] || baseTime}`
            : dateKey === startKey
              ? `${baseTime.split('〜')[0] || baseTime}〜翌日`
              : '終日継続'
          : baseTime;

      col.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `timeline-event-block${hasConflict ? ' has-conflict' : ''}`,
            'aria-label': `${memberNames} ${ev.title} ${timeLabel}${hasConflict ? ' 重複あり' : ''}`,
            style: {
              top: `${topPx}px`,
              height: `${heightPx}px`,
              left: leftCss,
              width: widthCss,
              right: 'auto',
              '--ev-color': st.color,
              '--ev-soft': st.softBg,
              '--ev-text': st.softText,
            },
            onClick: (e) => {
              e.stopPropagation();
              onOpenEvent(ev);
            },
          },
          el(
            'span',
            { className: 'timeline-event-title' },
            hasConflict ? icon('alert', { size: 11, className: 'inline-icon' }) : null,
            ev.title
          ),
          el('span', { className: 'timeline-event-time' }, timeLabel)
        )
      );
    }

    body.appendChild(col);
  }

  wrapper.appendChild(body);
  container.appendChild(toolbar);
  container.appendChild(wrapper);

  // Scroll to ~07:45 on entering Timeline View so 08:00–20:00+ fits cleanly at a glance
  if (shouldScrollToMorning) {
    requestAnimationFrame(() => {
      const toolbarH = toolbar.offsetHeight || 0;
      container.scrollTop = Math.max(0, toolbarH + 7.75 * HOUR_HEIGHT);
    });
  }
}
