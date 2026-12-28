import { el, clear, resolveThemedStyle } from './dom.js?v=14';
import { icon } from './icons.js?v=14';
import {
  getDayOfWeek,
  formatJapaneseDayHeader,
  formatTimeRange,
  getEventDateRange,
  eventOccursOnDate,
} from '../dateUtils.js?v=14';

function formatFamilyTimeLabel(event, targetDateKey) {
  const { startKey, endKey } = getEventDateRange(event);
  if (event.allDay) {
    if (startKey && endKey && endKey > startKey) {
      const s = `${Number(startKey.slice(5, 7))}/${Number(startKey.slice(8, 10))}`;
      const e = `${Number(endKey.slice(5, 7))}/${Number(endKey.slice(8, 10))}`;
      return `終日（${s}〜${e}）`;
    }
    return '終日';
  }
  const base = formatTimeRange(event);
  if (startKey && endKey && endKey > startKey) {
    if (targetDateKey === endKey) return `前日〜${base.split('〜')[1] || base}`;
    if (targetDateKey === startKey) return `${base.split('〜')[0] || base}〜翌日`;
    return '終日継続';
  }
  return base;
}
import { getHolidayName } from '../holidays.js?v=14';
import { detectConflicts } from '../conflicts.js?v=14';

function sortEvents(events) {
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

/**
 * Render Side-by-Side 3-Column Family View (パパ | ママ | 子ども)
 * with a spanning '全員' banner at top, conflict details, and neutral pickup tags.
 * @param {HTMLElement} container
 * @param {object} ctx
 */
export function renderFamilyView(container, ctx) {
  const {
    selectedDateKey,
    events,
    members,
    activeMemberIds,
    everyoneStyle,
    onOpenEvent,
    onQuickAddForMember,
    onPrevDay,
    onNextDay,
  } = ctx;

  clear(container);

  const dayEvents = sortEvents(
    events.filter((ev) => eventOccursOnDate(ev, selectedDateKey))
  );
  const conflicts = detectConflicts(dayEvents, selectedDateKey);
  const holiday = getHolidayName(selectedDateKey);
  const dow = getDayOfWeek(selectedDateKey);
  const themedEveryone = resolveThemedStyle(everyoneStyle);

  // Partition: 全員 events (all 3 members or empty) vs per-member events
  const everyoneEvents = dayEvents.filter((ev) => {
    const ids = Array.isArray(ev.memberIds) ? ev.memberIds : [];
    return ids.length === 0 || ids.length >= members.length;
  });

  const labelClasses = ['family-day-label'];
  if (holiday) labelClasses.push('is-holiday');
  else if (dow === 0) labelClasses.push('is-sun');
  else if (dow === 6) labelClasses.push('is-sat');

  // Swipe support (aborts cleanly on multi-touch / vertical scroll / touchcancel)
  let touchStartX = 0;
  let touchStartY = 0;
  let swipeAborted = false;

  const root = el('div', {
    className: 'family-view',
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
      if (Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        if (dx < 0) onNextDay();
        else onPrevDay();
      }
    },
  });

  // Day navigation bar
  root.appendChild(
    el(
      'div',
      { className: 'family-day-bar' },
      el(
        'button',
        { type: 'button', className: 'icon-btn', 'aria-label': '前日', onClick: onPrevDay },
        icon('chevronLeft', { size: 18 })
      ),
      el(
        'div',
        { className: 'agenda-date-block' },
        el('span', { className: labelClasses.join(' ') }, formatJapaneseDayHeader(selectedDateKey)),
        holiday ? el('span', { className: 'agenda-holiday-badge' }, holiday) : null
      ),
      el(
        'button',
        { type: 'button', className: 'icon-btn', 'aria-label': '翌日', onClick: onNextDay },
        icon('chevronRight', { size: 18 })
      )
    )
  );

  // Track whether any rendered card actually displays a conflict before showing banner
  let hasVisibleConflict = false;

  // Spanning '全員' Banner at Top
  const everyoneBanner = el(
    'section',
    { className: 'family-everyone-banner', 'aria-label': '家族全員の予定' },
    el(
      'div',
      { className: 'family-everyone-title' },
      icon('users', { size: 14 }),
      `${everyoneStyle.name}の予定（${everyoneEvents.length}件）`
    )
  );

  if (everyoneEvents.length === 0) {
    everyoneBanner.appendChild(
      el(
        'div',
        { style: { fontSize: '12px', color: 'var(--everyone-text)', opacity: '0.85' } },
        '家族全員の予定はありません'
      )
    );
  } else {
    const list = el('div', { className: 'family-everyone-list' });
    for (const ev of everyoneEvents) {
      const evConflicts = conflicts.get(ev.id) || [];
      const hasConflict = evConflicts.length > 0;
      if (hasConflict) hasVisibleConflict = true;
      const isPickup = ev.category === 'pickup';
      list.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `event-card${hasConflict ? ' has-conflict' : ''}`,
            style: { '--ev-color': themedEveryone.color },
            onClick: () => onOpenEvent(ev),
          },
          el(
            'div',
            { className: 'event-card-top' },
            el('span', { className: 'event-time' }, formatFamilyTimeLabel(ev, selectedDateKey)),
            el(
              'div',
              { className: 'event-badges' },
              isPickup ? el('span', { className: 'family-mini-tag' }, icon('car', { size: 11 }), '送迎') : null,
              hasConflict ? el('span', { className: 'conflict-pill' }, icon('alert', { size: 11 }), '重複') : null
            )
          ),
          el('div', { className: 'event-title-row' }, ev.title),
          ev.location ? el('div', { className: 'event-meta-row' }, icon('pin', { size: 12 }), ev.location) : null
        )
      );
    }
    everyoneBanner.appendChild(list);
  }
  root.appendChild(everyoneBanner);

  // Side-by-Side 3 Columns (パパ | ママ | 子ども)
  const columns = el('div', { className: 'family-columns' });

  for (const member of members) {
    const isMemberActive = !activeMemberIds || activeMemberIds.has(member.id);
    const tm = resolveThemedStyle(member);
    const memberEvents = dayEvents.filter((ev) => {
      const ids = Array.isArray(ev.memberIds) ? ev.memberIds : [];
      if (ids.length === 0 || ids.length >= members.length) return false;
      return ids.includes(member.id);
    });

    const col = el(
      'section',
      {
        className: `family-col${isMemberActive ? '' : ' is-filtered-out'}`,
        'aria-label': `${member.name}の予定`,
        style: {
          '--col-color': tm.color,
          '--col-soft': tm.softBg,
          '--col-text': tm.softText,
        },
      },
      el(
        'div',
        { className: 'family-col-head' },
        el(
          'span',
          { className: 'family-col-name' },
          el('span', { className: 'family-col-icon', 'aria-hidden': 'true' }, icon('user', { size: 13 })),
          el('span', { className: 'family-col-label' }, member.name)
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'family-col-add',
            'aria-label': `${member.name}の予定を追加`,
            onClick: () => onQuickAddForMember(selectedDateKey, member.id),
          },
          icon('plus', { size: 14 })
        )
      )
    );

    const body = el('div', { className: 'family-col-body' });

    if (!isMemberActive) {
      body.appendChild(el('div', { className: 'family-col-empty' }, 'フィルター非表示'));
    } else if (memberEvents.length === 0) {
      body.appendChild(el('div', { className: 'family-col-empty' }, '空き'));
    } else {
      for (const ev of memberEvents) {
        const evConflicts = (conflicts.get(ev.id) || []).filter((c) =>
          c.memberIds.some(
            (cid) => cid === member.id || (activeMemberIds && !activeMemberIds.has(cid))
          )
        );
        const hasConflict = evConflicts.length > 0;
        if (hasConflict) hasVisibleConflict = true;
        const isPickup = ev.category === 'pickup';
        const sharedWith = (ev.memberIds || [])
          .filter((id) => id !== member.id)
          .map((id) => members.find((m) => m.id === id)?.short || '')
          .filter(Boolean);

        const conflictSummary = hasConflict
          ? `${evConflicts[0].overlapStart}〜${evConflicts[0].overlapEnd} 重複`
          : null;

        body.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: `family-mini-card${hasConflict ? ' has-conflict' : ''}`,
              onClick: () => onOpenEvent(ev),
            },
            el('span', { className: 'family-mini-time' }, formatFamilyTimeLabel(ev, selectedDateKey)),
            el(
              'span',
              { className: 'family-mini-title' },
              hasConflict ? icon('alert', { size: 11, className: 'inline-icon' }) : null,
              ev.title
            ),
            conflictSummary
              ? el('span', { className: 'event-conflict-note', style: { fontSize: '10px' } }, icon('alert', { size: 10 }), conflictSummary)
              : null,
            isPickup ? el('span', { className: 'family-mini-tag' }, icon('car', { size: 11 }), '送迎') : null,
            sharedWith.length > 0
              ? el('span', { className: 'family-mini-time' }, `＋${sharedWith.join('・')}`)
              : null
          )
        );
      }
    }

    col.appendChild(body);
    columns.appendChild(col);
  }

  if (hasVisibleConflict) {
    root.insertBefore(
      el(
        'div',
        { className: 'conflict-banner', role: 'alert' },
        icon('alert', { size: 15 }),
        'この日にメンバーの時間重複があります（黄色枠の予定を確認）'
      ),
      everyoneBanner
    );
  }

  root.appendChild(columns);
  container.appendChild(root);
}
