/**
 * かぞくカレンダー — Main Application Controller
 * Pure Vanilla ES Modules, zero dependencies, zero innerHTML.
 */

import { el, clear, resolveThemedStyle, sliceCodePoints } from './ui/dom.js?v=15';
import { icon } from './ui/icons.js?v=15';
import {
  getTodayJstKey,
  getMonthGrid,
  addDays,
  formatJapaneseMonth,
  formatJapaneseDayHeader,
} from './dateUtils.js?v=15';
import { expandRecurringEvents } from './recurrence.js?v=15';
import * as storage from './storage.js?v=15';
import {
  DEFAULT_MEMBERS,
  EVERYONE_STYLE,
  CATEGORIES,
} from './providers/demoSeedData.js?v=15';
import {
  LocalDemoProvider,
  validateAndSanitizeEvent,
} from './providers/localDemoProvider.js?v=15';
import {
  GoogleCalendarProvider,
  ConflictError,
  AuthExpiredError,
} from './providers/googleCalendarProvider.js?v=15';
import { renderMonthView } from './ui/monthView.js?v=15';
import {
  renderTimelineView,
  getCurrentJstMinutes,
  HOUR_HEIGHT as TIMELINE_HOUR_HEIGHT,
} from './ui/timelineView.js?v=15';
import { renderFamilyView } from './ui/familyView.js?v=15';
import { openEventSheet } from './ui/eventSheet.js?v=15';
import { openSettingsSheet } from './ui/settingsSheet.js?v=15';

const GIS_SCRIPT_URL = 'https://accounts.google.com/gsi/client';
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const CLIENT_ID_RE = /^[0-9]+-[a-z0-9_.-]+\.apps\.googleusercontent\.com$/i;
const EXPECTED_MEMBER_IDS = ['memberA', 'memberB', 'memberC'];
const DEFAULT_GOOGLE_CLIENT_ID =
  '251051018523-1fic7n4aujsvm53sn1mfg1k9gm0bm745.apps.googleusercontent.com';
const PRODUCTION_ORIGIN = 'https://shink8no.github.io';

let gisLoadPromise = null;
function ensureGisScriptLoaded() {
  if (globalThis.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Google認証スクリプトの読み込みに失敗しました'));
    };
    document.head.appendChild(script);
  });
  return gisLoadPromise;
}

function validateSavedMembers(saved) {
  if (!Array.isArray(saved) || saved.length !== 3) return null;
  const validated = [];
  for (let i = 0; i < 3; i++) {
    const m = saved[i];
    const def = DEFAULT_MEMBERS[i];
    if (!m || typeof m !== 'object' || m.id !== EXPECTED_MEMBER_IDS[i]) return null;
    if (
      typeof m.name !== 'string' ||
      typeof m.short !== 'string' ||
      typeof m.emoji !== 'string' ||
      !HEX_COLOR_RE.test(String(m.color || '')) ||
      !HEX_COLOR_RE.test(String(m.softBg || '')) ||
      !HEX_COLOR_RE.test(String(m.softText || ''))
    ) {
      return null;
    }
    validated.push({
      id: def.id,
      name: sliceCodePoints(m.name.trim(), 12) || def.name,
      short: sliceCodePoints(m.short.trim(), 2) || def.short,
      emoji: sliceCodePoints(m.emoji.trim(), 4) || def.emoji,
      color: m.color,
      softBg: m.softBg,
      softText: m.softText,
    });
  }
  return validated;
}

// Async mutex to serialize storage/sync/mutation operations cleanly
let mutationChain = Promise.resolve();
function runSerialized(fn) {
  const next = mutationChain.then(fn, fn);
  mutationChain = next.catch(() => {});
  return next;
}

const todayKey = getTodayJstKey();
const [initYear, initMonth] = todayKey.split('-').map(Number);

const state = {
  view: 'month', // 'month' | 'timeline' | 'family'
  timelineDays: 3, // 3 | 7
  timelineNeedsMorningScroll: true,
  todayKey,
  selectedDateKey: todayKey,
  viewYear: initYear,
  viewMonth: initMonth,
  monthSlideDirection: null, // null | 'next' | 'prev'
  weekStart: 0, // 0=Sun, 1=Mon
  theme: 'light', // 'light' | 'dark'
  mode: 'demo', // 'demo' | 'google'
  members: DEFAULT_MEMBERS.map((m) => ({ ...m })),
  activeMemberIds: new Set(DEFAULT_MEMBERS.map((m) => m.id)),
  masterEvents: [],
  extraEvents: [],
  isSyncing: false,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  sheetOpen: false,
  google: {
    clientId: '',
    calendarId: 'primary',
    calendars: [],
    extraCalendars: [],
    authState: 'signed-out', // 'signed-out' | 'connected' | 'expired' | 'error'
    tokenExpiresAt: 0,
  },
};

function syncGoogleAuthFromProvider() {
  const auth = googleProvider.getAuthState();
  state.google.authState = auth.status === 'signed-in' ? 'connected' : auth.status;
  state.google.tokenExpiresAt = auth.expiresAt || 0;
}

const demoProvider = new LocalDemoProvider({ storage });
const googleProvider = new GoogleCalendarProvider({
  storage,
  onAuthChange: (auth) => {
    state.google.authState = auth.status === 'signed-in' ? 'connected' : auth.status;
    state.google.tokenExpiresAt = auth.expiresAt || 0;
    renderHeaderChrome();
    renderStatusBanner();
  },
});

// DOM references
const dom = {
  appShell: document.getElementById('app'),
  periodTitle: document.getElementById('header-period-title'),
  btnPrev: document.getElementById('btn-prev'),
  btnNext: document.getElementById('btn-next'),
  btnToday: document.getElementById('btn-today'),
  btnSync: document.getElementById('btn-sync'),
  btnAdd: document.getElementById('btn-add'),
  btnSettings: document.getElementById('btn-settings'),
  memberFilterBar: document.getElementById('member-filter-bar'),
  sidebarMemberFilters: document.getElementById('sidebar-member-filters'),
  headerModePill: document.getElementById('header-mode-pill'),
  sidebarModeBadge: document.getElementById('sidebar-mode-badge'),
  sidebarAddBtn: document.getElementById('sidebar-add-btn'),
  sidebarSyncBtn: document.getElementById('sidebar-sync-btn'),
  sidebarSyncLabel: document.getElementById('sidebar-sync-label'),
  sidebarSettingsBtn: document.getElementById('sidebar-settings-btn'),
  viewContainer: document.getElementById('view-container'),
  sheetRoot: document.getElementById('sheet-root'),
  toastRoot: document.getElementById('toast-root'),
  statusBanner: document.getElementById('status-banner'),
  metaThemeColor: document.getElementById('meta-theme-color'),
};

