import {
  DEFAULT_RECORD_RETENTION_DAYS,
  chunkIds,
  computeRetentionCutoff,
  normalizeCleanupIds,
  validateRecordCleanupRequest,
  validateTaskCleanupRequest,
} from '../../src/domain/record-retention';
import { RecordsService } from '../../src/modules/records/records.service';
import { TasksService } from '../../src/modules/tasks/tasks.service';
import { ERR } from '../../src/common/errors';

interface FakeStore {
  accounts: Array<{ id: number; group_id: number | null }>;
  attempts: Array<{ id: number; account_id: number; status: string; task_id: number | null; started_at: string; finished_at: string | null }>;
  sessions: Array<{ id: number; attempt_id: number }>;
  messages: Array<{ id: number; session_id: number }>;
  scores: Array<{ id: number; attempt_id: number }>;
  annotations: Array<{ id: number; attempt_id: number }>;
  session_actions: Array<{ id: number; attempt_id: number }>;
  tasks: Array<{ id: number; status: string; deadline: string }>;
  task_targets: Array<{ id: number; task_id: number }>;
  task_assignees: Array<{ id: number; task_id: number; account_id: number }>;
  cases: Array<{ id: number; title: string }>;
  queries: string[];
}

function createMemoryDb(initial: Partial<FakeStore> = {}) {
  const store: FakeStore = {
    accounts: initial.accounts ? [...initial.accounts] : [
      { id: 1, group_id: 10 },
      { id: 2, group_id: 10 },
      { id: 3, group_id: 20 },
    ],
    attempts: initial.attempts ? initial.attempts.map((a) => ({ ...a })) : [],
    sessions: initial.sessions ? initial.sessions.map((s) => ({ ...s })) : [],
    messages: initial.messages ? initial.messages.map((m) => ({ ...m })) : [],
    scores: initial.scores ? initial.scores.map((s) => ({ ...s })) : [],
    annotations: initial.annotations ? initial.annotations.map((a) => ({ ...a })) : [],
    session_actions: initial.session_actions ? initial.session_actions.map((sa) => ({ ...sa })) : [],
    tasks: initial.tasks ? initial.tasks.map((t) => ({ ...t })) : [],
    task_targets: initial.task_targets ? initial.task_targets.map((tt) => ({ ...tt })) : [],
    task_assignees: initial.task_assignees ? initial.task_assignees.map((ta) => ({ ...ta })) : [],
    cases: initial.cases ? initial.cases.map((c) => ({ ...c })) : [{ id: 1, title: '训练明细-AT20261101-1001（L1）' }],
    queries: [],
  };

  const execSql = async (rawSql: string, args: unknown[] = []) => {
    const sql = rawSql.replace(/\s+/g, ' ').trim();
    store.queries.push(sql);

    if (sql.startsWith('SELECT id FROM attempts WHERE status <> \'running\' AND COALESCE(finished_at, started_at) < $1')) {
      const cutoff = String(args[0]);
      const rows = store.attempts
        .filter((a) => a.status !== 'running' && (a.finished_at || a.started_at) < cutoff)
        .sort((a, b) => a.id - b.id)
        .map((a) => ({ id: a.id }));
      return { rows };
    }

    if (sql.startsWith('SELECT count(*)::int AS count FROM attempts a LEFT JOIN accounts ac ON ac.id = a.account_id')) {
      let filtered = store.attempts.filter((a) => a.status !== 'running');
      let idx = 0;
      if (sql.includes('COALESCE(a.finished_at, a.started_at) < $1')) {
        const cutoff = String(args[idx++]);
        filtered = filtered.filter((a) => (a.finished_at || a.started_at) < cutoff);
      }
      if (sql.includes('a.account_id =')) {
        const accId = Number(args[idx++]);
        filtered = filtered.filter((a) => a.account_id === accId);
      } else if (sql.includes('ac.group_id =')) {
        const groupId = Number(args[idx++]);
        filtered = filtered.filter((a) => store.accounts.find((ac) => ac.id === a.account_id)?.group_id === groupId);
      }
      return { rows: [{ count: filtered.length }] };
    }

    if (sql.startsWith('SELECT id, account_id, status FROM attempts WHERE id = $1')) {
      const row = store.attempts.find((a) => a.id === Number(args[0]));
      return { rows: row ? [row] : [] };
    }

    if (sql.startsWith('SELECT group_id FROM accounts WHERE id = $1')) {
      const acc = store.accounts.find((a) => a.id === Number(args[0]));
      return { rows: acc ? [{ group_id: acc.group_id }] : [] };
    }

    if (sql.startsWith('SELECT a.id FROM attempts a LEFT JOIN accounts ac ON ac.id = a.account_id WHERE')) {
      let filtered = store.attempts.filter((a) => a.status !== 'running');
      let idx = 0;
      if (sql.includes('ac.group_id =')) {
        const groupId = Number(args[idx++]);
        filtered = filtered.filter((a) => store.accounts.find((ac) => ac.id === a.account_id)?.group_id === groupId);
      }
      if (sql.includes('a.id IN')) {
        const ids = args.slice(idx).map(Number);
        filtered = filtered.filter((a) => ids.includes(a.id));
      } else if (sql.includes('COALESCE(a.finished_at, a.started_at) <')) {
        const cutoff = String(args[idx++]);
        filtered = filtered.filter((a) => (a.finished_at || a.started_at) < cutoff);
      }
      return { rows: filtered.sort((a, b) => a.id - b.id).map((a) => ({ id: a.id })) };
    }

    if (sql.startsWith('SELECT id FROM attempts WHERE id IN')) {
      const ids = args.map(Number);
      return { rows: store.attempts.filter((a) => ids.includes(a.id) && a.status !== 'running').map((a) => ({ id: a.id })) };
    }

    if (sql.startsWith('SELECT id FROM sessions WHERE attempt_id IN')) {
      const ids = args.map(Number);
      return { rows: store.sessions.filter((s) => ids.includes(s.attempt_id)).map((s) => ({ id: s.id })) };
    }

    if (sql.startsWith('DELETE FROM messages WHERE session_id IN')) {
      const ids = args.map(Number);
      store.messages = store.messages.filter((m) => !ids.includes(m.session_id));
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM session_actions WHERE attempt_id IN')) {
      const ids = args.map(Number);
      store.session_actions = store.session_actions.filter((sa) => !ids.includes(sa.attempt_id));
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM scores WHERE attempt_id IN')) {
      const ids = args.map(Number);
      store.scores = store.scores.filter((s) => !ids.includes(s.attempt_id));
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM annotations WHERE attempt_id IN')) {
      const ids = args.map(Number);
      store.annotations = store.annotations.filter((a) => !ids.includes(a.attempt_id));
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM sessions WHERE attempt_id IN')) {
      const ids = args.map(Number);
      store.sessions = store.sessions.filter((s) => !ids.includes(s.attempt_id));
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM attempts WHERE id IN')) {
      const ids = args.map(Number);
      store.attempts = store.attempts.filter((a) => !ids.includes(a.id));
      return { rows: [] };
    }

    if (sql.startsWith("UPDATE tasks SET status = 'finished' WHERE status = 'running' AND deadline <= now() RETURNING id")) {
      const nowIso = new Date().toISOString();
      const updated: Array<{ id: number }> = [];
      for (const t of store.tasks) {
        if (t.status === 'running' && t.deadline <= nowIso) {
          t.status = 'finished';
          updated.push({ id: t.id });
        }
      }
      return { rows: updated };
    }

    if (sql.startsWith("SELECT id FROM tasks WHERE status <> 'running' OR deadline <= now()")) {
      const nowIso = new Date().toISOString();
      return {
        rows: store.tasks.filter((t) => t.status !== 'running' || t.deadline <= nowIso).map((t) => ({ id: t.id })),
      };
    }

    if (sql === 'SELECT id FROM tasks') {
      return { rows: store.tasks.map((t) => ({ id: t.id })) };
    }

    if (sql.startsWith('SELECT id FROM tasks WHERE id IN')) {
      const ids = args.map(Number);
      return { rows: store.tasks.filter((t) => ids.includes(t.id)).map((t) => ({ id: t.id })) };
    }

    if (sql.startsWith('UPDATE attempts SET task_id = NULL WHERE task_id IN')) {
      const ids = args.map(Number);
      for (const a of store.attempts) {
        if (a.task_id !== null && ids.includes(a.task_id)) a.task_id = null;
      }
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM task_targets WHERE task_id IN')) {
      const ids = args.map(Number);
      store.task_targets = store.task_targets.filter((tt) => !ids.includes(tt.task_id));
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM task_assignees WHERE task_id IN')) {
      const ids = args.map(Number);
      store.task_assignees = store.task_assignees.filter((ta) => !ids.includes(ta.task_id));
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM tasks WHERE id IN')) {
      const ids = args.map(Number);
      store.tasks = store.tasks.filter((t) => !ids.includes(t.id));
      return { rows: [] };
    }

    throw new Error(`Unexpected SQL in test fake db: ${sql}`);
  };

  const db: any = {
    query: (sql: string, args: unknown[] = []) => execSql(sql, args),
    many: async (sql: string, args: unknown[] = []) => (await execSql(sql, args)).rows,
    one: async (sql: string, args: unknown[] = []) => {
      const { rows } = await execSql(sql, args);
      return rows.length ? rows[0] : null;
    },
    tx: async (fn: (client: any) => Promise<any>) => fn({ query: (sql: string, args: unknown[] = []) => execSql(sql, args) }),
  };

  return { db, store };
}

