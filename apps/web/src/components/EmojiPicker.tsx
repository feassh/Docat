import { RotateCcw, Search, Shuffle, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

interface EmojiPickerProps {
  currentIcon: string;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

interface EmojiCategory {
  id: string;
  label: string;
  tabIcon: string;
  keywords: string;
  emojis: string[];
}

const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: 'docs',
    label: '文档与办公',
    tabIcon: '📄',
    keywords: '文档 笔记 书 文件夹 日历 办公 doc note book file folder calendar work',
    emojis: [
      '📄', '📝', '📃', '📑', '🗒️', '📓', '📔', '📒',
      '📕', '📗', '📘', '📙', '📚', '📖', '🔖', '🏷️',
      '📋', '📌', '📍', '📎', '🖇️', '🗂️', '📁', '📂',
      '🗃️', '🗄️', '🗓️', '📅', '📆', '✏️', '✒️', '🖊️',
      '🖍️', '📐', '📏', '✂️', '🧾', '✉️', '📧', '📰',
    ],
  },
  {
    id: 'tech',
    label: '技术与开发',
    tabIcon: '💻',
    keywords: '开发 代码 电脑 科技 火箭 云 工具 安全 tech dev code computer cloud rocket tool',
    emojis: [
      '💻', '🖥️', '⌨️', '🖱️', '📱', '📲', '🌐', '☁️',
      '⚡', '🔋', '🔌', '💾', '💿', '📡', '🛰️', '🔧',
      '🔨', '🛠️', '⚙️', '🧰', '🔩', '🧲', '🧪', '🧬',
      '🔬', '🔭', '🤖', '👾', '🐛', '🚀', '🛸', '🧭',
      '🔒', '🔓', '🔑', '🗝️', '🛡️', '🧱', '⛓️', '🧠',
    ],
  },
  {
    id: 'project',
    label: '项目与效率',
    tabIcon: '🎯',
    keywords: '目标 奖杯 图表 数据 钱 提醒 灵感 火 星星 target chart money bell idea fire star',
    emojis: [
      '🎯', '🏆', '🥇', '🥈', '🥉', '🏅', '🎖️', '📊',
      '📈', '📉', '🧮', '💰', '💳', '💎', '🪙', '🏦',
      '🛒', '📦', '📬', '📮', '📣', '📢', '🔔', '⏰',
      '⏱️', '⏳', '⌛', '✅', '☑️', '❌', '⚠️', '❗',
      '❓', '💡', '🔥', '✨', '💫', '🎉', '🎊', '🎈',
    ],
  },
  {
    id: 'nature',
    label: '自然与风景',
    tabIcon: '🌿',
    keywords: '植物 花 树 天气 太阳 月亮 海洋 山 nature plant flower weather sun moon',
    emojis: [
      '🌿', '🌱', '🍀', '☘️', '🪴', '🌲', '🌳', '🌴',
      '🌵', '🌾', '🌸', '🌺', '🌻', '🌼', '🌷', '🌹',
      '🍁', '🍂', '🍃', '☀️', '🌤️', '⛅', '🌧️', '⛈️',
      '🌈', '❄️', '☃️', '🌊', '💧', '🌙', '⭐', '🌟',
      '🪐', '🌍', '🏔️', '⛰️', '🌋', '🏝️', '🌅', '🌌',
    ],
  },
  {
    id: 'animals',
    label: '动物与萌宠',
    tabIcon: '🐱',
    keywords: '猫 狗 动物 宠物 狐狸 熊 企鹅 恐龙 cat dog animal pet fox bear penguin',
    emojis: [
      '🐱', '🐈', '😺', '😸', '🐶', '🐕', '🦊', '🦝',
      '🐻', '🐼', '🐨', '🐯', '🦁', '🐮', '🐷', '🐸',
      '🐵', '🐔', '🐧', '🐦', '🦉', '🦅', '🦆', '🦢',
      '🦄', '🐝', '🦋', '🐞', '🐢', '🐙', '🐳', '🐬',
      '🦈', '🐠', '🦕', '🦖', '🐰', '🐹', '🦌', '🐾',
    ],
  },
  {
    id: 'life',
    label: '生活与美食',
    tabIcon: '☕',
    keywords: '咖啡 茶 食物 水果 旅行 音乐 游戏 运动 艺术 coffee food fruit travel music game art',
    emojis: [
      '☕', '🍵', '🧋', '🍺', '🍷', '🥂', '🍰', '🧁',
      '🍩', '🍪', '🍫', '🍎', '🍊', '🍋', '🍉', '🍇',
      '🍓', '🍑', '🥑', '🍕', '🍔', '🍜', '🍣', '🍱',
      '🏠', '🏡', '🏢', '✈️', '🚆', '🚗', '🚲', '🗺️',
      '🧳', '📷', '🎧', '🎮', '🎬', '🎵', '🎸', '🎨',
    ],
  },
  {
    id: 'people',
    label: '表情与手势',
    tabIcon: '😊',
    keywords: '笑脸 表情 手势 爱心 点赞 人物 smile face emoji heart hand thumb people',
    emojis: [
      '😀', '😃', '😄', '😁', '😆', '😊', '😉', '😍',
      '🥰', '😎', '🤔', '🤨', '🧐', '🥳', '🤯', '😴',
      '🤓', '🥹', '🤗', '🤭', '👻', '💀', '👽', '🤡',
      '👍', '👎', '👏', '🙌', '🤝', '🙏', '💪', '✍️',
      '👀', '❤️', '🧡', '💛', '💚', '💙', '💜', '💯',
    ],
  },
  {
    id: 'symbols',
    label: '符号与色标',
    tabIcon: '🔷',
    keywords: '颜色 圆点 方块 旗帜 符号 链接 color dot square flag symbol link',
    emojis: [
      '🔴', '🟠', '🟡', '🟢', '🔵', '🟣', '⚫', '⚪',
      '🟤', '🟥', '🟧', '🟨', '🟩', '🟦', '🟪', '🔶',
      '🔷', '🔺', '🔻', '💠', '🔘', '🏁', '🚩', '🏴',
      '🏳️', '♻️', '♾️', '➕', '➖', '✖️', '➗', '🔀',
      '🔁', '▶️', '⏸️', '⏹️', '🔗', '#️⃣', 'ℹ️', '🆕',
    ],
  },
];