let toastTimer = null;
function showToast(message, options = {}) {
  clear(dom.toastRoot);
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }

  const toast = el(
    'div',
    { className: 'toast' },
    el('span', null, message),
    options.undoHandler
      ? el(
          'button',
          {
            type: 'button',
            className: 'toast-undo-btn',
            onClick: async () => {
              clear(dom.toastRoot);
              await options.undoHandler();
            },
          },
          '元に戻す'
        )
      : null
  );

  dom.toastRoot.appendChild(toast);
  toastTimer = setTimeout(() => {
    clear(dom.toastRoot);
  }, options.durationMs || 4200);
}

function applyTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = state.theme;
  if (dom.metaThemeColor) {
    dom.metaThemeColor.setAttribute('content', state.theme === 'dark' ? '#1A1D23' : '#FFFFFF');
  }
}

function getVisibleRangeKeys() {
  if (state.view === 'month') {
    const grid = getMonthGrid(state.viewYear, state.viewMonth, state.weekStart);
    return { startKey: grid[0], endKey: grid[grid.length - 1] };
  }
  if (state.view === 'timeline') {
    return {
      startKey: state.selectedDateKey,
      endKey: addDays(state.selectedDateKey, state.timelineDays - 1),
    };
  }
  return { startKey: state.selectedDateKey, endKey: state.selectedDateKey };
}

function getExpandedEvents({ applyMemberFilter = true } = {}) {
  const { startKey, endKey } = getVisibleRangeKeys();
  const sourceEvents =
    state.mode === 'google' && state.extraEvents.length > 0
      ? [...state.masterEvents, ...state.extraEvents]
      : state.masterEvents;
  const expanded = expandRecurringEvents(sourceEvents, startKey, endKey);

  if (!applyMemberFilter) return expanded;

  const allActive = state.members.every((m) => state.activeMemberIds.has(m.id));
  if (allActive) return expanded;

  return expanded.filter((ev) => {
    const ids = Array.isArray(ev.memberIds) ? ev.memberIds : [];
    if (ids.length === 0) return true;
    return ids.some((id) => state.activeMemberIds.has(id));
  });
}

async function loadEventsFromStorage() {
  if (state.mode === 'demo') {
    state.masterEvents = await demoProvider.listEvents();
    state.extraEvents = [];
  } else {
    // Isolated Google cache store (separate from demo_events)
    state.masterEvents = await storage.getAllEvents();
    const savedExtra = await storage.getMeta('googleExtraEvents');
    state.extraEvents = Array.isArray(savedExtra) ? savedExtra : [];
  }
}

function renderStatusBanner() {
  clear(dom.statusBanner);
  if (!state.isOnline) {
    dom.statusBanner.hidden = false;
    dom.statusBanner.appendChild(
      el(
        'span',
        { className: 'status-banner-msg' },
        icon('wifiOff', { size: 15 }),
        'オフライン表示中 — 端末キャッシュの予定を表示しています'
      )
    );
    return;
  }

  if (state.mode === 'google' && state.google.authState === 'expired') {
    dom.statusBanner.hidden = false;
    dom.statusBanner.appendChild(
      el(
        'span',
        { className: 'status-banner-msg' },
        icon('key', { size: 15 }),
        'Google連携の有効期限が切れました（キャッシュは閲覧可能）'
      )
    );
    dom.statusBanner.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'status-banner-action',
          onClick: () => handleGoogleSignIn(state.google.clientId),
        },
        '再接続'
      )
    );
    return;
  }

  dom.statusBanner.hidden = true;
}