describe('模拟记录 15 天自动保留与手动清理规则', () => {
  it('默认保留 15 天（半个月），截止时间与边界钳制计算正确', () => {
    expect(DEFAULT_RECORD_RETENTION_DAYS).toBe(15);
    const nowMs = Date.parse('2026-12-16T00:00:00.000Z');
    expect(computeRetentionCutoff(undefined, nowMs).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(computeRetentionCutoff(7, nowMs).toISOString()).toBe('2026-12-09T00:00:00.000Z');
    // 边界钳制：小于 1 天按 1 天，大于 365 天按 365 天，非有限数回退 15 天
    expect(computeRetentionCutoff(0, nowMs).toISOString()).toBe('2026-12-15T00:00:00.000Z');
    expect(computeRetentionCutoff(500, nowMs).toISOString()).toBe('2025-12-16T00:00:00.000Z');
    expect(computeRetentionCutoff(Number.NaN, nowMs).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('清理 ID 规范化与分块边界正确', () => {
    expect(normalizeCleanupIds([3, '5', 3, 0, -2, 1.5, null, '', true, 'abc', 8])).toEqual([3, 5, 8]);
    expect(normalizeCleanupIds('not-array')).toEqual([]);
    expect(chunkIds([], 2)).toEqual([]);
    expect(chunkIds([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('手动清理模拟记录参数校验覆盖所有模式与异常输入', () => {
    expect(validateRecordCleanupRequest({})).toEqual({ mode: 'expired', days: 15, ids: [] });
    expect(validateRecordCleanupRequest({ mode: 'expired' })).toEqual({ mode: 'expired', days: 15, ids: [] });
    expect(validateRecordCleanupRequest({ mode: 'before_days', days: 30 })).toEqual({ mode: 'before_days', days: 30, ids: [] });
    expect(validateRecordCleanupRequest({ mode: 'all' })).toEqual({ mode: 'all', days: 0, ids: [] });
    expect(validateRecordCleanupRequest({ mode: 'ids', ids: [2, '4', 2, -1] })).toEqual({ mode: 'ids', days: 0, ids: [2, 4] });

    expect(() => validateRecordCleanupRequest({ mode: 'invalid' })).toThrow('不支持的清理方式');
    expect(() => validateRecordCleanupRequest({ mode: 'ids', ids: [] })).toThrow('请先选择需要清理的模拟记录');
    expect(() => validateRecordCleanupRequest({ mode: 'before_days', days: 0 })).toThrow('清理天数须为 1～365 的整数');
    expect(() => validateRecordCleanupRequest({ mode: 'before_days', days: 366 })).toThrow('清理天数须为 1～365 的整数');
    expect(() => validateRecordCleanupRequest({ mode: 'before_days', days: 7.5 })).toThrow('清理天数须为 1～365 的整数');
  });

  it('手动清理回复任务参数校验覆盖所有模式与异常输入', () => {
    expect(validateTaskCleanupRequest({})).toEqual({ mode: 'finished', ids: [] });
    expect(validateTaskCleanupRequest({ mode: 'all' })).toEqual({ mode: 'all', ids: [] });
    expect(validateTaskCleanupRequest({ mode: 'ids', ids: [9, '11', 9] })).toEqual({ mode: 'ids', ids: [9, 11] });

    expect(() => validateTaskCleanupRequest({ mode: 'other' })).toThrow('不支持的任务清理方式');
    expect(() => validateTaskCleanupRequest({ mode: 'ids', ids: [0, -3] })).toThrow('请先选择需要清理的回复任务');
  });
});

describe('RecordsService 半个月自动清理与手动清理行为', () => {
  const admin = { id: 100, username: 'admin', displayName: '管理员', roleCode: 'admin', groupId: null, tokenVersion: 0 };
  const leader = { id: 200, username: 'leader', displayName: '主管', roleCode: 'leader', groupId: 10, tokenVersion: 0 };
  const leaderNoGroup = { id: 201, username: 'leader2', displayName: '无组主管', roleCode: 'leader', groupId: null, tokenVersion: 0 };
  const agent = { id: 1, username: 'agent1', displayName: '客服1', roleCode: 'agent', groupId: 10, tokenVersion: 0 };

  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 3600 * 1000).toISOString();

  it('purgeExpiredRecords 仅清理超过 15 天的非进行中记录及其子表，不触碰进行中记录和案例库', async () => {
    const { db, store } = createMemoryDb({
      attempts: [
        { id: 1, account_id: 1, status: 'finished', task_id: null, started_at: daysAgo(20), finished_at: daysAgo(16) },
        { id: 2, account_id: 3, status: 'finished', task_id: null, started_at: daysAgo(10), finished_at: daysAgo(5) },
        { id: 3, account_id: 1, status: 'running', task_id: null, started_at: daysAgo(25), finished_at: null },
      ],
      sessions: [
        { id: 11, attempt_id: 1 },
        { id: 12, attempt_id: 2 },
        { id: 13, attempt_id: 3 },
      ],
      messages: [
        { id: 101, session_id: 11 },
        { id: 102, session_id: 12 },
        { id: 103, session_id: 13 },
      ],
      scores: [{ id: 1, attempt_id: 1 }, { id: 2, attempt_id: 2 }],
      annotations: [{ id: 1, attempt_id: 1 }],
      session_actions: [{ id: 1, attempt_id: 1 }],
    });

    const service = new RecordsService(db);
    const res = await service.purgeExpiredRecords();
    expect(res.retentionDays).toBe(15);
    expect(res.deletedAttempts).toBe(1);
    expect(res.deletedSessions).toBe(1);
    expect(store.attempts.map((a) => a.id)).toEqual([2, 3]);
    expect(store.sessions.map((s) => s.id)).toEqual([12, 13]);
    expect(store.messages.map((m) => m.id)).toEqual([102, 103]);
    expect(store.scores.map((s) => s.attempt_id)).toEqual([2]);
    expect(store.annotations).toHaveLength(0);
    expect(store.session_actions).toHaveLength(0);
    expect(store.cases).toHaveLength(1);

    // 确认先删消息与关联明细，再删会话，最后删主记录
    const msgIdx = store.queries.findIndex((q) => q.startsWith('DELETE FROM messages'));
    const sessIdx = store.queries.findIndex((q) => q.startsWith('DELETE FROM sessions'));
    const attIdx = store.queries.findIndex((q) => q.startsWith('DELETE FROM attempts'));
    expect(msgIdx).toBeGreaterThan(-1);
    expect(sessIdx).toBeGreaterThan(msgIdx);
    expect(attIdx).toBeGreaterThan(sessIdx);
  });

  it('retentionInfo 按角色范围正确统计总记录数与超 15 天可清理条数', async () => {
    const { db } = createMemoryDb({
      attempts: [
        { id: 1, account_id: 1, status: 'finished', task_id: null, started_at: daysAgo(18), finished_at: daysAgo(18) },
        { id: 2, account_id: 2, status: 'finished', task_id: null, started_at: daysAgo(3), finished_at: daysAgo(3) },
        { id: 3, account_id: 3, status: 'finished', task_id: null, started_at: daysAgo(22), finished_at: daysAgo(22) },
        { id: 4, account_id: 1, status: 'running', task_id: null, started_at: daysAgo(30), finished_at: null },
      ],
    });
    const service = new RecordsService(db);
    expect(await service.retentionInfo(admin)).toMatchObject({ retentionDays: 15, totalCount: 3, expiredCount: 2 });
    expect(await service.retentionInfo(leader)).toMatchObject({ retentionDays: 15, totalCount: 2, expiredCount: 1 });
    expect(await service.retentionInfo(agent)).toMatchObject({ retentionDays: 15, totalCount: 1, expiredCount: 1 });
    await expect(service.retentionInfo(leaderNoGroup)).rejects.toThrow('主管未分配小组');
  });

  it('remove 校验进行中记录拦截、跨组越权拦截与正常单条删除', async () => {
    const { db, store } = createMemoryDb({
      attempts: [
        { id: 1, account_id: 1, status: 'finished', task_id: null, started_at: daysAgo(2), finished_at: daysAgo(2) },
        { id: 2, account_id: 3, status: 'finished', task_id: null, started_at: daysAgo(2), finished_at: daysAgo(2) },
        { id: 3, account_id: 1, status: 'running', task_id: null, started_at: daysAgo(2), finished_at: null },
      ],
    });
    const service = new RecordsService(db);

    await expect(service.remove(agent, 1)).rejects.toThrow('无权清理接待记录');
    await expect(service.remove(leader, 2)).rejects.toThrow('无权操作其他小组的记录');
    await expect(service.remove(admin, 3)).rejects.toThrow('进行中的接待记录不能清理');
    await expect(service.remove(admin, 999)).rejects.toThrow('接待记录不存在');

    const ok = await service.remove(leader, 1);
    expect(ok).toEqual({ success: true, deletedAttempts: 1, deletedSessions: 0 });
    expect(store.attempts.map((a) => a.id)).toEqual([2, 3]);
  });

  it('cleanup 支持主管仅清理本组与管理员清空全部历史，且支持按天与勾选清理', async () => {
    const { db, store } = createMemoryDb({
      attempts: [
        { id: 1, account_id: 1, status: 'finished', task_id: null, started_at: daysAgo(20), finished_at: daysAgo(20) },
        { id: 2, account_id: 2, status: 'finished', task_id: null, started_at: daysAgo(8), finished_at: daysAgo(8) },
        { id: 3, account_id: 3, status: 'finished', task_id: null, started_at: daysAgo(20), finished_at: daysAgo(20) },
        { id: 4, account_id: 1, status: 'running', task_id: null, started_at: daysAgo(20), finished_at: null },
      ],
    });
    const service = new RecordsService(db);

    await expect(service.cleanup(agent, { mode: 'expired' })).rejects.toThrow('无权清理接待记录');
    await expect(service.cleanup(admin, { mode: 'before_days', days: 0 })).rejects.toThrow('清理天数须为 1～365 的整数');

    // 主管按 15 天超期清理，仅删本组 id=1，不影响其他组 id=3
    const leaderRes = await service.cleanup(leader, { mode: 'expired' });
    expect(leaderRes).toMatchObject({ success: true, mode: 'expired', deletedAttempts: 1 });
    expect(store.attempts.map((a) => a.id)).toEqual([2, 3, 4]);

    // 管理员按 7 天前清理，清理 id=2 和 id=3，进行中 id=4 不受影响
    const daysRes = await service.cleanup(admin, { mode: 'before_days', days: 7 });
    expect(daysRes).toMatchObject({ success: true, mode: 'before_days', deletedAttempts: 2 });
    expect(store.attempts.map((a) => a.id)).toEqual([4]);

    // 再次全清对仅剩 running 的库返回 0
    const allRes = await service.cleanup(admin, { mode: 'all' });
    expect(allRes).toMatchObject({ success: true, mode: 'all', deletedAttempts: 0 });
    expect(ERR.FORBIDDEN).toBe(1003);
  });
});

describe('TasksService 手动清理回复模拟任务', () => {
  const past = new Date(Date.now() - 3600 * 1000).toISOString();
  const future = new Date(Date.now() + 72 * 3600 * 1000).toISOString();

  it('remove 与 cleanup(finished/ids/all) 会级联删除任务明细并解绑历史 attempts.task_id 而不删记录', async () => {
    const { db, store } = createMemoryDb({
      tasks: [
        { id: 1, status: 'finished', deadline: past },
        { id: 2, status: 'running', deadline: past },
        { id: 3, status: 'running', deadline: future },
        { id: 4, status: 'running', deadline: future },
      ],
      task_targets: [
        { id: 1, task_id: 1 },
        { id: 2, task_id: 2 },
        { id: 3, task_id: 3 },
        { id: 4, task_id: 4 },
      ],
      task_assignees: [
        { id: 1, task_id: 1, account_id: 1 },
        { id: 2, task_id: 2, account_id: 1 },
        { id: 3, task_id: 3, account_id: 1 },
        { id: 4, task_id: 4, account_id: 2 },
      ],
      attempts: [
        { id: 50, account_id: 1, status: 'finished', task_id: 1, started_at: past, finished_at: past },
        { id: 51, account_id: 1, status: 'finished', task_id: 3, started_at: past, finished_at: past },
      ],
    });

    const service = new TasksService(db);

    // 1) finished 模式会先自动关闭已过期任务(id=2)，然后清理 id=1 与 id=2
    const finishedRes = await service.cleanup({ mode: 'finished' });
    expect(finishedRes).toEqual({ success: true, mode: 'finished', deletedCount: 2 });
    expect(store.tasks.map((t) => t.id)).toEqual([3, 4]);
    expect(store.task_targets.map((tt) => tt.task_id)).toEqual([3, 4]);
    expect(store.task_assignees.map((ta) => ta.task_id)).toEqual([3, 4]);
    // 历史接待记录保留，仅解绑 task_id = null
    expect(store.attempts.find((a) => a.id === 50)?.task_id).toBeNull();
    expect(store.attempts.find((a) => a.id === 51)?.task_id).toBe(3);

    // 2) 单条删除 id=3
    const singleRes = await service.remove(3);
    expect(singleRes).toEqual({ success: true, deletedCount: 1 });
    expect(store.tasks.map((t) => t.id)).toEqual([4]);
    expect(store.attempts.find((a) => a.id === 51)?.task_id).toBeNull();

    // 3) ids 模式清空剩余任务 id=4
    const idsRes = await service.cleanup({ mode: 'ids', ids: [4, 999] });
    expect(idsRes).toEqual({ success: true, mode: 'ids', deletedCount: 1 });
    expect(store.tasks).toHaveLength(0);

    // 4) 非法模式抛参错
    await expect(service.cleanup({ mode: 'bad' })).rejects.toThrow('不支持的任务清理方式');
  });
});
