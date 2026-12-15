import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AppstoreOutlined,
  BarChartOutlined,
  CustomerServiceOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  LogoutOutlined,
  MessageOutlined,
  ProfileOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  ShoppingOutlined,
  StarOutlined,
  SwapOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { buildSpotlightEntries, filterSpotlightItems, SpotlightEntry } from '../layouts/navConfig';

interface SpotlightPaletteProps {
  open: boolean;
  onClose: () => void;
  roleCode?: string;
  onOpenProfile: () => void;
  onOpenShortcuts: () => void;
  onToggleLayout?: () => void;
  onToggleDock?: () => void;
  onCycleWallpaper?: () => void;
  onLogout: () => void;
}

function renderEntryIcon(iconKey: SpotlightEntry['iconKey']) {
  switch (iconKey) {
    case 'dashboard':
      return <AppstoreOutlined />;
    case 'reception':
      return <CustomerServiceOutlined />;
    case 'records':
      return <BarChartOutlined />;
    case 'tasks':
      return <TeamOutlined />;
    case 'library':
      return <FolderOpenOutlined />;
    case 'scripts':
      return <FileTextOutlined />;
    case 'products':
      return <ShoppingOutlined />;
    case 'cases':
      return <MessageOutlined />;
    case 'phrases':
      return <ThunderboltOutlined />;
    case 'styles':
      return <AppstoreOutlined />;
    case 'dictionary':
      return <ProfileOutlined />;
    case 'accounts':
      return <UserOutlined />;
    case 'settings':
      return <SettingOutlined />;
    case 'profile':
      return <UserOutlined />;
    case 'shortcuts':
      return <QuestionCircleOutlined />;
    case 'layout':
      return <SwapOutlined />;
    case 'dock':
      return <AppstoreOutlined />;
    case 'wallpaper':
      return <StarOutlined />;
    case 'reload':
      return <ReloadOutlined />;
    case 'logout':
      return <LogoutOutlined />;
    default:
      return <AppstoreOutlined />;
  }
}

export default function SpotlightPalette({
  open,
  onClose,
  roleCode,
  onOpenProfile,
  onOpenShortcuts,
  onToggleLayout,
  onToggleDock,
  onCycleWallpaper,
  onLogout,
}: SpotlightPaletteProps) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const allEntries = useMemo(() => buildSpotlightEntries(roleCode), [roleCode]);
  const filtered = useMemo(() => filterSpotlightItems(allEntries, query), [allEntries, query]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, filtered.length]);

  const executeEntry = useCallback(
    (entry: SpotlightEntry) => {
      onClose();
      if (entry.kind === 'route' && entry.path) {
        navigate(entry.path);
        return;
      }
      if (entry.id === 'action:profile') {
        onOpenProfile();
        return;
      }
      if (entry.id === 'action:shortcuts') {
        onOpenShortcuts();
        return;
      }
      if (entry.id === 'action:toggle-layout') {
        onToggleLayout?.();
        return;
      }
      if (entry.id === 'action:toggle-dock') {
        onToggleDock?.();
        return;
      }
      if (entry.id === 'action:cycle-wallpaper') {
        onCycleWallpaper?.();
        return;
      }
      if (entry.id === 'action:reload') {
        window.location.reload();
        return;
      }
      if (entry.id === 'action:logout') {
        onLogout();
      }
    },
    [navigate, onClose, onCycleWallpaper, onLogout, onOpenProfile, onOpenShortcuts, onToggleDock, onToggleLayout]
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        event.stopPropagation();
        if (filtered.length > 0) {
          setActiveIndex((prev) => (prev + 1) % filtered.length);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        event.stopPropagation();
        if (filtered.length > 0) {
          setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
        }
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        const target = filtered[activeIndex] || filtered[0];
        if (target) executeEntry(target);
      }
    };
    // 在捕获阶段拦截键盘事件，防止按 Esc 或上下键时误触接待页快捷键
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, filtered, activeIndex, executeEntry, onClose]);

  if (!open) return null;

  return (
    <div
      className="mac-spotlight-mask"
      role="dialog"
      aria-modal="true"
      aria-label="Spotlight 快速导航"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="mac-spotlight-panel">
        <div className="mac-spotlight-search">
          <SearchOutlined className="mac-spotlight-search-icon" />
          <input
            ref={inputRef}
            className="mac-spotlight-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="Spotlight 搜索页面或操作（支持中文 / 拼音首字母）..."
          />
        </div>
        <div className="mac-spotlight-list">
          {!filtered.length ? (
            <div className="mac-spotlight-empty">没有匹配的功能或页面，试试输入「剧本」「记录」「任务」「参数」</div>
          ) : (
            filtered.map((entry, idx) => (
              <button
                key={entry.id}
                type="button"
                className={`mac-spotlight-item${idx === activeIndex ? ' selected' : ''}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => executeEntry(entry)}
              >
                <span className="mac-spotlight-item-left">
                  <span className={`mac-spotlight-item-icon mac-dock-icon accent-${entry.accent}`}>
                    {renderEntryIcon(entry.iconKey)}
                  </span>
                  <span>
                    <div className="mac-spotlight-item-title">{entry.title}</div>
                    <div className="mac-spotlight-item-sub">{entry.subtitle}</div>
                  </span>
                </span>
                <span className="mac-spotlight-item-enter">↵ 打开</span>
              </button>
            ))
          )}
        </div>
        <div className="mac-spotlight-footer">
          <span>macOS Spotlight 快速切换</span>
          <span className="mac-spotlight-hints">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> 选择
            </span>
            <span>
              <kbd>↵</kbd> 打开
            </span>
            <span>
              <kbd>ESC</kbd> 关闭
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
