import { Popover } from 'antd';
import {
  AppstoreOutlined,
  QuestionCircleOutlined,
  SearchOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { GlassWallpaperPreset, NavLayoutMode } from '../layouts/navConfig';

interface MacControlCenterProps {
  navLayout: NavLayoutMode;
  sidebarCollapsed: boolean;
  showDock: boolean;
  wallpaper: GlassWallpaperPreset;
  onChangeLayout: (mode: NavLayoutMode) => void;
  onToggleSidebarCollapsed: () => void;
  onToggleDock: () => void;
  onChangeWallpaper: (preset: GlassWallpaperPreset) => void;
  onOpenSpotlight: () => void;
  onOpenShortcuts: () => void;
}

const WALLPAPER_OPTIONS: Array<{ key: GlassWallpaperPreset; label: string }> = [
  { key: 'sky', label: '晴空蓝' },
  { key: 'aurora', label: '极光紫' },
  { key: 'sunrise', label: '晨曦暖' },
];

export default function MacControlCenter({
  navLayout,
  sidebarCollapsed,
  showDock,
  wallpaper,
  onChangeLayout,
  onToggleSidebarCollapsed,
  onToggleDock,
  onChangeWallpaper,
  onOpenSpotlight,
  onOpenShortcuts,
}: MacControlCenterProps) {
  const panel = (
    <div className="mac-cc-panel">
      <div className="mac-cc-header">
        <span className="mac-cc-title">控制中心</span>
        <span className="mac-cc-badge">Liquid Glass</span>
      </div>

      <div className="mac-cc-section-label">导航方式</div>
      <div className="mac-cc-grid">
        <button
          type="button"
          className={`mac-cc-tile${navLayout === 'sidebar' ? ' active' : ''}`}
          onClick={() => onChangeLayout('sidebar')}
        >
          <span className="mac-cc-tile-icon">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.4" stroke="currentColor" strokeWidth="1.4" />
              <line x1="6" y1="2.75" x2="6" y2="13.25" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </span>
          <span className="mac-cc-tile-text">
            <span className="mac-cc-tile-name">左侧边栏</span>
            <span className="mac-cc-tile-sub">macOS 悬浮侧栏</span>
          </span>
        </button>
        <button
          type="button"
          className={`mac-cc-tile${navLayout === 'topbar' ? ' active' : ''}`}
          onClick={() => onChangeLayout('topbar')}
        >
          <span className="mac-cc-tile-icon">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.4" stroke="currentColor" strokeWidth="1.4" />
              <line x1="2" y1="6" x2="14" y2="6" stroke="currentColor" strokeWidth="1.4" />
            </svg>
          </span>
          <span className="mac-cc-tile-text">
            <span className="mac-cc-tile-name">顶部菜单</span>
            <span className="mac-cc-tile-sub">顶部胶囊分组</span>
          </span>
        </button>
      </div>

      <div className="mac-cc-section-label">桌面交互</div>
      <div className="mac-cc-grid">
        <button
          type="button"
          className={`mac-cc-tile${navLayout === 'sidebar' && sidebarCollapsed ? ' active' : ''}`}
          disabled={navLayout === 'topbar'}
          onClick={onToggleSidebarCollapsed}
        >
          <span className="mac-cc-tile-icon">
            <SwapOutlined />
          </span>
          <span className="mac-cc-tile-text">
            <span className="mac-cc-tile-name">精简侧栏</span>
            <span className="mac-cc-tile-sub">⌘\</span>
          </span>
        </button>
        <button
          type="button"
          className={`mac-cc-tile${showDock ? ' active' : ''}`}
          onClick={onToggleDock}
        >
          <span className="mac-cc-tile-icon">
            <AppstoreOutlined />
          </span>
          <span className="mac-cc-tile-text">
            <span className="mac-cc-tile-name">底部程序坞</span>
            <span className="mac-cc-tile-sub">Dock 动效</span>
          </span>
        </button>
      </div>

      <div className="mac-cc-section-label">液态玻璃氛围背景</div>
      <div className="mac-cc-wallpapers">
        {WALLPAPER_OPTIONS.map((opt) => (
          <button
            key={opt.key}
            type="button"
            className={`mac-wallpaper-chip${wallpaper === opt.key ? ' active' : ''}`}
            onClick={() => onChangeWallpaper(opt.key)}
          >
            <span className={`mac-wallpaper-dot preset-${opt.key}`} />
            <span>{opt.label}</span>
          </button>
        ))}
      </div>

      <div className="mac-cc-footer">
        <button type="button" className="mac-cc-pill-btn" onClick={onOpenSpotlight}>
          <SearchOutlined />
          <span>Spotlight ⌘K</span>
        </button>
        <button type="button" className="mac-cc-pill-btn" onClick={onOpenShortcuts}>
          <QuestionCircleOutlined />
          <span>快捷键指南</span>
        </button>
      </div>
    </div>
  );

  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      arrow={false}
      overlayClassName="mac-cc-popover"
      content={panel}
    >
      <button
        type="button"
        className="mac-cc-trigger"
        aria-label="打开控制中心"
        title="控制中心 · 导航与外观"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect x="2" y="2.5" width="12" height="5" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="5" cy="5" r="1.4" fill="currentColor" />
          <rect x="2" y="9" width="12" height="5" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
          <circle cx="11" cy="11.5" r="1.4" fill="currentColor" />
        </svg>
      </button>
    </Popover>
  );
}