function renderHeaderChrome() {
  const currentYearStr = state.todayKey.slice(0, 4);
  if (state.view === 'month') {
    dom.periodTitle.textContent = formatJapaneseMonth(state.viewYear, state.viewMonth);
  } else if (state.view === 'timeline') {
    const endKey = addDays(state.selectedDateKey, state.timelineDays - 1);
    const sY = state.selectedDateKey.slice(0, 4);
    const eY = endKey.slice(0, 4);
    const sM = Number(state.selectedDateKey.slice(5, 7));
    const sD = Number(state.selectedDateKey.slice(8, 10));
    const eM = Number(endKey.slice(5, 7));
    const eD = Number(endKey.slice(8, 10));
    if (sY !== eY) {
      dom.periodTitle.textContent = `${sY.slice(2)}/${sM}/${sD}〜${eY.slice(2)}/${eM}/${eD}`;
    } else if (sY !== currentYearStr) {
      dom.periodTitle.textContent =
        sM === eM ? `${sY}/${sM}/${sD}〜${eD}` : `${sY}/${sM}/${sD}〜${eM}/${eD}`;
    } else {
      dom.periodTitle.textContent =
        sM === eM ? `${sM}月${sD}日〜${eD}日` : `${sM}月${sD}日〜${eM}月${eD}日`;
    }
  } else {
    const yStr = state.selectedDateKey.slice(0, 4);
    const dayHeader = formatJapaneseDayHeader(state.selectedDateKey)
      .replace('（', '(')
      .replace('）', ')');
    if (yStr !== currentYearStr) {
      const mNum = Number(state.selectedDateKey.slice(5, 7));
      const dNum = Number(state.selectedDateKey.slice(8, 10));
      const dowPart = dayHeader.slice(dayHeader.indexOf('('));
      dom.periodTitle.textContent = `${yStr}/${mNum}/${dNum}${dowPart}`;
    } else {
      dom.periodTitle.textContent = dayHeader;
    }
  }

  if (state.mode === 'demo') {
    dom.headerModePill.textContent = 'デモ';
    dom.headerModePill.className = 'mode-pill is-demo';
    dom.sidebarModeBadge.textContent = 'デモ (ローカル)';
  } else if (state.google.authState === 'connected') {
    dom.headerModePill.textContent = '連携';
    dom.headerModePill.className = 'mode-pill is-google';
    dom.sidebarModeBadge.textContent = 'Googleカレンダー連携中';
  } else if (state.google.authState === 'expired') {
    dom.headerModePill.textContent = '要再接続';
    dom.headerModePill.className = 'mode-pill is-expired';
    dom.sidebarModeBadge.textContent = 'Google (期限切れ)';
  } else if (state.google.authState === 'error') {
    dom.headerModePill.textContent = 'エラー';
    dom.headerModePill.className = 'mode-pill is-expired';
    dom.sidebarModeBadge.textContent = 'Google (エラー)';
  } else {
    dom.headerModePill.textContent = '未接続';
    dom.headerModePill.className = 'mode-pill';
    dom.sidebarModeBadge.textContent = 'Google (未接続)';
  }

  // Hide mobile Sync button in Demo mode to keep top header uncluttered
  if (dom.btnSync) {
    dom.btnSync.hidden = state.mode === 'demo';
    dom.btnSync.classList.toggle('is-spinning', state.isSyncing);
  }
  if (dom.sidebarSyncBtn) {
    dom.sidebarSyncBtn.disabled = state.isSyncing;
  }
  if (dom.sidebarSyncLabel) {
    dom.sidebarSyncLabel.textContent = state.isSyncing ? '同期中…' : '同期';
  }

  document.querySelectorAll('[data-view]').forEach((btn) => {
    const active = btn.dataset.view === state.view;
    btn.classList.toggle('is-active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
}

function renderMemberFilterPills() {
  const allExpanded = getExpandedEvents({ applyMemberFilter: false });
  const themedEveryone = resolveThemedStyle(EVERYONE_STYLE);

  const countForMember = (memberId) =>
    allExpanded.filter((ev) => {
      const ids = Array.isArray(ev.memberIds) ? ev.memberIds : [];
      return ids.length === 0 || ids.includes(memberId);
    }).length;

  const allSelected = state.members.every((m) => state.activeMemberIds.has(m.id));

  const buildFilterNodes = () => {
    const nodes = [];
    nodes.push(
      el(
        'button',
        {
          type: 'button',
          className: `filter-pill${allSelected ? ' is-active' : ''}`,
          'aria-pressed': allSelected ? 'true' : 'false',
          style: {
            '--pill-color': themedEveryone.color,
            '--pill-soft': themedEveryone.softBg,
            '--pill-text': themedEveryone.softText,
          },
          onClick: () => {
            state.activeMemberIds = new Set(state.members.map((m) => m.id));
            renderAll();
          },
        },
        el('span', { className: 'filter-pill-dot' }),
        EVERYONE_STYLE.name,
        el('span', { className: 'filter-pill-count' }, `${allExpanded.length}件`)
      )
    );

    for (const m of state.members) {
      // When allSelected is true, render individual pills un-isolated so 1-tap isolation matches ARIA state
      const isIsolatedActive = !allSelected && state.activeMemberIds.has(m.id);
      const tm = resolveThemedStyle(m);
      nodes.push(
        el(
          'button',
          {
            type: 'button',
            className: `filter-pill${isIsolatedActive ? ' is-active' : ''}`,
            'aria-pressed': isIsolatedActive ? 'true' : 'false',
            style: {
              '--pill-color': tm.color,
              '--pill-soft': tm.softBg,
              '--pill-text': tm.softText,
            },
            onClick: () => {
              if (allSelected) {
                state.activeMemberIds = new Set([m.id]);
              } else if (state.activeMemberIds.has(m.id)) {
                if (state.activeMemberIds.size > 1) {
                  state.activeMemberIds.delete(m.id);
                } else {
                  state.activeMemberIds = new Set(state.members.map((mem) => mem.id));
                }
              } else {
                state.activeMemberIds.add(m.id);
              }
              renderAll();
            },
          },
          el('span', { className: 'filter-pill-dot' }),
          m.name,
          el('span', { className: 'filter-pill-count' }, `${countForMember(m.id)}`)
        )
      );
    }
    return nodes;
  };

  clear(dom.memberFilterBar);
  buildFilterNodes().forEach((n) => dom.memberFilterBar.appendChild(n));

  clear(dom.sidebarMemberFilters);
  buildFilterNodes().forEach((n) => dom.sidebarMemberFilters.appendChild(n));
}

function renderActiveView() {
  if (dom.viewContainer) {
    dom.viewContainer.classList.toggle('is-month-view', state.view === 'month');
  }
  const allExpandedEvents = getExpandedEvents({ applyMemberFilter: false });
  if (state.view === 'month') {
    const visibleEvents = getExpandedEvents({ applyMemberFilter: true });
    const slideDir = state.monthSlideDirection;
    state.monthSlideDirection = null;
    renderMonthView(dom.viewContainer, {
      year: state.viewYear,
      month: state.viewMonth,
      weekStart: state.weekStart,
      todayKey: state.todayKey,
      selectedDateKey: state.selectedDateKey,
      events: visibleEvents,
      allEvents: allExpandedEvents,
      members: state.members,
      everyoneStyle: EVERYONE_STYLE,
      categories: CATEGORIES,
      slideDirection: slideDir,
      onSelectDate: (dateKey) => {
        state.selectedDateKey = dateKey;
        const [y, m] = dateKey.split('-').map(Number);
        state.viewYear = y;
        state.viewMonth = m;
        renderAll();
      },
      onOpenEvent: (ev) => openEditEvent(ev),
      onQuickAdd: (dateKey) => openCreateEvent({ dateKey }),
      onPrevMonth: () => navigatePeriod(-1),
      onNextMonth: () => navigatePeriod(1),
    });
  } else if (state.view === 'timeline') {
    const visibleEvents = getExpandedEvents({ applyMemberFilter: true });
    const shouldScroll = state.timelineNeedsMorningScroll;
    state.timelineNeedsMorningScroll = false;
    renderTimelineView(dom.viewContainer, {
      startDateKey: state.selectedDateKey,
      dayCount: state.timelineDays,
      todayKey: state.todayKey,
      events: visibleEvents,
      allEvents: allExpandedEvents,
      members: state.members,
      everyoneStyle: EVERYONE_STYLE,
      shouldScrollToMorning: shouldScroll,
      onChangeDayCount: (n) => {
        state.timelineDays = n;
        renderAll();
      },
      onOpenEvent: (ev) => openEditEvent(ev),
      onQuickAddAtTime: (dateKey, startTime) => openCreateEvent({ dateKey, startTime }),
      onPrevRange: () => navigatePeriod(-1),
      onNextRange: () => navigatePeriod(1),
    });
  } else {
    // Pass unfiltered expanded events + activeMemberIds so filtered-out columns never falsely show "空き"
    renderFamilyView(dom.viewContainer, {
      selectedDateKey: state.selectedDateKey,
      events: allExpandedEvents,
      members: state.members,
      activeMemberIds: state.activeMemberIds,
      everyoneStyle: EVERYONE_STYLE,
      onOpenEvent: (ev) => openEditEvent(ev),
      onQuickAddForMember: (dateKey, memberId) =>
        openCreateEvent({ dateKey, memberIds: [memberId] }),
      onPrevDay: () => navigatePeriod(-1),
      onNextDay: () => navigatePeriod(1),
    });
  }
}

function renderAll() {
  renderStatusBanner();
  renderHeaderChrome();
  renderMemberFilterPills();
  renderActiveView();
}

function navigatePeriod(delta) {
  if (state.view === 'month') {
    let m = state.viewMonth + delta;
    let y = state.viewYear;
    if (m < 1) {
      m = 12;
      y -= 1;
    } else if (m > 12) {
      m = 1;
      y += 1;
    }
    state.viewYear = y;
    state.viewMonth = m;
    state.monthSlideDirection = delta > 0 ? 'next' : 'prev';
    state.selectedDateKey = `${y}-${String(m).padStart(2, '0')}-01`;
  } else if (state.view === 'timeline') {
    state.selectedDateKey = addDays(state.selectedDateKey, delta * state.timelineDays);
    const [y, m] = state.selectedDateKey.split('-').map(Number);
    state.viewYear = y;
    state.viewMonth = m;
  } else {
    state.selectedDateKey = addDays(state.selectedDateKey, delta);
    const [y, m] = state.selectedDateKey.split('-').map(Number);
    state.viewYear = y;
    state.viewMonth = m;
  }
  renderAll();
}

function jumpToToday() {
  state.todayKey = getTodayJstKey();
  state.selectedDateKey = state.todayKey;
  const [y, m] = state.todayKey.split('-').map(Number);
  state.viewYear = y;
  state.viewMonth = m;
  renderAll();
}

let lastFocusedEl = null;

function setBackgroundInert(isInert) {
  if (!dom.appShell) return;
  dom.appShell.inert = isInert;
  if (isInert) {
    dom.appShell.setAttribute('aria-hidden', 'true');
  } else {
    dom.appShell.removeAttribute('aria-hidden');
  }
}

function closeSheet() {
  state.sheetOpen = false;
  dom.sheetRoot.hidden = true;
  clear(dom.sheetRoot);
  setBackgroundInert(false);
  if (lastFocusedEl && typeof lastFocusedEl.focus === 'function' && document.contains(lastFocusedEl)) {
    lastFocusedEl.focus();
  }
  lastFocusedEl = null;
}

function openCreateEvent({ dateKey, startTime } = {}) {
  if (!state.sheetOpen) lastFocusedEl = document.activeElement;
  state.sheetOpen = true;
  setBackgroundInert(true);
  openEventSheet(dom.sheetRoot, {
    event: null,
    defaultDateKey: dateKey || state.selectedDateKey,
    defaultStartTime: startTime || '10:00',
    defaultMemberIds: null,
    weekStart: state.weekStart,
    members: state.members,
    everyoneStyle: EVERYONE_STYLE,
    categories: CATEGORIES,
    onSave: async (payload) => {
      await handleSaveEvent(payload, null);
      closeSheet();
    },
    onDuplicate: async () => {},
    onDelete: async () => {},
    onClose: closeSheet,
  });
}

function openEditEvent(clickedEvent) {
  const masterId = clickedEvent.masterId || clickedEvent.id;
  const master =
    (clickedEvent.readOnly
      ? state.extraEvents.find((e) => e.id === masterId)
      : state.masterEvents.find((e) => e.id === masterId)) || clickedEvent;
  if (!state.sheetOpen) lastFocusedEl = document.activeElement;
  state.sheetOpen = true;
  setBackgroundInert(true);
  openEventSheet(dom.sheetRoot, {
    event: master,
    defaultDateKey: state.selectedDateKey,
    defaultStartTime: null,
    defaultMemberIds: null,
    weekStart: state.weekStart,
    members: state.members,
    everyoneStyle: EVERYONE_STYLE,
    categories: CATEGORIES,
    onSave: async (payload, existing) => {
      if (existing?.readOnly) return;
      await handleSaveEvent(payload, existing);
      closeSheet();
    },
    onDuplicate: async (payload) => {
      const dupTitle = `${sliceCodePoints(payload.title, 114)}（コピー）`;
      await handleSaveEvent({ ...payload, title: dupTitle }, null);
      closeSheet();
    },
    onDelete: async (existing) => {
      if (existing?.readOnly) return;
      await handleDeleteEvent(existing);
      closeSheet();
    },
    onClose: closeSheet,
  });
}

async function handleUndo() {
  if (state.mode !== 'demo') return;
  await runSerialized(async () => {
    const ok = await demoProvider.undoLastChange();
    if (ok) {
      await loadEventsFromStorage();
      renderAll();
      if (state.sheetOpen) openSettings();
      showToast('直前の操作を取り消しました');
    }
  });
}

async function queueOfflineSave(sanitized, existing) {
  const calendarId = state.google.calendarId;
  if (existing) {
    const isPendingCreate =
      String(existing.id || '').startsWith('pending_') || existing.syncStatus === 'pending_create';
    const optimistic = {
      ...existing,
      ...sanitized,
      id: existing.id,
      calendarId,
      syncStatus: isPendingCreate ? 'pending_create' : 'pending_update',
      updatedAt: new Date().toISOString(),
    };
    await storage.putEvent(optimistic);
    await storage.enqueueOutbox({
      type: 'update',
      calendarId,
      eventId: existing.id,
      payload: sanitized,
      etag: existing.etag,
    });
  } else {
    const tempId = `pending_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const optimistic = {
      ...sanitized,
      id: tempId,
      calendarId,
      etag: '',
      syncStatus: 'pending_create',
      updatedAt: new Date().toISOString(),
    };
    await storage.putEvent(optimistic);
    await storage.enqueueOutbox({
      type: 'create',
      calendarId,
      tempId,
      payload: sanitized,
    });
  }
}

/**
 * Synchronously initiate Google OAuth token acquisition inside a user gesture
 * (Save / Update / Delete tap) when in Google mode and not currently connected.
 * Returns a Promise that resolves on sign-in, or null if not applicable.
 */
function tryAutoConnectSyncOnGesture() {
  if (state.mode !== 'google' || !state.isOnline) return null;
  syncGoogleAuthFromProvider();
  if (state.google.authState === 'connected') return null;
  const cid = (state.google.clientId || '').trim();
  if (!cid || !CLIENT_ID_RE.test(cid) || !globalThis.google?.accounts?.oauth2) return null;
  try {
    googleProvider.initGis(cid);
    return googleProvider.signIn({ prompt: '' });
  } catch {
    return null;
  }
}

async function handleSaveEvent(payload, existing) {
  // Trigger GIS synchronously inside the Save/Update click gesture (required on iOS Safari)
  const autoSignInPromise = tryAutoConnectSyncOnGesture();

  return runSerialized(async () => {
    // Validate & sanitize across both Demo and Google/Offline paths
    const sanitized = validateAndSanitizeEvent(payload, { preserveId: false });

    // Preserve Google EXDATE lines when editing a recurring master event
    if (existing && sanitized.rrule) {
      if (Array.isArray(existing.exdateLines) && existing.exdateLines.length > 0) {
        sanitized.exdateLines = [...existing.exdateLines];
      }
      if (Array.isArray(existing.exdates) && existing.exdates.length > 0) {
        sanitized.exdates = [...existing.exdates];
      }
    }

    if (state.mode === 'demo') {
      if (existing) {
        await demoProvider.updateEvent(existing.id, sanitized);
        showToast('予定を更新しました', { undoHandler: handleUndo });
      } else {
        await demoProvider.createEvent(sanitized);
        showToast('予定を追加しました', { undoHandler: handleUndo });
      }
      await loadEventsFromStorage();
      renderAll();
      return;
    }

    // If auto-reconnect was initiated on tap, await it (fall back to offline queue on cancel/error)
    if (autoSignInPromise) {
      try {
        await autoSignInPromise;
      } catch {
        // User dismissed popup or network error -> fall through cleanly to offline outbox
      }
    }

    // Google Calendar Mode
    syncGoogleAuthFromProvider();
    if (state.isOnline && state.google.authState === 'connected') {
      try {
        if (existing) {
          await googleProvider.updateEvent(existing.id, sanitized, existing.etag);
          showToast('Googleカレンダーを更新しました');
        } else {
          await googleProvider.createEvent(sanitized);
          showToast('Googleカレンダーに追加しました');
        }
        // Also flush any earlier offline-queued changes opportunistically
        if (autoSignInPromise) {
          await googleProvider.flushOutbox().catch(() => {});
        }
        await loadEventsFromStorage();
        renderAll();
        return;
      } catch (err) {
        if (err instanceof TypeError) {
          // Captive Wi-Fi / dead cellular: preserve user input in offline outbox!
          await queueOfflineSave(sanitized, existing);
          await loadEventsFromStorage();
          renderAll();
          showToast('通信失敗のためオフライン保存しました（復旧後に同期されます）');
          return;
        }
        if (err instanceof ConflictError) {
          await loadEventsFromStorage();
          if (existing) {
            const latest =
              err.latestEvent || state.masterEvents.find((e) => e.id === existing.id);
            if (latest && latest.etag) {
              existing.etag = latest.etag;
            }
          }
          renderAll();
          throw new Error('他の家族が先にこの予定を更新しました。最新データを読み込んだので内容を確認して再保存してください。');
        }
        if (err instanceof AuthExpiredError) {
          renderAll();
          throw new Error('Googleの認証期限が切れました。設定から再接続してください。');
        }
        throw err;
      }
    }

    // Offline or signed-out in Google mode
    await queueOfflineSave(sanitized, existing);
    await loadEventsFromStorage();
    renderAll();
    showToast('オフライン保存しました（接続後に自動同期されます）');
  });
}

async function handleDeleteEvent(existing) {
  const autoSignInPromise = tryAutoConnectSyncOnGesture();

  return runSerialized(async () => {
    if (state.mode === 'demo') {
      await demoProvider.deleteEvent(existing.id);
      await loadEventsFromStorage();
      renderAll();
      showToast('予定を削除しました', { undoHandler: handleUndo });
      return;
    }

    if (autoSignInPromise) {
      try {
        await autoSignInPromise;
      } catch {
        // Fall through to offline delete queue
      }
    }

    syncGoogleAuthFromProvider();
    if (state.isOnline && state.google.authState === 'connected') {
      try {
        await googleProvider.deleteEvent(existing.id, existing.etag);
        showToast('Googleカレンダーから削除しました');
        await loadEventsFromStorage();
        renderAll();
        return;
      } catch (err) {
        if (err instanceof TypeError) {
          await storage.deleteEventRecord(existing.id);
          await storage.enqueueOutbox({
            type: 'delete',
            calendarId: state.google.calendarId,
            eventId: existing.id,
            etag: existing.etag,
          });
          await loadEventsFromStorage();
          renderAll();
          showToast('通信失敗のためオフライン削除を予約しました');
          return;
        }
        if (err instanceof ConflictError) {
          await loadEventsFromStorage();
          renderAll();
          showToast('他の家族によって予定が更新されていたため最新データを読み込みました');
          return;
        }
        if (err instanceof AuthExpiredError) {
          renderAll();
          throw new Error('Googleの認証期限が切れました。再接続してください。');
        }
        throw err;
      }
    }

    await storage.deleteEventRecord(existing.id);
    await storage.enqueueOutbox({
      type: 'delete',
      calendarId: state.google.calendarId,
      eventId: existing.id,
      etag: existing.etag,
    });
    await loadEventsFromStorage();
    renderAll();
    showToast('オフライン削除を予約しました');
  });
}

async function handleSync({ silent = false } = {}) {
  return runSerialized(async () => {
    if (state.isSyncing) return;
    if (state.mode === 'demo') {
      await loadEventsFromStorage();
      renderAll();
      if (!silent) showToast('ローカルデータを最新化しました');
      return;
    }

    syncGoogleAuthFromProvider();
    if (!state.isOnline) {
      if (!silent) showToast('オフラインのため同期できません');
      return;
    }
    if (state.google.authState !== 'connected') {
      if (!silent) showToast('設定からGoogleカレンダーに接続してください');
      return;
    }

    state.isSyncing = true;
    renderHeaderChrome();
    try {
      const flushResult = await googleProvider.flushOutbox();
      const savedSyncToken = await storage.getMeta(`syncToken:${state.google.calendarId}`);
      // Never bake a static timeMax into syncToken so future years (2027, 2028-02-29+) always sync!
      const rangeStart = addDays(state.todayKey, -365);
      await googleProvider.sync(
        {
          timeMin: `${rangeStart}T00:00:00+09:00`,
        },
        savedSyncToken || undefined
      );
      let extraWarnings = [];
      if (state.google.extraCalendars.length > 0) {
        const extraStart = addDays(state.todayKey, -90);
        const extraEnd = addDays(state.todayKey, 365);
        const extraRes = await googleProvider.fetchExtraCalendarEvents({
          timeMin: `${extraStart}T00:00:00+09:00`,
          timeMax: `${extraEnd}T23:59:59+09:00`,
        });
        extraWarnings = extraRes.warnings || [];
      } else {
        await storage.setMeta('googleExtraEvents', []);
      }
      await loadEventsFromStorage();
      if (!silent) {
        if (flushResult && Array.isArray(flushResult.failed) && flushResult.failed.length > 0) {
          showToast(`同期完了（未送信の変更が${flushResult.failed.length}件残っています）`);
        } else if (extraWarnings.length > 0) {
          showToast(`同期完了（追加カレンダー${extraWarnings.length}件の取得をスキップ）`);
        } else {
          showToast('Googleカレンダーと同期しました');
        }
      }
    } catch (err) {
      if (err instanceof AuthExpiredError) {
        if (!silent) showToast('認証期限が切れました。再接続してください。');
      } else if (!silent) {
        showToast(`同期エラー: ${err.message || err}`);
      }
    } finally {
      state.isSyncing = false;
      renderAll();
    }
  });
}

async function canonicalizePrimaryCalendarId(calendars) {
  if (state.google.calendarId !== 'primary' || !Array.isArray(calendars)) return;
  const primaryCal = calendars.find((c) => c && c.primary && c.id);
  if (!primaryCal) return;
  state.google.calendarId = primaryCal.id;
  googleProvider.setCalendarId(primaryCal.id);
  await storage.setMeta('googleCalendarId', primaryCal.id);

  const prunedExtra = state.google.extraCalendars.filter((c) => c.id !== primaryCal.id);
  if (prunedExtra.length !== state.google.extraCalendars.length) {
    state.google.extraCalendars = prunedExtra;
    googleProvider.setExtraCalendars(prunedExtra);
    await storage.setMeta('googleExtraCalendars', prunedExtra);
  }
  const prunedEvents = state.extraEvents.filter((ev) => ev.sourceCalendarId !== primaryCal.id);
  if (prunedEvents.length !== state.extraEvents.length) {
    state.extraEvents = prunedEvents;
    await storage.setMeta('googleExtraEvents', prunedEvents);
  }
}

function handleGoogleSignIn(clientIdInput) {
  const cid = (clientIdInput || state.google.clientId || '').trim();
  if (!cid) {
    showToast('先にGoogle OAuth クライアントIDを入力してください');
    return;
  }
  if (!CLIENT_ID_RE.test(cid)) {
    showToast('クライアントIDの形式が正しくありません（xxxx.apps.googleusercontent.com）');
    return;
  }
  state.google.clientId = cid;
  storage.setMeta('googleClientId', cid).catch(() => {});

  // Synchronous inside click gesture when GIS is loaded (required for iOS Safari popup!)
  if (globalThis.google?.accounts?.oauth2) {
    try {
      googleProvider.initGis(cid);
      googleProvider
        .signIn()
        .then(async () => {
          showToast('Googleカレンダーに接続しました');
          try {
            state.google.calendars = await googleProvider.listCalendars();
            await storage.setMeta('googleCalendars', state.google.calendars);
            await canonicalizePrimaryCalendarId(state.google.calendars);
          } catch {
            // keep existing list
          }
          await handleSync({ silent: true });
          if (state.sheetOpen) openSettings();
        })
        .catch((err) => {
          showToast(`接続できませんでした: ${err.message || err}`);
          if (state.sheetOpen) openSettings();
        });
    } catch (err) {
      showToast(`GIS初期化エラー: ${err.message || err}`);
    }
    return;
  }

  // Lazy load GIS script only when user explicitly initiates Google connect
  showToast('Google認証スクリプトを読み込んでいます…');
  ensureGisScriptLoaded()
    .then(() => {
      googleProvider.initGis(cid);
      if (state.sheetOpen) openSettings();
      showToast('準備完了しました。もう一度「Googleで接続」をタップしてください。');
    })
    .catch((err) => {
      showToast(err.message);
    });
}

function openSettings() {
  syncGoogleAuthFromProvider();
  if (!state.sheetOpen) lastFocusedEl = document.activeElement;
  state.sheetOpen = true;
  setBackgroundInert(true);

  if (state.mode === 'google' && state.google.clientId) {
    ensureGisScriptLoaded()
      .then(() => {
        try {
          googleProvider.initGis(state.google.clientId);
        } catch {
          // ignore invalid draft id
        }
      })
      .catch(() => {});
  }

  openSettingsSheet(dom.sheetRoot, {
    members: state.members,
    weekStart: state.weekStart,
    theme: state.theme,
    mode: state.mode,
    canUndo: demoProvider.canUndo(),
    getCanUndo: () => demoProvider.canUndo(),
    googleConfig: state.google,
    onUpdateMembers: async (updated) => {
      state.members = updated;
      state.activeMemberIds = new Set(updated.map((m) => m.id));
      googleProvider.setMembers(updated);
      await storage.setMeta('members', updated);
      renderAll();
      showToast('家族メンバー設定を保存しました');
    },
    onChangeWeekStart: async (ws) => {
      state.weekStart = ws;
      await storage.setMeta('weekStart', ws);
      renderAll();
    },
    onChangeTheme: async (th) => {
      applyTheme(th);
      await storage.setMeta('theme', state.theme);
      renderAll();
    },
    onChangeMode: async (newMode) => {
      state.mode = newMode;
      await storage.setMeta('mode', newMode);
      if (newMode === 'google' && state.google.clientId) {
        ensureGisScriptLoaded()
          .then(() => {
            try {
              googleProvider.initGis(state.google.clientId);
            } catch {
              // ignore
            }
          })
          .catch(() => {});
      }
      await loadEventsFromStorage();
      renderAll();
      showToast(
        newMode === 'demo'
          ? 'デモモード (ローカル) に切り替えました'
          : 'Googleカレンダー連携モードに切り替えました'
      );
    },
    onUndo: async () => {
      await handleUndo();
    },
    onExportJson: async () => {
      const json = await demoProvider.exportJson();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kazoku-calendar-${state.todayKey}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('JSONバックアップを保存しました');
    },
    onImportJson: async (text) => {
      const res = await demoProvider.importJson(text);
      await loadEventsFromStorage();
      renderAll();
      showToast(`${res.importedCount}件の予定を読み込みました`, { undoHandler: handleUndo });
    },
    onResetDemo: async () => {
      await demoProvider.resetDemoData(state.todayKey);
      await loadEventsFromStorage();
      renderAll();
      showToast('サンプル予定にリセットしました', { undoHandler: handleUndo });
    },
    onSaveGoogleClientId: async (cid) => {
      if (cid && !CLIENT_ID_RE.test(cid)) {
        showToast('クライアントIDの形式が正しくありません（xxxx.apps.googleusercontent.com）');
        return;
      }
      state.google.clientId = cid;
      await storage.setMeta('googleClientId', cid);
      if (cid) {
        ensureGisScriptLoaded()
          .then(() => {
            try {
              googleProvider.initGis(cid);
              showToast('クライアントIDを保存しました。「Googleで接続」を押してください。');
            } catch (err) {
              showToast(`クライアントID形式エラー: ${err.message || err}`);
            }
          })
          .catch(() => showToast('クライアントIDを保存しました'));
      } else {
        showToast('クライアントIDをクリアしました');
      }
    },
    onGoogleSignIn: (cid) => handleGoogleSignIn(cid),
    onGoogleSignOut: async () => {
      await googleProvider.signOut();
      state.google.calendarId = 'primary';
      googleProvider.setCalendarId('primary');
      state.google.calendars = [];
      state.google.extraCalendars = [];
      googleProvider.setExtraCalendars([]);
      state.masterEvents = [];
      state.extraEvents = [];
      renderAll();
      showToast('Google連携を切断し、キャッシュを消去しました');
    },
    onSelectGoogleCalendar: async (calId) => {
      state.google.calendarId = calId;
      googleProvider.setCalendarId(calId);
      await storage.setMeta('googleCalendarId', calId);
      // Exclude newly chosen main calendar from extraCalendars & cached extraEvents to avoid duplicates
      const prunedExtra = state.google.extraCalendars.filter((c) => c.id !== calId);
      if (prunedExtra.length !== state.google.extraCalendars.length) {
        state.google.extraCalendars = prunedExtra;
        googleProvider.setExtraCalendars(prunedExtra);
        await storage.setMeta('googleExtraCalendars', prunedExtra);
      }
      const prunedExtraEvents = state.extraEvents.filter((ev) => ev.sourceCalendarId !== calId);
      if (prunedExtraEvents.length !== state.extraEvents.length) {
        state.extraEvents = prunedExtraEvents;
        await storage.setMeta('googleExtraEvents', prunedExtraEvents);
      }
      // Clear sync tokens & lastSyncedCalendarId whenever STORE_EVENTS is purged so switching
      // A -> B -> A while signed-out/offline never runs an incremental sync onto an empty store.
      await storage.setMeta('lastSyncedCalendarId', null);
      if (typeof storage.deleteMetaByPrefix === 'function') {
        await storage.deleteMetaByPrefix('syncToken:');
      } else {
        await storage.setMeta(`syncToken:${calId}`, null);
      }
      // Purge cached events from previous calendar while keeping any pending offline edits for calId
      const existingCached = await storage.getAllEvents();
      const kept = existingCached.filter(
        (ev) => ev.syncStatus && ev.syncStatus !== 'synced' && ev.calendarId === calId
      );
      if (typeof storage.replaceAllEvents === 'function') {
        await storage.replaceAllEvents(kept);
      } else {
        await storage.clearAllEvents();
        if (kept.length > 0) await storage.putEvents(kept);
      }
      state.masterEvents = kept;
      renderAll();
      await handleSync();
    },
    onUpdateExtraCalendars: async (nextExtraCalendars) => {
      googleProvider.setExtraCalendars(nextExtraCalendars);
      state.google.extraCalendars = googleProvider.getExtraCalendars();
      await storage.setMeta('googleExtraCalendars', state.google.extraCalendars);

      if (state.google.extraCalendars.length === 0) {
        state.extraEvents = [];
        await storage.setMeta('googleExtraEvents', []);
        renderAll();
        showToast('追加カレンダー表示を解除しました');
        return;
      }

      syncGoogleAuthFromProvider();
      if (state.isOnline && state.google.authState === 'connected') {
        try {
          const extraStart = addDays(state.todayKey, -90);
          const extraEnd = addDays(state.todayKey, 365);
          const extraRes = await googleProvider.fetchExtraCalendarEvents({
            timeMin: `${extraStart}T00:00:00+09:00`,
            timeMax: `${extraEnd}T23:59:59+09:00`,
          });
          await loadEventsFromStorage();
          renderAll();
          if (extraRes.warnings.length > 0) {
            showToast(`追加カレンダーを更新（${extraRes.warnings.length}件取得不可）`);
          } else {
            showToast('追加カレンダーの表示を更新しました');
          }
        } catch (err) {
          if (err instanceof AuthExpiredError) {
            showToast('認証期限が切れました。再接続してください。');
          } else {
            showToast(`追加カレンダー取得エラー: ${err.message || err}`);
          }
        }
      } else {
        const enabledIds = new Set(state.google.extraCalendars.map((c) => c.id));
        state.extraEvents = state.extraEvents.filter((ev) => enabledIds.has(ev.sourceCalendarId));
        await storage.setMeta('googleExtraEvents', state.extraEvents);
        renderAll();
        showToast('追加カレンダー設定を保存しました（次回同期時に反映）');
      }
    },
    onRefreshGoogleCalendars: async () => {
      try {
        state.google.calendars = await googleProvider.listCalendars();
        await storage.setMeta('googleCalendars', state.google.calendars);
        await canonicalizePrimaryCalendarId(state.google.calendars);
        showToast('カレンダー一覧を更新しました');
      } catch (err) {
        showToast(`取得失敗: ${err.message || err}`);
      }
    },
    onClearAllLocalData: async () => {
      await googleProvider.signOut();
      await storage.clearAllLocalData();
      state.mode = 'demo';
      state.members = DEFAULT_MEMBERS.map((m) => ({ ...m }));
      state.activeMemberIds = new Set(state.members.map((m) => m.id));
      googleProvider.setMembers(state.members);
      state.google.clientId = '';
      state.google.calendarId = 'primary';
      state.google.calendars = [];
      state.google.extraCalendars = [];
      googleProvider.setExtraCalendars([]);
      state.extraEvents = [];
      if (typeof demoProvider.clearUndoHistory === 'function') {
        demoProvider.clearUndoHistory();
      } else {
        demoProvider._undoStack = [];
      }
      demoProvider._initialized = false;
      await loadEventsFromStorage();
      closeSheet();
      renderAll();
      showToast('ローカルデータをすべて消去しました');
    },
    onClose: closeSheet,
  });
}

function refreshClockAndToday() {
  const latestToday = getTodayJstKey();
  if (latestToday !== state.todayKey) {
    state.todayKey = latestToday;
    renderAll();
    return;
  }
  if (state.view === 'timeline') {
    const nowEl = dom.viewContainer.querySelector('[data-now-line="true"]');
    if (nowEl) {
      const topPx = Math.min(
        24 * TIMELINE_HOUR_HEIGHT - 2,
        (getCurrentJstMinutes() / 60) * TIMELINE_HOUR_HEIGHT
      );
      nowEl.style.top = `${topPx}px`;
    }
  }
}

function handleSyncOrConnectClick() {
  if (state.mode === 'google') {
    syncGoogleAuthFromProvider();
    if (state.google.authState !== 'connected') {
      if (!state.isOnline) {
        showToast('オフラインのため接続できません');
        return;
      }
      if (state.google.clientId) {
        handleGoogleSignIn();
        return;
      }
      openSettings();
      return;
    }
  }
  handleSync();
}

function bindEvents() {
  dom.btnPrev.addEventListener('click', () => navigatePeriod(-1));
  dom.btnNext.addEventListener('click', () => navigatePeriod(1));
  dom.btnToday.addEventListener('click', jumpToToday);
  if (dom.btnSync) dom.btnSync.addEventListener('click', handleSyncOrConnectClick);
  if (dom.headerModePill) {
    dom.headerModePill.addEventListener('click', () => {
      if (state.mode === 'google') {
        handleSyncOrConnectClick();
      } else {
        openSettings();
      }
    });
  }
  if (dom.btnAdd) dom.btnAdd.addEventListener('click', () => openCreateEvent());
  if (dom.btnSettings) dom.btnSettings.addEventListener('click', openSettings);

  dom.sidebarAddBtn.addEventListener('click', () => openCreateEvent());
  dom.sidebarSyncBtn.addEventListener('click', handleSyncOrConnectClick);
  dom.sidebarSettingsBtn.addEventListener('click', openSettings);

  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextView = btn.dataset.view;
      if (nextView === state.view) return;
      state.view = nextView;
      dom.viewContainer.scrollTop = 0;
      if (nextView === 'timeline') {
        state.timelineNeedsMorningScroll = true;
      }
      renderAll();
    });
  });

  // Keyboard shortcuts (t, ArrowLeft, ArrowRight, n, Escape)
  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && state.sheetOpen) {
      closeSheet();
      return;
    }
    if (state.sheetOpen) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      jumpToToday();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      navigatePeriod(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      navigatePeriod(1);
    } else if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      openCreateEvent();
    }
  });

  window.addEventListener('online', () => {
    state.isOnline = true;
    renderStatusBanner();
    syncGoogleAuthFromProvider();
    if (state.mode === 'google' && state.google.authState === 'connected') {
      handleSync({ silent: true });
    }
  });

  window.addEventListener('offline', () => {
    state.isOnline = false;
    renderStatusBanner();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshClockAndToday();
      syncGoogleAuthFromProvider();
      renderHeaderChrome();
      renderStatusBanner();
      if (state.mode === 'google' && state.google.authState === 'connected') {
        handleSync({ silent: true });
      }
    }
  });

  // Periodic 60s refresh for live '今' indicator & midnight rollover
  setInterval(refreshClockAndToday, 60000);
}

async function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    try {
      await navigator.serviceWorker.register('./sw.js');
    } catch {
      // Ignore SW registration errors on non-HTTPS dev origins
    }
  }
}

async function init() {
  const [
    savedTheme,
    savedWeekStart,
    savedMembers,
    savedMode,
    savedClientId,
    savedCalId,
    savedCals,
    savedExtraCals,
  ] = await Promise.all([
    storage.getMeta('theme'),
    storage.getMeta('weekStart'),
    storage.getMeta('members'),
    storage.getMeta('mode'),
    storage.getMeta('googleClientId'),
    storage.getMeta('googleCalendarId'),
    storage.getMeta('googleCalendars'),
    storage.getMeta('googleExtraCalendars'),
  ]);

  applyTheme(savedTheme || 'light');
  if (savedWeekStart === 0 || savedWeekStart === 1) state.weekStart = savedWeekStart;

  const validMembers = validateSavedMembers(savedMembers);
  if (validMembers) {
    state.members = validMembers;
    state.activeMemberIds = new Set(validMembers.map((m) => m.id));
  }
  googleProvider.setMembers(state.members);

  if (savedMode === 'google' || savedMode === 'demo') {
    state.mode = savedMode;
  } else if (globalThis.location?.origin === PRODUCTION_ORIGIN) {
    state.mode = 'google';
  }
  if (typeof savedClientId === 'string' && savedClientId.trim()) {
    state.google.clientId = savedClientId.trim();
  } else {
    state.google.clientId = DEFAULT_GOOGLE_CLIENT_ID;
  }
  if (typeof savedCalId === 'string' && savedCalId) {
    state.google.calendarId = savedCalId;
    googleProvider.setCalendarId(savedCalId);
  }
  if (Array.isArray(savedCals)) state.google.calendars = savedCals;
  if (Array.isArray(savedExtraCals)) {
    googleProvider.setExtraCalendars(savedExtraCals);
    state.google.extraCalendars = googleProvider.getExtraCalendars();
  }

  if (state.mode === 'google' && state.google.clientId) {
    ensureGisScriptLoaded()
      .then(() => {
        try {
          googleProvider.initGis(state.google.clientId);
        } catch {
          // ignore
        }
      })
      .catch(() => {});
  }

  await loadEventsFromStorage();
  await canonicalizePrimaryCalendarId(state.google.calendars);
  bindEvents();
  renderAll();
  registerServiceWorker();
}

init();
