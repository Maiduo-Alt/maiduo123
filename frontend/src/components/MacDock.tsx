import { type MouseEvent, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AppstoreOutlined,
  BarChartOutlined,
  CustomerServiceOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  ProfileOutlined,
  SearchOutlined,
  SettingOutlined,
  ShoppingOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  MessageOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { getNavItemsForRole, NavIconKey } from '../layouts/navConfig';

interface MacDockProps {
  roleCode?: string;
  activePath: string;
  onOpenSpotlight: () => void;
}

function renderDockIcon(iconKey: NavIconKey) {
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

export default function MacDock({ roleCode, activePath, onOpenSpotlight }: MacDockProps) {
  const navigate = useNavigate();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const dockItems = useMemo(() => getNavItemsForRole(roleCode).filter((item) => item.showInDock), [roleCode]);
  const primaryItems = useMemo(() => dockItems.filter((item) => item.group === 'training'), [dockItems]);
  const secondaryItems = useMemo(() => dockItems.filter((item) => item.group !== 'training'), [dockItems]);

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    const pointerX = event.clientX;
    const range = 110;
    Object.values(itemRefs.current).forEach((el) => {
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const distance = Math.abs(pointerX - center);
      const ratio = Math.max(0, 1 - distance / range);
      const scale = 1 + ratio * ratio * 0.28;
      const lift = -(ratio * ratio * 8);
      el.style.setProperty('--dock-scale', scale.toFixed(3));
      el.style.setProperty('--dock-lift', `${lift.toFixed(1)}px`);
    });
  };

  const handleMouseLeave = () => {
    Object.values(itemRefs.current).forEach((el) => {
      if (!el) return;
      el.style.setProperty('--dock-scale', '1');
      el.style.setProperty('--dock-lift', '0px');
    });
  };

  const renderButton = (item: (typeof dockItems)[number]) => {
    const isActive = activePath === item.key;
    return (
      <button
        key={item.key}
        ref={(el) => {
          itemRefs.current[item.key] = el;
        }}
        type="button"
        className={`mac-dock-item${isActive ? ' active' : ''}`}
        aria-label={item.label}
        onClick={() => navigate(item.key)}
      >
        <span className="mac-dock-label">{item.label}</span>
        <span className={`mac-dock-icon accent-${item.accent}`}>{renderDockIcon(item.iconKey)}</span>
        <span className="mac-dock-dot" />
      </button>
    );
  };

  return (
    <div className="mac-dock-wrap" role="navigation" aria-label="快捷程序坞">
      <div
        ref={dockRef}
        className="mac-dock"
        onMouseMove={handleMouseMove}
        onMouseLeave={handleMouseLeave}
      >
        {primaryItems.map(renderButton)}
        {secondaryItems.length > 0 && <span className="mac-dock-divider" aria-hidden="true" />}
        {secondaryItems.map(renderButton)}
        <span className="mac-dock-divider" aria-hidden="true" />
        <button
          ref={(el) => {
            itemRefs.current['spotlight'] = el;
          }}
          type="button"
          className="mac-dock-item"
          aria-label="Spotlight 搜索 (⌘K)"
          onClick={onOpenSpotlight}
        >
          <span className="mac-dock-label">Spotlight 搜索 ⌘K</span>
          <span className="mac-dock-icon accent-spotlight">
            <SearchOutlined />
          </span>
          <span className="mac-dock-dot" />
        </button>
      </div>
    </div>
  );
}
