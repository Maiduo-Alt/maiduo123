export type NavGroupKey = 'training' | 'content' | 'manage' | 'system';

export type NavIconKey =
  | 'dashboard'
  | 'reception'
  | 'records'
  | 'tasks'
  | 'library'
  | 'scripts'
  | 'products'
  | 'cases'
  | 'phrases'
  | 'styles'
  | 'dictionary'
  | 'accounts'
  | 'settings';

export type NavAccent = 'blue' | 'cyan' | 'indigo' | 'green' | 'teal' | 'orange' | 'rose' | 'slate';

export type NavLayoutMode = 'sidebar' | 'topbar';

export type GlassWallpaperPreset = 'sky' | 'aurora' | 'sunrise';

export interface NavItemConfig {
  key: string;
  label: string;
  group: NavGroupKey;
  groupLabel: string;
  iconKey: NavIconKey;
  accent: NavAccent;
  keywords: string;
  showInDock: boolean;
}

export interface NavGroupSection {
  key: NavGroupKey;
  label: string;
  items: NavItemConfig[];
}

export interface ActiveNavMeta {
  key: string;
  label: string;
  groupLabel: string;
  isSubDetail: boolean;
}

export interface SpotlightEntry {
  id: string;
  kind: 'route' | 'action';
  title: string;
  subtitle: string;
  keywords: string;
  iconKey: NavIconKey | 'profile' | 'shortcuts' | 'layout' | 'dock' | 'wallpaper' | 'reload' | 'logout';
  accent: NavAccent | 'slate';
  path?: string;
}

/**
 * 根据登录角色返回当前用户可见的导航条目（与原 AppLayout 权限口径严格一致）。
 */
export function getNavItemsForRole(roleCode?: string): NavItemConfig[] {
  const role = roleCode || 'agent';
  const canManage = role === 'admin' || role === 'leader';
  const list: NavItemConfig[] = [
    {
      key: '/',
      label: '我的训练',
      group: 'training',
      groupLabel: '训练中心',
      iconKey: 'dashboard',
      accent: 'blue',
      keywords: '我的训练 首页 仪表盘 成长曲线 dashboard wdxl sy',
      showInDock: true,
    },
  ];

  if (canManage) {
    list.push({
      key: '/reception',
      label: '在线模拟接待',
      group: 'training',
      groupLabel: '训练中心',
      iconKey: 'reception',
      accent: 'cyan',
      keywords: '在线模拟接待 模拟接待 自由练习 开始接待 reception zxmnjd mnjd',
      showInDock: true,
    });
  }

  list.push({
    key: '/records',
    label: '模拟接待明细',
    group: 'training',
    groupLabel: '训练中心',
    iconKey: 'records',
    accent: 'indigo',
    keywords: '模拟接待明细 历史记录 评分 复盘 清理 records mnjdmc jdmx lsjl',
    showInDock: true,
  });

  if (role === 'agent') {
    list.push({
      key: '/tasks',
      label: '我的任务',
      group: 'training',
      groupLabel: '训练中心',
      iconKey: 'tasks',
      accent: 'green',
      keywords: '我的任务 训练任务 待办 tasks wdrw rw',
      showInDock: true,
    });
  }

  if (canManage) {
    list.push(
      {
        key: '/library',
        label: '客户问题剧本',
        group: 'content',
        groupLabel: '内容管理',
        iconKey: 'library',
        accent: 'teal',
        keywords: '客户问题剧本 问题库 买家背景 查重 library khwtjb wtk',
        showInDock: true,
      },
      {
        key: '/scripts',
        label: '剧本列表',
        group: 'content',
        groupLabel: '内容管理',
        iconKey: 'scripts',
        accent: 'blue',
        keywords: '剧本列表 剧本编排 场景模板 scripts jblb jb',
        showInDock: true,
      },
      {
        key: '/products',
        label: '商品库',
        group: 'content',
        groupLabel: '内容管理',
        iconKey: 'products',
        accent: 'orange',
        keywords: '商品库 商品 材质 尺码 products spk sp',
        showInDock: true,
      },
      {
        key: '/cases',
        label: '案例收藏',
        group: 'content',
        groupLabel: '内容管理',
        iconKey: 'cases',
        accent: 'rose',
        keywords: '案例收藏 典型案例 cases alsc al',
        showInDock: false,
      },
      {
        key: '/phrases',
        label: '快捷短语',
        group: 'content',
        groupLabel: '内容管理',
        iconKey: 'phrases',
        accent: 'orange',
        keywords: '快捷短语 话术 常用语 phrases kjdy hs',
        showInDock: false,
      },
      {
        key: '/tasks',
        label: '回复模拟任务',
        group: 'manage',
        groupLabel: '训练管理',
        iconKey: 'tasks',
        accent: 'green',
        keywords: '回复模拟任务 下发任务 清理任务 tasks hfmnrw rw',
        showInDock: true,
      }
    );
  }

  if (role === 'admin') {
    list.push(
      {
        key: '/styles',
        label: '沟通风格',
        group: 'system',
        groupLabel: '系统管理',
        iconKey: 'styles',
        accent: 'indigo',
        keywords: '沟通风格 买家性格 情绪 styles gtfg',
        showInDock: false,
      },
      {
        key: '/dictionary',
        label: '数据字典',
        group: 'system',
        groupLabel: '系统管理',
        iconKey: 'dictionary',
        accent: 'slate',
        keywords: '数据字典 词表 dictionary sjzd',
        showInDock: false,
      },
      {
        key: '/accounts',
        label: '账号',
        group: 'system',
        groupLabel: '系统管理',
        iconKey: 'accounts',
        accent: 'teal',
        keywords: '账号 成员 权限 难度解锁 accounts zh cy',
        showInDock: false,
      },
      {
        key: '/settings',
        label: '系统参数',
        group: 'system',
        groupLabel: '系统管理',
        iconKey: 'settings',
        accent: 'slate',
        keywords: '系统参数 设置 模型 权重 超时 settings xtcs sz',
        showInDock: true,
      }
    );
  }

  return list;
}