// Keyword map for fine-grained Chinese & English search of popular emojis
const EMOJI_KEYWORDS: Record<string, string> = {
  '📄': '文档 页面 page doc file',
  '📝': '笔记 编辑 草稿 memo edit note write',
  '📚': '知识库 书籍 归档 books wiki library',
  '📖': '阅读 手册 手稿 read manual guide',
  '🔖': '书签 收藏 bookmark',
  '📅': '日程 日历 计划 calendar schedule plan',
  '📋': '清单 看板 checklist board',
  '📌': '置顶 图钉 pin',
  '📁': '目录 文件夹 folder',
  '🐱': '猫 docat cat',
  '🐶': '狗 dog',
  '🦊': '狐狸 fox',
  '🐼': '熊猫 panda',
  '🚀': '发布 启动 火箭 rocket launch deploy',
  '💡': '想法 灵感 提示 idea tip light',
  '🔥': '热门 重要 火 hot fire',
  '⚡': '快速 性能 闪电 fast bolt',
  '✨': 'ai 智能 精选 亮点 sparkle magic',
  '🛠️': '工具 运维 配置 维护 tool build devops',
  '⚙️': '设置 配置 settings config gear',
  '💻': '开发 编程 代码 电脑 dev code laptop',
  '🌐': '网站 公开 域名 网络 web globe public',
  '☁️': '云 cloudflare cloud',
  '🤖': 'ai 机器人 自动化 bot robot',
  '🐛': 'bug 缺陷 调试 debug',
  '🔒': '私密 安全 密码 lock security',
  '🔑': '密钥 权限 key auth',
  '🛡️': '防护 管理员 权限 shield admin',
  '🎯': '目标 规划 okr goal target',
  '🏆': '成就 里程碑 trophy milestone',
  '📊': '统计 报表 数据 chart stats analytics',
  '💰': '财务 费用 预算 money cost finance',
  '💳': '订阅 账单 支付 subscription billing card',
  '🔔': '提醒 通知 bell reminder notify',
  '⏰': '闹钟 定时 倒计时 alarm timer',
  '✅': '完成 通过 done check ok',
  '⚠️': '警告 注意 warning alert',
  '🌿': '生活 随笔 成长 绿色 leaf life',
  '🌱': '孵化 新芽 想法 seed grow',
  '☀️': '晴天 日记 每日 sun daily',
  '🌙': '夜间 总结 反思 moon night',
  '⭐': '星标 收藏 重要 star favorite',
  '☕': '咖啡 休闲 日常 coffee break',
  '🏠': '主页 首页 家 home house',
  '✈️': '旅行 出差 机票 travel trip flight',
  '🎨': '设计 界面 创意 design ui art',
  '🎵': '音乐 播客 music audio',
  '🎮': '游戏 娱乐 game',
  '❤️': '喜欢 收藏 爱 heart love',
  '🧠': '思考 脑图 知识 brain mind',
};

