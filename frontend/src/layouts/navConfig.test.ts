import { describe, expect, it } from 'vitest';
import {
  buildSpotlightEntries,
  filterSpotlightItems,
  findActiveNavMeta,
  getNavGroupsForRole,
  getNavItemsForRole,
  normalizeNavLayout,
  normalizeWallpaperPreset,
} from './navConfig';

describe('navConfig dual-layout and Spotlight helpers', () => {
  it('returns role-scoped navigation items matching permissions', () => {
    const adminKeys = getNavItemsForRole('admin').map((i) => i.key);
    expect(adminKeys).toContain('/');
    expect(adminKeys).toContain('/reception');
    expect(adminKeys).toContain('/records');
    expect(adminKeys).toContain('/library');
    expect(adminKeys).toContain('/tasks');
    expect(adminKeys).toContain('/settings');
    expect(adminKeys).toContain('/accounts');

    const leaderKeys = getNavItemsForRole('leader').map((i) => i.key);
    expect(leaderKeys).toContain('/reception');
    expect(leaderKeys).toContain('/library');
    expect(leaderKeys).not.toContain('/settings');
    expect(leaderKeys).not.toContain('/accounts');

    const agentKeys = getNavItemsForRole('agent').map((i) => i.key);
    expect(agentKeys).toEqual(['/', '/records', '/tasks']);

    const fallbackKeys = getNavItemsForRole(undefined).map((i) => i.key);
    expect(fallbackKeys).toEqual(['/', '/records', '/tasks']);
  });

  it('groups navigation items in canonical order without empty groups', () => {
    const adminGroups = getNavGroupsForRole('admin');
    expect(adminGroups.map((g) => g.key)).toEqual(['training', 'content', 'manage', 'system']);
    expect(adminGroups.every((g) => g.items.length > 0)).toBe(true);

    const leaderGroups = getNavGroupsForRole('leader');
    expect(leaderGroups.map((g) => g.key)).toEqual(['training', 'content', 'manage']);

    const agentGroups = getNavGroupsForRole('agent');
    expect(agentGroups.map((g) => g.key)).toEqual(['training']);
    expect(agentGroups[0].label).toBe('训练中心');
  });

  it('resolves active navigation meta and sub-detail breadcrumbs', () => {
    const home = findActiveNavMeta('admin', '/');
    expect(home).toEqual({
      key: '/',
      label: '我的训练',
      groupLabel: '训练中心',
      isSubDetail: false,
    });

    const records = findActiveNavMeta('agent', '/records');
    expect(records.key).toBe('/records');
    expect(records.isSubDetail).toBe(false);

    const detail = findActiveNavMeta('agent', '/records/999');
    expect(detail).toEqual({
      key: '/records',
      label: '接待复盘详情',
      groupLabel: '模拟接待明细',
      isSubDetail: true,
    });

    const lib = findActiveNavMeta('leader', '/library');
    expect(lib).toEqual({
      key: '/library',
      label: '客户问题剧本',
      groupLabel: '内容管理',
      isSubDetail: false,
    });

    const unknown = findActiveNavMeta('agent', '/unknown/path');
    expect(unknown).toEqual({
      key: '/unknown/path',
      label: '模拟接待训练',
      groupLabel: '工作台',
      isSubDetail: false,
    });
  });

  it('normalizes nav layout mode and wallpaper presets safely', () => {
    expect(normalizeNavLayout('topbar')).toBe('topbar');
    expect(normalizeNavLayout('sidebar')).toBe('sidebar');
    expect(normalizeNavLayout(null)).toBe('sidebar');
    expect(normalizeNavLayout('invalid')).toBe('sidebar');

    expect(normalizeWallpaperPreset('sky')).toBe('sky');
    expect(normalizeWallpaperPreset('aurora')).toBe('aurora');
    expect(normalizeWallpaperPreset('sunrise')).toBe('sunrise');
    expect(normalizeWallpaperPreset(null)).toBe('sky');
    expect(normalizeWallpaperPreset('invalid')).toBe('sky');
  });

  it('builds Spotlight entries with desktop actions and filters accurately', () => {
    const entries = buildSpotlightEntries('admin');
    const actionIds = entries.filter((e) => e.kind === 'action').map((e) => e.id);
    expect(actionIds).toContain('action:toggle-layout');
    expect(actionIds).toContain('action:toggle-dock');
    expect(actionIds).toContain('action:cycle-wallpaper');
    expect(actionIds).toContain('action:profile');
    expect(actionIds).toContain('action:shortcuts');
    expect(actionIds).toContain('action:logout');

    expect(filterSpotlightItems(entries, '')).toHaveLength(entries.length);
    expect(filterSpotlightItems(entries, '剧本').some((e) => e.path === '/scripts')).toBe(true);
    expect(filterSpotlightItems(entries, 'xtcs').map((e) => e.path)).toContain('/settings');
    expect(filterSpotlightItems(entries, '侧边栏 布局').map((e) => e.id)).toContain('action:toggle-layout');
    expect(filterSpotlightItems(entries, 'zz_no_such_match_999')).toEqual([]);
  });
});
