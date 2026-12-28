import {
  el,
  clear,
  resolveThemedStyle,
  activateDialogFocusTrap,
  renderSafeTextWithLinks,
} from './dom.js?v=21';
import { icon, categoryIcon } from './icons.js?v=21';
import {
  addDays,
  extractJstDateKey,
  extractJstTime,
  toRfc3339Jst,
  getMonthGrid,
  getDayOfWeek,
  formatJapaneseMonth,
  getTodayJstKey,
} from '../dateUtils.js?v=21';
import { getHolidayName, isHoliday } from '../holidays.js?v=21';

const WEEKDAY_JA = ['日', '月', '火', '水', '木', '金', '土'];
const WEEKDAYS_SUN = ['日', '月', '火', '水', '木', '金', '土'];
const WEEKDAYS_MON = ['月', '火', '水', '木', '金', '土', '日'];

const TIME_PRESETS = [
  { label: '朝 9:00', value: '09:00' },
  { label: '昼 12:00', value: '12:00' },
  { label: '夕 17:00', value: '17:00' },
  { label: '夜 19:00', value: '19:00' },
];

const DURATION_PRESETS = [
  { label: '30分', minutes: 30 },
  { label: '1時間', minutes: 60 },
  { label: '2時間', minutes: 120 },
];

const REPEAT_OPTIONS = [
  { label: '繰り返しなし', value: '' },
  { label: '毎日', value: 'FREQ=DAILY' },
  { label: '毎週', value: 'FREQ=WEEKLY' },
  { label: '毎月', value: 'FREQ=MONTHLY' },
  { label: '毎年', value: 'FREQ=YEARLY' },
];

const STANDARD_RRULES = new Set(REPEAT_OPTIONS.map((o) => o.value));
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function addMinutesToTime(dateKey, timeStr, minutesToAdd) {
  const [hh, mm] = String(timeStr || '09:00').split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) {
    return { dateKey: dateKey || '', timeStr: '10:00' };
  }
  const total = hh * 60 + mm + minutesToAdd;
  const dayShift = Math.floor(total / 1440);
  const rem = ((total % 1440) + 1440) % 1440;
  const newH = String(Math.floor(rem / 60)).padStart(2, '0');
  const newM = String(rem % 60).padStart(2, '0');
  const nextDate =
    dayShift === 0 || !DATE_KEY_RE.test(String(dateKey || ''))
      ? dateKey || ''
      : addDays(dateKey, dayShift);
  return {
    dateKey: nextDate,
    timeStr: `${newH}:${newM}`,
  };
}

function computeDurationMinutes(startDate, startTime, endDate, endTime) {
  if (!DATE_KEY_RE.test(startDate) || !DATE_KEY_RE.test(endDate)) return 60;
  try {
    const s = new Date(toRfc3339Jst(startDate, startTime || '09:00')).getTime();
    const e = new Date(toRfc3339Jst(endDate, endTime || '10:00')).getTime();
    const diff = Math.round((e - s) / 60000);
    return Number.isFinite(diff) && diff > 0 && diff <= 1440 ? diff : 60;
  } catch {
    return 60;
  }
}

function normalizeRruleValue(rrule) {
  if (!rrule || typeof rrule !== 'string') return '';
  const clean = rrule.trim().replace(/^RRULE:/i, '');
  if (!clean) return '';
  const upper = clean.toUpperCase();
  if (STANDARD_RRULES.has(upper)) return upper;
  return clean;
}

function parseYearMonthFromDateKey(dateKey, fallbackKey) {
  const key = DATE_KEY_RE.test(dateKey) ? dateKey : fallbackKey;
  const [y, m] = String(key || getTodayJstKey()).split('-').map(Number);
  return { year: y, month: m };
}

function formatDateTriggerParts(dateKey) {
  if (!DATE_KEY_RE.test(dateKey)) {
    return { dateText: '日付を選択', badgeText: '', toneClass: '' };
  }
  const [y, m, d] = dateKey.split('-');
  const dow = getDayOfWeek(dateKey);
  const holidayName = getHolidayName(dateKey);
  const dowLabel = WEEKDAY_JA[dow] || '';
  const badgeText = holidayName ? `(${dowLabel}・${holidayName})` : `(${dowLabel})`;
  let toneClass = '';
  if (holidayName || dow === 0) toneClass = 'is-holiday';
  else if (dow === 6) toneClass = 'is-sat';
  return {
    dateText: `${y}/${m}/${d}`,
    badgeText,
    toneClass,
  };
}

/**
 * Open the 1-handed Quick-Add / Edit Bottom Sheet.
 * Keeps backdrop/panel mounted across internal updates so animations never replay and scroll persists.
 * @param {HTMLElement} sheetRoot
 * @param {object} opts
 */
