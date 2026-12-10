/** 模拟记录自动保留天数（半个月 = 15 天）。 */
export const DEFAULT_RECORD_RETENTION_DAYS = 15;
export const MIN_RECORD_RETENTION_DAYS = 1;
export const MAX_RECORD_RETENTION_DAYS = 365;

/** 后台定时清理周期（每小时扫描一次过期记录）与服务启动后首次扫描延迟（10 秒）。 */
export const RECORD_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
export const RECORD_CLEANUP_BOOT_DELAY_MS = 10 * 1000;

export type RecordCleanupMode = 'expired' | 'before_days' | 'all' | 'ids';
export type TaskCleanupMode = 'finished' | 'all' | 'ids';

/**
 * 计算保留期截止时间点：早于该时间的历史非进行中记录将被清理。
 * 保留天数按整数天钳制在 1～365 天范围内；非有限数字时回退默认 15 天。
 */
export function computeRetentionCutoff(
  retentionDays: number = DEFAULT_RECORD_RETENTION_DAYS,
  nowMs: number = Date.now(),
): Date {
  const days = Number.isFinite(retentionDays)
    ? Math.min(MAX_RECORD_RETENTION_DAYS, Math.max(MIN_RECORD_RETENTION_DAYS, Math.round(retentionDays)))
    : DEFAULT_RECORD_RETENTION_DAYS;
  return new Date(nowMs - days * 24 * 3600 * 1000);
}

/** 规范化并去重清理 ID 列表，仅保留正整数 ID。 */
export function normalizeCleanupIds(rawIds: unknown): number[] {
  if (!Array.isArray(rawIds)) return [];
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of rawIds) {
    if (raw === '' || raw === null || typeof raw === 'boolean') continue;
    const id = Number(raw);
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** 按指定批次大小分块，避免单条 SQL 占位符过多并兼容 pg-mem。 */
export function chunkIds<T>(items: T[], size = 500): T[][] {
  if (!Array.isArray(items) || !items.length) return [];
  const chunkSize = Number.isFinite(size) && size >= 1 ? Math.floor(size) : 500;
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/** 校验并标准化手动清理模拟记录的请求参数。 */
export function validateRecordCleanupRequest(input: {
  mode?: unknown;
  days?: unknown;
  ids?: unknown;
}): { mode: RecordCleanupMode; days: number; ids: number[] } {
  const rawMode = input?.mode === undefined || input?.mode === null || input?.mode === '' ? 'expired' : String(input.mode);
  if (rawMode !== 'expired' && rawMode !== 'before_days' && rawMode !== 'all' && rawMode !== 'ids') {
    throw new Error('不支持的清理方式');
  }
  const mode: RecordCleanupMode = rawMode;

  if (mode === 'ids') {
    const ids = normalizeCleanupIds(input?.ids);
    if (!ids.length) throw new Error('请先选择需要清理的模拟记录');
    return { mode, days: 0, ids };
  }

  if (mode === 'before_days') {
    const rawDays = input?.days;
    const days = rawDays === undefined || rawDays === null || rawDays === '' || typeof rawDays === 'boolean' ? NaN : Number(rawDays);
    if (!Number.isInteger(days) || days < MIN_RECORD_RETENTION_DAYS || days > MAX_RECORD_RETENTION_DAYS) {
      throw new Error('清理天数须为 1～365 的整数');
    }
    return { mode, days, ids: [] };
  }

  if (mode === 'expired') {
    return { mode, days: DEFAULT_RECORD_RETENTION_DAYS, ids: [] };
  }

  return { mode: 'all', days: 0, ids: [] };
}

/** 校验并标准化手动清理回复任务的请求参数。 */
export function validateTaskCleanupRequest(input: {
  mode?: unknown;
  ids?: unknown;
}): { mode: TaskCleanupMode; ids: number[] } {
  const rawMode = input?.mode === undefined || input?.mode === null || input?.mode === '' ? 'finished' : String(input.mode);
  if (rawMode !== 'finished' && rawMode !== 'all' && rawMode !== 'ids') {
    throw new Error('不支持的任务清理方式');
  }
  const mode: TaskCleanupMode = rawMode;

  if (mode === 'ids') {
    const ids = normalizeCleanupIds(input?.ids);
    if (!ids.length) throw new Error('请先选择需要清理的回复任务');
    return { mode, ids };
  }

  return { mode, ids: [] };
}
