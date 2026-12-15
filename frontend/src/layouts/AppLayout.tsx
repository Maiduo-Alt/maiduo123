import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Alert,
  Avatar,
  Button,
  Descriptions,
  Dropdown,
  Form,
  Input,
  Layout,
  Menu,
  Modal,
  Space,
  Tabs,
  Tag,
  Upload,
  message,
} from 'antd';
import {
  AppstoreOutlined,
  BarChartOutlined,
  CustomerServiceOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  LeftOutlined,
  LogoutOutlined,
  MessageOutlined,
  PlusOutlined,
  ProfileOutlined,
  QuestionCircleOutlined,
  RightOutlined,
  SearchOutlined,
  SettingOutlined,
  ShoppingOutlined,
  SwapOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UserOutlined,
} from '@ant-design/icons';
import dayjs from 'dayjs';
import { api, uploadImage } from '../api/client';
import { useAuth } from '../store/auth';
import MacControlCenter from '../components/MacControlCenter';
import MacDock from '../components/MacDock';
import MacSidebar from '../components/MacSidebar';
import SpotlightPalette from '../components/SpotlightPalette';
import {
  findActiveNavMeta,
  GlassWallpaperPreset,
  NavLayoutMode,
  normalizeNavLayout,
  normalizeWallpaperPreset,
} from './navConfig';

const { Header, Content } = Layout;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WALLPAPER_CYCLE: GlassWallpaperPreset[] = ['sky', 'aurora', 'sunrise'];

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 忽略无痕模式下 localStorage 写入受限
  }
}