export function openEventSheet(sheetRoot, opts) {
  const {
    event,
    defaultDateKey,
    defaultStartTime,
    weekStart = 0,
    members,
    everyoneStyle,
    categories,
    onSave,
    onDuplicate,
    onDelete,
    onClose,
  } = opts;

  const isReadOnly = Boolean(event && event.readOnly);
  const isEdit = Boolean(event && event.id);
  const allMemberIds = members.map((m) => m.id);
  const todayKey = getTodayJstKey();

  // Read-Only Detail Mode (for subscribed / extra calendars like Company Calendar)
  if (isReadOnly) {
    clear(sheetRoot);
    sheetRoot.hidden = false;

    const backdrop = el('div', {
      className: 'sheet-backdrop',
      onClick: () => onClose(),
    });

    const header = el(
      'div',
      { className: 'sheet-header' },
      el('h2', { className: 'sheet-title' }, '予定の詳細'),
      el(
        'button',
        {
          type: 'button',
          className: 'icon-btn',
          'aria-label': '閉じる',
          onClick: () => onClose(),
        },
        icon('x', { size: 18 })
      )
    );

    const body = el('div', { className: 'sheet-body readonly-detail-body' });

    const sourceLabel = `${event.sourceCalendarName || '外部カレンダー'}（読み取り専用）`;
    body.appendChild(
      el(
        'div',
        { className: 'readonly-source-badge' },
        icon('lock', { size: 13 }),
        sourceLabel
      )
    );

    body.appendChild(
      el('h3', { className: 'readonly-detail-title' }, event.title || '(無題)')
    );

    // Member chips
    const evMemberIds = Array.isArray(event.memberIds) ? event.memberIds : [];
    const isAll = evMemberIds.length === 0 || evMemberIds.length >= members.length;
    const memberChipsRow = el('div', { className: 'chip-group' });
    if (isAll) {
      const te = resolveThemedStyle(everyoneStyle);
      memberChipsRow.appendChild(
        el(
          'span',
          {
            className: 'select-chip is-selected readonly-member-chip',
            style: {
              '--chip-color': te.color,
              '--chip-soft': te.softBg,
              '--chip-text': te.softText,
            },
          },
          icon('users', { size: 14, className: 'chip-icon' }),
          everyoneStyle.name
        )
      );
    } else {
      for (const mId of evMemberIds) {
        const m = members.find((mem) => mem.id === mId);
        if (!m) continue;
        const tm = resolveThemedStyle(m);
        memberChipsRow.appendChild(
          el(
            'span',
            {
              className: 'select-chip is-selected readonly-member-chip',
              style: {
                '--chip-color': tm.color,
                '--chip-soft': tm.softBg,
                '--chip-text': tm.softText,
              },
            },
            el('span', { className: 'chip-dot', 'aria-hidden': 'true' }),
            icon('user', { size: 13, className: 'chip-icon' }),
            m.name
          )
        );
      }
    }
    body.appendChild(memberChipsRow);

    // Date & Time
    const roStartDate = extractJstDateKey(event.start) || defaultDateKey;
    const roStartParts = formatDateTriggerParts(roStartDate);
    let dateTimeText = '';
    if (event.allDay) {
      const rawEnd = event.end ? extractJstDateKey(event.end) : addDays(roStartDate, 1);
      const inclEnd = rawEnd > roStartDate ? addDays(rawEnd, -1) : roStartDate;
      if (inclEnd > roStartDate) {
        const endParts = formatDateTriggerParts(inclEnd);
        dateTimeText = `${roStartParts.dateText}${roStartParts.badgeText} 〜 ${endParts.dateText}${endParts.badgeText}（終日）`;
      } else {
        dateTimeText = `${roStartParts.dateText}${roStartParts.badgeText}（終日）`;
      }
    } else {
      const roEndDate = event.end ? extractJstDateKey(event.end) : roStartDate;
      const st = extractJstTime(event.start);
      const et = event.end ? extractJstTime(event.end) : st;
      if (roEndDate && roEndDate !== roStartDate) {
        const endParts = formatDateTriggerParts(roEndDate);
        dateTimeText = `${roStartParts.dateText}${roStartParts.badgeText} ${st} 〜 ${endParts.dateText}${endParts.badgeText} ${et}`;
      } else {
        dateTimeText = `${roStartParts.dateText}${roStartParts.badgeText} ${st}〜${et}`;
      }
    }

    body.appendChild(
      el(
        'div',
        { className: 'readonly-detail-row' },
        el('span', { className: 'form-label' }, '日時'),
        el('div', { className: 'readonly-detail-value tabular' }, dateTimeText)
      )
    );

    if (event.location) {
      body.appendChild(
        el(
          'div',
          { className: 'readonly-detail-row' },
          el('span', { className: 'form-label' }, '場所'),
          el('div', { className: 'readonly-detail-value' }, event.location)
        )
      );
    }

    if (event.description) {
      const descBox = el('div', { className: 'readonly-detail-desc' });
      renderSafeTextWithLinks(descBox, event.description);
      body.appendChild(
        el(
          'div',
          { className: 'readonly-detail-row' },
          el('span', { className: 'form-label' }, 'メモ'),
          descBox
        )
      );
    }

    const footer = el(
      'div',
      { className: 'sheet-footer readonly-detail-footer' },
      el(
        'button',
        {
          type: 'button',
          className: 'btn-secondary',
          onClick: () => onClose(),
        },
        '閉じる'
      )
    );

    const panel = el(
      'div',
      {
        className: 'sheet-panel',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '予定の詳細',
      },
      el('div', { className: 'sheet-handle', 'aria-hidden': 'true' }),
      header,
      body,
      footer
    );

    sheetRoot.appendChild(backdrop);
    sheetRoot.appendChild(panel);
    activateDialogFocusTrap(panel);
    return;
  }

  let initialStartDate = defaultDateKey;
  let initialEndDate = defaultDateKey;
  let initialStartTime = defaultStartTime || '10:00';
  let initialEndTime = addMinutesToTime(defaultDateKey, initialStartTime, 60).timeStr;
  let initialAllDay = false;

  if (isEdit) {
    initialAllDay = Boolean(event.allDay);
    initialStartDate = extractJstDateKey(event.start) || defaultDateKey;
    if (initialAllDay) {
      const rawEnd = event.end ? extractJstDateKey(event.end) : addDays(initialStartDate, 1);
      initialEndDate = rawEnd > initialStartDate ? addDays(rawEnd, -1) : initialStartDate;
      initialStartTime = '09:00';
      initialEndTime = '10:00';
    } else {
      initialEndDate = event.end ? extractJstDateKey(event.end) : initialStartDate;
      initialStartTime = extractJstTime(event.start);
      initialEndTime = event.end
        ? extractJstTime(event.end)
        : addMinutesToTime(initialStartDate, initialStartTime, 60).timeStr;
    }
  } else if (defaultStartTime) {
    const shifted = addMinutesToTime(defaultDateKey, defaultStartTime, 60);
    initialEndDate = shifted.dateKey;
    initialEndTime = shifted.timeStr;
  }

  const initYm = parseYearMonthFromDateKey(initialStartDate, todayKey);

  const state = {
    title: isEdit ? event.title || '' : '',
    // Always start with NO member selected when creating a new event
    memberIds: new Set(
      isEdit && Array.isArray(event.memberIds) && event.memberIds.length > 0
        ? event.memberIds
        : []
    ),
    allDay: initialAllDay,
    startDate: initialStartDate,
    startTime: initialStartTime,
    endDate: initialEndDate,
    endTime: initialEndTime,
    category: isEdit ? event.category || 'other' : 'other',
    location: isEdit ? event.location || '' : '',
    description: isEdit ? event.description || '' : '',
    rrule: isEdit ? normalizeRruleValue(event.rrule) : '',
    error: '',
    memberError: false,
    confirmDelete: false,
    isSubmitting: false,
    activeDatePicker: null, // null | 'start' | 'end'
    pickerYear: initYm.year,
    pickerMonth: initYm.month,
    pickerHoverKey: null,
    detailsOpen:
      isEdit &&
      Boolean(
        event.location ||
          event.description ||
          event.rrule ||
          (event.category && event.category !== 'other')
      ),
  };

  function validateAndBuildPayload() {
    state.memberError = false;
    const trimmedTitle = state.title.trim();
    if (!trimmedTitle) {
      state.error = 'タイトルを入力してください。';
      if (state.memberIds.size === 0) {
        state.memberError = true;
      }
      return null;
    }
    if (state.memberIds.size === 0) {
      state.memberError = true;
      state.error = '担当メンバー（または「全員」）を選択してください';
      return null;
    }
    if (!DATE_KEY_RE.test(state.startDate) || !DATE_KEY_RE.test(state.endDate)) {
      state.error = '開始日と終了日を正しく入力してください。';
      return null;
    }

    let start;
    let end;
    try {
      if (state.allDay) {
        if (state.endDate < state.startDate) {
          state.error = '終了日は開始日以降にしてください。';
          return null;
        }
        start = state.startDate;
        end = addDays(state.endDate, 1);
      } else {
        start = toRfc3339Jst(state.startDate, state.startTime || '09:00');
        end = toRfc3339Jst(state.endDate, state.endTime || '10:00');
        if (new Date(end).getTime() <= new Date(start).getTime()) {
          state.error = '終了時刻は開始時刻より後にしてください。';
          return null;
        }
      }
    } catch {
      state.error = '日付または時刻の形式が正しくありません。';
      return null;
    }

    state.error = '';
    state.memberError = false;
    return {
      title: trimmedTitle,
      start,
      end,
      allDay: state.allDay,
      memberIds: allMemberIds.filter((id) => state.memberIds.has(id)),
      category: state.category || 'other',
      location: state.location.trim(),
      description: state.description.trim(),
      rrule: state.rrule || '',
    };
  }

  function ensureValidTimedEnd() {
    if (state.allDay || !DATE_KEY_RE.test(state.startDate)) return;
    if (
      !DATE_KEY_RE.test(state.endDate) ||
      state.endDate < state.startDate ||
      (state.endDate === state.startDate &&
        (state.endTime || '10:00') <= (state.startTime || '09:00'))
    ) {
      const shifted = addMinutesToTime(state.startDate, state.startTime || '09:00', 60);
      state.endDate = shifted.dateKey;
      state.endTime = shifted.timeStr;
    }
  }

  function toggleDatePicker(target) {
    if (state.activeDatePicker === target) {
      state.activeDatePicker = null;
      state.pickerHoverKey = null;
    } else {
      state.activeDatePicker = target;
      const refKey = target === 'end' ? state.endDate : state.startDate;
      const ym = parseYearMonthFromDateKey(refKey, todayKey);
      state.pickerYear = ym.year;
      state.pickerMonth = ym.month;
      state.pickerHoverKey = null;
    }
    renderContent();
    if (state.activeDatePicker && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const picker = body.querySelector('.mini-cal-picker');
        if (picker && typeof picker.scrollIntoView === 'function') {
          picker.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
  }

  function shiftPickerMonth(delta) {
    let m = state.pickerMonth + delta;
    let y = state.pickerYear;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    state.pickerYear = y;
    state.pickerMonth = m;
    state.pickerHoverKey = null;
    renderContent();
    const navLabel = delta < 0 ? '前の月' : '次の月';
    const navBtn = body.querySelector(`.mini-cal-nav-btn[aria-label="${navLabel}"]`);
    if (navBtn && typeof navBtn.focus === 'function') {
      navBtn.focus();
    }
  }

  function applyPickedDate(dateKey) {
    if (state.activeDatePicker === 'start') {
      state.startDate = dateKey;
      if (!state.endDate || state.endDate < state.startDate) {
        state.endDate = state.startDate;
      }
      ensureValidTimedEnd();
    } else if (state.activeDatePicker === 'end') {
      state.endDate = dateKey;
      if (!state.startDate || state.startDate > state.endDate) {
        state.startDate = state.endDate;
      }
      ensureValidTimedEnd();
    }
    state.activeDatePicker = null;
    state.pickerHoverKey = null;
    renderContent();
  }

  function buildDateTriggerButton(target, labelText, dateKey) {
    const isOpen = state.activeDatePicker === target;
    const parts = formatDateTriggerParts(dateKey);
    return el(
      'div',
      { className: 'form-field' },
      el('span', { className: 'form-label' }, labelText),
      el(
        'button',
        {
          type: 'button',
          className: `date-trigger-btn${isOpen ? ' is-open' : ''}${parts.toneClass ? ' ' + parts.toneClass : ''}`,
          'aria-expanded': isOpen ? 'true' : 'false',
          'aria-label': `${labelText} ${parts.dateText} ${parts.badgeText}`,
          onClick: () => toggleDatePicker(target),
        },
        el('span', { className: 'date-trigger-icon', 'aria-hidden': 'true' }, icon('calendar', { size: 15 })),
        el(
          'span',
          { className: 'date-trigger-text tabular' },
          el('span', { className: 'date-trigger-ymd' }, parts.dateText),
          parts.badgeText
            ? el('span', { className: `date-trigger-badge${parts.toneClass ? ' ' + parts.toneClass : ''}` }, parts.badgeText)
            : null
        )
      )
    );
  }

  function buildInlineMiniCalendar() {
    if (!state.activeDatePicker) return null;

    const target = state.activeDatePicker;
    const selectedKey = target === 'end' ? state.endDate : state.startDate;
    const rawKeys = getMonthGrid(state.pickerYear, state.pickerMonth, weekStart);
    const monthPrefix = `${state.pickerYear}-${String(state.pickerMonth).padStart(2, '0')}-`;
    const needsSix = rawKeys.slice(35).some((k) => k.startsWith(monthPrefix));
    const gridKeys = needsSix ? rawKeys : rawKeys.slice(0, 35);
    const weekdays = weekStart === 1 ? WEEKDAYS_MON : WEEKDAYS_SUN;

    // Collect all holidays in the displayed month for the bottom summary bar
    const monthHolidays = [];
    for (const k of gridKeys) {
      if (!k.startsWith(monthPrefix)) continue;
      const hName = getHolidayName(k);
      if (hName) {
        monthHolidays.push({
          dateKey: k,
          label: `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))} ${hName}`,
        });
      }
    }

    const holidayBar = el('div', { className: 'mini-cal-holiday-bar' });
    const updateHolidayBar = (hoverKey) => {
      clear(holidayBar);
      const fallbackKey =
        selectedKey && selectedKey.startsWith(monthPrefix) ? selectedKey : null;
      const keyToShow = hoverKey || fallbackKey;
      const hName = keyToShow ? getHolidayName(keyToShow) : null;
      if (hName) {
        const mNum = Number(keyToShow.slice(5, 7));
        const dNum = Number(keyToShow.slice(8, 10));
        holidayBar.appendChild(
          el(
            'div',
            { className: 'mini-cal-holiday-active' },
            el('span', { className: 'mini-cal-holiday-dot' }),
            `${mNum}/${dNum} ${hName}`
          )
        );
      }
      if (monthHolidays.length > 0) {
        holidayBar.appendChild(
          el(
            'div',
            { className: 'mini-cal-holiday-list' },
            `この月の祝日：${monthHolidays.map((h) => h.label).join(' ・ ')}`
          )
        );
      } else {
        holidayBar.appendChild(
          el('div', { className: 'mini-cal-holiday-list is-empty' }, 'この月の祝日はありません')
        );
      }
    };
    updateHolidayBar(state.pickerHoverKey);

    return el(
      'div',
      {
        className: 'mini-cal-picker',
        role: 'region',
        'aria-label': target === 'end' ? '終了日カレンダー選択' : '開始日カレンダー選択',
      },
      el(
        'div',
        { className: 'mini-cal-header' },
        el(
          'button',
          {
            type: 'button',
            className: 'mini-cal-nav-btn',
            'aria-label': '前の月',
            onClick: () => shiftPickerMonth(-1),
          },
          icon('chevronLeft', { size: 16 })
        ),
        el(
          'div',
          { className: 'mini-cal-title-group' },
          el('span', { className: 'mini-cal-title tabular' }, formatJapaneseMonth(state.pickerYear, state.pickerMonth)),
          el(
            'button',
            {
              type: 'button',
              className: 'mini-cal-today-btn',
              onClick: () => applyPickedDate(todayKey),
            },
            '今日'
          )
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'mini-cal-nav-btn',
            'aria-label': '次の月',
            onClick: () => shiftPickerMonth(1),
          },
          icon('chevronRight', { size: 16 })
        )
      ),
      el(
        'div',
        { className: 'mini-cal-weekdays', 'aria-hidden': 'true' },
        weekdays.map((w) => {
          const cls =
            w === '土'
              ? 'mini-cal-wd is-sat'
              : w === '日'
                ? 'mini-cal-wd is-sun'
                : 'mini-cal-wd';
          return el('span', { className: cls }, w);
        })
      ),
      el(
        'div',
        { className: 'mini-cal-grid' },
        gridKeys.map((dateKey) => {
          const dow = getDayOfWeek(dateKey);
          const hol = isHoliday(dateKey);
          const holName = hol ? getHolidayName(dateKey) : null;
          const isOutside = !dateKey.startsWith(monthPrefix);
          const isToday = dateKey === todayKey;
          const isSelected = dateKey === selectedKey;
          const isBeforeStart = target === 'end' && state.startDate && dateKey < state.startDate;

          const classes = ['mini-cal-day'];
          if (isOutside) classes.push('is-outside');
          if (isToday) classes.push('is-today');
          if (isSelected) classes.push('is-selected');
          if (isBeforeStart) classes.push('is-before-start');
          if (hol) classes.push('is-holiday');
          else if (dow === 0) classes.push('is-sun');
          else if (dow === 6) classes.push('is-sat');

          const dayNum = Number(dateKey.slice(8, 10));
          const mNum = Number(dateKey.slice(5, 7));

          return el(
            'button',
            {
              type: 'button',
              className: classes.join(' '),
              'aria-label': `${mNum}月${dayNum}日(${WEEKDAY_JA[dow]})${holName ? ' ' + holName : ''}`,
              'aria-pressed': isSelected ? 'true' : 'false',
              title: holName || '',
              onMouseenter: () => updateHolidayBar(dateKey),
              onFocus: () => updateHolidayBar(dateKey),
              onClick: () => applyPickedDate(dateKey),
            },
            el('span', { className: 'mini-cal-day-num tabular' }, String(dayNum)),
            hol
              ? el('span', { className: 'mini-cal-day-hol-name', 'aria-hidden': 'true' }, holName)
              : null
          );
        })
      ),
      el(
        'div',
        { className: 'mini-cal-legend', 'aria-hidden': 'true' },
        el('span', { className: 'mini-cal-legend-item is-holiday' }, el('span', { className: 'mini-cal-legend-swatch' }), '日・祝日'),
        el('span', { className: 'mini-cal-legend-item is-sat' }, el('span', { className: 'mini-cal-legend-swatch' }), '土曜')
      ),
      holidayBar
    );
  }

  // Mount persistent shell once (backdrop + panel + header + body + footer)
  clear(sheetRoot);
  sheetRoot.hidden = false;

  const backdrop = el('div', {
    className: 'sheet-backdrop',
    onClick: () => {
      if (!state.isSubmitting) onClose();
    },
  });

  const header = el(
    'div',
    { className: 'sheet-header' },
    el('h2', { className: 'sheet-title' }, isEdit ? '予定を編集' : '新しい予定'),
    el(
      'button',
      {
        type: 'button',
        className: 'icon-btn',
        'aria-label': '閉じる',
        onClick: () => {
          if (!state.isSubmitting) onClose();
        },
      },
      icon('x', { size: 18 })
    )
  );

  const body = el('div', { className: 'sheet-body' });
  const footer = el('div', { className: 'sheet-footer' });

  function revealValidationError() {
    const errEl =
      body.querySelector('.form-error') ||
      body.querySelector('.member-selector-field.has-error');
    if (errEl && typeof errEl.scrollIntoView === 'function') {
      errEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  async function runSubmit(fn) {
    if (state.isSubmitting) return;
    state.isSubmitting = true;
    state.error = '';
    state.memberError = false;
    renderContent();
    try {
      await fn();
    } catch (err) {
      state.error = err?.message || '処理に失敗しました。もう一度お試しください。';
    } finally {
      state.isSubmitting = false;
      if (!sheetRoot.hidden) {
        renderContent();
        if (state.error) revealValidationError();
      }
    }
  }

  const form = el(
    'form',
    {
      noValidate: true,
      style: { display: 'flex', flexDirection: 'column', minHeight: '0', flex: '1', overflow: 'hidden' },
      onSubmit: (e) => {
        e.preventDefault();
        const payload = validateAndBuildPayload();
        if (!payload) {
          renderContent();
          revealValidationError();
          return;
        }
        runSubmit(() => onSave(payload, isEdit ? event : null));
      },
    },
    body,
    footer
  );

  const panel = el(
    'div',
    {
      className: 'sheet-panel',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': isEdit ? '予定を編集' : '新しい予定',
    },
    el('div', { className: 'sheet-handle', 'aria-hidden': 'true' }),
    header,
    form
  );

  sheetRoot.appendChild(backdrop);
  sheetRoot.appendChild(panel);
  activateDialogFocusTrap(panel);

  function renderContent() {
    const prevScroll = body.scrollTop;
    clear(body);
    clear(footer);

    const isAllSelected = allMemberIds.length > 0 && allMemberIds.every((id) => state.memberIds.has(id));
    const themedEveryone = resolveThemedStyle(everyoneStyle);

    // Recurring series edit warning
    if (isEdit && event.rrule) {
      body.appendChild(
        el(
          'div',
          { className: 'conflict-banner', role: 'note' },
          icon('repeat', { size: 14 }),
          '繰り返し予定：変更・削除はシリーズ全体に適用されます'
        )
      );
    }

    if (state.error && state.error !== '担当メンバー（または「全員」）を選択してください') {
      body.appendChild(el('div', { className: 'form-error', role: 'alert' }, state.error));
    }

    // 1. Title
    const titleInput = el('input', {
      type: 'text',
      className: 'form-input',
      placeholder: '例：スイミング送迎、小児科、家族ディナー',
      value: state.title,
      maxlength: '120',
      required: true,
      onInput: (e) => {
        state.title = e.target.value;
        if (state.title.trim() && state.error === 'タイトルを入力してください。') {
          state.error = '';
          const errBanner = body.querySelector('.form-error');
          if (errBanner) errBanner.remove();
        }
      },
    });
    body.appendChild(
      el('label', { className: 'form-field' }, el('span', { className: 'form-label' }, 'タイトル *'), titleInput)
    );

    // 2. 1-Tap Member Chips (multi-select + 全員, starts unselected on new event)
    const memberChips = el('div', { className: 'chip-group', role: 'group', 'aria-label': '対象メンバー' });

    memberChips.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: `select-chip${isAllSelected ? ' is-selected' : ''}`,
          'aria-pressed': isAllSelected ? 'true' : 'false',
          style: {
            '--chip-color': themedEveryone.color,
            '--chip-soft': themedEveryone.softBg,
            '--chip-text': themedEveryone.softText,
          },
          onClick: () => {
            if (isAllSelected) {
              state.memberIds = new Set();
            } else {
              state.memberIds = new Set(allMemberIds);
              state.memberError = false;
              state.error = '';
            }
            renderContent();
          },
        },
        icon('users', { size: 14, className: 'chip-icon' }),
        everyoneStyle.name
      )
    );

    for (const m of members) {
      const selected = state.memberIds.has(m.id);
      const tm = resolveThemedStyle(m);
      memberChips.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `select-chip${selected ? ' is-selected' : ''}`,
            'aria-pressed': selected ? 'true' : 'false',
            style: {
              '--chip-color': tm.color,
              '--chip-soft': tm.softBg,
              '--chip-text': tm.softText,
            },
            onClick: () => {
              if (state.memberIds.has(m.id)) {
                state.memberIds.delete(m.id);
              } else {
                state.memberIds.add(m.id);
                state.memberError = false;
                if (state.error === '担当メンバー（または「全員」）を選択してください') {
                  state.error = '';
                }
              }
              renderContent();
            },
          },
          el('span', { className: 'chip-dot', 'aria-hidden': 'true' }),
          icon('user', { size: 13, className: 'chip-icon' }),
          m.name
        )
      );
    }

    body.appendChild(
      el(
        'div',
        { className: `form-field member-selector-field${state.memberError ? ' has-error' : ''}` },
        el('span', { className: 'form-label' }, 'だれ？ *（複数選択可）'),
        memberChips,
        state.memberError
          ? el(
              'div',
              { className: 'field-inline-error', role: 'alert' },
              icon('alert', { size: 13 }),
              '担当メンバー（または「全員」）を選択してください'
            )
          : null
      )
    );

    // 3. All-day toggle (handles midnight-ending timed events cleanly)
    body.appendChild(
      el(
        'div',
        { className: 'toggle-row' },
        el('span', { className: 'form-label', style: { fontSize: '14px', color: 'var(--text)' } }, '終日'),
        el('button', {
          type: 'button',
          role: 'switch',
          className: 'toggle-switch',
          'aria-checked': state.allDay ? 'true' : 'false',
          'aria-label': '終日',
          onClick: () => {
            const nextAllDay = !state.allDay;
            if (nextAllDay && DATE_KEY_RE.test(state.startDate)) {
              if (state.endDate === addDays(state.startDate, 1) && state.endTime === '00:00') {
                state.endDate = state.startDate;
              }
            }
            state.allDay = nextAllDay;
            if (!nextAllDay) {
              ensureValidTimedEnd();
            }
            renderContent();
          },
        })
      )
    );

    // 4. Custom Holiday-Aware Date Triggers + Time Inputs
    const startRow = el(
      'div',
      { className: 'form-row' },
      buildDateTriggerButton('start', '開始日', state.startDate),
      state.allDay
        ? buildDateTriggerButton('end', '終了日', state.endDate)
        : el(
            'label',
            { className: 'form-field' },
            el('span', { className: 'form-label' }, '開始時刻'),
            el('input', {
              type: 'time',
              className: 'form-input tabular',
              value: state.startTime,
              onChange: (e) => {
                const dur = computeDurationMinutes(
                  state.startDate,
                  state.startTime,
                  state.endDate,
                  state.endTime
                );
                state.startTime = e.target.value;
                const shifted = addMinutesToTime(state.startDate, state.startTime, dur);
                state.endDate = shifted.dateKey;
                state.endTime = shifted.timeStr;
                renderContent();
              },
            })
          )
    );
    body.appendChild(startRow);

    // Render inline holiday-aware mini-calendar directly below startRow when active (allDay or start)
    if (state.activeDatePicker === 'start' || (state.allDay && state.activeDatePicker === 'end')) {
      body.appendChild(buildInlineMiniCalendar());
    }

    if (!state.allDay) {
      body.appendChild(
        el(
          'div',
          { className: 'form-row' },
          buildDateTriggerButton('end', '終了日', state.endDate),
          el(
            'label',
            { className: 'form-field' },
            el('span', { className: 'form-label' }, '終了時刻'),
            el('input', {
              type: 'time',
              className: 'form-input tabular',
              value: state.endTime,
              onChange: (e) => {
                state.endTime = e.target.value;
              },
            })
          )
        )
      );

      if (state.activeDatePicker === 'end') {
        body.appendChild(buildInlineMiniCalendar());
      }

      // Quick time & duration presets
      body.appendChild(
        el(
          'div',
          { className: 'form-field' },
          el('span', { className: 'form-label' }, 'クイック開始・所要時間'),
          el(
            'div',
            { className: 'chip-group' },
            TIME_PRESETS.map((tp) =>
              el(
                'button',
                {
                  type: 'button',
                  className: 'preset-chip',
                  onClick: () => {
                    const dur = computeDurationMinutes(
                      state.startDate,
                      state.startTime,
                      state.endDate,
                      state.endTime
                    );
                    state.startTime = tp.value;
                    const shifted = addMinutesToTime(state.startDate, tp.value, dur);
                    state.endDate = shifted.dateKey;
                    state.endTime = shifted.timeStr;
                    renderContent();
                  },
                },
                tp.label
              )
            ),
            DURATION_PRESETS.map((dp) =>
              el(
                'button',
                {
                  type: 'button',
                  className: 'preset-chip',
                  onClick: () => {
                    const shifted = addMinutesToTime(state.startDate, state.startTime, dp.minutes);
                    state.endDate = shifted.dateKey;
                    state.endTime = shifted.timeStr;
                    renderContent();
                  },
                },
                `+${dp.label}`
              )
            )
          )
        )
      );
    }

    // 5. Expandable Details (Category, Location, Memo, Repeat)
    const repeatOpts = [
      ...REPEAT_OPTIONS,
      ...(state.rrule && !STANDARD_RRULES.has(state.rrule)
        ? [{ label: `カスタム (${state.rrule})`, value: state.rrule }]
        : []),
    ];

    const details = el(
      'details',
      {
        className: 'details-expander',
        open: state.detailsOpen ? '' : null,
        onToggle: (e) => {
          state.detailsOpen = e.target.open;
        },
      },
      el('summary', null, '詳細（カテゴリ・場所・メモ・繰り返し）', icon('chevronDown', { size: 14 })),
      el(
        'div',
        { className: 'details-expander-content' },
        el(
          'div',
          { className: 'form-field' },
          el('span', { className: 'form-label' }, 'カテゴリ'),
          el(
            'div',
            { className: 'chip-group' },
            categories.map((cat) =>
              el(
                'button',
                {
                  type: 'button',
                  className: `select-chip${state.category === cat.id ? ' is-selected' : ''}`,
                  onClick: () => {
                    state.category = cat.id;
                    renderContent();
                  },
                },
                categoryIcon(cat.id, { size: 14 }),
                cat.label
              )
            )
          )
        ),
        el(
          'label',
          { className: 'form-field' },
          el('span', { className: 'form-label' }, '場所'),
          el('input', {
            type: 'text',
            className: 'form-input',
            placeholder: '例：〇〇スイミングスクール',
            value: state.location,
            onInput: (e) => {
              state.location = e.target.value;
            },
          })
        ),
        (() => {
          // Single-box memo: show clean readable preview when memo exists, toggle to editor on tap (zero duplication!)
          const hasMemoText = String(state.description || '').trim().length > 0;
          if (state.memoEditing === undefined) {
            state.memoEditing = !hasMemoText;
          }

          const labelRow = el(
            'div',
            { className: 'memo-label-row' },
            el('span', { className: 'form-label' }, 'メモ'),
            hasMemoText || state.memoEditing
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'memo-mode-btn',
                    onClick: () => {
                      state.memoEditing = !state.memoEditing;
                      renderContent();
                    },
                  },
                  state.memoEditing ? '表示に戻る' : '編集'
                )
              : null
          );

          if (!state.memoEditing && hasMemoText) {
            const memoPreview = el('div', { className: 'memo-preview-box' });
            renderSafeTextWithLinks(memoPreview, state.description);
            return el('div', { className: 'form-field' }, labelRow, memoPreview);
          }

          const autoSizeTextarea = (ta) => {
            if (!ta) return;
            ta.style.height = 'auto';
            const nextH = Math.min(360, Math.max(140, ta.scrollHeight + 4));
            ta.style.height = `${nextH}px`;
          };

          const memoTextarea = el('textarea', {
            className: 'form-textarea memo-textarea',
            placeholder: '持ち物や送迎のメモなど（URLは表示時に自動でリンク化）',
            value: state.description,
            onFocus: (e) => {
              autoSizeTextarea(e.target);
            },
            onInput: (e) => {
              state.description = e.target.value;
              autoSizeTextarea(e.target);
            },
          });

          requestAnimationFrame(() => autoSizeTextarea(memoTextarea));

          return el('div', { className: 'form-field' }, labelRow, memoTextarea);
        })(),
        el(
          'label',
          { className: 'form-field' },
          el('span', { className: 'form-label' }, '繰り返し'),
          el(
            'select',
            {
              className: 'form-select',
              value: state.rrule,
              onChange: (e) => {
                state.rrule = e.target.value;
              },
            },
            repeatOpts.map((opt) =>
              el(
                'option',
                { value: opt.value, selected: state.rrule === opt.value },
                opt.label
              )
            )
          )
        )
      )
    );
    body.appendChild(details);

    // Footer actions (put やめる BEFORE 本当に削除 to prevent accidental double-tap delete!)
    const leftActions = el('div', { style: { display: 'flex', gap: '6px' } });
    if (isEdit) {
      if (state.confirmDelete) {
        leftActions.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: state.isSubmitting,
              onClick: () => {
                state.confirmDelete = false;
                renderContent();
              },
            },
            'やめる'
          )
        );
        leftActions.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'btn-danger',
              disabled: state.isSubmitting,
              onClick: () => runSubmit(() => onDelete(event)),
            },
            icon('trash', { size: 14 }),
            state.isSubmitting ? '削除中…' : '本当に削除'
          )
        );
      } else {
        leftActions.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'btn-danger',
              disabled: state.isSubmitting,
              onClick: () => {
                state.confirmDelete = true;
                renderContent();
              },
            },
            icon('trash', { size: 14 }),
            '削除'
          )
        );
        leftActions.appendChild(
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: state.isSubmitting,
              onClick: () => {
                const payload = validateAndBuildPayload();
                if (!payload) {
                  renderContent();
                  revealValidationError();
                  return;
                }
                runSubmit(() => onDuplicate(payload));
              },
            },
            icon('copy', { size: 14 }),
            '複製'
          )
        );
      }
    }

    footer.appendChild(leftActions);
    footer.appendChild(
      el(
        'button',
        {
          type: 'submit',
          className: 'btn-primary',
          disabled: state.isSubmitting,
        },
        icon('check', { size: 16 }),
        state.isSubmitting ? '保存中…' : isEdit ? '更新する' : '保存する'
      )
    );

    body.scrollTop = prevScroll;
  }

  renderContent();
}
