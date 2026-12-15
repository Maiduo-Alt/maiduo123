import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Tooltip } from 'antd';
import {
  AppstoreOutlined,
  BarChartOutlined,
  CustomerServiceOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  MessageOutlined,
  ProfileOutlined,
  SearchOutlined,
  SettingOutlined,
  ShoppingOutlined,
  SwapOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { getNavGroupsForRole, NavIconKey } from '../layouts/navConfig';

interface MacSidebarProps {
  roleCode?: string;
  activePath: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSwitchToTopbar: () => void;
  onOpenSpotlight: () => void;
}

function renderSidebarIcon(iconKey: NavIconKey) {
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
    default:
      return <AppstoreOutlined />;
  }
}

export default function MacSidebar({
  roleCode,
  activePath,
  collapsed,
  onToggleCollapse,
  onSwitchToTopbar,
  onOpenSpotlight,
}: MacSidebarProps) {
  const navigate = useNavigate();
  const groups = useMemo(() => getNavGroupsForRole(roleCode), [roleCode]);

  return (
    <aside className={`mac-sidebar${collapsed ? ' collapsed' : ''}`} aria-label="主导航侧边栏">
      <div className="mac-sidebar-chrome">
        <div className="mac-traffic-lights" role="group" aria-label="窗口控制">
          <button
            type="button"
            className="mac-traffic-btn close"
            title="返回我的训练"
            aria-label="返回我的训练"
            onClick={() => navigate('/')}
          >
            ×
          </button>
          <button
            type="button"
            className="mac-traffic-btn min"
            title={collapsed ? '展开侧边栏 (⌘\\)' : '收起侧边栏 (⌘\\)'}
            aria-label="收起或展开侧边栏"
            onClick={onToggleCollapse}
          >
            −
          </button>
          <button
            type="button"
            className="mac-traffic-btn full"
            title="切换为顶部胶囊菜单"
            aria-label="切换为顶部胶囊菜单"
            onClick={onSwitchToTopbar}
          >
            +
          </button>
        </div>
        {!collapsed && (
          <button
            type="button"
            className="mac-sidebar-collapse-btn"
            title="收起侧边栏 (⌘\)"
            aria-label="收起侧边栏"
            onClick={onToggleCollapse}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.4" stroke="currentColor" strokeWidth="1.35" />
              <line x1="6" y1="2.75" x2="6" y2="13.25" stroke="currentColor" strokeWidth="1.35" />
            </svg>
          </button>
        )}
      </div>

      <Link to="/" className="mac-sidebar-brand">
        <span className="app-logo-mark">
          <CustomerServiceOutlined />
        </span>
        {!collapsed && (
          <span className="mac-sidebar-brand-text">
            <span className="app-logo-title">模拟接待训练</span>
            <span className="app-logo-sub">Liquid Glass</span>
          </span>
        )}
      </Link>

      <button
        type="button"
        className="mac-sidebar-search"
        onClick={onOpenSpotlight}
        title="打开 Spotlight 快速搜索 (⌘K)"
        aria-label="快速搜索"
      >
        <SearchOutlined />
        {!collapsed && (
          <>
            <span className="mac-sidebar-search-placeholder">快速搜索…</span>
            <kbd>⌘K</kbd>
          </>
        )}
      </button>

      <nav className="mac-sidebar-scroll" aria-label="功能导航">
        {groups.map((group, idx) => (
          <div key={group.key} className="mac-sidebar-section">
            {collapsed ? (
              idx > 0 ? <div className="mac-sidebar-sep" aria-hidden="true" /> : null
            ) : (
              <div className="mac-sidebar-section-title">{group.label}</div>
            )}
            <div className="mac-sidebar-items">
              {group.items.map((item) => {
                const isActive = activePath === item.key;
                return (
                  <Tooltip key={item.key} placement="right" title={collapsed ? item.label : ''}>
                    <Link
                      to={item.key}
                      className={`mac-sidebar-item${isActive ? ' active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                    >
                      <span className={`mac-sidebar-icon-badge accent-${item.accent}`}>
                        {renderSidebarIcon(item.iconKey)}
                      </span>
                      {!collapsed && <span className="mac-sidebar-item-label">{item.label}</span>}
                    </Link>
                  </Tooltip>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="mac-sidebar-footer">
        {collapsed ? (
          <Tooltip placement="right" title="切换为顶部菜单栏">
            <button
              type="button"
              className="mac-sidebar-switch-icon"
              aria-label="切换为顶部菜单栏"
              onClick={onSwitchToTopbar}
            >
              <SwapOutlined />
            </button>
          </Tooltip>
        ) : (
          <div className="mac-layout-switch" role="group" aria-label="导航布局模式">
            <button type="button" className="mac-layout-switch-btn active" aria-pressed="true">
              侧边栏
            </button>
            <button
              type="button"
              className="mac-layout-switch-btn"
              aria-pressed="false"
              onClick={onSwitchToTopbar}
            >
              顶部栏
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
