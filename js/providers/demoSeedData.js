/**
 * Default 3-person Japanese family metadata, categories, and realistic demo seed events.
 */

import { addDays, getTodayJstKey, toRfc3339Jst } from '../dateUtils.js?v=17';

export const DEFAULT_MEMBERS = Object.freeze([
  {
    id: 'memberA',
    name: 'パパ',
    short: 'パ',
    emoji: '●',
    color: '#0B6E99',
    softBg: '#EBF5FA',
    softText: '#0B5577',
  },
  {
    id: 'memberB',
    name: 'ママ',
    short: 'マ',
    emoji: '●',
    color: '#B84714',
    softBg: '#FDF0EA',
    softText: '#9E3B10',
  },
  {
    id: 'memberC',
    name: '子ども',
    short: '子',
    emoji: '●',
    color: '#157357',
    softBg: '#E8F5F0',
    softText: '#0F5E46',
  },
]);

export const EVERYONE_STYLE = Object.freeze({
  id: 'all',
  name: '全員',
  short: '全',
  emoji: '◆',
  color: '#5B4A8A',
  softBg: '#F1EEF8',
  softText: '#483873',
});

export const CATEGORIES = Object.freeze([
  { id: 'school', label: '学校・習い事', emoji: '•', icon: 'school' },
  { id: 'medical', label: '病院', emoji: '•', icon: 'medical' },
  { id: 'pickup', label: '送迎', emoji: '•', icon: 'car' },
  { id: 'shopping', label: '買い物', emoji: '•', icon: 'cart' },
  { id: 'work', label: '仕事', emoji: '•', icon: 'briefcase' },
  { id: 'event', label: 'イベント', emoji: '•', icon: 'calendar' },
  { id: 'other', label: 'その他', emoji: '•', icon: 'tag' },
]);

export const CATEGORY_MAP = Object.freeze(
  Object.fromEntries(CATEGORIES.map((c) => [c.id, c]))
);

/**
 * Create ~18 realistic Japanese 3-person family events anchored around anchorDateKey.
 * Includes:
 * - Intentional same-member conflict on anchorDateKey so conflict warning UI shines immediately
 * - Pickup coordination events
 * - Recurring weekly lessons & chores
 * - Multi-day all-day family trip (using exclusive end date)
 * - Family-wide ("全員") events
 *
 * @param {string} [anchorDateKey=getTodayJstKey()]
 * @returns {Array<object>}
 */