export default function AppLayout() {
  const { profile, logout, load, passwordNotice, clearPasswordNotice } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [profileOpen, setProfileOpen] = useState(false);
  const [spotlightOpen, setSpotlightOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [clockTick, setClockTick] = useState(() => Date.now());
  const [navLayout, setNavLayout] = useState<NavLayoutMode>(() => normalizeNavLayout(readStorage('lg_nav_layout')));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => readStorage('lg_sidebar_collapsed') === '1');
  const [showDock, setShowDock] = useState(() => readStorage('lg_show_dock') !== '0');
  const [wallpaper, setWallpaper] = useState<GlassWallpaperPreset>(() =>
    normalizeWallpaperPreset(readStorage('lg_wallpaper'))
  );
  const [pwdForm] = Form.useForm();
  const [profileForm] = Form.useForm();
  /** 方案 F8-10：密码过期 / 管理员重置后强制改密 */
  const [forcePwdOpen, setForcePwdOpen] = useState(false);
  const [forcePwdForm] = Form.useForm();
  const avatarUrl = Form.useWatch('avatarUrl', profileForm);

  const isReceptionActive =
    location.pathname === '/reception' && Boolean(new URLSearchParams(location.search).get('attemptId'));

  const changeLayout = useCallback((mode: NavLayoutMode) => {
    setNavLayout(mode);
    writeStorage('lg_nav_layout', mode);
  }, []);

  const toggleLayout = useCallback(() => {
    setNavLayout((prev) => {
      const next: NavLayoutMode = prev === 'sidebar' ? 'topbar' : 'sidebar';
      writeStorage('lg_nav_layout', next);
      return next;
    });
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writeStorage('lg_sidebar_collapsed', next ? '1' : '0');
      return next;
    });
  }, []);

  const toggleDock = useCallback(() => {
    setShowDock((prev) => {
      const next = !prev;
      writeStorage('lg_show_dock', next ? '1' : '0');
      return next;
    });
  }, []);

  const changeWallpaper = useCallback((preset: GlassWallpaperPreset) => {
    setWallpaper(preset);
    writeStorage('lg_wallpaper', preset);
  }, []);

  const cycleWallpaper = useCallback(() => {
    setWallpaper((prev) => {
      const idx = WALLPAPER_CYCLE.indexOf(prev);
      const next = WALLPAPER_CYCLE[(idx + 1) % WALLPAPER_CYCLE.length];
      writeStorage('lg_wallpaper', next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (passwordNotice) {
      forcePwdForm.resetFields();
      setForcePwdOpen(true);
    }
  }, [passwordNotice, forcePwdForm]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopPropagation();
        setSpotlightOpen((prev) => !prev);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key === '\\' && navLayout === 'sidebar' && !isReceptionActive) {
        event.preventDefault();
        event.stopPropagation();
        toggleSidebarCollapsed();
      }
    };
    const onOpenSpotlight = () => setSpotlightOpen(true);
    const onToggleLayoutEvent = () => toggleLayout();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mac-open-spotlight', onOpenSpotlight);
    window.addEventListener('mac-toggle-layout', onToggleLayoutEvent);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mac-open-spotlight', onOpenSpotlight);
      window.removeEventListener('mac-toggle-layout', onToggleLayoutEvent);
    };
  }, [isReceptionActive, navLayout, toggleLayout, toggleSidebarCollapsed]);

  const submitForcedPassword = async () => {
    const values = await forcePwdForm.validateFields();
    if (values.newPassword !== values.confirmPassword) {
      message.error('两次输入的新密码不一致');
      return;
    }
    try {
      await api('/auth/change-password', {
        method: 'POST',
        body: { oldPassword: values.oldPassword, newPassword: values.newPassword },
      });
      message.success('密码已修改，请重新登录');
      clearPasswordNotice();
      setForcePwdOpen(false);
      await logout().catch(() => {});
      navigate('/login');
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const openProfile = () => {
    profileForm.setFieldsValue({
      displayName: profile?.displayName || '',
      mobile: profile?.mobile || '',
      avatarUrl: profile?.avatarUrl || '',
    });
    pwdForm.resetFields();
    setProfileOpen(true);
  };

  const saveProfile = async () => {
    const values = await profileForm.validateFields();
    await api('/auth/profile', {
      method: 'PUT',
      body: {
        displayName: values.displayName,
        mobile: values.mobile,
        preference: { ...(profile?.preference || {}), avatarUrl: values.avatarUrl || '' },
      },
    });
    await load();
    message.success('个人资料已保存');
    setProfileOpen(false);
  };

  const savePassword = async () => {
    const values = await pwdForm.validateFields();
    if (values.newPassword !== values.confirmPassword) {
      message.error('两次输入的新密码不一致');
      return;
    }
    await api('/auth/change-password', {
      method: 'POST',
      body: { oldPassword: values.oldPassword, newPassword: values.newPassword },
    });
    message.success('密码已修改，请重新登录');
    pwdForm.resetFields();
    await logout().catch(() => {});
    navigate('/login');
  };

  const items = useMemo(() => {
    const role = profile?.roleCode;
    const canManage = role === 'admin' || role === 'leader';
    const list: any[] = [
      {
        key: 'training',
        label: '训练中心',
        type: 'group',
        children: [
          { key: '/', icon: <AppstoreOutlined />, label: <Link to="/">我的训练</Link> },
          { key: '/records', icon: <BarChartOutlined />, label: <Link to="/records">模拟接待明细</Link> },
        ],
      },
    ];
    // 客户新增需求：客服不开放自由练习，所以「在线模拟接待」（自由练习入口）只给管理员/主管
    if (canManage) {
      list[0].children.splice(1, 0, {
        key: '/reception',
        icon: <CustomerServiceOutlined />,
        label: <Link to="/reception">在线模拟接待</Link>,
      });
    }
    // 客服只接收与执行任务（方案 2.2），给一个「我的任务」入口看待办与倒计时（F6-05）
    if (role === 'agent') {
      list[0].children.push({ key: '/tasks', icon: <TeamOutlined />, label: <Link to="/tasks">我的任务</Link> });
    }
    if (canManage) {
      list.push({
        key: 'content',
        label: '内容管理',
        type: 'group',
        children: [
          { key: '/library', icon: <FolderOpenOutlined />, label: <Link to="/library">客户问题剧本</Link> },
          { key: '/scripts', icon: <FileTextOutlined />, label: <Link to="/scripts">剧本列表</Link> },
          { key: '/products', icon: <ShoppingOutlined />, label: <Link to="/products">商品库</Link> },
          { key: '/cases', icon: <MessageOutlined />, label: <Link to="/cases">案例收藏</Link> },
          { key: '/phrases', icon: <ThunderboltOutlined />, label: <Link to="/phrases">快捷短语</Link> },
        ],
      });
      list.push({
        key: 'manage',
        label: '训练管理',
        type: 'group',
        children: [{ key: '/tasks', icon: <TeamOutlined />, label: <Link to="/tasks">回复模拟任务</Link> }],
      });
    }
    if (role === 'admin') {
      list.push({
        key: 'system',
        label: '系统管理',
        type: 'group',
        children: [
          { key: '/styles', icon: <AppstoreOutlined />, label: <Link to="/styles">沟通风格</Link> },
          { key: '/dictionary', icon: <ProfileOutlined />, label: <Link to="/dictionary">数据字典</Link> },
          { key: '/accounts', icon: <UserOutlined />, label: <Link to="/accounts">账号</Link> },
          { key: '/settings', icon: <SettingOutlined />, label: <Link to="/settings">系统参数</Link> },
        ],
      });
    }
    // 顶部横向导航：「训练中心」平铺为一级入口；只有一个子项的分组直接平铺；其余分组做成下拉菜单
    const nav: any[] = [];
    list.forEach((group, index) => {
      if (index === 0 || group.children.length === 1) {
        nav.push(...group.children);
      } else {
        nav.push({ key: group.key, label: group.label, popupClassName: 'app-nav-popup', children: group.children });
      }
    });
    return nav;
  }, [profile?.roleCode]);

  const activeMeta = useMemo(
    () => findActiveNavMeta(profile?.roleCode, location.pathname),
    [profile?.roleCode, location.pathname]
  );

  const effectiveLayout: NavLayoutMode = isReceptionActive ? 'topbar' : navLayout;
  const dockVisible = showDock && !isReceptionActive;
  const roleName = { admin: '管理员', leader: '主管/带教', agent: '客服' }[profile?.roleCode || 'agent'];
  const nowDay = dayjs(clockTick);
  const clockText = `${nowDay.month() + 1}月${nowDay.date()}日 ${WEEKDAYS[nowDay.day()]} ${nowDay.format('HH:mm')}`;

  const userDropdown = (
    <Dropdown
      menu={{
        items: [
          { key: 'profile', icon: <UserOutlined />, label: '个人资料' },
          {
            key: 'toggleLayout',
            icon: <SwapOutlined />,
            label: navLayout === 'sidebar' ? '切换为顶部菜单栏' : '切换为左侧边栏',
          },
          { key: 'shortcuts', icon: <QuestionCircleOutlined />, label: '快捷键指南' },
          { key: 'logout', icon: <LogoutOutlined />, label: '退出登录' },
        ],
        onClick: async ({ key }) => {
          if (key === 'profile') {
            openProfile();
            return;
          }
          if (key === 'toggleLayout') {
            toggleLayout();
            return;
          }
          if (key === 'shortcuts') {
            setShortcutsOpen(true);
            return;
          }
          await logout().catch(() => {});
          navigate('/login');
        },
      }}
    >
      <div className="app-user">
        <Avatar size={26} src={profile?.avatarUrl || undefined} style={{ backgroundColor: '#007aff' }}>
          {profile?.avatarUrl ? null : profile?.displayName?.slice(0, 1)}
        </Avatar>
        <span>{profile?.displayName}</span>
        <Tag className="app-role-tag">{roleName}</Tag>
      </div>
    </Dropdown>
  );

  const controlCenter = (
    <MacControlCenter
      navLayout={navLayout}
      sidebarCollapsed={sidebarCollapsed}
      showDock={showDock}
      wallpaper={wallpaper}
      onChangeLayout={changeLayout}
      onToggleSidebarCollapsed={toggleSidebarCollapsed}
      onToggleDock={toggleDock}
      onChangeWallpaper={changeWallpaper}
      onOpenSpotlight={() => setSpotlightOpen(true)}
      onOpenShortcuts={() => setShortcutsOpen(true)}
    />
  );

  const spotlightTrigger = (
    <button
      type="button"
      className="mac-spotlight-trigger"
      onClick={() => setSpotlightOpen(true)}
      aria-label="打开 Spotlight 快速搜索"
    >
      <SearchOutlined />
      <span>搜索</span>
      <kbd>⌘K</kbd>
    </button>
  );

  return (
    <>
      <div className={`mac-ambient-bg theme-${wallpaper}`} aria-hidden="true">
        <span className="mac-orb orb-1" />
        <span className="mac-orb orb-2" />
        <span className="mac-orb orb-3" />
      </div>

      <Layout style={{ minHeight: '100vh' }}>
        <div
          className={`mac-app-shell mode-${effectiveLayout}${sidebarCollapsed ? ' sidebar-collapsed' : ''}${
            isReceptionActive ? ' reception-active' : ''
          }`}
        >
          {effectiveLayout === 'sidebar' && (
            <MacSidebar
              roleCode={profile?.roleCode}
              activePath={activeMeta.key}
              collapsed={sidebarCollapsed}
              onToggleCollapse={toggleSidebarCollapsed}
              onSwitchToTopbar={() => changeLayout('topbar')}
              onOpenSpotlight={() => setSpotlightOpen(true)}
            />
          )}

          <div className="mac-main-column">
            {effectiveLayout === 'sidebar' ? (
              <Header className="app-header app-header-window">
                <div className="app-header-left">
                  <button
                    type="button"
                    className="mac-nav-arrow mac-sidebar-top-toggle"
                    title={sidebarCollapsed ? '展开左侧边栏 (⌘\\)' : '收起左侧边栏 (⌘\\)'}
                    aria-label="切换左侧边栏"
                    onClick={toggleSidebarCollapsed}
                  >
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <rect x="1.75" y="2.5" width="12.5" height="11" rx="2.4" stroke="currentColor" strokeWidth="1.4" />
                      <line x1="6" y1="2.75" x2="6" y2="13.25" stroke="currentColor" strokeWidth="1.4" />
                    </svg>
                  </button>
                  <div className="mac-nav-history" role="group" aria-label="浏览历史导航">
                    <button
                      type="button"
                      className="mac-nav-arrow"
                      title="后退"
                      aria-label="后退"
                      onClick={() => navigate(-1)}
                    >
                      <LeftOutlined />
                    </button>
                    <button
                      type="button"
                      className="mac-nav-arrow"
                      title="前进"
                      aria-label="前进"
                      onClick={() => navigate(1)}
                    >
                      <RightOutlined />
                    </button>
                  </div>
                  <div className="mac-breadcrumb">
                    <span className="mac-breadcrumb-group">{activeMeta.groupLabel}</span>
                    <span className="mac-breadcrumb-sep">/</span>
                    <span className="mac-breadcrumb-page">{activeMeta.label}</span>
                  </div>
                  {activeMeta.isSubDetail && (
                    <Button
                      size="small"
                      className="mac-back-pill"
                      icon={<LeftOutlined />}
                      onClick={() => navigate('/records')}
                    >
                      返回明细
                    </Button>
                  )}
                </div>

                <div className="app-header-right">
                  <button
                    type="button"
                    className="mac-layout-pill"
                    title="切换为顶部菜单分组"
                    aria-label="切换为顶部菜单分组"
                    onClick={() => changeLayout('topbar')}
                  >
                    <SwapOutlined />
                    <span>顶栏</span>
                  </button>
                  {spotlightTrigger}
                  {controlCenter}
                  <span className="mac-menubar-clock">{clockText}</span>
                  {userDropdown}
                </div>
              </Header>
            ) : (
              <Header className="app-header app-header-topbar">
                <div className="app-header-left">
                  <Link to="/" className="app-logo">
                    <span className="app-logo-mark">
                      <CustomerServiceOutlined />
                    </span>
                    <span className="app-logo-text">
                      <span className="app-logo-title">模拟接待训练</span>
                      <span className="app-logo-sub">客服培训系统</span>
                    </span>
                  </Link>
                  {activeMeta.isSubDetail && (
                    <Button
                      size="small"
                      className="mac-back-pill"
                      icon={<LeftOutlined />}
                      onClick={() => navigate('/records')}
                    >
                      返回明细
                    </Button>
                  )}
                </div>

                <Menu className="app-nav" mode="horizontal" selectedKeys={[activeMeta.key]} items={items} />

                <div className="app-header-right">
                  {!isReceptionActive && (
                    <button
                      type="button"
                      className="mac-layout-pill"
                      title="切换为左侧液态玻璃边栏"
                      aria-label="切换为左侧边栏"
                      onClick={() => changeLayout('sidebar')}
                    >
                      <SwapOutlined />
                      <span>侧栏</span>
                    </button>
                  )}
                  {spotlightTrigger}
                  {controlCenter}
                  <span className="mac-menubar-clock">{clockText}</span>
                  {userDropdown}
                </div>
              </Header>
            )}

            <Content className={dockVisible ? 'app-content with-mac-dock' : 'app-content'}>
              <div key={location.pathname} className="mac-stage">
                <Outlet />
              </div>
            </Content>
          </div>
        </div>

        {dockVisible && (
          <MacDock
            roleCode={profile?.roleCode}
            activePath={activeMeta.key}
            onOpenSpotlight={() => setSpotlightOpen(true)}
          />
        )}

        <SpotlightPalette
          open={spotlightOpen}
          onClose={() => setSpotlightOpen(false)}
          roleCode={profile?.roleCode}
          onOpenProfile={openProfile}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          onToggleLayout={toggleLayout}
          onToggleDock={toggleDock}
          onCycleWallpaper={cycleWallpaper}
          onLogout={async () => {
            await logout().catch(() => {});
            navigate('/login');
          }}
        />

        <Modal
          open={shortcutsOpen}
          title="快捷键与 Mac 交互指南"
          onCancel={() => setShortcutsOpen(false)}
          footer={null}
          width={540}
        >
          <div className="mac-shortcuts-list">
            <div className="mac-shortcut-row">
              <span>打开 Spotlight 全局快速跳转</span>
              <kbd>⌘K / Ctrl+K</kbd>
            </div>
            <div className="mac-shortcut-row">
              <span>收起 / 展开左侧液态玻璃导航栏</span>
              <kbd>⌘\ / Ctrl+\</kbd>
            </div>
            <div className="mac-shortcut-row">
              <span>Spotlight 列表上下选择并跳转</span>
              <kbd>↑ ↓ / Enter</kbd>
            </div>
            <div className="mac-shortcut-row">
              <span>接待工作台切换上一个 / 下一个客户会话</span>
              <kbd>↑ / ↓</kbd>
            </div>
            <div className="mac-shortcut-row">
              <span>接待工作台发送当前消息（Shift+Enter 换行）</span>
              <kbd>Enter</kbd>
            </div>
            <div className="mac-shortcut-row">
              <span>接待工作台结束当前买家对话</span>
              <kbd>Esc</kbd>
            </div>
            <div className="mac-shortcut-row">
              <span>接待窗口三色交通灯（结束 / 紧凑统计 / 全屏专注）</span>
              <kbd>红 · 黄 · 绿</kbd>
            </div>
            <div className="mac-shortcut-row">
              <span>切换左侧边栏 / 顶部菜单分组、Dock 与玻璃壁纸</span>
              <kbd>右上角控制中心</kbd>
            </div>
          </div>
        </Modal>

        <Modal
          open={profileOpen}
          title="个人资料"
          onCancel={() => setProfileOpen(false)}
          footer={null}
          width={560}
          destroyOnClose
        >
          <Tabs
            items={[
              {
                key: 'basic',
                label: '基本资料',
                children: (
                  <Form form={profileForm} layout="vertical">
                    <Form.Item label="头像">
                      <Space align="start">
                        <Upload
                          listType="picture-card"
                          accept="image/*"
                          showUploadList={false}
                          customRequest={async ({ file, onSuccess, onError }: any) => {
                            try {
                              const url = await uploadImage(file as File);
                              profileForm.setFieldValue('avatarUrl', url);
                              onSuccess?.({});
                            } catch (e) {
                              message.error((e as Error).message);
                              onError?.(e as Error);
                            }
                          }}
                        >
                          {avatarUrl ? (
                            <img src={avatarUrl} alt="头像" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          ) : (
                            <div>
                              <PlusOutlined />
                              <div style={{ marginTop: 8 }}>上传头像</div>
                            </div>
                          )}
                        </Upload>
                        {avatarUrl ? (
                          <Button size="small" type="link" onClick={() => profileForm.setFieldValue('avatarUrl', '')}>
                            清除头像
                          </Button>
                        ) : null}
                      </Space>
                    </Form.Item>
                    <Form.Item name="displayName" label="昵称" rules={[{ required: true, message: '请输入昵称' }]}>
                      <Input maxLength={32} />
                    </Form.Item>
                    <Form.Item name="mobile" label="手机号" tooltip="列表与资料页均按 138****1234 脱敏展示">
                      <Input maxLength={20} placeholder="11 位手机号" />
                    </Form.Item>
                    <Descriptions column={2} size="small" style={{ marginBottom: 16 }}>
                      <Descriptions.Item label="工号">{profile?.employeeNo || '—'}</Descriptions.Item>
                      <Descriptions.Item label="登录账号">{profile?.username}</Descriptions.Item>
                    </Descriptions>
                    <Button type="primary" onClick={saveProfile}>
                      保存资料
                    </Button>
                  </Form>
                ),
              },
              {
                key: 'password',
                label: '修改密码',
                children: (
                  <Form form={pwdForm} layout="vertical">
                    <Form.Item name="oldPassword" label="原密码" rules={[{ required: true, message: '请输入原密码' }]}>
                      <Input.Password />
                    </Form.Item>
                    <Form.Item
                      name="newPassword"
                      label="新密码"
                      rules={[{ required: true, message: '请输入新密码' }]}
                      extra="需同时包含字母与数字"
                    >
                      <Input.Password />
                    </Form.Item>
                    <Form.Item
                      name="confirmPassword"
                      label="确认新密码"
                      rules={[{ required: true, message: '请再次输入新密码' }]}
                    >
                      <Input.Password />
                    </Form.Item>
                    <Button type="primary" onClick={savePassword}>
                      确认修改
                    </Button>
                  </Form>
                ),
              },
            ]}
          />
        </Modal>

        {/* 强制改密（方案 F8-10）：密码过期或管理员重置后必须修改，否则不能继续使用 */}
        <Modal
          open={forcePwdOpen}
          title="请先修改密码"
          closable={false}
          maskClosable={false}
          keyboard={false}
          footer={[
            <Button
              key="logout"
              onClick={async () => {
                clearPasswordNotice();
                setForcePwdOpen(false);
                await logout().catch(() => {});
                navigate('/login');
              }}
            >
              退出登录
            </Button>,
            <Button key="ok" type="primary" onClick={submitForcedPassword}>
              确认修改
            </Button>,
          ]}
          width={480}
          destroyOnClose
        >
          <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={passwordNotice || '请先修改密码'} />
          <Form form={forcePwdForm} layout="vertical">
            <Form.Item name="oldPassword" label="当前密码" rules={[{ required: true, message: '请输入当前密码' }]}>
              <Input.Password />
            </Form.Item>
            <Form.Item
              name="newPassword"
              label="新密码"
              rules={[{ required: true, message: '请输入新密码' }]}
              extra="需同时包含字母与数字，至少 8 位"
            >
              <Input.Password />
            </Form.Item>
            <Form.Item name="confirmPassword" label="确认新密码" rules={[{ required: true, message: '请再次输入新密码' }]}>
              <Input.Password />
            </Form.Item>
          </Form>
        </Modal>
      </Layout>
    </>
  );
}