const ALL_EMOJIS = Array.from(new Set(EMOJI_CATEGORIES.flatMap((c) => c.emojis)));
const RECENT_STORAGE_KEY = 'docat_recent_emojis_v1';
const MAX_RECENT = 16;

function loadRecentEmojis(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 16).slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function saveRecentEmoji(emoji: string): string[] {
  const prev = loadRecentEmojis().filter((e) => e !== emoji);
  const next = [emoji, ...prev].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

/**
 * Extract the first grapheme cluster (handling ZWJ / skin-tone / variation selectors safely)
 * and ensure it stays within the backend's 16 UTF-16 code-unit limit.
 */
function extractFirstIcon(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter('zh', { granularity: 'grapheme' });
    for (const part of seg.segment(trimmed)) {
      if (part.segment && part.segment.length <= 16) {
        return part.segment;
      }
      break;
    }
  }
  const first = Array.from(trimmed)[0];
  return first && first.length <= 16 ? first : null;
}

function looksLikeEmoji(str: string): boolean {
  return /\p{Extended_Pictographic}/u.test(str);
}

export function EmojiPicker({ currentIcon, onSelect, onClose }: EmojiPickerProps) {
  const [activeCategory, setActiveCategory] = useState<string>('docs');
  const [query, setQuery] = useState('');
  const [recent, setRecent] = useState<string[]>(() => loadRecentEmojis());
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  function pick(em: string) {
    setRecent(saveRecentEmoji(em));
    onSelect(em);
    onClose();
  }

  function pickRandom() {
    const candidates = ALL_EMOJIS.filter((e) => e !== currentIcon);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)] ?? '🐱';
    pick(chosen);
  }

  const trimmedQuery = query.trim().toLowerCase();
  const customCandidate = useMemo(() => {
    const first = extractFirstIcon(query);
    if (!first) return null;
    return looksLikeEmoji(first) ? first : null;
  }, [query]);

  const searchResults = useMemo(() => {
    if (!trimmedQuery) return null;
    const matched = new Set<string>();
    for (const cat of EMOJI_CATEGORIES) {
      const catMatch =
        cat.label.toLowerCase().includes(trimmedQuery) ||
        cat.keywords.toLowerCase().includes(trimmedQuery);
      for (const em of cat.emojis) {
        const kw = EMOJI_KEYWORDS[em] ?? '';
        if (catMatch || em.includes(trimmedQuery) || kw.toLowerCase().includes(trimmedQuery)) {
          matched.add(em);
        }
      }
    }
    return Array.from(matched);
  }, [trimmedQuery]);

  const activeCatObj =
    EMOJI_CATEGORIES.find((c) => c.id === activeCategory) ?? EMOJI_CATEGORIES[0]!;

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    if (customCandidate) {
      pick(customCandidate);
    } else if (searchResults && searchResults.length > 0) {
      pick(searchResults[0]!);
    }
  }

  return (
    <div
      ref={containerRef}
      className="absolute left-0 top-full mt-2 z-30 w-[min(352px,calc(100vw-2rem))] rounded-2xl border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 shadow-xl overflow-hidden"
    >
      {/* Top Search & Utility Row */}
      <form
        onSubmit={handleSearchSubmit}
        className="p-2.5 border-b border-neutral-100 dark:border-neutral-800 flex items-center gap-1.5"
      >
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索（如 火箭/代码）或直接粘贴任意 Emoji"
            className="w-full rounded-lg border border-neutral-200 dark:border-neutral-700 bg-neutral-50/70 dark:bg-neutral-950 pl-8 pr-6 py-1.5 text-xs focus:outline-none focus:border-indigo-400"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-neutral-400 hover:text-neutral-700 dark:hover:text-neutral-200 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={pickRandom}
          title="随机一个 Emoji"
          className="p-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 shrink-0 cursor-pointer"
        >
          <Shuffle className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => pick('📄')}
          title="恢复默认图标 📄"
          className="p-1.5 rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-500 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 shrink-0 cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </form>

      {/* Direct Custom Emoji Apply Banner when user types/pastes any system emoji */}
      {customCandidate && (
        <div className="px-2.5 pt-2">
          <button
            type="button"
            onClick={() => pick(customCandidate)}
            className="w-full flex items-center justify-between px-3 py-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 text-xs text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100/70 dark:hover:bg-indigo-950/80 transition cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <span className="text-lg leading-none">{customCandidate}</span>
              <span>使用输入的自定义 Emoji</span>
            </span>
            <span className="font-medium">回车应用 ↵</span>
          </button>
        </div>
      )}

      {/* Category Tabs (hidden while searching) */}
      {!trimmedQuery && (
        <div className="px-2 py-1.5 border-b border-neutral-100 dark:border-neutral-800 flex items-center gap-0.5 overflow-x-auto no-scrollbar">
          {EMOJI_CATEGORIES.map((cat) => {
            const active = activeCategory === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                title={cat.label}
                onClick={() => setActiveCategory(cat.id)}
                className={`px-2 py-1 rounded-lg text-sm transition shrink-0 cursor-pointer ${
                  active
                    ? 'bg-neutral-200/90 dark:bg-neutral-800 ring-1 ring-neutral-300/80 dark:ring-neutral-700'
                    : 'opacity-70 hover:opacity-100 hover:bg-neutral-100 dark:hover:bg-neutral-800/60'
                }`}
              >
                {cat.tabIcon}
              </button>
            );
          })}
        </div>
      )}

      {/* Emoji Grid */}
      <div className="max-h-64 overflow-y-auto p-2.5 space-y-3">
        {searchResults ? (
          searchResults.length === 0 ? (
            <div className="py-8 text-center text-xs text-neutral-400 px-3">
              未找到匹配表情，你也可以直接按系统快捷键（Win+. 或 ⌃⌘Space）输入任意 Emoji
            </div>
          ) : (
            <div>
              <div className="text-[11px] font-medium text-neutral-400 mb-1.5 px-1">
                匹配结果 ({searchResults.length})
              </div>
              <div className="grid grid-cols-8 gap-1">
                {searchResults.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => pick(em)}
                    className={`w-9 h-9 rounded-lg flex items-center justify-center text-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer ${
                      currentIcon === em ? 'bg-indigo-100 dark:bg-indigo-950/60 ring-1 ring-indigo-400' : ''
                    }`}
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>
          )
        ) : (
          <>
            {recent.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-neutral-400 mb-1.5 px-1">
                  最近使用
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {recent.map((em) => (
                    <button
                      key={`recent-${em}`}
                      type="button"
                      onClick={() => pick(em)}
                      className={`w-9 h-9 rounded-lg flex items-center justify-center text-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer ${
                        currentIcon === em ? 'bg-indigo-100 dark:bg-indigo-950/60 ring-1 ring-indigo-400' : ''
                      }`}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <div className="text-[11px] font-medium text-neutral-400 mb-1.5 px-1">
                {activeCatObj.label}
              </div>
              <div className="grid grid-cols-8 gap-1">
                {activeCatObj.emojis.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => pick(em)}
                    className={`w-9 h-9 rounded-lg flex items-center justify-center text-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer ${
                      currentIcon === em ? 'bg-indigo-100 dark:bg-indigo-950/60 ring-1 ring-indigo-400' : ''
                    }`}
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>

      <div className="px-3 py-1.5 border-t border-neutral-100 dark:border-neutral-800 bg-neutral-50/70 dark:bg-neutral-950/60 text-[10px] text-neutral-400 flex items-center justify-between">
        <span>内置 {ALL_EMOJIS.length} 个常用图标</span>
        <span>支持输入/粘贴任意系统 Emoji</span>
      </div>
    </div>
  );
}