const GROUP_ORDER: NavGroupKey[] = ['training', 'content', 'manage', 'system'];

/** 解析并校验导航布局模式，默认使用左侧悬浮液态玻璃侧边栏。 */
export function normalizeNavLayout(value?: string | null): NavLayoutMode {
  return value === 'topbar' ? 'topbar' : 'sidebar';
}

/** 解析并校验液态玻璃氛围壁纸预设，默认晴空蓝。 */
export function normalizeWallpaperPreset(value?: string | null): GlassWallpaperPreset {
  if (value === 'aurora' || value === 'sunrise') return value;
  return 'sky';
}

/** 按分组返回当前角色可见导航（侧边栏模式使用，空分组自动省略）。 */
export function getNavGroupsForRole(roleCode?: string): NavGroupSection[] {
  const items = getNavItemsForRole(roleCode);
  return GROUP_ORDER.map((groupKey) => {
    const matched = items.filter((item) => item.group === groupKey);
    if (!matched.length) return null;
    return {
      key: groupKey,
      label: matched[0].groupLabel,
      items: matched,
    };
  }).filter((section): section is NavGroupSection => section !== null);
}

/** 根据当前路由解析选中导航 key、标题及所属分组（供侧栏与顶栏面包屑联动）。 */
export function findActiveNavMeta(roleCode: string | undefined, pathname: string): ActiveNavMeta {
  if (pathname.startsWith('/records/') && pathname !== '/records') {
    return {
      key: '/records',
      label: '接待复盘详情',
      groupLabel: '模拟接待明细',
      isSubDetail: true,
    };
  }
  const items = getNavItemsForRole(roleCode);
  const exact = items.find((item) => item.key === pathname);
  if (exact) {
    return {
      key: exact.key,
      label: exact.label,
      groupLabel: exact.groupLabel,
      isSubDetail: false,
    };
  }
  const prefixHit = items
    .filter((item) => item.key !== '/' && pathname.startsWith(`${item.key}/`))
    .sort((a, b) => b.key.length - a.key.length)[0];
  if (prefixHit) {
    return {
      key: prefixHit.key,
      label: prefixHit.label,
      groupLabel: prefixHit.groupLabel,
      isSubDetail: false,
    };
  }
  return {
    key: pathname,
    label: '模拟接待训练',
    groupLabel: '工作台',
    isSubDetail: false,
  };
}

/** 构造 Spotlight 命令面板的全部可选条目（页面导航 + 桌面快捷命令）。 */
export function buildSpotlightEntries(roleCode?: string): SpotlightEntry[] {
  const routes: SpotlightEntry[] = getNavItemsForRole(roleCode).map((item) => ({
    id: `route:${item.key}`,
    kind: 'route',
    title: item.label,
    subtitle: item.groupLabel,
    keywords: `${item.label} ${item.groupLabel} ${item.keywords}`,
    iconKey: item.iconKey,
    accent: item.accent,
    path: item.key,
  }));

  const actions: SpotlightEntry[] = [
    {
      id: 'action:profile',
      kind: 'action',
      title: '个人资料与修改密码',
      subtitle: '账号设置',
      keywords: '个人资料 修改密码 头像 grzl xgmm profile',
      iconKey: 'profile',
      accent: 'blue',
    },
    {
      id: 'action:shortcuts',
      kind: 'action',
      title: '快捷键与 Mac 交互指南',
      subtitle: '桌面帮助',
      keywords: '快捷键 指南 帮助 spotlight kjj zn shortcuts',
      iconKey: 'shortcuts',
      accent: 'indigo',
    },
    {
      id: 'action:toggle-layout',
      kind: 'action',
      title: '切换左侧边栏 / 顶部菜单栏',
      subtitle: '界面布局',
      keywords: '切换 布局 侧边栏 顶部 菜单 layout sidebar topbar cbl dbl',
      iconKey: 'layout',
      accent: 'cyan',
    },
    {
      id: 'action:toggle-dock',
      kind: 'action',
      title: '显示 / 隐藏底部程序坞 Dock',
      subtitle: '桌面控件',
      keywords: '程序坞 dock 底部 隐藏 显示 cxw',
      iconKey: 'dock',
      accent: 'indigo',
    },
    {
      id: 'action:cycle-wallpaper',
      kind: 'action',
      title: '切换液态玻璃氛围壁纸',
      subtitle: '外观主题',
      keywords: '壁纸 主题 氛围 晴空 极光 晨曦 wallpaper theme bz zt',
      iconKey: 'wallpaper',
      accent: 'orange',
    },
    {
      id: 'action:reload',
      kind: 'action',
      title: '刷新当前页面',
      subtitle: '系统操作',
      keywords: '刷新 重载 sx reload refresh',
      iconKey: 'reload',
      accent: 'slate',
    },
    {
      id: 'action:logout',
      kind: 'action',
      title: '退出登录',
      subtitle: '账号操作',
      keywords: '退出 登录 注销 tcdl logout',
      iconKey: 'logout',
      accent: 'rose',
    },
  ];

  return [...routes, ...actions];
}

/** 根据关键词过滤 Spotlight 列表，支持多关键字空格分词检索（不区分大小写）。 */
export function filterSpotlightItems(items: SpotlightEntry[], rawQuery: string): SpotlightEntry[] {
  const tokens = String(rawQuery || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return items;
  return items.filter((item) => {
    const haystack = `${item.title} ${item.subtitle} ${item.keywords}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}
