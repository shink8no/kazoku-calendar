import {
  el,
  clear,
  resolveThemedStyle,
  sliceCodePoints,
  activateDialogFocusTrap,
} from './dom.js?v=19';
import { icon } from './icons.js?v=19';

// 5 distinct member color presets (deliberately excluding Everyone's Plum #5B4A8A so members stay distinguishable)
const COLOR_PRESETS = [
  { color: '#0B6E99', softBg: '#EBF5FA', softText: '#0B5577', name: 'オーシャンブルー' },
  { color: '#B84714', softBg: '#FDF0EA', softText: '#9E3B10', name: 'テラコッタ' },
  { color: '#157357', softBg: '#E8F5F0', softText: '#0F5E46', name: 'エメラルド' },
  { color: '#9E3B67', softBg: '#FCEFF5', softText: '#822C52', name: 'ローズ' },
  { color: '#8A5D14', softBg: '#FDF6E7', softText: '#6E490D', name: 'アンバー' },
];

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;

/**
 * Open the Settings Drawer / Modal.
 * Keeps backdrop/panel mounted across internal updates & uses mutable local state
 * so Mode / WeekStart / Theme / Undo toggles update live inside the open sheet.
 * @param {HTMLElement} sheetRoot
 * @param {object} opts
 */
export function openSettingsSheet(sheetRoot, opts) {
  const {
    members,
    googleConfig,
    getCanUndo,
    onUpdateMembers,
    onChangeWeekStart,
    onChangeTheme,
    onChangeMode,
    onUndo,
    onExportJson,
    onImportJson,
    onResetDemo,
    onSaveGoogleClientId,
    onGoogleSignIn,
    onGoogleSignOut,
    onSelectGoogleCalendar,
    onUpdateExtraCalendars,
    onRefreshGoogleCalendars,
    onClearAllLocalData,
    onClose,
  } = opts;

  let currentWeekStart = opts.weekStart;
  let currentTheme = opts.theme;
  let currentMode = opts.mode;
  let draftMembers = members.map((m) => ({ ...m }));
  let draftClientId = googleConfig.clientId || '';
  let confirmClearAll = false;
  let importStatus = '';
  let isBusy = false;

  function formatTokenStatus() {
    if (googleConfig.authState === 'connected' && googleConfig.tokenExpiresAt) {
      const remMin = Math.max(0, Math.round((googleConfig.tokenExpiresAt - Date.now()) / 60000));
      return `接続中（残り約 ${remMin} 分・メモリ内のみ保持）`;
    }
    if (googleConfig.authState === 'expired') {
      return 'トークン期限切れ — 「Google再接続」をタップしてください';
    }
    if (googleConfig.authState === 'error') {
      return '接続エラー — ポップアップ許可やクライアントIDを確認し再試行してください';
    }
    return '未接続（Googleへの通信はまだ行っていません）';
  }

  async function runBusy(fn) {
    if (isBusy) return;
    isBusy = true;
    renderContent();
    try {
      await fn();
    } finally {
      isBusy = false;
      if (!sheetRoot.hidden) renderContent();
    }
  }

  // Mount persistent shell once
  clear(sheetRoot);
  sheetRoot.hidden = false;

  const backdrop = el('div', {
    className: 'sheet-backdrop',
    onClick: () => {
      if (!isBusy) onClose();
    },
  });

  const header = el(
    'div',
    { className: 'sheet-header' },
    el('h2', { className: 'sheet-title' }, '設定'),
    el(
      'button',
      {
        type: 'button',
        className: 'icon-btn',
        'aria-label': '閉じる',
        onClick: () => {
          if (!isBusy) onClose();
        },
      },
      icon('x', { size: 18 })
    )
  );

  const body = el('div', { className: 'sheet-body' });

  const panel = el(
    'div',
    {
      className: 'sheet-panel',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': '設定',
    },
    el('div', { className: 'sheet-handle', 'aria-hidden': 'true' }),
    header,
    body
  );

  sheetRoot.appendChild(backdrop);
  sheetRoot.appendChild(panel);
  activateDialogFocusTrap(panel);

  function renderContent() {
    const prevScroll = body.scrollTop;
    clear(body);

    const canUndoNow = typeof getCanUndo === 'function' ? Boolean(getCanUndo()) : Boolean(opts.canUndo);

    // 1. Display Settings (Week Start + Theme)
    body.appendChild(
      el(
        'section',
        { className: 'settings-card' },
        el('h3', { className: 'settings-card-title' }, '表示設定'),
        el(
          'div',
          { className: 'toggle-row' },
          el('span', null, '週の始まり'),
          el(
            'div',
            { className: 'segmented-control' },
            el(
              'button',
              {
                type: 'button',
                className: `segmented-btn${currentWeekStart === 0 ? ' is-active' : ''}`,
                disabled: isBusy,
                onClick: () => {
                  currentWeekStart = 0;
                  renderContent();
                  onChangeWeekStart(0);
                },
              },
              '日曜始まり'
            ),
            el(
              'button',
              {
                type: 'button',
                className: `segmented-btn${currentWeekStart === 1 ? ' is-active' : ''}`,
                disabled: isBusy,
                onClick: () => {
                  currentWeekStart = 1;
                  renderContent();
                  onChangeWeekStart(1);
                },
              },
              '月曜始まり'
            )
          )
        ),
        el(
          'div',
          { className: 'toggle-row' },
          el('span', null, 'テーマ'),
          el(
            'div',
            { className: 'segmented-control' },
            el(
              'button',
              {
                type: 'button',
                className: `segmented-btn${currentTheme !== 'dark' ? ' is-active' : ''}`,
                disabled: isBusy,
                onClick: () => {
                  currentTheme = 'light';
                  renderContent();
                  onChangeTheme('light');
                },
              },
              icon('sun', { size: 14 }),
              'ライト'
            ),
            el(
              'button',
              {
                type: 'button',
                className: `segmented-btn${currentTheme === 'dark' ? ' is-active' : ''}`,
                disabled: isBusy,
                onClick: () => {
                  currentTheme = 'dark';
                  renderContent();
                  onChangeTheme('dark');
                },
              },
              icon('moon', { size: 14 }),
              'ダーク'
            )
          )
        )
      )
    );

    // 2. Family Member Customization (3 members)
    const memberCard = el(
      'section',
      { className: 'settings-card' },
      el('h3', { className: 'settings-card-title' }, '家族メンバー設定（3人）')
    );

    draftMembers.forEach((m, idx) => {
      const themedMember = resolveThemedStyle(m);
      memberCard.appendChild(
        el(
          'div',
          { className: 'member-edit-row' },
          el(
            'div',
            {
              className: 'member-avatar-badge',
              style: {
                backgroundColor: themedMember.softBg,
                color: themedMember.color,
                borderColor: themedMember.color,
              },
              'aria-hidden': 'true',
            },
            icon('user', { size: 18 })
          ),
          el('input', {
            type: 'text',
            className: 'form-input',
            value: m.name,
            maxlength: '12',
            'aria-label': `メンバー${idx + 1}の名前`,
            onInput: (e) => {
              const v = e.target.value;
              draftMembers[idx].name = v;
              draftMembers[idx].short = sliceCodePoints(v.trim(), 1) || m.short;
            },
          }),
          el(
            'div',
            { className: 'color-swatches', role: 'group', 'aria-label': 'カラー選択' },
            COLOR_PRESETS.map((preset) => {
              const themed = resolveThemedStyle(preset);
              return el('button', {
                type: 'button',
                className: `color-swatch${m.color === preset.color ? ' is-selected' : ''}`,
                style: { backgroundColor: themed.color },
                title: preset.name,
                'aria-label': preset.name,
                onClick: () => {
                  draftMembers[idx].color = preset.color;
                  draftMembers[idx].softBg = preset.softBg;
                  draftMembers[idx].softText = preset.softText;
                  renderContent();
                },
              });
            })
          )
        )
      );
    });

    memberCard.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'btn-secondary',
          disabled: isBusy,
          onClick: () =>
            runBusy(() => {
              const sanitized = draftMembers.map((m, i) => {
                const name = sliceCodePoints(String(m.name || '').trim(), 12) || `メンバー${i + 1}`;
                const short = sliceCodePoints(name, 1) || 'メ';
                const emoji = sliceCodePoints(String(m.emoji || '').trim(), 4) || '●';
                return { ...m, name, short, emoji };
              });
              draftMembers = sanitized.map((m) => ({ ...m }));
              return onUpdateMembers(sanitized);
            }),
        },
        'メンバー変更を保存'
      )
    );
    body.appendChild(memberCard);

    // 3. Mode Switcher (Demo vs Google Calendar)
    const modeCard = el(
      'section',
      { className: 'settings-card' },
      el('h3', { className: 'settings-card-title' }, 'カレンダー連携モード'),
      el(
        'div',
        {
          className: 'segmented-control',
          style: { width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr' },
        },
        el(
          'button',
          {
            type: 'button',
            className: `segmented-btn${currentMode === 'demo' ? ' is-active' : ''}`,
            disabled: isBusy,
            onClick: () =>
              runBusy(async () => {
                currentMode = 'demo';
                await onChangeMode('demo');
              }),
          },
          'デモモード (ローカル)'
        ),
        el(
          'button',
          {
            type: 'button',
            className: `segmented-btn${currentMode === 'google' ? ' is-active' : ''}`,
            disabled: isBusy,
            onClick: () =>
              runBusy(async () => {
                currentMode = 'google';
                await onChangeMode('google');
              }),
          },
          'Googleカレンダー連携'
        )
      )
    );

    if (currentMode === 'demo') {
      const fileInput = el('input', {
        type: 'file',
        accept: 'application/json,.json',
        hidden: true,
        onChange: async (e) => {
          const file = e.target.files && e.target.files[0];
          if (!file) return;
          if (file.size > MAX_IMPORT_BYTES) {
            importStatus = '読み込み失敗: ファイルサイズが上限（2MB）を超えています。';
            e.target.value = '';
            renderContent();
            return;
          }
          await runBusy(async () => {
            try {
              const text = await file.text();
              await onImportJson(text);
              importStatus = 'JSONバックアップを読み込みました。';
            } catch (err) {
              importStatus = `読み込み失敗: ${err.message || '形式エラー'}`;
            }
            e.target.value = '';
          });
        },
      });

      modeCard.appendChild(
        el(
          'div',
          { className: 'privacy-box' },
          '現在「デモモード (ローカル)」です。Googleへの通信は一切行わず、予定はこの端末内（IndexedDB）のみに保存されます。'
        )
      );

      modeCard.appendChild(
        el(
          'div',
          { className: 'chip-group' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: isBusy || !canUndoNow,
              onClick: () => runBusy(() => onUndo()),
            },
            icon('undo', { size: 14 }),
            '直前の操作を戻す'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: isBusy,
              onClick: () => runBusy(() => onExportJson()),
            },
            icon('upload', { size: 14 }),
            'JSON書き出し'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: isBusy,
              onClick: () => fileInput.click(),
            },
            icon('download', { size: 14 }),
            'JSON読み込み'
          ),
          fileInput,
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: isBusy,
              onClick: () => runBusy(() => onResetDemo()),
            },
            icon('sync', { size: 14 }),
            'サンプル予定に戻す'
          )
        )
      );

      if (importStatus) {
        modeCard.appendChild(
          el('div', { style: { fontSize: '12px', color: 'var(--text-muted)' } }, importStatus)
        );
      }
    } else {
      modeCard.appendChild(
        el(
          'div',
          { className: 'privacy-box' },
          icon('lock', { size: 14, className: 'inline-icon' }),
          'プライバシー設計：バックエンドサーバーは一切使用しません。予定はあなたのGoogleカレンダーと端末キャッシュ間でのみ直接通信し、OAuthアクセストークンはメモリ内のみ（localStorage等には保存しません）で保持します。'
        )
      );

      modeCard.appendChild(
        el(
          'label',
          { className: 'form-field' },
          el('span', { className: 'form-label' }, 'Google OAuth クライアントID（Webアプリケーション）'),
          el('input', {
            type: 'text',
            className: 'form-input',
            placeholder: 'xxxx.apps.googleusercontent.com',
            value: draftClientId,
            onInput: (e) => {
              draftClientId = e.target.value;
            },
          })
        )
      );

      modeCard.appendChild(
        el(
          'div',
          { style: { fontSize: '12px', color: 'var(--text-muted)' } },
          `接続状態: ${formatTokenStatus()}`
        )
      );

      modeCard.appendChild(
        el(
          'div',
          { className: 'chip-group' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: isBusy,
              onClick: () => runBusy(() => onSaveGoogleClientId(draftClientId.trim())),
            },
            'クライアントIDを保存'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn-primary',
              disabled: isBusy,
              // MUST stay synchronous inside click gesture for iOS Safari popup!
              onClick: () => {
                onGoogleSignIn(draftClientId.trim());
              },
            },
            googleConfig.authState === 'connected' ? 'Google再接続' : 'Googleで接続'
          ),
          googleConfig.authState === 'connected' ||
          googleConfig.authState === 'expired' ||
          (Array.isArray(googleConfig.calendars) && googleConfig.calendars.length > 0) ||
          Boolean(googleConfig.calendarId && googleConfig.calendarId !== 'primary')
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'btn-secondary',
                  disabled: isBusy,
                  onClick: () => runBusy(() => onGoogleSignOut()),
                },
                '切断'
              )
            : null
        )
      );

      if (Array.isArray(googleConfig.calendars) && googleConfig.calendars.length > 0) {
        const isMainCal = (cal) =>
          cal.id === googleConfig.calendarId ||
          (googleConfig.calendarId === 'primary' && Boolean(cal.primary));

        const writableCalendars = googleConfig.calendars.filter(
          (cal) =>
            isMainCal(cal) ||
            !cal.accessRole ||
            cal.accessRole === 'owner' ||
            cal.accessRole === 'writer'
        );
        const mainCalOptions =
          writableCalendars.length > 0 ? writableCalendars : googleConfig.calendars;

        modeCard.appendChild(
          el(
            'div',
            { className: 'form-field' },
            el('span', { className: 'form-label' }, '使用する共有カレンダー'),
            el(
              'select',
              {
                className: 'form-select',
                disabled: isBusy,
                onChange: (e) => runBusy(() => onSelectGoogleCalendar(e.target.value)),
              },
              mainCalOptions.map((cal) =>
                el(
                  'option',
                  { value: cal.id, selected: isMainCal(cal) },
                  cal.summary || cal.id
                )
              )
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn-secondary',
                disabled: isBusy,
                onClick: () => runBusy(() => onRefreshGoogleCalendars()),
              },
              'カレンダー一覧を再取得'
            )
          )
        );

        const otherCalendars = googleConfig.calendars.filter((cal) => !isMainCal(cal));
        const currentExtraList = Array.isArray(googleConfig.extraCalendars)
          ? googleConfig.extraCalendars
          : [];
        const extraMap = new Map(currentExtraList.map((c) => [c.id, c]));

        const extraSection = el(
          'div',
          { className: 'extra-cal-section' },
          el(
            'span',
            { className: 'form-label' },
            '追加で表示するカレンダー（読み取り専用・会社カレンダー等）'
          )
        );

        if (otherCalendars.length === 0) {
          extraSection.appendChild(
            el(
              'div',
              { className: 'extra-cal-empty' },
              '追加で表示できる他のカレンダーはありません。'
            )
          );
        } else {
          const listEl = el('div', { className: 'extra-cal-list' });
          for (const cal of otherCalendars) {
            const existing = extraMap.get(cal.id);
            const isEnabled = Boolean(existing);
            const assignedMemberId = existing?.memberId || 'all';

            const updateEntry = (nextEnabled, nextMemberId) => {
              if (typeof onUpdateExtraCalendars !== 'function') return;
              const nextMap = new Map(
                (Array.isArray(googleConfig.extraCalendars)
                  ? googleConfig.extraCalendars
                  : []
                ).map((c) => [c.id, { ...c }])
              );
              if (nextEnabled) {
                nextMap.set(cal.id, {
                  id: cal.id,
                  summary: cal.summary || cal.id,
                  memberId: nextMemberId || 'all',
                });
              } else {
                nextMap.delete(cal.id);
              }
              return onUpdateExtraCalendars(Array.from(nextMap.values()));
            };

            const memberSelect = el(
              'select',
              {
                className: 'form-select extra-cal-member-select',
                value: assignedMemberId,
                disabled: isBusy || !isEnabled,
                'aria-label': `${cal.summary || cal.id}の担当メンバー`,
                onChange: (e) => runBusy(() => updateEntry(true, e.target.value)),
              },
              [
                ...draftMembers.map((m) =>
                  el(
                    'option',
                    { value: m.id, selected: assignedMemberId === m.id },
                    m.name
                  )
                ),
                el('option', { value: 'all', selected: assignedMemberId === 'all' }, '全員'),
              ]
            );

            listEl.appendChild(
              el(
                'div',
                { className: `extra-cal-row${isEnabled ? ' is-enabled' : ''}` },
                el(
                  'label',
                  { className: 'extra-cal-toggle' },
                  el('input', {
                    type: 'checkbox',
                    className: 'extra-cal-checkbox',
                    checked: isEnabled,
                    disabled: isBusy,
                    'aria-label': `${cal.summary || cal.id}を表示する`,
                    onChange: (e) =>
                      runBusy(() => updateEntry(Boolean(e.target.checked), assignedMemberId)),
                  }),
                  el('span', { className: 'extra-cal-name' }, cal.summary || cal.id)
                ),
                memberSelect
              )
            );
          }
          extraSection.appendChild(listEl);
        }

        modeCard.appendChild(extraSection);
      }

      const currentOrigin =
        (typeof globalThis.location !== 'undefined' && globalThis.location.origin) ||
        'https://<ユーザー名>.github.io';

      modeCard.appendChild(
        el(
          'details',
          { className: 'details-expander' },
          el('summary', null, '0円でGoogle連携する手順（GCPテストモード）', icon('chevronDown', { size: 14 })),
          el(
            'ol',
            { className: 'guide-steps' },
            el('li', null, 'Google Cloud Consoleで新規プロジェクトを作成（課金アカウント・クレカ登録は不要、完全0円）。'),
            el('li', null, '「APIとサービス」→「Google Calendar API」を有効化。'),
            el('li', null, '「OAuth同意画面」を外部（External）・公開ステータス「テスト」のまま作成し、家族3人のGmailをテストユーザーに登録（審査不要・最大100人まで無料。「アプリを公開」は押さないでください）。'),
            el('li', null, `「認証情報」→「OAuthクライアントID（ウェブアプリケーション）」を作成し、「承認済みのJavaScript生成元」に次のオリジンをそのまま登録（サブパスや末尾の / は不要）： ${currentOrigin}`),
            el('li', null, '発行されたクライアントIDを上の欄に貼り付け、「Googleで接続」→ 家族共有カレンダーを選択して完了！（アクセストークンはメモリ内のみで約1時間有効。期限切れ時は「再接続」1タップで復旧します）')
          )
        )
      );
    }

    body.appendChild(modeCard);

    // 4. iOS Add to Home Screen Tip
    body.appendChild(
      el(
        'section',
        { className: 'settings-card' },
        el(
          'h3',
          { className: 'settings-card-title with-icon' },
          icon('smartphone', { size: 15 }),
          'iPhone / Androidでアプリとして使う'
        ),
        el(
          'div',
          { style: { fontSize: '12px', color: 'var(--text-muted)', lineHeight: '1.5' } },
          'iOS Safariの共有ボタン（□↑）→「ホーム画面に追加」から起動すると、全画面アプリのように使え、Safariの7日間キャッシュ自動消去の対象外になります。'
        )
      )
    );

    // 5. Danger Zone: Clear all local data (Cancel first to prevent double-tap)
    const dangerCard = el(
      'section',
      { className: 'settings-card' },
      el('h3', { className: 'settings-card-title' }, 'データ管理')
    );

    if (confirmClearAll) {
      dangerCard.appendChild(
        el(
          'div',
          { className: 'form-error' },
          'この端末内の予定・設定・キャッシュをすべて消去します。よろしいですか？'
        )
      );
      dangerCard.appendChild(
        el(
          'div',
          { className: 'chip-group' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn-secondary',
              disabled: isBusy,
              onClick: () => {
                confirmClearAll = false;
                renderContent();
              },
            },
            'キャンセル'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'btn-danger',
              disabled: isBusy,
              onClick: () => runBusy(() => onClearAllLocalData()),
            },
            'はい、すべて消去する'
          )
        )
      );
    } else {
      dangerCard.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'btn-danger',
            disabled: isBusy,
            onClick: () => {
              confirmClearAll = true;
              renderContent();
            },
          },
          'ローカルデータをすべて消去'
        )
      );
    }
    body.appendChild(dangerCard);

    body.scrollTop = prevScroll;
  }

  renderContent();
}