export function createDemoSeedEvents(anchorDateKey = getTodayJstKey()) {
  const nowIso = new Date().toISOString();
  const base = anchorDateKey;

  const makeTimed = ({
    id,
    dayOffset,
    startTime,
    endTime,
    title,
    memberIds,
    category = 'other',
    location = '',
    description = '',
    rrule = '',
  }) => {
    const dateKey = addDays(base, dayOffset);
    return {
      id,
      title,
      start: toRfc3339Jst(dateKey, startTime),
      end: toRfc3339Jst(dateKey, endTime),
      allDay: false,
      memberIds,
      category,
      location,
      description,
      rrule,
      etag: `"demo-${id}-1"`,
      syncStatus: 'synced',
      updatedAt: nowIso,
    };
  };

  const makeAllDay = ({
    id,
    dayOffset,
    spanDays = 1,
    title,
    memberIds,
    category = 'event',
    location = '',
    description = '',
    rrule = '',
  }) => {
    const startKey = addDays(base, dayOffset);
    const endKey = addDays(startKey, spanDays); // Exclusive end date (Google Calendar v3)
    return {
      id,
      title,
      start: startKey,
      end: endKey,
      allDay: true,
      memberIds,
      category,
      location,
      description,
      rrule,
      etag: `"demo-${id}-1"`,
      syncStatus: 'synced',
      updatedAt: nowIso,
    };
  };

  return [
    // --- Today (anchorDateKey): Rich showcase with intentional conflict + pickup ---
    makeTimed({
      id: 'demo-01',
      dayOffset: 0,
      startTime: '08:15',
      endTime: '08:45',
      title: '保育園・小学校 送迎（朝）',
      memberIds: ['memberB', 'memberC'],
      category: 'pickup',
      location: 'さくら小学校',
      description: '体操服と連絡帳を忘れずに持参',
    }),
    makeTimed({
      id: 'demo-02',
      dayOffset: 0,
      startTime: '10:00',
      endTime: '11:30',
      title: '定例ミーティング（在宅）',
      memberIds: ['memberA'],
      category: 'work',
      location: 'オンライン',
      description: '四半期スケジュール確認',
    }),
    makeTimed({
      id: 'demo-03',
      dayOffset: 0,
      startTime: '14:00',
      endTime: '15:30',
      title: 'スーパーまとめ買い',
      memberIds: ['memberB'],
      category: 'shopping',
      location: '駅前スーパー',
      description: '牛乳・卵・お米・週末の鍋の具材',
    }),
    // Intentional conflict for memberA (17:30-19:00 overlaps with 18:00-18:30 pickup!)
    makeTimed({
      id: 'demo-04',
      dayOffset: 0,
      startTime: '17:30',
      endTime: '19:00',
      title: 'プロジェクト振り返り会議',
      memberIds: ['memberA'],
      category: 'work',
      location: 'オンライン',
      description: '※お迎えと時間が重複！ママと交代できるか相談',
    }),
    makeTimed({
      id: 'demo-05',
      dayOffset: 0,
      startTime: '18:00',
      endTime: '18:30',
      title: '学童お迎え（担当：パパ）',
      memberIds: ['memberA', 'memberC'],
      category: 'pickup',
      location: '学童クラブ',
      description: '会議が長引いたらママへバトンタッチ',
    }),
    makeTimed({
      id: 'demo-06',
      dayOffset: 0,
      startTime: '19:30',
      endTime: '20:30',
      title: '家族みんなで晩ごはん（手巻き寿司）',
      memberIds: ['memberA', 'memberB', 'memberC'],
      category: 'event',
      location: '自宅',
      description: 'サーモンと納豆巻きを多めに準備',
    }),

    // --- Tomorrow (+1) ---
    makeTimed({
      id: 'demo-07',
      dayOffset: 1,
      startTime: '09:30',
      endTime: '10:30',
      title: '小児科・予防接種',
      memberIds: ['memberB', 'memberC'],
      category: 'medical',
      location: 'ひまわり小児科クリニック',
      description: '母子手帳・マイナ保険証・予診票を持参',
    }),
    makeTimed({
      id: 'demo-08',
      dayOffset: 1,
      startTime: '16:00',
      endTime: '17:15',
      title: 'スイミング教室（毎週）',
      memberIds: ['memberB', 'memberC'],
      category: 'school',
      location: '市民プール',
      description: 'ゴーグル・バスタオル・水泳帽',
      rrule: 'FREQ=WEEKLY',
    }),

    // --- Day +2 ---
    makeTimed({
      id: 'demo-09',
      dayOffset: 2,
      startTime: '08:00',
      endTime: '08:20',
      title: '燃えるゴミ出し（毎週）',
      memberIds: ['memberA'],
      category: 'other',
      location: 'ゴミ集積所',
      description: '朝8:30までに出す',
      rrule: 'FREQ=WEEKLY',
    }),
    makeTimed({
      id: 'demo-10',
      dayOffset: 2,
      startTime: '13:00',
      endTime: '14:30',
      title: 'PTA・保護者会',
      memberIds: ['memberB'],
      category: 'school',
      location: '小学校 多目的室',
      description: '上履きと筆記用具を持参',
    }),
    makeTimed({
      id: 'demo-11',
      dayOffset: 2,
      startTime: '18:30',
      endTime: '20:30',
      title: 'チーム懇親会',
      memberIds: ['memberA'],
      category: 'work',
      location: '渋谷駅周辺',
      description: '晩ごはん不要',
    }),

    // --- Day +3 ---
    makeTimed({
      id: 'demo-12',
      dayOffset: 3,
      startTime: '15:30',
      endTime: '16:30',
      title: 'ピアノレッスン（毎週）',
      memberIds: ['memberC'],
      category: 'school',
      location: '音楽教室',
      description: '発表会の課題曲を練習',
      rrule: 'FREQ=WEEKLY',
    }),
    makeTimed({
      id: 'demo-13',
      dayOffset: 3,
      startTime: '16:30',
      endTime: '17:00',
      title: 'ピアノお迎え',
      memberIds: ['memberA', 'memberC'],
      category: 'pickup',
      location: '音楽教室前',
      description: '車でピックアップ',
    }),

    // --- Day +4 ---
    makeAllDay({
      id: 'demo-14',
      dayOffset: 4,
      spanDays: 1,
      title: 'お弁当の日（遠足）',
      memberIds: ['memberC'],
      category: 'school',
      location: '自然公園',
      description: '水筒・レジャーシート・おやつ300円まで',
    }),
    makeTimed({
      id: 'demo-15',
      dayOffset: 4,
      startTime: '11:00',
      endTime: '12:00',
      title: '歯科定期検診',
      memberIds: ['memberA'],
      category: 'medical',
      location: 'あおぞら歯科',
      description: 'クリーニング予約済み',
    }),

    // --- Day +5..+6 (Multi-day All-Day family trip, spanDays=2 => exclusive end = +7) ---
    makeAllDay({
      id: 'demo-16',
      dayOffset: 5,
      spanDays: 2,
      title: '箱根温泉 家族旅行（1泊2日）',
      memberIds: ['memberA', 'memberB', 'memberC'],
      category: 'event',
      location: '箱根湯本',
      description: 'チェックイン15:00 / 子ども用浴衣予約済み',
    }),

    // --- Past (-2) & Next week (+9) for Month View richness ---
    makeTimed({
      id: 'demo-17',
      dayOffset: -2,
      startTime: '10:30',
      endTime: '12:00',
      title: '公園ピクニック＆自転車練習',
      memberIds: ['memberA', 'memberB', 'memberC'],
      category: 'event',
      location: '中央公園',
      description: 'ヘルメットとストライダー持参',
    }),
    makeTimed({
      id: 'demo-18',
      dayOffset: 9,
      startTime: '10:00',
      endTime: '12:00',
      title: 'ホームセンター・日用品買い出し',
      memberIds: ['memberA', 'memberB'],
      category: 'shopping',
      location: 'ホームセンター',
      description: '洗剤ストック・電池・プランター土',
    }),
  ];
}
