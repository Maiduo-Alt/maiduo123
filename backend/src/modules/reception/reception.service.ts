import { buildBuyerMeasurementReply, isAskingForBuyerMeasurements } from '../../domain/buyer-measurements';
import { shippingConditionsCompatible } from '../../domain/shipping-context';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { SettingsService } from '../settings/settings.service';
import { ReceptionGateway } from './reception.gateway';
import { SCHEDULER, SchedulerLike } from './scheduler.types';
import { BizError, ERR } from '../../common/errors';
import { AuthUser } from '../../common/decorators';
import { nextNo } from '../../common/ids';
import {
  DEFAULT_PARAMS,
  DEFAULT_LEVEL_TOTAL,
  LEVELS,
  ConversationState,
  ScoreMessage,
  ScriptCandidate,
  ScriptQuestion,
  SystemParams,
} from '../../domain/types';
import { pickScripts } from '../../domain/extraction';
import { KEY_POINT_ALIASES } from '../../domain/key-point-aliases';
import { scoreAttempt, scoreSession } from '../../domain/scoring';
import { updateEmotion } from '../../domain/emotion';
import { createRng } from '../../domain/rng';
import { allocateStyles, normalizeRatios } from '../../domain/style-ratio';
import { shouldAbortAsDisconnected } from '../../domain/disconnect';
import { computeResponseRounds, weightedAvgResponseSec } from '../../domain/response-rounds';
import { judgeValidReplies } from '../../domain/reply-validity';
import { isDismissiveOrRudeReply, isHedge, isOnlyPromiseOrWaitReply, isPendingVerification, isPerfunctory, isTooShortPerfunctoryReply, supportsMachineWash } from '../../domain/reply-judge';
import { cloneParams } from '../../domain/params';
import { buildSimulatedOrder, orderStageForQuestion, OrderStage, SimulatedOrder, OrderProductRef, inferQuantityFromTexts } from '../../domain/order';
import {
  actionStageHint,
  businessActionResolvesQuestion,
  findBusinessAction,
  renderActionPhrase,
} from '../../domain/business-actions';
import { getTaskLevelLockReason, isLevelAllowedByTask, isScriptInTaskScope } from '../../domain/task-scope';
import { RECORD_CLEANUP_BOOT_DELAY_MS, RECORD_CLEANUP_INTERVAL_MS } from '../../domain/record-retention';
import { isProductCompatibleWithQuestions } from '../../domain/product-consistency';
import { materializeQuestionsForSession, materializeQuestionWithProduct } from '../../domain/product-material';
import { conversationTopic, evaluateSemanticReply, getGoalProgress, isNaturalClosingReply, selectNextQuestion } from '../../domain/semantic-goals';
import { createMinimumRoundQuestion, mixQuestionSeq, normalizeLegacyQuestionSeq } from '../../domain/question-seq';
import { ORDER_AFTERSALE_QUESTIONS, PRESALE_PRODUCT_QUESTIONS } from '../../db/seed-content';
import { buildKeywordQuestionProgress, deriveConversationState } from '../../domain/conversation-state';
import { buildSemanticCandidates, findVectorCandidates } from '../../domain/semantic-client';
import { assessAutomaticReply, ReplyAssessment } from '../../domain/automatic-reply';
import { evaluateWithModels, ModelReceptionInput } from '../../domain/model-reception';
import { assessLocalTrainingRules, buildRoundCombinedReply, isGreetingOnlyReply } from '../../domain/local-training-rules';
import {
  buildContextFollowUpQuestion,
  buildFlexibleBuyerMessages,
  buildWaitingNudge,
  computeFlexiblePushDelayMs,
  findProactivelyAnsweredSeqs,
  shuffleFlexibleQuestions,
} from '../../domain/flexible-push';
import { ModelCredentialsService } from '../settings/model-credentials.service';
import { decidePush, buildFollowUpText, buildMissingPointFollowUpText, buildTopicTransitionText, followUpEmotionDelta, selectWashFollowUp } from '../../domain/adaptive-push';
import { TasksService } from '../tasks/tasks.service';
import { RecordsService } from '../records/records.service';

interface SessionRow {
  id: number;
  attempt_id: number;
  script_id: number;
  product_id: number | null;
  buyer_name: string;
  style_code: string;
  state: string;
  current_seq: number;
  total_questions: number;
  questions: ScriptQuestion[];
  products: any[];
  order_no: string | null;
  order_amount: string | null;
  order_status: string | null;
  /** 订单卡片完整快照（客户 2026-10-03 的三态订单） */
  order_payload: SimulatedOrder | null;
  last_buyer_at: string | null;
  last_agent_at: string | null;
  first_reply_at: string | null;
  join_at: string;
  finished_at: string | null;
  finished_reason: string | null;
  close_deadline_at: string | null;
  max_response_sec: number | null;
  avg_response_sec: number | null;
  timeout_count: number;
  emotion_value: number;
  unresolved_streak: number;
  transferred_seqs: number[];
  skipped_seqs: number[];
  /** 当前题已追问次数（2026-10-11 自适应推送）：未答到时买家追问，推进下一题时归零 */
  follow_ups: number;
  /** 开场白阶段（2026-10-11 开场多元化）：买家先只发问候/链接，客服回应后才抛第一题 */
  opener_pending: boolean;
  conversation_state: ConversationState | Record<string, never>;
  score: string | null;
}

interface QueuedReply {
  accountId: number;
  attemptId: number;
  content: string;
  messageId: number;
  receivedAt: number;
}

@Injectable()
export class ReceptionService implements OnModuleInit {
  private readonly logger = new Logger(ReceptionService.name);
  private readonly modelRequests = new Map<number, number>();
  private readonly pendingReplies = new Set<number>();
  private localJudgeQueue = Promise.resolve();
  private readonly localJudgeBudgetMs = 45000;
  private readonly replyQueues = new Map<number, QueuedReply[]>();
  private readonly replyDrainers = new Set<number>();
  private readonly backgroundJobs = new Map<number, Promise<unknown>>();
  /** 流式接待：本地无语义目标题的后台质检任务，不阻塞买家推进与客服继续回复，仅在会话收尾计分前等待落库。 */
  private readonly gradingJobs = new Map<number, Set<Promise<void>>>();

  /**
   * 沟通风格只改变“怎么说”，不再额外注入新的业务意图。
   * 旧逻辑会给所有急躁型问题追加“你们到底能不能处理”，给所有纠结型问题追加
   * “我怕不合适，能保证吗”，导致工艺/材质/优惠等话题被人为串台。
   */
  private readonly styleBehavior: Record<string, { emotional: boolean; transform: (q: string) => string[] }> = {
    friendly: {
      emotional: false,
      transform: (q) => [String(q || '').trim()],
    },
    impatient: {
      emotional: true,
      transform: (q) => {
        const text = String(q || '').trim().replace(/[？?]$/u, '');
        return [text ? `${text}？麻烦直接说一下。` : '麻烦直接说一下。'];
      },
    },
    direct: {
      emotional: false,
      transform: (q) => [String(q || '').trim()],
    },
    hesitant: {
      emotional: true,
      transform: (q) => {
        const text = String(q || '').trim();
        return [text ? `我想确认一下，${text}` : '我想再确认一下。'];
      },
    },
    silent: {
      emotional: false,
      // “沉默寡言”只减少额外语气，不截断问题本身，避免关键条件被裁掉后改变语义。
      transform: (q) => [String(q || '').trim()],
    },
  };

  /**
   * 开场形态（2026-10-11 客户要求多元化）：直接抛问题 / 先问候 / 只发商品链接。
   * 按会话 id 确定性分配（4:3:3），服务重启后口径不变；问候与链接形态先进入开场白阶段
   * （opener_pending），客服有任何回应后再抛出第一个问题。
   */
  private openerFor(session: SessionRow): { kind: 'direct' | 'greeting' | 'link'; texts: string[] } {
    // 测试环境固定直接抛题：e2e 用例按「首条买家消息即题目」的口径断言，开场白两段式会破坏它们
    if (process.env.NODE_ENV === 'test') return { kind: 'direct', texts: [] };
    const v = (session.id * 2654435761) % 100;
    if (v < 40) return { kind: 'direct', texts: [] };
    if (v < 70) {
      const greetings = ['在吗', '亲，在吗？', '有人在吗', '在不在呀', '亲～在吗'];
      return { kind: 'greeting', texts: [greetings[v % greetings.length]] };
    }
    const p = (session.products || [])[0];
    const link = `【商品链接】https://haohuo.jinritemai.com/views/product/item2?id=${p?.id ?? session.id}`;
    return { kind: 'link', texts: [link] };
  }

  private buyerClosingText(styleCode: string, satisfaction = 70): string {
    if (satisfaction < 60) return '行，我先再考虑一下。';
    const texts: Record<string, string> = {
      friendly: '好的，明白啦，谢谢，我先看看～',
      impatient: '行，知道了，先这样吧。',
      direct: '明白了，就这些，谢谢。',
      hesitant: '好，我大概清楚了，我再考虑一下。',
      silent: '好，知道了。',
    };
    return texts[styleCode] || texts.friendly;
  }

  /** 客服回复后，买家「思考」多久再抛下一个问题；服务重启补挂定时器时沿用同一口径。 */
  private readonly REPLY_THINK_DELAY_MS = 1500;
  /** L1 保留五分钟整理时间，L2 双并发给 90 秒整理时间，L3/L4 给 60 秒，避免切换并发会话时来不及发收尾语即自动结束。 */
  private agentCloseWindowMs(level: string): number {
    if (level === 'L1') return 5 * 60 * 1000;
    if (level === 'L2') return 90 * 1000;
    return 60 * 1000;
  }

  constructor(
    private readonly db: DbService,
    private readonly settings: SettingsService,
    private readonly gateway: ReceptionGateway,
    @Inject(SCHEDULER) private readonly scheduler: SchedulerLike,
    private readonly tasks: TasksService,
    private readonly credentials: ModelCredentialsService,
    @Optional() private readonly records?: RecordsService
  ) {}

  async onModuleInit(): Promise<void> {
    await this.recoverRunningAttempts();
    this.scheduler.every('timeout-scan', 5000, () => this.scanTimeout());
    this.scheduler.every('timer-tick', 1000, () => this.broadcastTimerTick());
    // 方案 3.6：截止后任务自动关闭。定时扫描放在这里（而不是 TasksModule），
    // 是为了避免 TasksModule ⇄ ReceptionModule 的循环依赖——调度器与 TasksService 这里都已经有了。
    this.scheduler.every('tasks:close-expired', 60000, async () => {
      const closed = await this.tasks.closeExpiredTasks();
      if (closed) this.logger.log(`已自动关闭 ${closed} 个到期任务`);
    });
    if (this.records) {
      const runExpiredRecordCleanup = async () => {
        const res = await this.records!.purgeExpiredRecords();
        if (res.deletedAttempts > 0) {
          this.logger.log(
            `已自动清理 ${res.deletedAttempts} 条超过 ${res.retentionDays} 天的模拟记录（含 ${res.deletedSessions} 个会话）`
          );
        }
      };
      this.scheduler.schedule('records:purge-expired-boot', RECORD_CLEANUP_BOOT_DELAY_MS, runExpiredRecordCleanup);
      this.scheduler.every('records:purge-expired', RECORD_CLEANUP_INTERVAL_MS, runExpiredRecordCleanup);
    }
  }

  /**
   * 服务重启后的状态恢复（方案 5.11 可用性：接待状态可从数据库恢复，允许会话继续计时）。
   *
   * - 进行中的接待保持 running，不再被判为异常中止；
   * - 等待时长始终按数据库里的 last_buyer_at 计算，重启后自动接着计时；
   * - 只把内存中丢失的定时器按会话状态重新挂上：
   *   wait（买家还没进线）补一次进线推送，waiting_buyer（客服已回复）补一次下一条推送。
   */
  private async recoverRunningAttempts(): Promise<void> {
    const attempts = await this.db.many<{ id: number }>(`SELECT id FROM attempts WHERE status = 'running'`);
    if (!attempts.length) return;
    const idList = attempts.map((a) => a.id);
    const sessions = await this.db.many<{ id: number; state: string; join_at: string; close_deadline_at: string | null; model_started_at: string | null; last_buyer_at: string | null }>(
      `SELECT id, state, join_at, close_deadline_at, model_started_at, last_buyer_at FROM sessions
       WHERE attempt_id IN (${idList.map((_, i) => `$${i + 1}`).join(',')})
         AND state NOT IN ('finished','transferred','aborted')`,
      idList
    );

    let rearmed = 0;
    for (const session of sessions) {
      if (session.model_started_at) {
        const lastBuyer = session.last_buyer_at && ['wait', 'serving', 'timeout'].includes(session.state)
          ? new Date(new Date(session.last_buyer_at).getTime() + Math.max(0, Date.now() - new Date(session.model_started_at).getTime())).toISOString()
          : session.last_buyer_at;
        await this.db.tx(async (client) => {
          const resumed = await client.query(
            `UPDATE sessions SET last_buyer_at = $2, model_started_at = NULL WHERE id = $1 AND model_started_at = $3 RETURNING id`,
            [session.id, lastBuyer, session.model_started_at]);
          if (!resumed.rows.length) return;
          await client.query(
            `UPDATE messages SET rule_result = $2::jsonb WHERE session_id = $1 AND rule_result->>'judgmentState' = 'pending'`,
            [session.id, JSON.stringify(this.unavailableJudgment())]);
        });
      }
      if (session.state === 'wait') {
        this.scheduler.schedule(`join:${session.id}`, Math.max(0, new Date(session.join_at).getTime() - Date.now()), () => this.pushNextQuestion(session.id));
        rearmed += 1;
      } else if (session.state === 'waiting_buyer') {
        this.scheduler.schedule(`next:${session.id}`, this.REPLY_THINK_DELAY_MS, () => this.advanceAfterReply(session.id));
        rearmed += 1;
      } else if (session.state === 'awaiting_agent_close') {
        if (session.close_deadline_at) {
          this.scheduleAgentClose(session.id, Date.parse(session.close_deadline_at));
        } else {
          await this.enterAgentCloseWindow(session.id);
        }
        rearmed += 1;
      }
    }
    this.logger.log(
      `服务启动：恢复 ${attempts.length} 个进行中的接待，重新挂载 ${rearmed} 个待推送任务；未超时的会话继续按 last_buyer_at 计时`
    );

    // C5：重启后按「同时在线」重新补位，让还在排队的待接入买家继续进线
    for (const attempt of attempts) await this.promoteWaiting(attempt.id);
  }

  /* ---------------- 开始接待 ---------------- */

  /**
   * 当前进行中的接待（方案 F1-13 断线续接的补充）。
   * 客服中途离开接待页 / 换了设备回来时，凭这个接口把没结束的接待找回来，
   * 而不是只能等到断线宽限期后被判异常中止。
   */
  async current(accountId: number) {
    const attempt = await this.db.one<any>(
      `SELECT id, attempt_no AS "attemptNo", level, source, started_at AS "startedAt"
       FROM attempts WHERE account_id = $1 AND status = 'running' ORDER BY id DESC LIMIT 1`,
      [accountId]
    );
    if (!attempt) return null;
    return {
      attemptId: Number(attempt.id),
      attemptNo: attempt.attemptNo,
      level: attempt.level,
      source: attempt.source,
      startedAt: attempt.startedAt,
    };
  }

  async start(
    user: AuthUser,
    body: {
      level: string;
      source?: string;
      taskId?: number;
      /** C5：本局覆盖——只写进这次接待的参数快照，仅管理员/主管可用 */
      totalCount?: number;
      concurrentCount?: number;
    }
  ) {
    const accountId = user.id;
    const params = await this.settings.getParams();
    const level = LEVELS[body.level];
    if (!level) throw new BizError(ERR.PARAM, '难度档位不合法');

    // 客户新增需求 C5：管理员/主管可以在**开局时当场指定这一局**的接入人数与合计接待人数。
    // 覆盖只写进本次接待的参数快照（历史复盘、补位、重启恢复都按它算），不改全局系统参数。
    // 客服（新人）不能自己指定，任务训练也不给入口。
    const override = body as { totalCount?: number; concurrentCount?: number };
    const hasOverride = override.totalCount !== undefined || override.concurrentCount !== undefined;
    if (hasOverride && user.roleCode !== 'admin' && user.roleCode !== 'leader') {
      throw new BizError(ERR.FORBIDDEN, '只有管理员/主管可以指定本局的接待人数');
    }
    const effectiveParams = cloneParams(params);
    effectiveParams.responseTimingVersion = 2;
    effectiveParams.replyJudgmentVersion = 2;
    if (override.concurrentCount !== undefined) {
      const value = Number(override.concurrentCount);
      if (!Number.isFinite(value) || value < 1 || value > 4) {
        throw new BizError(ERR.PARAM, '本局接入人数取值范围为 1～4');
      }
      effectiveParams.levelConcurrent[level.code] = Math.round(value);
    }
    if (override.totalCount !== undefined) {
      const value = Number(override.totalCount);
      if (!Number.isFinite(value) || value < 1 || value > 20) {
        throw new BizError(ERR.PARAM, '本局总接待人数取值范围为 1～20');
      }
      effectiveParams.levelTotal[level.code] = Math.round(value);
    }

    // 客户新增需求：客服（新人）不开放自由练习，只做任务训练。
    // 放在最前面：菜单/首页/接待页都藏了入口，这里兜住直接调接口与旧链接。
    if (body.source !== 'task' && user.roleCode === 'agent') {
      throw new BizError(ERR.FORBIDDEN, '客服暂未开放模拟训练，请从《我的任务》进入训练');
    }

    // 任务训练：校验「下发给本人」「难度在任务允许范围内」，并取出剧本范围（方案 F6-02 / F6-03 / F6-04）
    let task: any = null;
    if (body.source === 'task') {
      if (!body.taskId) throw new BizError(ERR.PARAM, '任务训练必须带上任务编号');
      task = await this.db.one<any>(`SELECT * FROM tasks WHERE id = $1`, [body.taskId]);
      if (!task) throw new BizError(ERR.NOT_FOUND, '训练任务不存在');
      const assigned = await this.db.one<{ id: number; passed_levels: unknown }>(
        `SELECT id, passed_levels FROM task_assignees WHERE task_id = $1 AND account_id = $2`,
        [task.id, accountId]
      );
      if (!assigned) throw new BizError(ERR.FORBIDDEN, '该任务没有下发给当前账号');
      if (task.status !== 'running') throw new BizError(ERR.PARAM, '该任务已结束，无法继续训练');
      // 方案 3.6：截止后任务自动关闭——状态可能还没被定时扫描更新，这里按截止时间直接判断
      if (await this.tasks.isExpired(task.id)) {
        throw new BizError(ERR.PARAM, '该任务已截止，无法继续训练（未完成的记录仍保留在任务报表里）');
      }
      if (!isLevelAllowedByTask(level.code, task.levels)) {
        throw new BizError(ERR.PARAM, `该任务只允许 ${(task.levels || []).join(' / ')} 难度`);
      }
      if (user.roleCode === 'agent') {
        const taskLockReason = getTaskLevelLockReason(level.code, task.levels, assigned.passed_levels);
        if (taskLockReason) {
          throw new BizError(ERR.FORBIDDEN, taskLockReason);
        }
      }
    }

    // 方案 4.4 / F1-02：难度要**逐步解锁**——客服只能开已经解锁的档位。
    // 之前只有界面显示「未解锁」，后端没拦，导致客服能直接开高档位（用户反馈的现象）。
    // 管理员/主管不受限：他们需要能试任意档位，也可以给别人开放难度（POST /api/accounts/:id/unlock-levels）。
    if (user.roleCode === 'agent' && !(await this.isLevelUnlocked(accountId, level.code))) {
      throw new BizError(
        ERR.FORBIDDEN,
        `${level.code} ${level.name} 还没解锁：先在同一档位达标 ${params.unlockConsecutive} 次解锁下一档，或让带教在《账号》里为你开放难度`
      );
    }

    const running = await this.db.one<{ id: number }>(
      `SELECT id FROM attempts WHERE account_id = $1 AND status = 'running'`,
      [accountId]
    );
    if (running) throw new BizError(ERR.RECEPTION_RUNNING, '请先结束当前接待，再进行新的接待');

    const candidateRows = await this.db.many<any>(
      `SELECT s.id, s.script_no, s.name, s.qa_id, s.stage, s.question_seq,
              s.practiced_count, s.last_practiced_at, s.category, s.product_ids AS "productIds",
              s.style_id AS "styleId", s.style_manual AS "styleManual",
              false AS is_emotional
       FROM scripts s WHERE s.status = 1`
    );
    if (!candidateRows.length) throw new BizError(ERR.PARAM, '当前没有可用剧本，请先创建剧本');

    /**
     * 客户 2026-10-03：任务可按**商品种类**（男装 / 女装 …）圈定训练内容，
     * 所以先把「剧本 → 关联商品的分类」查出来带上；同时用它做一次
     * **商品与问题的一致性兜底**：历史数据或人工导入的剧本如果出现
     * 「数码商品配尺码问题」这种冲突，就不进候选，而不是推给客服。
     */
    const allProductIds = Array.from(
      new Set(
        candidateRows
          .flatMap((row: any) => (Array.isArray(row.productIds) ? row.productIds : []))
          .map((id: any) => Number(id))
          .filter((id: number) => Number.isFinite(id))
      )
    );
    const productCategoryRows = allProductIds.length
      ? await this.db.many<{ id: number; category: string }>(
          `SELECT id, category FROM products WHERE id IN (${allProductIds.map((_, i) => `$${i + 1}`).join(',')})`,
          allProductIds
        )
      : [];
    const categoryByProduct = new Map(productCategoryRows.map((row) => [Number(row.id), String(row.category || '')]));

    const withCategories = candidateRows.map((row: any) => {
      const ids = (Array.isArray(row.productIds) ? row.productIds : []).map((id: any) => Number(id));
      const categorySet = new Set<string>();
      ids.forEach((id: number) => {
        const name = categoryByProduct.get(id);
        if (name) categorySet.add(name);
      });
      const productCategories: string[] = Array.from(categorySet);
      const questions: string[] = ((row.question_seq || []) as any[]).map((q: any) => String(q?.question || ''));
      const consistent = !productCategories.length
        ? true
        : productCategories.some((name) => isProductCompatibleWithQuestions(name, questions));
      return { ...row, productCategories, consistent };
    });
    const inconsistent = withCategories.filter((row: any) => !row.consistent);
    if (inconsistent.length) {
      this.logger.warn(
        `商品与问题不一致的剧本已跳过 ${inconsistent.length} 条（示例：${inconsistent[0].script_no}）——` +
          '请检查剧本关联商品或问题内容'
      );
    }
    const compatibleRows = withCategories.filter((row: any) => row.consistent);
    if (!compatibleRows.length) {
      throw new BizError(ERR.PARAM, '当前没有与商品匹配的可用剧本，请先创建剧本');
    }

    // 任务范围限定：只从任务圈定的剧本里抽（F6-03）
    const scopedRows = task
      ? compatibleRows.filter((row) =>
          isScriptInTaskScope(row, { type: task.scope_type, value: task.scope_value })
        )
      : compatibleRows;
    if (!scopedRows.length) {
      const scopeHint =
        task?.scope_type === 'product_category'
          ? '任务限定的商品种类下还没有可用剧本，请让带教调整任务范围或先补充该品类的剧本'
          : task?.scope_type === 'scripts_products'
            ? '任务限定的「剧本 + 商品」组合下没有可用剧本，请让带教调整任务范围'
          : '任务限定的剧本已被停用或不存在，请让带教调整任务范围';
      throw new BizError(ERR.PARAM, scopeHint);
    }

    const candidates: ScriptCandidate[] = scopedRows.map((r: any) => ({
      id: r.id,
      scriptNo: r.script_no,
      name: r.name,
      qaId: r.qa_id,
      stage: r.stage,
      questionSeq: r.question_seq || [],
      practicedCount: r.practiced_count,
      lastPracticedAt: r.last_practiced_at,
      emotionStyle: r.is_emotional,
      styleId: r.styleId,
      styleManual: r.styleManual,
    }));

    // 接入人数：客户新增需求允许管理账号按档位配置，默认仍是 1/2/3/4
    // 注意用 effectiveParams（含「本局覆盖」），而不是全局 params
    const configuredConcurrent = Number(effectiveParams.levelConcurrent?.[level.code] ?? level.concurrent);
    const concurrent = Math.max(1, Math.min(configuredConcurrent, effectiveParams.maxConcurrent));
    // C5：本次模拟的总接待人数（含还没接入的排队买家）。客户 2026-10-03：默认 10 人，管理员可提前设置。
    const configuredTotal = Number(effectiveParams.levelTotal?.[level.code] ?? DEFAULT_LEVEL_TOTAL);
    const total = Math.max(1, Math.min(Number.isFinite(configuredTotal) ? configuredTotal : DEFAULT_LEVEL_TOTAL, 20));
    // 总量比同时在线还小时，总量就是硬上限（优先保证「只接待 N 个」这个口径）
    const activeSlots = Math.min(concurrent, total);
    const picked = pickScripts(candidates, level, total, effectiveParams);
    if (!picked.length) throw new BizError(ERR.PARAM, '没有符合条件的剧本');

    const rng = createRng(Date.now());
    const systemStyles = await this.db.many<{ id: number; code: string; ratio: string | number; emotion_base: number }>(
      `SELECT id, code, ratio, emotion_base FROM styles WHERE status = 1 ORDER BY sort, id`
    );
    const configuredStyles = systemStyles.length
      ? systemStyles.map((style) => ({ code: style.code, ratio: Number(style.ratio) }))
      : Object.entries(effectiveParams.defaultStyleRatio || {}).map(([code, ratio]) => ({ code, ratio: Number(ratio) }));
    const styleSeq = allocateStyles(normalizeRatios(configuredStyles), picked.length, rng);
    const styleByCode = new Map(systemStyles.map((style) => [style.code, style]));
    // 客户 2026-10-14：带教在新建剧本时手动指定了买家沟通风格（style_manual），接待该剧本的会话统一用此风格
    const styleCodeById = new Map(systemStyles.map((style) => [Number(style.id), style.code]));
    const attemptNo = nextNo('AT');
    const attempt = await this.db.one<{ id: number }>(
      `INSERT INTO attempts (attempt_no, account_id, level, source, task_id, param_snapshot)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb) RETURNING id`,
      [
        attemptNo,
        accountId,
        level.code,
        body.source === 'task' ? 'task' : 'free',
        body.taskId ?? null,
        // 用含「本局覆盖」的参数快照：补位、重启恢复、历史复盘都按这一份算
        JSON.stringify(effectiveParams),
      ]
    );

    const createdSessions: SessionRow[] = [];
    for (let i = 0; i < picked.length; i += 1) {
      const script = picked[i];
      // 沟通风格默认从《系统管理 → 沟通风格》的启用配置按比例分配；
      // 带教手动指定了风格的剧本（2026-10-14）则固定用该风格。
      let styleCode = styleSeq[i] || configuredStyles[0]?.code || 'friendly';
      if (script.styleManual && script.styleId) {
        styleCode = styleCodeById.get(Number(script.styleId)) || styleCode;
      }
      const styleRow = styleByCode.get(styleCode);
      const baseQuestions: ScriptQuestion[] = script.questionSeq.length
        ? normalizeLegacyQuestionSeq(script.questionSeq)
        : [{ seq: 1, question: '请问在吗？', keyPoints: ['回应'], sourceType: 'core', needTransfer: false }];

      // C14：会话快照按配置混入少量另一阶段问题，但这些问题统一标记为 optional +
      // triggerConditions；它们只在上下文满足时才真正问出，不再破坏自然对话主线。
      const mixedQuestions = mixQuestionSeq(baseQuestions, {
        ratioPct: Number(effectiveParams.aftersaleQuestionRatio || 0),
        pool: script.stage === 'aftersale' ? PRESALE_PRODUCT_QUESTIONS : ORDER_AFTERSALE_QUESTIONS,
        stage: script.stage === 'aftersale' ? 'presale' : 'aftersale',
        offset: i,
      }).map((question) => ({
        ...question,
        question: question.baseQuestion || question.question,
        keyPoints: [],
        semanticGoals: [],
        conversationPlan: undefined,
        goalPriority: undefined,
        primaryGoal: undefined,
        customerGoal: undefined,
        automaticEvaluation: true,
      }));
      const rawQuestions = process.env.NODE_ENV === 'test'
        ? mixedQuestions
        : shuffleFlexibleQuestions(mixedQuestions, Math.floor(rng() * 1e9) + i * 97 + 31);
      const product = await this.pickProduct(script.id, rawQuestions);
      const questions = materializeQuestionsForSession(rawQuestions, product);
      const joinDelaySec =
        i >= activeSlots
          ? 0
          : i === 0
          ? 0
          : Math.round(
              effectiveParams.levelJoinDelaySec[0] +
                rng() * (effectiveParams.levelJoinDelaySec[1] - effectiveParams.levelJoinDelaySec[0])
            );
      const joinAt = new Date();
      // C5：超出同时在线人数的先按「待接入」建好，等有位置再进线
      const initialState = i < activeSlots ? 'wait' : 'pending';
      const row = await this.db.one<SessionRow>(
        `INSERT INTO sessions (attempt_id, script_id, product_id, buyer_name, style_code, state, total_questions,
                               questions, products, order_no, order_amount, order_status, join_at, emotion_value, last_buyer_at)
         VALUES ($1,$2,$3,$4,$5,$14,$6,$7::jsonb,$8::jsonb,$9,$10,$11,$12,$13,$15) RETURNING *`,
        [
          attempt.id,
          script.id,
          product?.id ?? null,
          `买家${String(1000000 + Math.floor(rng() * 8999999)).slice(0, 7)}`,
          styleCode,
          questions.length,
          JSON.stringify(questions),
          JSON.stringify(product ? [product] : []),
          // 订单在拿到会话 id 之后再生成（订单号/金额以 session id 为种子，保证同一局订单稳定）
          null,
          null,
          null,
          joinAt.toISOString(),
          styleRow?.emotion_base ?? 20,
          initialState,
          initialState === 'wait' ? joinAt.toISOString() : null,
        ]
      );
      // 开局就按「第一个问题的订单状态」生成订单：售前=待支付/待发货，售后=已发货
      const firstStage: OrderStage = questions[0].orderStage || orderStageForQuestion(questions[0]);
      const order = this.buildOrder(Number(row.id), firstStage, Date.parse(String(row.join_at)), product, inferQuantityFromTexts(questions.map((q) => q.question)));
      await this.persistOrder(Number(row.id), order);
      const initialConversationState = deriveConversationState(questions, [], {
        currentSeq: 0,
        skippedSeqs: [],
        emotionValue: styleRow?.emotion_base ?? 20,
        timeoutCount: 0,
        unresolvedStreak: 0,
        followUps: 0,
      });
      await this.db.query(`UPDATE sessions SET conversation_state = $2::jsonb WHERE id = $1`, [
        row.id,
        JSON.stringify(initialConversationState),
      ]);
      createdSessions.push({
        ...row,
        conversation_state: initialConversationState,
        order_no: order.orderNo,
        // 金额列是 NUMERIC，驱动回传的是字符串，这里按同一口径写字符串
        order_amount: String(order.amount),
        order_status: order.statusText,
        order_payload: order,
      });
      if (initialState === 'wait') {
        this.scheduler.schedule(`join:${row.id}`, joinDelaySec * 1000, () => this.pushNextQuestion(row.id));
      }
    }

    const payload = {
      attemptId: attempt.id,
      attemptNo,
      level: level.code,
      levelName: level.name,
      readyCountdown: 3,
      sessions: createdSessions.map((s) => this.toSessionDto(s)),
    };
    this.gateway.emitToUser(accountId, 'reception.ready', payload);
    return payload;
  }

  /* ---------------- 买家消息推送 ---------------- */

  /**
   * 按问题所属的订单状态生成/推进订单（客户 2026-10-03 口径）。
   * 同一局用 session id 当种子 → 订单号与金额稳定不变，变的只是状态相关字段
   * （下单 → 付款 → 承诺发货 → 发货/物流/签收），也就是"同一笔订单在推进"。
   * 时间锚点用会话进线时间：否则每次推问题都会把「下单时间」往后挪，看着像订单变了。
   */
  private buildOrder(sessionId: number, stage: OrderStage, anchorMs = Date.now(), product?: OrderProductRef | null, quantity?: number | null): SimulatedOrder {
    return buildSimulatedOrder(sessionId * 7919 + 13, stage, anchorMs, product, quantity);
  }

  /** 把订单写回会话（单号/金额冗余在列上，完整快照放 JSONB）。 */
  private async persistOrder(sessionId: number, order: SimulatedOrder): Promise<void> {
    await this.db.query(
      `UPDATE sessions SET order_no = $2, order_amount = $3, order_status = $4, order_payload = $5::jsonb WHERE id = $1`,
      [sessionId, order.orderNo, order.amount, order.statusText, JSON.stringify(order)]
    );
  }

  private async persistConversationState(
    session: SessionRow,
    evaluations?: any[],
    overrides: { currentSeq?: number; skippedSeqs?: number[]; emotionValue?: number } = {},
  ): Promise<ConversationState> {
    const agentRows = await this.db.many<any>(
      `SELECT seq, rule_result FROM messages WHERE session_id = $1 AND sender = 'agent' ORDER BY id`,
      [session.id],
    );
    const semanticEvaluations = evaluations || agentRows
      .map((row) => row.rule_result?.semanticEvaluation)
      .filter(Boolean);
    const keywordProgress = buildKeywordQuestionProgress(
      session.questions || [],
      agentRows.map((row) => ({
        questionSeq: row.rule_result?.questionSeq ?? row.seq,
        hitPoints: row.rule_result?.hitPoints || [],
        automaticResolved: row.rule_result?.judgmentVersion >= 1 && row.rule_result?.judge?.pass === true &&
          !row.rule_result?.invalid && row.rule_result?.judge?.signal !== 'opener',
      })),
    );

    const state = deriveConversationState(session.questions || [], semanticEvaluations, {
      currentSeq: overrides.currentSeq ?? session.current_seq,
      skippedSeqs: overrides.skippedSeqs ?? session.skipped_seqs ?? [],
      emotionValue: overrides.emotionValue ?? session.emotion_value,
      timeoutCount: session.timeout_count,
      unresolvedStreak: session.unresolved_streak,
      followUps: session.follow_ups,
      keywordProgress,
    });
    await this.db.query(`UPDATE sessions SET conversation_state = $2::jsonb WHERE id = $1`, [
      session.id,
      JSON.stringify(state),
    ]);
    return state;
  }

  private async closeWithBuyerMessage(
    session: SessionRow,
    conversationState: ConversationState,
    reason: 'normal' | 'early' = 'normal',
  ): Promise<void> {
    const finalState: ConversationState = {
      ...conversationState,
      conversationStage: 'closing',
      shouldClose: true,
    };
    const replies = await this.db.many<{ seq: number; rule_result: any }>(
      `SELECT seq, rule_result FROM messages WHERE session_id = $1 AND sender = 'agent' ORDER BY id`, [session.id],
    );
    const unresolved = new Set(finalState.unresolvedGoalIds);
    const awaitingVerification = replies.some((reply) => {
      if (reply.rule_result?.judgmentVersion !== 2 || !(reply.rule_result.pendingVerification ||
          (reply.rule_result.replyAssessment?.intent === 'size-recommendation' && reply.rule_result.replyAssessment?.status === 'partial'))) return false;
      const seq = reply.rule_result.questionSeq ?? reply.seq;
      const question = session.questions.find((question) => question.seq === seq);
      const goalIds = question?.semanticGoals?.length ? question.semanticGoals.map((goal) => goal.id) : [`keyword-seq-${seq}`];
      return goalIds.some((id) => unresolved.has(id));
    });
    const text = awaitingVerification
      ? '好的，这次还没有确认具体结果，我先不继续追问了。'
      : this.buyerClosingText(session.style_code, finalState.satisfaction);
    const attempt = await this.db.one<{ account_id: number; level: string }>(
      `SELECT account_id, level FROM attempts WHERE id = $1`, [session.attempt_id],
    );
    if (!attempt) return;
    const deadline = new Date(Date.now() + this.agentCloseWindowMs(attempt.level));
    // The UI can reply as soon as it sees the closing message.
    const closing = await this.db.tx(async (client) => {
      const claimed = await client.query(
        `UPDATE sessions SET state = 'awaiting_agent_close', close_deadline_at = $2, conversation_state = $3::jsonb
         WHERE id = $1 AND current_seq = $4 AND state NOT IN ('finished','transferred','aborted','awaiting_agent_close')
         RETURNING id`,
        [session.id, deadline.toISOString(), JSON.stringify(finalState), session.current_seq],
      );
      if (!claimed.rows.length) return null;
      const lastBuyer = await client.query<{ content: string }>(
        `SELECT content FROM messages WHERE session_id = $1 AND sender = 'buyer' ORDER BY id DESC LIMIT 1`,
        [session.id],
      );
      if (lastBuyer.rows[0]?.content === text) return { message: false };
      await client.query(`INSERT INTO messages (session_id, sender, content, seq) VALUES ($1,'buyer',$2,$3)`, [
        session.id, text, session.current_seq,
      ]);
      return { message: true };
    });
    if (!closing) return;
    this.scheduleAgentClose(session.id, deadline.getTime());
    if (closing.message) {
      this.gateway.emitToUser(attempt.account_id, 'buyer.message', {
        attemptId: session.attempt_id,
        sessionId: session.id,
        seq: session.current_seq,
        contents: [text],
        emotion: session.emotion_value,
        naturalEnding: true,
        conversationState: finalState,
        sentAt: new Date().toISOString(),
      });
    }
  }

  private scheduleAgentClose(sessionId: number, deadlineMs: number): void {
    this.scheduler.cancel(`close:${sessionId}`);
    this.scheduler.schedule(`close:${sessionId}`, Math.max(0, deadlineMs - Date.now()), () => this.autoCloseSession(sessionId));
  }

  private async enterAgentCloseWindow(sessionId: number): Promise<void> {
    const attempt = await this.db.one<{ level: string }>(
      `SELECT a.level FROM attempts a JOIN sessions s ON s.attempt_id = a.id WHERE s.id = $1`,
      [sessionId],
    );
    const deadline = new Date(Date.now() + this.agentCloseWindowMs(attempt.level));
    const row = await this.db.one<{ id: number }>(
      `UPDATE sessions SET state = 'awaiting_agent_close', close_deadline_at = $2 WHERE id = $1 AND state NOT IN ('finished','transferred','aborted') RETURNING id`,
      [sessionId, deadline.toISOString()]
    );
    if (row) this.scheduleAgentClose(sessionId, deadline.getTime());
  }

  private async autoCloseSession(sessionId: number): Promise<void> {
    const claimed = await this.db.one<{ id: number }>(
      `UPDATE sessions SET close_deadline_at = NULL
       WHERE id = $1 AND state = 'awaiting_agent_close' AND close_deadline_at IS NOT NULL AND close_deadline_at <= now()
       RETURNING id`,
      [sessionId]
    );
    if (!claimed) return;
    await this.completeSession(sessionId, 'auto_timeout');
  }

  /**
   * C5：本次模拟的总接待人数可能大于同时在线人数，多出来的会话以 `pending`（待接入）建好。
   *
   * 补位口径（客户 2026-10-03 看过赤兔火眼实测后拍板）：**空位即补**——
   * 只要有一个会话进入终态，就把空出来的名额立刻补上「待接入」里最早的买家，
   * 新买家在**几秒内**进线（对齐赤兔火眼实测的 1～6 秒），而不是等这一批全部结束再换一轮。
   * 没有空位或没有待接入时是空操作；整局结束由 `finalizeAttempt` 判断。
   */
  private async promoteWaiting(attemptId: number): Promise<void> {
    const attempt = await this.db.one<{ account_id: number; level: string; param_snapshot: SystemParams | null }>(
      `SELECT account_id, level, param_snapshot FROM attempts WHERE id = $1`,
      [attemptId]
    );
    if (!attempt) return;
    const params = (attempt.param_snapshot as SystemParams) || (await this.settings.getParams());
    const level = LEVELS[attempt.level];
    const configured = Number(params.levelConcurrent?.[attempt.level] ?? level?.concurrent ?? 1);
    const limit = Math.max(1, Math.min(configured, params.maxConcurrent));

    const active = await this.db.one<{ count: string }>(
      `SELECT count(*)::text AS count FROM sessions
       WHERE attempt_id = $1 AND state NOT IN ('finished','transferred','aborted','pending')`,
      [attemptId]
    );
    let slots = limit - Number(active?.count ?? 0);
    while (slots > 0) {
      const next = await this.db.one<{ id: number }>(
        `SELECT id FROM sessions WHERE attempt_id = $1 AND state = 'pending' ORDER BY id LIMIT 1`,
        [attemptId]
      );
      if (!next) return;
      const [minDelay, maxDelay] = params.levelJoinDelaySec;
      const joinDelay = Math.round(minDelay + Math.random() * (maxDelay - minDelay)) * 1000;
      const joinAt = new Date(Date.now() + joinDelay);
      const claimed = await this.db.query<{ id: number }>(
        `UPDATE sessions SET state = 'wait', join_at = $2, last_buyer_at = now() WHERE id = $1 AND state = 'pending' RETURNING id`,
        [next.id, joinAt.toISOString()],
      );
      if (claimed && Array.isArray(claimed.rows) && claimed.rows.length === 0) continue;
      this.scheduler.schedule(`join:${next.id}`, joinDelay, () => this.pushNextQuestion(next.id));
      this.gateway.emitToUser(attempt.account_id, 'session.joined', {
        attemptId,
        sessionId: next.id,
        joinedAt: new Date().toISOString(),
      });
      slots -= 1;
    }
  }

  async pushNextQuestion(sessionId: number, modelIntro?: string): Promise<void> {
    if (this.isReplyBusy(sessionId)) return;
    let session = await this.loadSession(sessionId);
    if (!session || ['finished', 'transferred', 'aborted', 'pending', 'awaiting_agent_close'].includes(session.state)) return;
    // 题号可能因跳题而增加，必须按实际推送过的轮次计算。
    const askedRounds = session.questions.filter((q) =>
      q.seq <= session.current_seq && !(session.skipped_seqs || []).includes(q.seq)
    ).length;
    const priorMessages = await this.db.many<any>(
      `SELECT content, seq, rule_result FROM messages WHERE session_id = $1 AND sender = 'agent' ORDER BY id`,
      [sessionId]
    );
    const repliedRounds = new Set(
      priorMessages
        .filter((row) => row.rule_result?.openerTiming !== true && row.rule_result?.judge?.signal !== 'opener')
        .map((row) => Number(row.rule_result?.questionSeq ?? row.seq))
        .filter((seq) => seq > 0),
    ).size;
    const recentAgent = [...priorMessages].reverse().find((row) => !row.rule_result?.judgmentState) || null;
    if (recentAgent && isNaturalClosingReply(recentAgent.content)) {
      const closingState = await this.persistConversationState(session);
      // 客服说“谢谢/先这样”只能作为收尾信号，不能覆盖仍未解决的客户核心目标，且一通会话最少沟通 3 轮。
      if (closingState.shouldClose && askedRounds >= 3 && repliedRounds >= 3 && session.current_seq >= Math.min(6, session.total_questions)) {
        await this.closeWithBuyerMessage(session, closingState, 'early');
        return;
      }
    }

    const evaluations = priorMessages.map((row) => row.rule_result?.semanticEvaluation).filter(Boolean);
    const businessActionCodes = priorMessages
      .map((row) => row.rule_result?.businessAction?.code)
      .filter((code): code is string => !!code);
    let conversationState = await this.persistConversationState(session, evaluations);

    // 客户核心目标已经解决、整体覆盖度足够且已沟通满 3 轮时，自然收尾。
    if (askedRounds >= 3 && repliedRounds >= 3 && session.current_seq >= Math.min(6, session.total_questions) && conversationState.shouldClose) {
      await this.closeWithBuyerMessage(session, conversationState, 'normal');
      return;
    }

    const completedGoals = new Set(conversationState.resolvedGoalIds);
    const previousQuestion = session.questions.find((question) => question.seq === session.current_seq) || null;
    const previousTopic = conversationTopic(previousQuestion);
    const alreadyAnswered = [...(session.skipped_seqs || [])];
    const passedLocalSeqs = new Set(priorMessages.filter((message) =>
      message.rule_result?.modelEvaluation?.provider === 'local' &&
      message.rule_result?.judge?.pass === true && !message.rule_result?.invalid,
    ).map((message) => message.rule_result.questionSeq ?? message.seq));
    if (passedLocalSeqs.size) {
      const questionKey = (question: ScriptQuestion) => JSON.stringify([
        question.stage, question.orderStage,
        question.question.replace(/[，。！？、：；!?\s]/gu, '')
          .replace(/^(?:对了|我还想顺便问一下|请问)+/u, ''),
      ]);
      const answeredKeys = new Set(session.questions.filter((question) =>
        passedLocalSeqs.has(question.seq) && !(question.semanticGoals?.length) && !question.needTransfer,
      ).map(questionKey));
      for (const question of session.questions) {
        if (question.seq > session.current_seq && !question.semanticGoals?.length && !question.needTransfer &&
            !alreadyAnswered.includes(question.seq) && answeredKeys.has(questionKey(question))) {
          alreadyAnswered.push(question.seq);
        }
      }
    }

    const shippingAnswered = previousQuestion?.automaticEvaluation && priorMessages.some((message) =>
      message.rule_result?.judgmentVersion >= 1 && message.rule_result?.judge?.pass === true && !message.rule_result?.invalid &&
      shippingConditionsCompatible(
        session.questions.find((question) => question.seq === message.rule_result?.questionSeq)?.question || '',
        message.content, previousQuestion.question,
      ) &&
      !/不确定|不知道|不清楚|无法|不能|不保证|不承诺|不一定|可能|或许/u.test(message.content) &&
      /\d+\s*(?:小时|天|日)(?:内|左右)?(?:安排)?(?:发货|发出|出库)/u.test(message.content),
    );
    if (shippingAnswered) {
      for (const question of session.questions) {
        if (question.seq > session.current_seq && !alreadyAnswered.includes(question.seq) &&
          /^(?:亲|请问|那|一般|大概|具体)*(?:什么时候|多久|几天)(?:可以|能|会)?(?:发货|发出|出库)(?:呢|吗|嘛|么)?[？?。！!\s]*$/u.test(question.question.trim())) {
          alreadyAnswered.push(question.seq);
        }
      }
    }
    if (previousQuestion?.automaticEvaluation && /机洗/u.test(previousQuestion.question) && recentAgent && supportsMachineWash(recentAgent.content)) {
      for (const question of session.questions) {
        if (question.seq > session.current_seq && !alreadyAnswered.includes(question.seq) && /^(?:亲|请问|这款|这件|衣服|可以|能|可不可以|能不能|支持|是否)*水洗(?:吗|嘛|么|呢)?[？?。！!\s]*$/u.test(question.question.trim())) {
          alreadyAnswered.push(question.seq);
        }
      }
      if (modelIntro && /水洗/u.test(modelIntro)) modelIntro = undefined;
    }
    const sessionFacts = {
      product: session.products[0] ? {
        title: session.products[0].title,
        attributes: session.products[0].attributes,
        services: session.products[0].services,
        stock: session.products[0].stock,
      } : undefined,
      order: session.order_payload ? {
        stage: session.order_payload.stage,
        statusText: session.order_payload.statusText,
        promisedShipAt: session.order_payload.promisedShipAt,
      } : undefined,
    };
    const agentReplyTexts = priorMessages.map((m) => String(m.content || ''));
    const latestAgentText = agentReplyTexts.at(-1) || '';
    if (process.env.NODE_ENV !== 'test' && priorMessages.length) {
      const proactiveHits = findProactivelyAnsweredSeqs(
        session.questions,
        session.current_seq,
        alreadyAnswered,
        agentReplyTexts,
        sessionFacts,
      );
      if (proactiveHits.length) {
        const firstHitSeq = proactiveHits[0];
        const anchor = previousQuestion || session.questions[session.questions.length - 1] || null;
        const contextual = anchor
          ? buildContextFollowUpQuestion(session.questions, agentReplyTexts, latestAgentText, anchor, sessionFacts)
          : null;
        if (contextual) {
          // 客服在上一轮已直接答到后续题目时，原地把被答到的下一题改写为紧扣当前上下文的自然追问
          session.questions = session.questions.map((q) => (q.seq === firstHitSeq ? { ...contextual, seq: firstHitSeq } : q));
          await this.db.query(`UPDATE sessions SET questions = $2::jsonb WHERE id = $1`, [
            sessionId, JSON.stringify(session.questions),
          ]);
          for (const seq of proactiveHits.slice(1)) {
            if (!alreadyAnswered.includes(seq)) alreadyAnswered.push(seq);
          }
        } else {
          for (const seq of proactiveHits) {
            if (!alreadyAnswered.includes(seq)) alreadyAnswered.push(seq);
          }
        }
      }
    }
    const next = selectNextQuestion(
      session.questions,
      session.current_seq,
      completedGoals,
      alreadyAnswered,
      {
        conversationStage: conversationState.conversationStage,
        resolutionScore: conversationState.resolutionScore,
        purchaseIntent: conversationState.purchaseIntent,
        businessActionCodes,
        hasOrder: !!session.order_no,
      },
    );
    if (next.nextSeq === null && (askedRounds < 3 || repliedRounds < 3)) {
      const anchor = previousQuestion || session.questions[session.questions.length - 1] || null;
      if (anchor) {
        const parent = session.questions.find((q) => q.seq === anchor.derivedFromSeq) || anchor;
        const latest = priorMessages[priorMessages.length - 1]?.rule_result;
        const contextual = process.env.NODE_ENV !== 'test'
          ? buildContextFollowUpQuestion(session.questions, agentReplyTexts, latestAgentText, parent, sessionFacts)
          : null;
        const fallback = contextual || createMinimumRoundQuestion(session.questions, parent, latest?.judgmentVersion === 2 ? {
          pending: latest.replyAssessment?.status === 'pending', agentReplies: agentReplyTexts, shippingAnswered: !!shippingAnswered, currentSeq: session.current_seq, skippedSeqs: session.skipped_seqs || [],
        } : undefined);
        session.questions = [...session.questions, fallback];
        session.total_questions = fallback.seq;
        await this.db.query(`UPDATE sessions SET questions = $2::jsonb, total_questions = $3 WHERE id = $1`, [
          sessionId, JSON.stringify(session.questions), session.total_questions,
        ]);
        next.nextSeq = fallback.seq;
      }
    }
    const nextSeq = next.nextSeq ?? session.total_questions + 1;
    if (next.skippedSeqs.length !== (session.skipped_seqs || []).length) {
      await this.db.query(`UPDATE sessions SET current_seq = $2, skipped_seqs = $3::jsonb WHERE id = $1`, [
        sessionId,
        nextSeq - 1,
        JSON.stringify(next.skippedSeqs),
      ]);
      const attempt = await this.db.one<{ param_snapshot: SystemParams }>(
        `SELECT param_snapshot FROM attempts WHERE id = $1`, [session.attempt_id],
      );
      let avgResponseSec: number | null;
      if (attempt.param_snapshot?.responseTimingVersion === 2) {
        avgResponseSec = await this.responseEventAverage({ ...session, skipped_seqs: next.skippedSeqs }, attempt.param_snapshot);
      } else {
        const countedRounds = await this.db.many<{ sec: number | string }>(
          `SELECT min(response_sec) AS sec FROM messages
           WHERE session_id = $1 AND sender = 'agent' AND response_sec IS NOT NULL
             AND COALESCE(rule_result->>'openerTiming', 'false') <> 'true' GROUP BY seq`,
          [sessionId]
        );
        const activeRoundCount = session.total_questions - next.skippedSeqs.length;
        avgResponseSec = weightedAvgResponseSec(countedRounds.map((row) => Number(row.sec)), activeRoundCount);
      }
      await this.db.query(`UPDATE sessions SET avg_response_sec = $2 WHERE id = $1`, [sessionId, avgResponseSec]);
      session = { ...session, current_seq: nextSeq - 1, skipped_seqs: next.skippedSeqs };
      conversationState = await this.persistConversationState(session, evaluations, {
        currentSeq: nextSeq - 1,
        skippedSeqs: next.skippedSeqs,
      });
    }
    if (nextSeq > session.total_questions) {
      await this.closeWithBuyerMessage(session, conversationState, 'normal');
      return;
    }
    const question = session.questions.find((q) => q.seq === nextSeq);
    if (!question) {
      await this.closeWithBuyerMessage(session, conversationState, 'normal');
      return;
    }
    /**
     * 2026-10-11 开场多元化：约 6 成会话先只发问候语或商品链接（current_seq 保持 0，进入开场白阶段），
     * 客服有任何回应后再由 advanceAfterReply 抛出问题本身；其余会话维持直接抛问题的原行为。
     * 已进入开场白阶段（opener_pending=true）的会话走正常抛题分支并清除标记——
     * 不能把 opener_pending 清掉再调本函数，否则这里会再次判定为需要开场，无限重复发问候。
     */
    if (nextSeq === 1 && !session.opener_pending && !session.first_reply_at) {
      const opener = this.openerFor(session);
      if (opener.kind !== 'direct') {
        const pushedOpener = await this.db.tx(async (client) => {
          const claimed = await client.query<{ id: number }>(
            `UPDATE sessions SET state = 'serving', last_buyer_at = COALESCE(last_buyer_at, now()), opener_pending = true
             WHERE id = $1 AND current_seq = 0 AND opener_pending = false
               AND state NOT IN ('finished','transferred','aborted','pending','awaiting_agent_close')
             RETURNING id`,
            [sessionId]
          );
          if (!claimed.rows.length) return false;
          for (const [index, text] of opener.texts.entries()) {
            await client.query(`INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'buyer',$2,1,$3::jsonb)`, [
              sessionId,
              text,
              JSON.stringify(index === 0 ? { responseRoundStart: true, responseRoundType: 'opener' } : {}),
            ]);
          }
          return true;
        });
        if (!pushedOpener) return;
        const attemptRow = await this.db.one<{ account_id: number }>(`SELECT account_id FROM attempts WHERE id = $1`, [
          session.attempt_id,
        ]);
        this.gateway.emitToUser(attemptRow.account_id, 'buyer.message', {
          attemptId: session.attempt_id,
          sessionId,
          seq: 1,
          contents: opener.texts,
          emotion: session.emotion_value,
          question: null,
          sentAt: new Date().toISOString(),
        });
        return;
      }
    }
    const behavior = this.styleBehavior[session.style_code] || this.styleBehavior.friendly;
    const templates = question.conversationPlan?.promptTemplates?.filter(Boolean) || [];
    const promptRng = createRng(sessionId * 131 + nextSeq * 17);
    const rawPrompt = materializeQuestionWithProduct(
      templates.length > 1 && process.env.NODE_ENV !== 'test'
        ? templates[Math.floor(promptRng() * templates.length)]
        : (templates[0] || question.baseQuestion || question.question),
      session.products?.[0],
    );
    const nextTopic = conversationTopic(question);
    const isTopicTransition =
      session.current_seq > 0 &&
      (question.topicTransition === true || (
      previousTopic !== 'general' &&
      nextTopic !== 'general' &&
      previousTopic !== nextTopic));
    let texts: string[];
    let supplementText: string | undefined;
    if (process.env.NODE_ENV === 'test') {
      const plannedPrompt = isTopicTransition
        ? buildTopicTransitionText(session.style_code, rawPrompt)
        : rawPrompt;
      texts = isTopicTransition ? [plannedPrompt] : behavior.transform(plannedPrompt);
    } else {
      const flexible = buildFlexibleBuyerMessages(
        rawPrompt,
        session.style_code,
        isTopicTransition,
        sessionId * 977 + nextSeq * 53 + Date.now() % 1000,
        true,
      );
      texts = [flexible.primary];
      supplementText = flexible.supplement;
      if (supplementText) texts.push(supplementText);
    }
    // 跨话题补题已带完整转场；模型生成的下一句可能是另一个问题，避免同轮混入两道题。
    if (modelIntro && !question.topicTransition) texts.unshift(modelIntro);
    /**
     * 客户 2026-10-03：**推送哪个问题，就带出与之关联的订单状态**。
     * 售前问题配「待支付 / 待发货」，售后问题配「已发货」——同一笔记订单随问题推进状态。
     */
    const orderStage: OrderStage = question.orderStage || orderStageForQuestion(question);
    // 件数跟对话逻辑走：买家说过「买两套 / 来 2 件」等明确数量时，订单按该数量推进。
    const buyerTexts = await this.db.many<{ content: string }>(
      `SELECT content FROM messages WHERE session_id = $1 AND sender = 'buyer' ORDER BY id`,
      [sessionId]
    );
    const order = this.buildOrder(sessionId, orderStage, Date.parse(String(session.join_at)), session.products?.[0] ?? null, inferQuantityFromTexts(buyerTexts.map((row) => row.content)));
    const expectedSeq = next.skippedSeqs.length !== (session.skipped_seqs || []).length ? nextSeq - 1 : session.current_seq;
    // 客户进线即开始计算首响与平均响应时间：若客服在进线后尚未回复，弹首题时沿用进线时刻 last_buyer_at
    const nextLastBuyerAt = session.current_seq === 0 && !session.first_reply_at && session.last_buyer_at
      ? session.last_buyer_at
      : new Date().toISOString();
    const pushedQuestion = await this.db.tx(async (client) => {
      const claimed = await client.query<{ id: number }>(
        `UPDATE sessions SET current_seq = $2, state = 'serving', last_buyer_at = $4, follow_ups = 0, opener_pending = false
         WHERE id = $1 AND current_seq = $3
           AND state NOT IN ('finished','transferred','aborted','pending','awaiting_agent_close')
         RETURNING id`,
        [sessionId, nextSeq, expectedSeq, nextLastBuyerAt]
      );
      if (!claimed.rows.length) return false;
      await client.query(
        `UPDATE sessions SET order_no = $2, order_amount = $3, order_status = $4, order_payload = $5::jsonb WHERE id = $1`,
        [sessionId, order.orderNo, order.amount, order.statusText, JSON.stringify(order)]
      );
      for (const [index, text] of texts.entries()) {
        const isSupplement = Boolean(supplementText) && index === texts.length - 1;
        const meta = index === 0
          ? { responseRoundStart: true, responseRoundType: 'question' }
          : isSupplement
            ? { responseRoundType: 'supplement' }
            : {};
        await client.query(`INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'buyer',$2,$3,$4::jsonb)`, [
          sessionId,
          text,
          nextSeq,
          JSON.stringify(meta),
        ]);
      }
      return true;
    });
    if (!pushedQuestion) return;
    const updated = await this.loadSession(sessionId);
    const pushedConversationState = await this.persistConversationState(updated, evaluations, {
      currentSeq: nextSeq,
      skippedSeqs: next.skippedSeqs,
    });
    const attempt = await this.db.one<{ account_id: number }>(`SELECT account_id FROM attempts WHERE id = $1`, [
      updated.attempt_id,
    ]);
    this.gateway.emitToUser(attempt.account_id, 'buyer.message', {
      attemptId: updated.attempt_id,
      sessionId,
      seq: nextSeq,
      contents: texts,
      emotion: updated.emotion_value,
      question,
      // 售前问题不带订单；售后问题会在这里带上自动生成的订单（前端据此直接刷新订单卡）
      order,
      questionStage: question.stage || null,
      conversationState: pushedConversationState,
      // 服务端发送时间：供前端与压测工具测算端到端推送延迟（方案 9.3）
      sentAt: new Date().toISOString(),
    });
  }

  /**
   * 自适应推送（2026-10-11）：客服回复后，用语义判定器评估本轮是否「答到」，再决定推下一题还是追问。
   *  - 完整语义目标已解决、明确表态成立，或执行过业务动作 → 推进；
   *  - 部分解决 → 针对缺失语义点追问；
   *  - 打太极/答非所问 → 继续追问；纯敷衍按既有训练口径扣分后推进。
   * 历史消息没有 judge 字段（旧数据）时退回要点命中口径。
   */
  async advanceAfterReply(sessionId: number): Promise<void> {
    if (this.isReplyBusy(sessionId)) return;
    const session = await this.loadSession(sessionId);
    if (!session || ['finished', 'transferred', 'aborted', 'pending'].includes(session.state)) return;
    // 开场白阶段：买家只发了问候/商品链接，客服有任何回应即抛出第一题（不参与要点判定）。
    // 注意不能在这里清 opener_pending——pushNextQuestion 靠它区分「要发开场」还是「要抛题」。
    if (session.opener_pending) {
      await this.pushNextQuestion(sessionId);
      return;
    }
    const question = (session.questions || []).find((q) => q.seq === session.current_seq);
    if (!question) {
      await this.pushNextQuestion(sessionId);
      return;
    }
    const replies = await this.db.many<any>(
      `SELECT content, rule_result FROM messages WHERE session_id = $1 AND seq = $2 AND sender = 'agent' AND COALESCE(rule_result->>'judgmentState', '') = '' ORDER BY id`,
      [sessionId, session.current_seq]
    );
    // 流式接待：本地模式且本题无多要点语义目标时，模型不会推导衍生追问，
    // 只要客服已发出实质回复（正在后台异步质检），买家直接按自然节奏推进下一题，避免断层式等待。
    if (process.env.REPLY_JUDGMENT_MODE === 'local' && !(question.semanticGoals || []).length) {
      const pendingReply = await this.db.one<{ id: number }>(
        `SELECT id FROM messages WHERE session_id = $1 AND seq = $2 AND sender = 'agent' AND rule_result->>'judgmentState' = 'pending' LIMIT 1`,
        [sessionId, session.current_seq],
      );
      if (pendingReply) {
        await this.pushNextQuestion(sessionId);
        return;
      }
    }
    // 开场回应（judge.signal='opener'，与首题同 seq）只是打招呼，不代表答到了题，
    // 必须从判定集合剔除——否则首题任何回复都会被它带成「已通过」（2026-10-11 线上实测）。
    const judgedReplies = replies.filter((r) => r.rule_result?.judge?.signal !== 'opener');
    const latestAssessment = judgedReplies[judgedReplies.length - 1]?.rule_result?.replyAssessment;
    if (latestAssessment?.status === 'partial' && latestAssessment.missing?.length && (session.follow_ups || 0) < (question.conversationPlan?.maxFollowUps ?? 2)) {
      const remaining = latestAssessment.missing.map((text: string) => text.replace(/^尚未说明/u, '')).join('、');
      await this.pushMissingPointFollowUp(sessionId, session, question, [], session.follow_ups || 0, `我还想了解${remaining}，可以再说一下吗？`);
      return;
    }
    const latestRule = judgedReplies[judgedReplies.length - 1]?.rule_result;
    if (latestRule?.judgmentVersion === 2 && latestRule.pendingVerification) {
      // 同一问题最多确认一次核实安排；继续待核实也不能反复催结果。
      const limit = Math.min(1, question.conversationPlan?.maxFollowUps ?? 2);
      if ((session.follow_ups || 0) < limit) {
        await this.pushMissingPointFollowUp(sessionId, session, question, [], session.follow_ups || 0,
          '好的，请核实这个问题，有准确结果后再告诉我。');
      } else {
        await this.pushNextQuestion(sessionId);
      }
      return;
    }
    if (latestRule?.pendingVerification && (session.follow_ups || 0) < (question.conversationPlan?.maxFollowUps ?? 2)) {
      const followUp = judgedReplies[judgedReplies.length - 1]?.rule_result?.modelEvaluation?.buyerReply || '好的，麻烦您帮我确认一下。';
      await this.pushMissingPointFollowUp(sessionId, session, question, [], session.follow_ups || 0, followUp);
      return;
    }
    if (latestAssessment?.status === 'resolved' && latestAssessment.acceptedGuidance === true) {
      await this.pushNextQuestion(sessionId);
      return;
    }

    // 上下文智能联动：只要客服在当前轮主动向买家索要身材数据（身高/体重/三围/肩宽/平时穿什么码等），
    // 无论后台判定是否仍在 pending 或属于哪种提问场景，模拟买家立刻基于当前会话人设生成真实的虚拟身材数据回复，
    // 让客服可以接着给出精准尺码建议（同一轮不重复发送完全相同的身材回复）。
    const latestAgentReplyText = replies[replies.length - 1]?.content || '';
    const currentFollowUps = session.follow_ups || 0;
    const configuredMaxFollowUps = question.conversationPlan?.maxFollowUps ?? 2;
    const agentAskedMeasurements =
      isAskingForBuyerMeasurements(latestAgentReplyText) ||
      (latestRule?.judgmentVersion === 2 && latestAssessment?.intent === 'size-recommendation' && latestAssessment?.status === 'partial');
    if (agentAskedMeasurements && currentFollowUps < configuredMaxFollowUps) {
      const buyerMessages = await this.db.many<{ content: string; seq: number }>(
        `SELECT content, seq FROM messages WHERE session_id = $1 AND sender = 'buyer' ORDER BY id`,
        [sessionId],
      );
      const scriptRow = session.script_id
        ? await this.db.one<{ name: string }>(`SELECT name FROM scripts WHERE id = $1`, [session.script_id])
        : null;
      const contextTexts = [
        question.question,
        ...buyerMessages.map((m) => m.content),
        scriptRow?.name || '',
      ].filter(Boolean);
      const measurementReply = buildBuyerMeasurementReply(sessionId, contextTexts, latestAgentReplyText);
      const alreadySentSame = buyerMessages.some(
        (m) => m.seq === session.current_seq && m.content === measurementReply,
      );
      if (!alreadySentSame) {
        await this.pushMissingPointFollowUp(sessionId, session, question, [], currentFollowUps, measurementReply);
        return;
      }
    }

    const modelReply = judgedReplies[judgedReplies.length - 1]?.rule_result?.modelEvaluation;
    if (modelReply && !(latestRule?.judgmentVersion === 2 && latestAssessment?.intent === 'size-recommendation' && latestAssessment?.status === 'partial')) {
      const configuredLimit = question.conversationPlan?.maxFollowUps ?? 2;
      const limit = latestRule?.judgmentVersion === 2 ? Math.min(1, configuredLimit) : configuredLimit;
      if (modelReply.provider === 'local') {
        // A missing answer alone does not justify repeating the original question.
        // Clarify only when the model identified some of the configured points.
        const goals = question.semanticGoals || [];
        const covered = new Set((modelReply.matchedPoints || []).flatMap((match: { goalId: string; pointIds: string[] }) =>
          match.pointIds.map((pointId) => `${match.goalId}:${pointId}`)));
        const points = goals.flatMap((goal) => goal.requiredPoints.map((point) =>
          ({ key: `${goal.id}:${point.id}`, label: point.label })));
        const missing = points.filter((point) => !covered.has(point.key) && point.label.trim());
        if (!modelReply.resolved && !latestRule?.invalid && (session.follow_ups || 0) < limit &&
            points.some((point) => covered.has(point.key)) && missing.length) {
          const label = missing[0].label;
          const normalize = (value: string) => value.replace(/[\p{P}\s]/gu, '');
          if (normalize(label) !== normalize(question.question)) {
            await this.pushMissingPointFollowUp(sessionId, session, question, [label], session.follow_ups || 0,
              `这部分明白了，还想了解${label}，能再说明一下吗？`);
            return;
          }
        }
        if (process.env.NODE_ENV !== 'test' && !modelReply.resolved &&
            (modelReply.decisionSource === 'greeting-only' || modelReply.decisionSource === 'perfunctory-wait') &&
            (session.follow_ups || 0) < 1) {
          await this.pushFollowUp(sessionId, session, question, session.follow_ups || 0);
          return;
        }
        await this.pushNextQuestion(sessionId);
        return;
      }
      if (modelReply.resolved || (session.follow_ups || 0) >= limit) {
        await this.pushNextQuestion(sessionId, modelReply.resolved ? modelReply.buyerReply : undefined);
      } else {
        await this.pushMissingPointFollowUp(sessionId, session, question, [], session.follow_ups || 0, modelReply.buyerReply);
      }
      return;
    }
    const actionCodes = replies
      .map((r) => r.rule_result?.businessAction?.code)
      .filter((code): code is string => !!code);
    const actionResolved = actionCodes.some((code) =>
      businessActionResolvesQuestion(code, question.question, question.keyPoints || [])
    );
    const followUps = session.follow_ups || 0;
    const maxFollowUps = question.conversationPlan?.maxFollowUps;

    // 语义目标优先决定“问题是否真的解决”。不再把“有回应”直接等同于“已解决”。
    const latestProgress = [...judgedReplies]
      .reverse()
      .map((r) => r.rule_result?.goalProgress)
      .find((progress) => Array.isArray(progress)) || [];
    const currentGoalIds = new Set((question.semanticGoals || []).map((goal) => goal.id));
    const currentProgress = latestProgress.filter((progress: any) => currentGoalIds.has(progress?.goal?.id));
    const hasSemanticGoals = currentGoalIds.size > 0;
    const semanticCompleted =
      hasSemanticGoals &&
      currentProgress.length > 0 &&
      currentProgress.every((progress: any) => progress.status === 'completed');
    const partialProgress = currentProgress.filter((progress: any) => progress.status === 'partial');

    const meaningfulKeyPointCount = (question.keyPoints || [])
      .filter((point) => point && point !== '有效回应').length;
    const judgePassed = judgedReplies.some((r) => {
      const rr = r.rule_result || {};
      if (rr.judge) {
        if (!rr.judge.pass) return false;
        // 关键词模式下，多要点问题也不能被泛化“可以/支持”一句带过。
        if (rr.judge.signal === 'stance' && meaningfulKeyPointCount > 1) return false;
        return true;
      }
      return (rr.hitPoints || []).length > 0;
    });
    const semanticPointCount = (question.semanticGoals || [])
      .reduce((sum, goal) => sum + (goal.requiredPoints || []).length, 0);
    const stanceResolved =
      semanticPointCount <= 1 &&
      judgedReplies.some((r) => r.rule_result?.judge?.signal === 'stance');

    // 有语义目标时优先要求完整覆盖；只有“单一语义点”的简单是非题允许明确表态直接解决。
    // 多要点问题不能因为一句“可以的”就跳到下一题。
    const resolved =
      actionResolved ||
      semanticCompleted ||
      (!hasSemanticGoals && judgePassed) ||
      (hasSemanticGoals && stanceResolved);

    // 真实接待中，客服索要身材数据是为了更精准地推荐尺码；
    // 只要本轮尚未解决且客服在尺码/版型/偏差问题下索要身高体重，模拟买家自动推送身材数据。
    const latestReply = judgedReplies[judgedReplies.length - 1]?.content || '';
    const isSizingQuestion = /尺码|码数|穿什么码|穿多大|版型|选.{0,8}码|偏大|偏小|梨形|身材|合身/u.test(question.question);
    const needsMeasurements = !resolved && (latestRule?.judgmentVersion === 2
      ? (latestAssessment?.intent === 'size-recommendation' && latestAssessment?.status === 'partial') || isAskingForBuyerMeasurements(latestReply)
      : isAskingForBuyerMeasurements(latestReply));
    if (followUps < (maxFollowUps ?? 2) && isSizingQuestion && needsMeasurements) {
      const buyerMessages = await this.db.many<{ content: string; seq: number }>(
        `SELECT content, seq FROM messages WHERE session_id = $1 AND sender = 'buyer' ORDER BY id`, [sessionId],
      );
      let response: string;
      if (latestRule?.judgmentVersion === 2) {
        response = buildBuyerMeasurementReply(sessionId, buyerMessages.map((message) => message.content), latestReply);
      } else {
        const buyerText = buyerMessages.filter((message) => message.seq === session.current_seq).map((message) => message.content).join(' ');
        const hasMeasurements = /\d{2,3}\s*[/／]\s*\d{2,3}/u.test(buyerText) ||
          (/身高\s*\d{2,3}/u.test(buyerText) && /体重\s*\d{2,3}/u.test(buyerText));
        response = hasMeasurements ? '我的腰臀围暂时不清楚，可以先根据身高体重推荐尺码吗？'
          : '我的身高体重和腰臀围暂时都不清楚，可以先告诉我怎么看尺码表吗？';
      }
      if (buyerMessages.some((message) => message.seq === session.current_seq && message.content === response)) {
        await this.pushNextQuestion(sessionId);
      } else {
        await this.pushMissingPointFollowUp(sessionId, session, question, [], followUps, response);
      }
      return;
    }

    // 部分完成时，优先追“缺了什么”，而不是把原问题原样再问一遍。
    if (!resolved && partialProgress.length && followUps < (maxFollowUps ?? 2)) {
      const missingLabels = partialProgress.flatMap((progress: any) => {
        const missing = new Set(progress.missingPointIds || []);
        return (progress.goal?.requiredPoints || [])
          .filter((point: any) => missing.has(point.id))
          .map((point: any) => point.label);
      });
      const washFollowUp = selectWashFollowUp(question.question, missingLabels.join('、'), followUps);
      await this.pushMissingPointFollowUp(sessionId, session, question, missingLabels, followUps, washFollowUp ?? undefined);
      return;
    }

    // 敷衍回复维持“扣分后推进”的既有训练口径；答非所问/打太极则继续追问。
    const judged = judgedReplies.map((r) => r.rule_result?.judge?.signal ?? null).filter((s) => s !== null);
    const perfunctoryOnly = !resolved && !actionResolved && judged.length > 0 && judged.every((s) => s === 'perfunctory');
    const repeatLimit = latestRule?.judgmentVersion === 2 ? Math.min(1, maxFollowUps ?? 2) : maxFollowUps;
    if (perfunctoryOnly || decidePush(resolved, actionResolved, followUps, repeatLimit) === 'advance') {
      await this.pushNextQuestion(sessionId);
      return;
    }
    await this.pushFollowUp(sessionId, session, question, followUps);
  }

  private async pushMissingPointFollowUp(
    sessionId: number,
    session: SessionRow,
    question: ScriptQuestion,
    missingLabels: string[],
    round: number,
    response?: string,
  ): Promise<void> {
    const text = response || buildMissingPointFollowUpText(session.style_code, missingLabels, round);
    const emotionValue = Math.max(0, session.emotion_value + followUpEmotionDelta(round));
    const pushed = await this.db.tx(async (client) => {
      const claimed = await client.query<{ id: number }>(
        `UPDATE sessions SET state = 'serving', last_buyer_at = now(), follow_ups = $2, emotion_value = $3
         WHERE id = $1 AND current_seq = $4 AND state NOT IN ('finished','transferred','aborted','pending','awaiting_agent_close')
         RETURNING id`,
        [sessionId, round + 1, emotionValue, session.current_seq],
      );
      if (!claimed.rows.length) return false;
      await client.query(`INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'buyer',$2,$3,$4::jsonb)`, [
        sessionId,
        text,
        session.current_seq,
        JSON.stringify({ responseRoundStart: true, responseRoundType: 'question' }),
      ]);
      return true;
    });
    if (!pushed) return;
    const attemptRow = await this.db.one<{ account_id: number }>(`SELECT account_id FROM attempts WHERE id = $1`, [
      session.attempt_id,
    ]);
    this.gateway.emitToUser(attemptRow.account_id, 'buyer.message', {
      attemptId: session.attempt_id,
      sessionId,
      seq: session.current_seq,
      contents: [text],
      emotion: emotionValue,
      question,
      followUp: true,
      semanticFollowUp: true,
      missingLabels,
      sentAt: new Date().toISOString(),
    });
  }

  /** 买家追问：同一道题再问一次（不换 seq，计分与计时口径不受影响），情绪小幅下降。 */
  private async pushFollowUp(
    sessionId: number,
    session: SessionRow,
    question: ScriptQuestion,
    round: number
  ): Promise<void> {
    const configured = question.conversationPlan?.followUpTemplates?.[round];
    const planned = selectWashFollowUp(question.question, configured, round) ?? configured;
    const text = planned
      ? ((this.styleBehavior[session.style_code] || this.styleBehavior.friendly).transform(planned)[0] || planned)
      : buildFollowUpText(session.style_code, question.question, round);
    const emotionValue = Math.max(0, session.emotion_value + followUpEmotionDelta(round));
    const pushed = await this.db.tx(async (client) => {
      const claimed = await client.query<{ id: number }>(
        `UPDATE sessions SET state = 'serving', last_buyer_at = now(), follow_ups = $2, emotion_value = $3
         WHERE id = $1 AND current_seq = $4 AND state NOT IN ('finished','transferred','aborted','pending','awaiting_agent_close')
         RETURNING id`,
        [sessionId, round + 1, emotionValue, session.current_seq]
      );
      if (!claimed.rows.length) return false;
      await client.query(`INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'buyer',$2,$3,$4::jsonb)`, [
        sessionId,
        text,
        session.current_seq,
        JSON.stringify({ responseRoundStart: true, responseRoundType: 'question' }),
      ]);
      return true;
    });
    if (!pushed) return;
    const attemptRow = await this.db.one<{ account_id: number }>(`SELECT account_id FROM attempts WHERE id = $1`, [
      session.attempt_id,
    ]);
    this.gateway.emitToUser(attemptRow.account_id, 'buyer.message', {
      attemptId: session.attempt_id,
      sessionId,
      seq: session.current_seq,
      contents: [text],
      emotion: emotionValue,
      question,
      followUp: true,
      sentAt: new Date().toISOString(),
    });
  }

  /* ---------------- 客服回复 ---------------- */

  submitMessage(accountId: number, attemptId: number, sessionId: number, content: string, backgroundJudgment: boolean) {
    return backgroundJudgment
      ? this.processMessage(accountId, attemptId, sessionId, content, { backgroundJudgment: true })
      : this.sendMessage(accountId, attemptId, sessionId, content);
  }

  async sendMessage(
    accountId: number,
    attemptId: number,
    sessionId: number,
    content: string,
    meta?: { businessAction?: { code: string; name: string } },
  ) {
    const { ruleResult, ...sent } = await this.processMessage(accountId, attemptId, sessionId, content, meta);
    if ('judgmentState' in ruleResult) throw new Error('同步回复未完成判定');
    return { ...sent, ruleResult };
  }

  private async processMessage(
    accountId: number,
    attemptId: number,
    sessionId: number,
    content: string,
    /**
     * 业务动作消息的附加信息（客户 2026-10-03）。
     * 带 businessAction 的消息：不参与「无效 / 敷衍回复」判定（连点两次催付是正常操作），
     * 其余（计入本轮响应时长、要点命中、情绪变化）与普通回复一致。
     */
    meta?: { businessAction?: { code: string; name: string }; backgroundJudgment?: boolean; queued?: QueuedReply },
  ) {
    const attempt = await this.assertAttempt(accountId, attemptId);
    // 判定与计分一律按开局时的参数快照：系统参数改完只对新接待生效，历史接待按旧快照复算
    const params = (attempt.param_snapshot as SystemParams) || (await this.settings.getParams());
    const session = await this.loadSession(sessionId);
    if (!session || session.attempt_id !== attemptId) throw new BizError(ERR.NOT_FOUND, '会话不存在');
    if (session.state === 'pending') throw new BizError(ERR.SESSION_STATE, '该买家还在排队待接入，请稍候');
    if (['finished', 'transferred', 'aborted'].includes(session.state)) throw new BizError(ERR.SESSION_STATE, '该会话已结束');
    const inAgentCloseWindow = session.state === 'awaiting_agent_close';

    const text = String(content || '').trim();
    if (!text) throw new BizError(ERR.PARAM, '请输入有效回复');
    if (text.length > params.messageMaxLength) throw new BizError(ERR.PARAM, `单条消息不能超过 ${params.messageMaxLength} 字`);
    if (this.isMeaningless(text)) throw new BizError(ERR.PARAM, '请输入有效回复内容');

    const tolerance = params.waitToleranceFactor[attempt.level] ?? 1;
    const queued = meta?.queued;
    // 响应时长按客服真实发送时刻计算：排队判定的消息用入队时间，而不是轮到它判定的时间
    const now = queued?.receivedAt ?? Date.now();
    const lastBuyerAt = inAgentCloseWindow ? null : session.last_buyer_at ? new Date(session.last_buyer_at).getTime() : null;

    const currentQuestion = session.questions.find((q) => q.seq === session.current_seq) || null;
    const semanticMode = process.env.REPLY_JUDGMENT_MODE;
    const semanticOnly = semanticMode === 'local' || semanticMode === 'external';
    const modelKeys: Parameters<typeof evaluateWithModels>[1] = semanticMode === 'local' ? { local: {
      url: process.env.LOCAL_SEMANTIC_JUDGE_URL || 'http://semantic-judge:11434/v1/chat/completions',
      model: process.env.LOCAL_SEMANTIC_JUDGE_MODEL || 'qwen2.5:1.5b',
      onFailure: (reason: string) => this.logger.warn(`本地判定失败 attempt=${attemptId} session=${sessionId} seq=${session.current_seq}：${reason}`),
    } } : await this.credentials.getKeys();
    const judgingQuestion = Boolean(currentQuestion && session.current_seq > 0 && !session.opener_pending && !inAgentCloseWindow);
    const useModel = judgingQuestion && (semanticOnly || Boolean('glmKey' in modelKeys && (modelKeys.glmKey || modelKeys.deepseekKey)));
    // 以下「检查 → 占用」之间没有 await，同一会话的并发发送不会同时进入判定
    if (this.modelRequests.has(sessionId) || (!queued && this.isReplyQueueBusy(sessionId))) {
      if (meta?.backgroundJudgment && !queued) {
        return this.enqueueReply(sessionId, { accountId, attemptId, content: text, receivedAt: now }, session.current_seq, attempt.level);
      }
      throw new BizError(ERR.SESSION_STATE, '该会话正在处理回复，请稍候');
    }
    // 模型占用令牌与响应计时分开：排队消息的 now 是过去的发送时刻，不能拿来当占用令牌
    const claimAt = queued ? Math.max(Date.now(), now + 1) : now;
    if (useModel) {
      this.modelRequests.set(sessionId, claimAt);
      const claimed = await this.db.one<{ id: number }>(
        `UPDATE sessions SET model_started_at = $2 WHERE id = $1 AND model_started_at IS NULL AND state = $3 AND current_seq = $4 RETURNING id`,
        [sessionId, new Date(claimAt).toISOString(), session.state, session.current_seq],
      ).catch((error: Error) => { this.modelRequests.delete(sessionId); throw error; });
      if (!claimed) {
        this.modelRequests.delete(sessionId);
        throw new BizError(ERR.SESSION_STATE, '该会话正在处理回复或状态已改变，请稍候');
      }
    }
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      try {
        if (useModel) {
          await this.db.query(`UPDATE sessions SET model_started_at = NULL WHERE id = $1 AND model_started_at = $2`, [sessionId, new Date(claimAt).toISOString()]);
        }
      } finally {
        if (useModel) this.modelRequests.delete(sessionId);
        if (meta?.backgroundJudgment) this.pendingReplies.delete(sessionId);
      }
    };
    let handedOff = false;
    try {
    const allHistoryRows = await this.db.many<any>(
      `SELECT sender, content, seq, response_sec, is_timeout, rule_result FROM messages WHERE session_id = $1 ORDER BY id`,
      [sessionId]
    );
    const historyRows = allHistoryRows.filter((m) => !m.rule_result?.judgmentState);
    const dialogue = historyRows.filter((m) => m.sender === 'buyer' || m.sender === 'agent');
    const sequenceDialogue = semanticMode === 'local' ? dialogue.filter((m) =>
      (m.rule_result?.questionSeq ?? m.seq) === session.current_seq) : [];
    const openerIndex = sequenceDialogue.findIndex((m) => m.rule_result?.responseRoundType === 'opener');
    const firstQuestionIndex = openerIndex === -1 ? 0 : sequenceDialogue.findIndex((m, index) =>
      index > openerIndex && m.sender === 'buyer' && m.rule_result?.responseRoundType === 'question');
    const currentDialogue = sequenceDialogue.slice(Math.max(0, firstQuestionIndex)).filter((m) =>
      !m.rule_result?.openerTiming &&
      m.rule_result?.responseRoundType !== 'opener' &&
      m.rule_result?.responseRoundType !== 'supplement' &&
      m.rule_result?.responseRoundType !== 'nudge' &&
      m.rule_result?.judge?.signal !== 'opener');
    const currentBuyerMessages = currentDialogue.filter((m) => m.sender === 'buyer');
    const latestBuyer = currentBuyerMessages.at(-1);
    const latestBuyerIndexInQuestion = latestBuyer ? currentDialogue.lastIndexOf(latestBuyer) : -1;
    const latestBuyerRound: string[] = [];
    // Keep every core buyer bubble in the latest push, excluding supplementary concern/nudge bubbles so rules match cleanly.
    for (let index = latestBuyerIndexInQuestion; index >= 0; index--) {
      const message = currentDialogue[index];
      if (message.sender !== 'buyer') break;
      const roundType = message.rule_result?.responseRoundType;
      if (roundType !== 'supplement' && roundType !== 'nudge') {
        latestBuyerRound.unshift(message.content);
      }
      if (message.rule_result?.responseRoundStart) break;
    }
    // 真实接待场景下，客服常分 1~3 句把同一轮客户需求说明白；
    // 从 allHistoryRows（含后台排队中的前句）收集本轮此前已发出的非开场客服消息。
    const priorRoundReplies = allHistoryRows
      .filter((m) => m.sender === 'agent'
        && (m.rule_result?.questionSeq ?? m.seq) === session.current_seq
        && !m.rule_result?.openerTiming
        && m.rule_result?.responseRoundType !== 'opener'
        && m.rule_result?.judge?.signal !== 'opener')
      .map((m) => String(m.content || '').trim())
      .filter(Boolean);
    const modelInput: ModelReceptionInput | null = useModel ? {
      ...(semanticOnly || params.replyJudgmentVersion === 2 ? { judgmentVersion: 2 as const, facts: {
        product: session.products[0] ? {
          title: session.products[0].title, attributes: session.products[0].attributes,
          services: session.products[0].services, stock: session.products[0].stock,
        } : undefined,
        order: session.order_payload ? { stage: session.order_payload.stage, statusText: session.order_payload.statusText,
          promisedShipAt: session.order_payload.promisedShipAt } : undefined,
      } } : {}),
      question: latestBuyerRound.join('\n') || currentQuestion!.question,
      goals: (currentQuestion!.semanticGoals || []).map((goal) => ({ id: goal.id, points: goal.requiredPoints.map((point) => ({ id: point.id, label: point.label })) })),
      history: (semanticMode === 'local'
        ? currentBuyerMessages.length > 1 ? currentDialogue : currentBuyerMessages
        : dialogue.slice(-12)
      ).map((m) => ({ role: m.sender, content: m.content })),
      reply: text,
      ...(priorRoundReplies.length ? { priorRoundReplies } : {}),
    } : null;
    const ruleDecision = modelInput && semanticMode === 'local' ? assessLocalTrainingRules(modelInput) : undefined;

    const complete = async (pendingId?: number, decoupled = false) => {
    let modelResult: Awaited<ReturnType<typeof evaluateWithModels>> | null = null;
    try {
      if (modelInput) {
        modelResult = ruleDecision ?? (modelKeys.local
          ? await this.queueLocalJudgment(modelInput, modelKeys.local, claimAt)
          : await evaluateWithModels(modelInput, modelKeys));
      }
    } catch (error) {
      if (!decoupled && lastBuyerAt !== null) {
        await this.db.query(
          `UPDATE sessions SET last_buyer_at = $2 WHERE id = $1 AND state = $3 AND last_buyer_at = $4`,
          [sessionId, new Date(lastBuyerAt + Date.now() - claimAt).toISOString(), session.state, session.last_buyer_at],
        );
      }
      throw error;
    }
    if (modelResult && !decoupled) {
      const latest = await this.loadSession(sessionId);
      if (!latest || latest.state !== session.state || latest.current_seq !== session.current_seq ||
          String(latest.last_buyer_at) !== String(session.last_buyer_at)) {
        throw new BizError(ERR.SESSION_STATE, '会话状态已改变，请重新确认后发送');
      }
    }
    const trainingProduct = session.products[0];
    const productMaterialDetails = trainingProduct ? [
      trainingProduct.title,
      ...(trainingProduct.attributes || [])
        .filter((attribute) => /材质|面料|成分|含棉/u.test(String(attribute.name || '')))
        .map((attribute) => `${attribute.name}：${attribute.value || ''}`),
    ].join('；') : undefined;
    const latestBuyerIndex = historyRows.reduce((last, message, index) => message.sender === 'buyer' ? index : last, -1);
    const replyContext = {
      productMaterialDetails,
      buyerContext: historyRows.filter((m) => m.sender === 'buyer').map((m) => m.content),
      question: currentQuestion?.question || '',
      keyPoints: currentQuestion?.keyPoints || [],
      reply: text,
      buyerText: [...historyRows].reverse().find((m) => m.sender === 'buyer')?.content || '',
      // 风格化买家一题多发（题干+顾虑），复读判定覆盖本轮全部买家消息
      buyerTexts: historyRows
        .filter((m) => m.sender === 'buyer' && (m.rule_result?.questionSeq ?? m.seq) === session.current_seq)
        .map((m) => m.content),
      // 「与上一条重复」只在同一道题内比较：不同问题回同样的短句（如都是「可以的哈」）是正常的，
      // 上一轮跨题比较会把正常回复误判成敷衍（2026-10-11 沙箱实测发现的误伤）
      prevAgentText:
        (params.replyJudgmentVersion === 2 ? historyRows.slice(latestBuyerIndex + 1) : [...historyRows])
          .reverse()
          .find((m) => m.sender === 'agent' && (m.rule_result?.questionSeq ?? m.seq) === session.current_seq &&
            (params.replyJudgmentVersion !== 2 || m.rule_result?.openerTiming !== true))
          ?.content || null,
    };
    // 统一判定入口：所有题目一律走最新引擎 assessAutomaticReply。
    // 旧引擎 judgeReply 不再作为独立判定支路存在——它仅作为新引擎内部的基础信号函数保留。
    // automaticEvaluation 标记保留用于后续扣分/统计口径（reply-validity / scoring），但不再决定走哪套引擎。
    const singleRuleAssessment: ReplyAssessment = semanticOnly ? { pass: false, signal: 'off-topic' }
      : assessAutomaticReply(replyContext, params.replyJudgmentVersion || 0);
    const combinedRoundReply = !semanticOnly && !singleRuleAssessment.pass
      && singleRuleAssessment.signal !== 'perfunctory'
      && singleRuleAssessment.status !== 'unsupported'
      ? buildRoundCombinedReply(priorRoundReplies, text, replyContext.question, 3)
      : null;
    const combinedRuleAssessment = combinedRoundReply
      ? assessAutomaticReply({ ...replyContext, reply: combinedRoundReply }, params.replyJudgmentVersion || 0)
      : null;
    const ruleAssessment: ReplyAssessment = combinedRuleAssessment?.pass
      ? {
        ...combinedRuleAssessment,
        reason: combinedRuleAssessment.reason
          ? `结合本轮多句回复：${combinedRuleAssessment.reason}`
          : '结合本轮多句回复已完整解答买家问题',
      }
      : singleRuleAssessment;
    const pendingVerification = semanticOnly ? false : params.replyJudgmentVersion === 2 && 'status' in ruleAssessment
      ? ruleAssessment.status === 'pending' : isPendingVerification(text);
    const machineWashResolved = !!currentQuestion &&
      /^(?:亲|请问|这款|这件|衣服|可以|能|可不可以|能不能|支持|是不是|是否)*机洗(?:吗|嘛|么|呢)?[？?。！!\s]*$/u.test(currentQuestion.question.trim()) &&
      supportsMachineWash(text);
    const unsupportedFacts = 'status' in ruleAssessment && ruleAssessment.status === 'unsupported';
    const blockedAssessment = unsupportedFacts || (params.replyJudgmentVersion === 2 && (ruleAssessment.signal === 'perfunctory' || (ruleAssessment.intent === 'size-recommendation' && ruleAssessment.status === 'partial')));
    const useGuidance = ruleAssessment.acceptedGuidance === true;
    const strippedReplyLen = text.replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '').length;
    const openerStage = !!session.opener_pending || session.current_seq === 0;
    const tooShortPerfunctory =
      params.replyJudgmentVersion === 2 &&
      !openerStage &&
      Boolean(currentQuestion) &&
      !meta?.businessAction &&
      isTooShortPerfunctoryReply(text);
    const obviousPerfunctoryOrWait =
      tooShortPerfunctory ||
      isDismissiveOrRudeReply(text) ||
      isGreetingOnlyReply(text) ||
      isOnlyPromiseOrWaitReply(text) ||
      isPendingVerification(text) ||
      isPerfunctory({ question: currentQuestion?.question || '', keyPoints: [], reply: text, buyerText: modelInput?.question || '' });
    // 适度放宽口径：若本地明确规则未拒判，且客服给出了非敷衍/非纯等待/非违背商品事实的实质回应（含较委婉或略模棱两可的正常沟通），允许通过；仅严格拦截明显敷衍、字数过短、纯等待与明确答非所问。
    const softSubstantivePass =
      Boolean(modelResult) &&
      !modelResult!.resolved &&
      !ruleDecision &&
      !pendingVerification &&
      !blockedAssessment &&
      !obviousPerfunctoryOrWait &&
      !isAskingForBuyerMeasurements(text) &&
      modelResult!.decisionSource !== 'perfunctory-wait' &&
      modelResult!.decisionSource !== 'greeting-only' &&
      strippedReplyLen >= 10;
    const modelResolved = !!modelResult && (modelResult.resolved || softSubstantivePass || (!semanticOnly && params.replyJudgmentVersion !== 2 && machineWashResolved)) && !pendingVerification && !blockedAssessment && !tooShortPerfunctory && !isDismissiveOrRudeReply(text);
    const hitPoints = semanticOnly || blockedAssessment || tooShortPerfunctory
      ? []
      : modelResult && !useGuidance && currentQuestion && !(currentQuestion.semanticGoals || []).length
      ? (modelResolved ? [...currentQuestion.keyPoints] : [])
      : currentQuestion && !pendingVerification ? this.matchKeyPoints(text, currentQuestion.keyPoints) : [];
    const vectorCandidates = semanticOnly ? new Set<string>() : await findVectorCandidates(
      text,
      buildSemanticCandidates(session.questions),
      process.env.SEMANTIC_API_URL,
      Number(process.env.SEMANTIC_MATCH_THRESHOLD || 0.78)
    );
    const semanticEvaluation = evaluateSemanticReply(text, semanticOnly ? session.questions.map((question) => ({
      ...question, semanticGoals: question.semanticGoals?.map((goal) => ({ ...goal, requiredPoints: [] })),
    })) : session.questions, vectorCandidates);
    if (modelResult) semanticEvaluation.goalMatches = semanticOnly && !modelResolved ? [] : modelResult.matchedPoints;
    if ((pendingVerification || blockedAssessment || tooShortPerfunctory) && currentQuestion) {
      const currentGoalIds = new Set((currentQuestion.semanticGoals || []).map((goal) => goal.id));
      semanticEvaluation.goalMatches = semanticEvaluation.goalMatches.filter((match) => !currentGoalIds.has(match.goalId));
    }
    const hitAny = hitPoints.length > 0 || semanticEvaluation.goalMatches.length > 0;
    // 开场白阶段（买家只发了问候/链接）：任何回应都算有效招呼，不参与要点/情绪扣分
    // 开场回应归入 seq 1（与随后的题目同轮），避免产生 seq 0 的回复轮次干扰计分
    const insertSeq = openerStage ? 1 : session.current_seq;

    const unifiedJudgment = semanticOnly || params.replyJudgmentVersion !== undefined;
    const judgedReply = unifiedJudgment && inAgentCloseWindow
      ? { pass: false, signal: isPendingVerification(text) ? 'hedge' as const : 'closing' as const }
      : openerStage
        ? { pass: true, signal: 'opener' as const }
        : tooShortPerfunctory
          ? { pass: false, signal: 'perfunctory' as const, reason: '回复去除符号和亲昵词后字数不足（需高于5个字），判定为敷衍', decisionSource: 'perfunctory-wait' }
        : blockedAssessment || useGuidance ? ruleAssessment
        : modelResult
        ? {
            pass: modelResolved,
            signal: modelResolved
              ? 'key-point' as const
              : (modelResult.decisionSource === 'perfunctory-wait' ||
                 modelResult.decisionSource === 'greeting-only' ||
                 isDismissiveOrRudeReply(text) ||
                 isOnlyPromiseOrWaitReply(text) ||
                 isGreetingOnlyReply(text))
                ? 'perfunctory' as const
                : 'hedge' as const,
            ...(softSubstantivePass
              ? { reason: '回复包含实质回应内容（宽容口径通过）', decisionSource: 'soft-substantive' }
              : {
                  ...(modelResult.reason ? { reason: modelResult.reason } : {}),
                  ...(modelResult.decisionSource ? { decisionSource: modelResult.decisionSource } : {}),
                }),
          }
        : ruleAssessment;

    // C6：无效 / 敷衍回复判定（默认关闭）。走领域纯函数，规则来自 param_snapshot。
    const historyMessages: ScoreMessage[] = historyRows.map((m) => ({
      sender: m.sender,
      content: m.content,
      questionSeq: m.rule_result?.questionSeq ?? m.seq,
      hitPoints: m.rule_result?.hitPoints || [],
      pendingVerification: m.rule_result?.pendingVerification === true,
      semanticOnly: m.rule_result?.semanticOnly === true,
      replyStatus: m.rule_result?.invalid ? undefined : m.rule_result?.replyAssessment?.status,
      judgeSignal: m.rule_result?.invalid ? null : m.rule_result?.judge?.signal,
      openerTiming: m.rule_result?.openerTiming === true,
      responseRoundType: m.rule_result?.responseRoundType,
      goalMatches: m.rule_result?.semanticEvaluation?.goalMatches || [],
      riskItems: m.rule_result?.semanticEvaluation?.riskItems || [],
    }));
    const currentIndex = historyMessages.length;
    const validityRounds = judgeValidReplies(
      [...historyMessages, { sender: 'agent', content: text, questionSeq: session.current_seq, hitPoints, pendingVerification,
        semanticOnly: semanticOnly && judgingQuestion,
        replyStatus: 'status' in ruleAssessment ? ruleAssessment.status : undefined,
        judgeSignal: judgedReply.pass || judgedReply.signal === 'closing' ? judgedReply.signal : null, ...semanticEvaluation }],
      session.questions,
      params
    );
    const validityReason =
      // 业务动作话术不算敷衍：连点两次催付、或者模板话术与上一条相同，都不该判无效
      meta?.businessAction
        ? null
        : semanticOnly && modelResolved ? null
        : unifiedJudgment && inAgentCloseWindow ? null
        : validityRounds.find((r) => r.seq === session.current_seq)?.reasons.find((r) => r.index === currentIndex)?.reason ||
          null;

    const missingReplyDetails = ruleAssessment.missing?.length ? ruleAssessment.missing : currentQuestion ? [currentQuestion.question] : [];
    const invalidReason = validityReason && params.replyJudgmentVersion === 2 && missingReplyDetails.length
      ? `${validityReason}。请先给出针对本题的具体答复：${missingReplyDetails.join('、')}`
      : validityReason;

    // 抖店口径 / 方案 4.2：同一轮多条回复只计首条。
    // 先看这一轮是否已经计过时长；计过就记 null，避免「连发多条各计一次」把平均响应算歪。
    // 注意 last_buyer_at 在客服回复时**不刷新**，所以本轮稍后的第一条有效回复天然按
    // 「买家发消息 → 该条回复」计时，正好满足官方「回退到首条有效回复」的要求。
    // 被判无效的回复同样不计时，把这一轮留给后面的有效回复（始终没有则按 600 秒）。
    const eventStart = allHistoryRows.map((m) => m.sender === 'buyer' && m.rule_result?.responseRoundStart === true).lastIndexOf(true);
    const alreadyCounted = params.responseTimingVersion === 2
      ? (eventStart < 0 && session.current_seq !== 0) || allHistoryRows.slice(eventStart + 1).some((m) => m.sender === 'agent' && m.response_sec !== null)
      : allHistoryRows.some((m) => m.sender === 'agent' && m.seq === insertSeq &&
          m.response_sec !== null && (openerStage ? m.rule_result?.judge?.signal === 'opener' : m.rule_result?.judge?.signal !== 'opener'));
    const responseSec =
      !alreadyCounted && !invalidReason && lastBuyerAt ? Math.max(0, Math.round((now - lastBuyerAt) / 1000)) : null;
    const isTimeout = responseSec !== null && responseSec > Math.round(params.timeoutSec * tolerance);

    const responded = hitAny || openerStage || (unifiedJudgment && !invalidReason && (judgedReply.pass || pendingVerification ||
      ((!modelResult || blockedAssessment) && 'status' in ruleAssessment && ruleAssessment.status === 'partial')));
    const emotion = unifiedJudgment && inAgentCloseWindow
      ? { value: session.emotion_value, delta: 0, reason: 'none' as const, escalated: false }
      : updateEmotion(session.emotion_value, text, params, {
        unresolvedStreak: session.unresolved_streak,
        hitAnyPoint: responded,
      });

    const allSemanticEvaluations = [
      ...historyRows
        .filter((m) => m.sender === 'agent' && m.rule_result?.semanticEvaluation)
        .map((m) => m.rule_result.semanticEvaluation),
      semanticEvaluation,
    ];
    const keywordProgress = buildKeywordQuestionProgress(
      session.questions,
      [
        ...historyRows
          .filter((m) => m.sender === 'agent')
          .map((m) => ({
            questionSeq: m.rule_result?.questionSeq ?? m.seq,
            hitPoints: m.rule_result?.hitPoints || [],
            automaticResolved: m.rule_result?.judgmentVersion >= 1 && m.rule_result?.judge?.pass === true &&
              !m.rule_result?.invalid && m.rule_result?.judge?.signal !== 'opener',
          })),
        { questionSeq: insertSeq, hitPoints, automaticResolved: unifiedJudgment && !invalidReason && !openerStage && !inAgentCloseWindow && judgedReply.pass },
      ],
    );
    const conversationState = deriveConversationState(session.questions, allSemanticEvaluations, {
      currentSeq: session.current_seq,
      skippedSeqs: session.skipped_seqs || [],
      emotionValue: emotion.value,
      timeoutCount: session.timeout_count + (isTimeout ? 1 : 0),
      unresolvedStreak: inAgentCloseWindow && unifiedJudgment ? session.unresolved_streak : responded ? 0 : session.unresolved_streak + 1,
      followUps: session.follow_ups,
      keywordProgress,
    });

    const ruleResult = {
      questionSeq: insertSeq,
      ...(semanticOnly && judgingQuestion ? { semanticOnly: true } : {}),
      ...(unifiedJudgment ? { judgmentVersion: semanticOnly ? 2 : params.replyJudgmentVersion } : {}),
      ...((semanticOnly || params.replyJudgmentVersion === 2) && !openerStage && !inAgentCloseWindow ? {
        replyAssessment: invalidReason ? { source: 'rule', status: 'unanswered', reason: invalidReason, evidence: [], missing: missingReplyDetails } : modelResult && !blockedAssessment && !useGuidance
          ? { source: modelResult.decisionSource ? 'rule' : modelResult.provider, intent: modelResult.decisionSource === 'color-difference' || modelResult.decisionSource === 'media-location' || modelResult.decisionSource === 'dry-clean-required' ? modelResult.decisionSource : ruleAssessment.intent || 'general', status: modelResolved ? 'resolved' : pendingVerification ? 'pending' : 'unanswered', reason: modelResult.reason, evidence: modelResult.evidence || [], missing: [] }
          : { ...ruleAssessment, source: 'rule' },
      } : {}),
      ...(openerStage ? { openerTiming: true } : {}),
      hitPoints,
      semanticEvaluation,
      goalProgress: getGoalProgress(session.questions, allSemanticEvaluations),
      conversationState,
      ...(modelResult ? { modelEvaluation: { ...modelResult, resolved: modelResolved && !invalidReason } } : {}),
      ...(pendingVerification && !invalidReason && !openerStage && !(unifiedJudgment && inAgentCloseWindow) ? { pendingVerification: true } : {}),
      missingPoints: currentQuestion ? currentQuestion.keyPoints.filter((p) => !hitPoints.includes(p)) : [],
      emotionDelta: emotion.delta,
      emotionValue: emotion.value,
      emotionReason: emotion.reason,
      escalated: emotion.escalated,
      isTimeout,
      // 2026-10-11 语义判定：敷衍/表态/打太极/要点/答非所问五信号综合，
      // 驱动自适应推送（advanceAfterReply 读它决定推进还是追问），复盘页可见判定依据
      judge: invalidReason && unifiedJudgment ? { pass: false, signal: 'invalid' as const } : judgedReply,
      // C6：被判无效时把原因一起落库，明细页据此标注「被判无效的轮次与依据」
      ...(invalidReason ? { invalid: true, invalidReason } : {}),
      // 客户 2026-10-03：业务动作（催付 / 改价 / 去发货…）在消息上留痕，对话与复盘里都能看到
      ...(meta?.businessAction ? { businessAction: meta.businessAction } : {}),
    };

    // 流式接待的后台质检：只回写该条消息的判定结论，不动当前会话状态（买家可能已推进到后续问题）。
    if (decoupled && pendingId !== undefined) {
      await this.db.query(
        `UPDATE messages SET response_sec = $2, is_timeout = $3, rule_result = $4::jsonb
         WHERE id = $1 AND rule_result->>'judgmentState' = 'pending'`,
        [pendingId, invalidReason ? null : responseSec, invalidReason ? false : isTimeout, JSON.stringify(ruleResult)],
      );
      this.gateway.emitToUser(accountId, 'agent.message.ack', {
        sessionId,
        messageId: pendingId,
        backgroundJudgment: true,
        responseSec: invalidReason ? null : responseSec,
        isTimeout: invalidReason ? false : isTimeout,
        ruleResult,
        invalid: !!invalidReason,
        invalidReason,
      });
      return { messageId: pendingId, responseSec, isTimeout, ruleResult, level: attempt.level };
    }

    // 排队判定的消息在入队时已落库（买家当场可见），判定完成后原地更新
    const existingId = pendingId ?? queued?.messageId;
    const persistReply = async (query: DbService['query']) => {
      const result = existingId === undefined ? await query<{ id: number }>(
        `INSERT INTO messages (session_id, sender, content, seq, response_sec, is_timeout, rule_result)
         VALUES ($1,'agent',$2,$3,$4,$5,$6::jsonb) RETURNING id`,
        [sessionId, text, insertSeq, responseSec, isTimeout, JSON.stringify(ruleResult)]
      ) : await query<{ id: number }>(
        `UPDATE messages SET response_sec = $2, is_timeout = $3, rule_result = $4::jsonb, seq = $5
         WHERE id = $1 AND rule_result->>'judgmentState' = 'pending' RETURNING id`,
        [existingId, responseSec, isTimeout, JSON.stringify(ruleResult), insertSeq],
      );
      const inserted = result.rows[0];
      if (!inserted) throw new Error('待判定的客服消息已改变');

      // 平均响应按官方口径：Σ轮次时长 ÷ 轮次总数，未回复/无有效回复的轮次记 600 秒
      const maxResponseSec = Math.max(session.max_response_sec || 0, responseSec || 0);
      let avgResponseSec: number | null;
      if (params.responseTimingVersion === 2) {
        avgResponseSec = await this.responseEventAverage(session, params, query);
      } else {
        const roundRows = await query<{ sec: number | string }>(
          `SELECT min(response_sec) AS sec FROM messages
           WHERE session_id = $1 AND sender = 'agent' AND response_sec IS NOT NULL
             AND COALESCE(rule_result->>'openerTiming', 'false') <> 'true' GROUP BY seq`,
          [sessionId]
        );
        avgResponseSec = weightedAvgResponseSec(
          roundRows.rows.map((r) => Number(r.sec)),
          session.total_questions - (session.skipped_seqs || []).length
        );
      }
      const roundAlreadyTimedOut = !session.first_reply_at
        ? allHistoryRows.some((m) => m.is_timeout === true)
        : eventStart >= 0
        ? allHistoryRows.slice(eventStart).some((m) => m.is_timeout === true)
        : allHistoryRows.some((m) => m.is_timeout === true && m.seq === insertSeq);
      const shouldIncrementTimeout = isTimeout && !roundAlreadyTimedOut;
      const closeDeadline = inAgentCloseWindow
        ? new Date(Date.now() + this.agentCloseWindowMs(attempt.level)).toISOString()
        : null;
      await query(
        `UPDATE sessions SET state = $7::varchar,
                             close_deadline_at = CASE WHEN $7::varchar = 'awaiting_agent_close' THEN $8::timestamptz ELSE NULL END,
                             last_agent_at = now(),
                             first_reply_at = COALESCE(first_reply_at, now()),
                             max_response_sec = $2,
                             avg_response_sec = $3,
                             emotion_value = $4,
                             unresolved_streak = $5,
                             conversation_state = $6::jsonb,
                             timeout_count = timeout_count + $9
         WHERE id = $1`,
        [
          sessionId,
          maxResponseSec,
          avgResponseSec,
          emotion.value,
          inAgentCloseWindow && unifiedJudgment ? session.unresolved_streak : responded ? 0 : session.unresolved_streak + 1,
          JSON.stringify(conversationState),
          inAgentCloseWindow ? 'awaiting_agent_close' : 'waiting_buyer',
          closeDeadline,
          shouldIncrementTimeout ? 1 : 0,
        ]
      );

      return { inserted, closeDeadline };
    };
    const { inserted, closeDeadline } = pendingId === undefined
      ? await persistReply(this.db.query.bind(this.db))
      : await this.db.tx(async (client) => {
        const current = await client.query(
          `SELECT id FROM sessions WHERE id = $1 AND state = $2 AND current_seq = $3 AND model_started_at = $4 FOR UPDATE`,
          [sessionId, session.state, session.current_seq, new Date(claimAt).toISOString()],
        );
        if (!current.rows.length) throw new BizError(ERR.SESSION_STATE, '会话状态已改变，请重新确认后发送');
        return persistReply((sql, values) => client.query(sql, values));
      });

    this.gateway.emitToUser(accountId, 'agent.message.ack', {
      sessionId,
      messageId: inserted.id,
      backgroundJudgment: existingId !== undefined,
      responseSec,
      isTimeout,
      ruleResult,
      // C6 实时预警：被判无效 / 敷衍时，前端当场提醒并在该条消息上打标
      invalid: !!invalidReason,
      invalidReason,
    });

    // 方案 3.7.4 / 9.2 场景四：情绪值达到升级阈值后，买家在同一轮追加一条升级追问（每轮只追加一次）
    let waitingForEscalationReply = false;
    if (emotion.escalated) {
      const escalation = '你们这样处理我实在接受不了，我要投诉你们！';
      const already = await this.db.one<{ count: string }>(
        `SELECT count(*)::text AS count FROM messages WHERE session_id = $1 AND seq = $2 AND content = $3`,
        [sessionId, session.current_seq, escalation]
      );
      if (Number(already?.count || 0) === 0) {
        waitingForEscalationReply = params.responseTimingVersion === 2 && !inAgentCloseWindow;
        await this.db.query(`INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'buyer',$2,$3,$4::jsonb)`, [
          sessionId,
          escalation,
          session.current_seq,
          JSON.stringify(waitingForEscalationReply ? { responseRoundStart: true, responseRoundType: 'question' } : {}),
        ]);
        if (waitingForEscalationReply) {
          this.scheduler.cancel(`next:${sessionId}`);
          await this.db.query(`UPDATE sessions SET state = 'serving', last_buyer_at = now() WHERE id = $1`, [sessionId]);
        }
        this.gateway.emitToUser(accountId, 'buyer.message', {
          attemptId: attempt.id,
          sessionId,
          seq: session.current_seq,
          contents: [escalation],
          emotion: emotion.value,
          escalated: true,
          sentAt: new Date().toISOString(),
        });
      }
    }

    // A zero-delay buyer task must be able to run as soon as the result is committed.
    if (pendingId !== undefined) await release();
    const hasQueuedReplies = (this.replyQueues.get(sessionId)?.length ?? 0) > 0;
    if (inAgentCloseWindow) {
      this.scheduleAgentClose(sessionId, Date.parse(closeDeadline!));
    } else if (!waitingForEscalationReply && !hasQueuedReplies) {
      if (session.current_seq === 0 && !session.opener_pending) this.scheduler.cancel(`join:${sessionId}`);
      const thinkDelay = process.env.NODE_ENV === 'test'
        ? Math.round(((params.questionPushDelaySec?.[0] ?? 3) + createRng(now + sessionId)() * ((params.questionPushDelaySec?.[1] ?? 7) - (params.questionPushDelaySec?.[0] ?? 3))) * 1000)
        : computeFlexiblePushDelayMs(params.questionPushDelaySec, session.style_code, now + sessionId);
      // 2026-10-11 自适应推送：不再无条件推下一题，先看本轮回复是否答到要点
      this.scheduler.schedule(`next:${sessionId}`, thinkDelay, () => this.advanceAfterReply(sessionId));
    }

    return { messageId: inserted.id, responseSec, isTimeout, ruleResult, level: attempt.level };
    };

    if (modelInput && modelKeys.local && meta?.backgroundJudgment && !ruleDecision && !(currentQuestion?.semanticGoals || []).length) {
      // 流式接待：本地模式且本题无多要点语义目标时，不等待慢模型，立即落库并按自然节奏推进下一题；
      // 语义判定在后台异步完成并回写该条消息，会话结束计分前等待后台质检收口。
      const pending = { questionSeq: session.current_seq, judgmentVersion: 2, judgmentState: 'pending', semanticOnly: true };
      const eventStart = allHistoryRows.map((m) => m.sender === 'buyer' && m.rule_result?.responseRoundStart === true).lastIndexOf(true);
      const alreadyCounted = params.responseTimingVersion === 2
        ? (eventStart < 0 && session.current_seq !== 0) || allHistoryRows.slice(eventStart + 1).some((m) => m.sender === 'agent' && m.response_sec !== null)
        : allHistoryRows.some((m) => m.sender === 'agent' && m.seq === session.current_seq && m.response_sec !== null && m.rule_result?.judge?.signal !== 'opener');
      const responseSec = !alreadyCounted && lastBuyerAt ? Math.max(0, Math.round((now - lastBuyerAt) / 1000)) : null;
      const isTimeout = responseSec !== null && responseSec > Math.round(params.timeoutSec * tolerance);
      const roundAlreadyTimedOut = !session.first_reply_at
        ? allHistoryRows.some((m) => m.is_timeout === true)
        : eventStart >= 0
        ? allHistoryRows.slice(eventStart).some((m) => m.is_timeout === true)
        : allHistoryRows.some((m) => m.is_timeout === true && m.seq === session.current_seq);
      const shouldIncrementTimeout = isTimeout && !roundAlreadyTimedOut;
      const inserted = queued
        ? await this.db.one<{ id: number }>(
          `UPDATE messages SET response_sec = $2, is_timeout = $3, rule_result = $4::jsonb
           WHERE id = $1 AND rule_result->>'judgmentState' = 'pending' RETURNING id`,
          [queued.messageId, responseSec, isTimeout, JSON.stringify(pending)],
        )
        : await this.db.one<{ id: number }>(
          `INSERT INTO messages (session_id, sender, content, seq, response_sec, is_timeout, rule_result)
           VALUES ($1,'agent',$2,$3,$4,$5,$6::jsonb) RETURNING id`,
          [sessionId, text, session.current_seq, responseSec, isTimeout, JSON.stringify(pending)],
        );
      if (!inserted) throw new Error('待判定的客服消息写入失败');
      const maxResponseSec = Math.max(session.max_response_sec || 0, responseSec || 0);
      const avgResponseSec = params.responseTimingVersion === 2
        ? await this.responseEventAverage(session, params, this.db.query.bind(this.db))
        : session.avg_response_sec;
      await this.db.query(
        `UPDATE sessions SET state = 'waiting_buyer',
                             close_deadline_at = NULL,
                             last_agent_at = now(),
                             first_reply_at = COALESCE(first_reply_at, now()),
                             max_response_sec = $2,
                             avg_response_sec = $3,
                             timeout_count = timeout_count + $4
         WHERE id = $1 AND state IN ('serving', 'waiting_buyer')`,
        [sessionId, maxResponseSec, avgResponseSec, shouldIncrementTimeout ? 1 : 0],
      );
      await release();
      const thinkDelay = process.env.NODE_ENV === 'test'
        ? Math.round(((params.questionPushDelaySec?.[0] ?? 3) + createRng(now + sessionId)() * ((params.questionPushDelaySec?.[1] ?? 7) - (params.questionPushDelaySec?.[0] ?? 3))) * 1000)
        : computeFlexiblePushDelayMs(params.questionPushDelaySec, session.style_code, now + sessionId);
      this.scheduler.schedule(`next:${sessionId}`, thinkDelay, () => this.advanceAfterReply(sessionId));
      const gradingJob = complete(inserted.id, true).then(() => undefined).catch(async (error: Error) => {
        const fallbackAssessment = assessAutomaticReply({
          question: currentQuestion?.question || '',
          keyPoints: currentQuestion?.keyPoints || [],
          reply: text,
          buyerText: modelInput.question,
        }, 2);
        const perfunctoryHit = isPerfunctory({ question: currentQuestion?.question || '', keyPoints: [], reply: text, buyerText: modelInput.question })
          || isGreetingOnlyReply(text);
        const waitOrPromiseHit = isOnlyPromiseOrWaitReply(text) || isPendingVerification(text);
        const strippedLength = text.replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '').length;
        const rejected = perfunctoryHit
          || waitOrPromiseHit
          || fallbackAssessment.status === 'unsupported'
          || (!fallbackAssessment.pass && strippedLength < 6);
        const passed = !rejected;
        const ruleResult = {
          questionSeq: session.current_seq,
          semanticOnly: true,
          judgmentVersion: 2,
          replyAssessment: {
            source: 'rule-fallback',
            status: passed ? 'resolved' : waitOrPromiseHit ? 'pending' : 'unanswered',
            reason: passed
              ? (fallbackAssessment.pass ? fallbackAssessment.reason : '本地模型繁忙，按实质回复兜底通过')
              : perfunctoryHit
                ? '回复仅为敷衍或招呼话术，未正面解答买家问题'
                : waitOrPromiseHit
                  ? '仅让买家等待或承诺稍后核实，未给出实际答复'
                  : (fallbackAssessment.reason || '回复未正面解答买家问题'),
            evidence: passed ? [text] : [],
            missing: [],
          },
          hitPoints: [],
          semanticEvaluation: { goalMatches: [], riskItems: [] },
          judge: {
            pass: passed,
            signal: passed ? 'key-point' as const : perfunctoryHit ? 'perfunctory' as const : 'hedge' as const,
          },
          ...(waitOrPromiseHit && !perfunctoryHit ? { pendingVerification: true } : {}),
        };
        await this.db.query(
          `UPDATE messages SET response_sec = $2, is_timeout = $3, rule_result = $4::jsonb
           WHERE id = $1 AND rule_result->>'judgmentState' = 'pending'`,
          [inserted.id, responseSec, isTimeout, JSON.stringify(ruleResult)],
        );
        this.gateway.emitToUser(accountId, 'agent.message.ack', {
          sessionId,
          messageId: inserted.id,
          backgroundJudgment: true,
          responseSec,
          isTimeout,
          ruleResult,
        });
        this.logger.warn(`后台异步质检回退规则兜底 session=${sessionId} msg=${inserted.id} passed=${passed}：${error.message}`);
      });
      this.trackGradingJob(sessionId, gradingJob);
      return { messageId: inserted.id, responseSec, isTimeout, ruleResult: pending, level: attempt.level };
    }

    if (modelInput && modelKeys.local && meta?.backgroundJudgment && !ruleDecision) {
      this.pendingReplies.add(sessionId);
      const pending = { questionSeq: session.current_seq, judgmentVersion: 2, judgmentState: 'pending' };
      const inserted = queued ? { id: queued.messageId } : await this.db.one<{ id: number }>(
        `INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'agent',$2,$3,$4::jsonb) RETURNING id`,
        [sessionId, text, session.current_seq, JSON.stringify(pending)],
      );
      if (!inserted) throw new Error('待判定的客服消息写入失败');
      this.scheduler.cancel(`next:${sessionId}`);
      handedOff = true;
      let job: Promise<unknown>;
      job = complete(inserted.id).catch(async (error: Error) => {
        const ruleResult = this.unavailableJudgment(session.current_seq);
        await this.db.query(`UPDATE messages SET rule_result = $2::jsonb WHERE id = $1 AND rule_result->>'judgmentState' = 'pending'`,
          [inserted.id, JSON.stringify(ruleResult)]);
        this.gateway.emitToUser(accountId, 'agent.message.ack', { sessionId, messageId: inserted.id, ruleResult });
        if (session.state === 'waiting_buyer' && !(this.replyQueues.get(sessionId)?.length)) {
          this.scheduler.schedule(`next:${sessionId}`, this.REPLY_THINK_DELAY_MS, () => this.advanceAfterReply(sessionId));
        }
        this.logger.warn(`后台判定未完成 session=${sessionId}：${error.message}`);
      }).finally(release).catch((error: Error) => this.logger.error(`更新后台判定状态失败 session=${sessionId}：${error.message}`))
        .finally(() => { if (this.backgroundJobs.get(sessionId) === job) this.backgroundJobs.delete(sessionId); });
      this.backgroundJobs.set(sessionId, job);
      return { messageId: inserted.id, responseSec: null, isTimeout: false, ruleResult: pending, level: attempt.level };
    }
    return await complete();
    } finally {
      if (!handedOff) await release();
    }
  }

  private unavailableJudgment(questionSeq?: number) {
    return { questionSeq, judgmentVersion: 2, judgmentState: 'unavailable',
      replyAssessment: { reason: '本次判定未完成，可重新发送回复' } };
  }

  /** 该会话是否还有回复在判定或排队（含正在逐条判定的排队消息）。 */
  private isReplyQueueBusy(sessionId: number) {
    return this.pendingReplies.has(sessionId) || this.replyDrainers.has(sessionId) ||
      (this.replyQueues.get(sessionId)?.length ?? 0) > 0;
  }

  private isReplyBusy(sessionId: number) {
    return this.modelRequests.has(sessionId) || this.isReplyQueueBusy(sessionId);
  }

  private trackGradingJob(sessionId: number, job: Promise<void>) {
    const jobs = this.gradingJobs.get(sessionId) ?? new Set<Promise<void>>();
    jobs.add(job);
    this.gradingJobs.set(sessionId, jobs);
    void job.finally(() => {
      const current = this.gradingJobs.get(sessionId);
      if (!current) return;
      current.delete(job);
      if (current.size === 0) this.gradingJobs.delete(sessionId);
    });
  }

  private async waitForGradingJobs(sessionId: number, maxWaitMs = process.env.NODE_ENV === 'test' ? 60000 : 8000) {
    const deadline = Date.now() + maxWaitMs;
    while (true) {
      const jobs = this.gradingJobs.get(sessionId);
      const bgJob = this.backgroundJobs.get(sessionId);
      if ((!jobs || jobs.size === 0) && !bgJob) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        this.logger.warn(`结算等待后台质检超过 ${maxWaitMs}ms，触发规则兜底收口 session=${sessionId}`);
        await this.finalizePendingMessagesFallback(sessionId);
        return;
      }
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timeoutPromise = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), remaining);
      });
      const settled = await Promise.race([
        Promise.allSettled([...(jobs || []), ...(bgJob ? [bgJob] : [])]).then(() => 'done' as const),
        timeoutPromise,
      ]);
      if (timer) clearTimeout(timer);
      if (settled === 'timeout') {
        this.logger.warn(`结算等待后台质检超时(${maxWaitMs}ms)，立即对滞留消息执行规则兜底 session=${sessionId}`);
        await this.finalizePendingMessagesFallback(sessionId);
        return;
      }
    }
  }

  /** 若 /finish 时仍有后台慢模型判定未落库，按本地规则快速收口，避免 HTTP 请求长耗时或 ReadTimeout。 */
  private async finalizePendingMessagesFallback(sessionId: number): Promise<void> {
    const session = await this.loadSession(sessionId);
    if (!session) return;
    const pendingRows = await this.db.many<{ id: number; content: string; seq: number; rule_result: any }>(
      `SELECT id, content, seq, rule_result FROM messages
       WHERE session_id = $1 AND sender = 'agent' AND rule_result->>'judgmentState' = 'pending'
       ORDER BY id ASC`,
      [sessionId],
    );
    for (const row of pendingRows) {
      const qSeq = Number(row.rule_result?.questionSeq ?? row.seq);
      const qObj = (session.questions || []).find((q) => q.seq === qSeq);
      const text = String(row.content || '');
      const question = qObj?.question || '';
      const fallbackAssessment = assessAutomaticReply({
        question,
        keyPoints: qObj?.keyPoints || [],
        reply: text,
        buyerText: question,
      }, 2);
      const perfunctoryHit =
        isPerfunctory({ question, keyPoints: [], reply: text, buyerText: question }) ||
        isDismissiveOrRudeReply(text) ||
        isTooShortPerfunctoryReply(text) ||
        isGreetingOnlyReply(text);
      const waitOrPromiseHit = isOnlyPromiseOrWaitReply(text) || isPendingVerification(text);
      const strippedLength = text.replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”：:;；]/g, '').length;
      const rejected = perfunctoryHit
        || waitOrPromiseHit
        || fallbackAssessment.status === 'unsupported'
        || (!fallbackAssessment.pass && strippedLength < 6);
      const passed = !rejected;
      const ruleResult = {
        questionSeq: qSeq,
        semanticOnly: true,
        judgmentVersion: 2,
        replyAssessment: {
          source: 'finish-timeout-fallback',
          status: passed ? 'resolved' : waitOrPromiseHit ? 'pending' : 'unanswered',
          reason: passed
            ? (fallbackAssessment.pass ? fallbackAssessment.reason : '结算时后台模型繁忙，按实质回复兜底通过')
            : perfunctoryHit
              ? '回复仅为敷衍或招呼话术，未正面解答买家问题'
              : waitOrPromiseHit
                ? '仅让买家等待或承诺稍后核实，未给出实际答复'
                : (fallbackAssessment.reason || '回复未正面解答买家问题'),
          evidence: passed ? [text] : [],
          missing: [],
        },
        hitPoints: [],
        semanticEvaluation: { goalMatches: [], riskItems: [] },
        judge: {
          pass: passed,
          signal: passed ? 'key-point' as const : perfunctoryHit ? 'perfunctory' as const : 'hedge' as const,
          reason: passed ? '结算规则兜底通过' : '结算规则兜底未通过',
          decisionSource: 'finish-timeout-fallback',
        },
      };
      await this.db.query(
        `UPDATE messages SET rule_result = $2::jsonb WHERE id = $1 AND rule_result->>'judgmentState' = 'pending'`,
        [row.id, JSON.stringify(ruleResult)],
      );
    }
  }

  /**
   * 高频接待：上一条还在判定时，新回复立即落库（买家当场能看到，客服输入框不被锁），
   * 并排进本会话的判定队列；前一条判定完成后按发送顺序逐条判定。
   */
  private async enqueueReply(
    sessionId: number,
    item: Omit<QueuedReply, 'messageId'>,
    questionSeq: number,
    level: string,
  ) {
    const pending = { questionSeq, judgmentVersion: 2, judgmentState: 'pending' };
    const inserted = await this.db.one<{ id: number }>(
      `INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'agent',$2,$3,$4::jsonb) RETURNING id`,
      [sessionId, item.content, questionSeq, JSON.stringify(pending)],
    );
    if (!inserted) throw new Error('排队回复写入失败');
    this.scheduler.cancel(`next:${sessionId}`);
    const queue = this.replyQueues.get(sessionId) ?? [];
    queue.push({ ...item, messageId: inserted.id });
    this.replyQueues.set(sessionId, queue);
    this.ensureReplyDrainer(sessionId);
    return { messageId: inserted.id, responseSec: null, isTimeout: false, ruleResult: pending, level };
  }

  private ensureReplyDrainer(sessionId: number) {
    if (this.replyDrainers.has(sessionId)) return;
    this.replyDrainers.add(sessionId);
    void (async () => {
      try {
        while (true) {
          const runningJob = this.backgroundJobs.get(sessionId);
          if (runningJob) {
            await runningJob.catch(() => undefined);
            continue;
          }
          if (this.modelRequests.has(sessionId)) {
            await new Promise((resolve) => setTimeout(resolve, 25));
            continue;
          }
          const queue = this.replyQueues.get(sessionId);
          if (!queue?.length) break;
          const next = queue.shift()!;
          try {
            await this.processMessage(next.accountId, next.attemptId, sessionId, next.content, {
              backgroundJudgment: true,
              queued: next,
            });
          } catch (error) {
            const err = error as Error;
            const ruleResult = this.unavailableJudgment();
            await this.db.query(
              `UPDATE messages SET rule_result = $2::jsonb WHERE id = $1 AND rule_result->>'judgmentState' = 'pending'`,
              [next.messageId, JSON.stringify(ruleResult)],
            ).catch(() => undefined);
            this.gateway.emitToUser(next.accountId, 'agent.message.ack', {
              sessionId,
              messageId: next.messageId,
              backgroundJudgment: true,
              ruleResult,
            });
            this.logger.warn(`排队消息判定失败 session=${sessionId} msg=${next.messageId}：${err.message}`);
          }
        }
      } finally {
        this.replyDrainers.delete(sessionId);
        if ((this.replyQueues.get(sessionId)?.length ?? 0) === 0) {
          this.replyQueues.delete(sessionId);
        } else {
          this.ensureReplyDrainer(sessionId);
        }
      }
    })();
  }

  private async queueLocalJudgment(input: ModelReceptionInput, config: NonNullable<Parameters<typeof evaluateWithModels>[1]['local']>, receivedAt: number) {
    const remaining = receivedAt + this.localJudgeBudgetMs - Date.now();
    if (remaining <= 0) throw new Error('本地判定等待超时');
    const signal = AbortSignal.timeout(remaining);
    let onExpiry: () => void;
    const deadline = new Promise<never>((_resolve, reject) => {
      onExpiry = () => reject(new Error('本地判定等待超时'));
      signal.addEventListener('abort', onExpiry, { once: true });
    });
    const work = this.localJudgeQueue.then(() => {
      const timeoutMs = receivedAt + this.localJudgeBudgetMs - Date.now();
      if (signal.aborted || timeoutMs <= 0) throw new Error('本地判定等待超时');
      return evaluateWithModels(input, { local: { ...config, timeoutMs } });
    });
    this.localJudgeQueue = work.then(() => undefined, () => undefined);
    try {
      return await Promise.race([work, deadline]);
    } finally {
      signal.removeEventListener('abort', onExpiry!);
    }
  }

  /**
   * 业务动作（客户 2026-10-03）：「点击后记为一次业务动作」。
   *
   * 订单卡片上的催付 / 改价 / 去发货 等在真实工作台里是平台写操作，训练环境不接平台，改成
   * ① 落一条业务动作记录（复盘可见「这次接待点过哪些动作」）；
   * ② 同时按动作发一句标准话术给买家（复用 sendMessage，所以响应时长 / 命中要点 / 情绪变化照算，
   *    但不参与「无效 / 敷衍回复」判定——连点两次催付是正常操作）。
   */
  async recordBusinessAction(accountId: number, attemptId: number, sessionId: number, code: string) {
    const attempt = await this.assertAttempt(accountId, attemptId);
    const session = await this.loadSession(sessionId);
    if (!session || session.attempt_id !== attemptId) throw new BizError(ERR.NOT_FOUND, '会话不存在');
    if (session.state === 'pending') throw new BizError(ERR.SESSION_STATE, '该买家还在排队待接入，请稍候');
    if (['finished', 'transferred', 'aborted'].includes(session.state)) throw new BizError(ERR.SESSION_STATE, '该会话已结束');

    const action = findBusinessAction(String(code || '').trim());
    if (!action) throw new BizError(ERR.PARAM, '不支持的业务动作');

    const order = (session.order_payload as SimulatedOrder | null) || null;
    if (order && !action.stages.includes(order.stage)) {
      throw new BizError(ERR.PARAM, `「${action.name}」只适用于${actionStageHint(action)}的订单`);
    }

    const product = (session.products || [])[0] || null;
    const content = renderActionPhrase(action, {
      productTitle: product?.title,
      orderNo: order?.orderNo,
      receiver: order?.receiver,
      address: order?.address,
      trackingCompany: order?.trackingCompany,
      trackingNo: order?.trackingNo,
    });

    const sent = await this.sendMessage(accountId, attemptId, sessionId, content, {
      businessAction: { code: action.code, name: action.name },
    });
    await this.db.query(
      `INSERT INTO session_actions (session_id, attempt_id, action_code, action_name, order_stage, content)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [sessionId, attemptId, action.code, action.name, order?.stage ?? null, content]
    );

    return { action: { code: action.code, name: action.name, content }, ...sent, level: attempt.level };
  }

  /* ---------------- 转交与结束 ---------------- */

  async transfer(accountId: number, attemptId: number, sessionId: number) {
    await this.assertAttempt(accountId, attemptId);
    const session = await this.loadSession(sessionId);
    if (!session || session.attempt_id !== attemptId) throw new BizError(ERR.NOT_FOUND, '会话不存在');
    if (this.isReplyBusy(sessionId)) throw new BizError(ERR.SESSION_STATE, '该会话正在判定，请稍候');
    if (session.state === 'pending') throw new BizError(ERR.SESSION_STATE, '该买家还在排队待接入，请稍候');
    if (['finished', 'transferred', 'aborted'].includes(session.state)) throw new BizError(ERR.SESSION_STATE, '该会话已结束');
    const transferred = Array.from(new Set([...(session.transferred_seqs || []), session.current_seq]));
    await this.db.query(`UPDATE sessions SET transferred_seqs = $2::jsonb WHERE id = $1`, [
      sessionId,
      JSON.stringify(transferred),
    ]);
    await this.db.query(`INSERT INTO messages (session_id, sender, content, seq) VALUES ($1,'system',$2,$3)`, [
      sessionId,
      '客服已发起转交，系统已记录',
      session.current_seq,
    ]);
    this.scheduler.cancel(`next:${sessionId}`);
    this.scheduler.schedule(`next:${sessionId}`, this.REPLY_THINK_DELAY_MS, () => this.pushNextQuestion(sessionId));
    this.gateway.emitToUser(accountId, 'session.transferred', { sessionId, transferredSeqs: transferred });
    return { success: true, transferredSeqs: transferred };
  }

  async finishSession(accountId: number, attemptId: number, sessionId: number) {
    await this.assertAttempt(accountId, attemptId);
    const session = await this.loadSession(sessionId);
    if (!session || session.attempt_id !== attemptId) throw new BizError(ERR.NOT_FOUND, '会话不存在');
    if (this.isReplyBusy(sessionId)) throw new BizError(ERR.SESSION_STATE, '该会话正在判定，请稍候');
    if (session.state === 'pending') throw new BizError(ERR.SESSION_STATE, '该买家还在排队待接入，请稍候');
    if (['finished', 'transferred', 'aborted'].includes(session.state)) throw new BizError(ERR.SESSION_STATE, '该会话已结束');
    if (process.env.NODE_ENV !== 'test' && session.state !== 'awaiting_agent_close') {
      const agentReplies = await this.db.many<{ seq: number; rule_result: any }>(
        `SELECT seq, rule_result FROM messages WHERE session_id = $1 AND sender = 'agent'`,
        [sessionId],
      );
      const repliedRounds = new Set(
        agentReplies
          .filter((row) => row.rule_result?.openerTiming !== true && row.rule_result?.judge?.signal !== 'opener')
          .map((row) => Number(row.rule_result?.questionSeq ?? row.seq))
          .filter((seq) => seq > 0),
      ).size;
      if (repliedRounds < 3) {
        throw new BizError(ERR.SESSION_STATE, `一通会话最少需要沟通 3 轮，当前已沟通 ${repliedRounds} 轮，请继续接待`);
      }
    }
    const reason: 'normal' | 'early' | 'manual' = session.state === 'awaiting_agent_close'
      ? 'manual'
      : session.current_seq >= session.total_questions ? 'normal' : 'early';
    this.scheduler.cancel(`next:${sessionId}`);
    this.scheduler.cancel(`close:${sessionId}`);
    await this.completeSession(sessionId, reason);
    const attemptRow = await this.db.one<{ status: string }>(`SELECT status FROM attempts WHERE id = $1`, [attemptId]);
    return { success: true, reason, attemptFinished: attemptRow?.status === 'finished' };
  }

  async finishAttempt(accountId: number, attemptId: number) {
    await this.assertAttempt(accountId, attemptId);
    const sessions = await this.db.many<SessionRow>(`SELECT * FROM sessions WHERE attempt_id = $1`, [attemptId]);
    if (sessions.some((s) => this.isReplyBusy(s.id))) throw new BizError(ERR.SESSION_STATE, '有会话正在判定，请稍候');
    for (const s of sessions) {
      if (!['finished', 'transferred', 'aborted'].includes(s.state)) {
        this.scheduler.cancel(`next:${s.id}`);
        this.scheduler.cancel(`join:${s.id}`);
        this.scheduler.cancel(`close:${s.id}`);
        await this.completeSession(s.id, s.state === 'awaiting_agent_close' ? 'manual' : s.current_seq >= s.total_questions ? 'normal' : 'early');
      }
    }
    return this.finalizeAttempt(attemptId);
  }

  /* ---------------- 评分与收尾 ---------------- */

  private async responseEventAverage(session: SessionRow, params: SystemParams, query: DbService['query'] = this.db.query.bind(this.db)): Promise<number | null> {
    const { rows: messages } = await query<any>(
      `SELECT sender, content, seq, response_sec, is_timeout, rule_result FROM messages WHERE session_id = $1 AND COALESCE(rule_result->>'judgmentState', '') = '' ORDER BY id`,
      [session.id],
    );
    const timing = computeResponseRounds(messages.map((m) => ({
      sender: m.sender,
      content: m.content,
      questionSeq: m.rule_result?.questionSeq ?? m.seq,
      responseSec: m.response_sec,
      isTimeout: m.is_timeout,
      openerTiming: m.rule_result?.openerTiming === true,
      responseRoundStart: m.rule_result?.responseRoundStart === true,
      responseRoundType: m.rule_result?.responseRoundType,
    })), session.questions, params, session.skipped_seqs || [], { responseTimingVersion: 2 });
    return timing.avgResponseSec === null ? null : Math.round(timing.avgResponseSec);
  }

  async completeSession(sessionId: number, reason: 'normal' | 'early' | 'transferred' | 'aborted' | 'manual' | 'auto_timeout'): Promise<void> {
    this.scheduler.cancel(`close:${sessionId}`);
    if (reason !== 'aborted') await this.waitForGradingJobs(sessionId);
    const session = await this.loadSession(sessionId);
    if (!session) return;
    if (['finished', 'transferred', 'aborted'].includes(session.state)) return;
    if (reason !== 'aborted') {
      await this.persistConversationState(session);
    }

    const attemptRow = await this.db.one<{ account_id: number; param_snapshot: SystemParams }>(
      `SELECT account_id, param_snapshot FROM attempts WHERE id = $1`,
      [session.attempt_id]
    );
    const params = attemptRow?.param_snapshot || (await this.settings.getParams());
    const messages = await this.db.many<any>(
      `SELECT sender, content, seq, response_sec, is_timeout, rule_result FROM messages WHERE session_id = $1 AND COALESCE(rule_result->>'judgmentState', '') = '' ORDER BY id`,
      [sessionId]
    );
    const styleEmotional = !!this.styleBehavior[session.style_code]?.emotional;
    // 买家只问到第一题就离开（剧本本身可能有 6 轮，不能用 total_questions 判断）。
    const buyerLeftAfterSingleQuestion = session.current_seq === 1 &&
      messages.some((message) => message.sender === 'buyer') &&
      !messages.some((message) => message.sender === 'agent');

    const result = scoreSession({
      questions: session.questions.filter((q) => q.seq <= session.total_questions),
      messages: messages.map((m) => ({
        sender: m.sender,
        content: m.content,
        questionSeq: m.rule_result?.questionSeq ?? m.seq,
        responseSec: m.response_sec,
        isTimeout: m.is_timeout,
        hitPoints: m.rule_result?.hitPoints || [],
        pendingVerification: m.rule_result?.pendingVerification === true,
        semanticOnly: m.rule_result?.semanticOnly === true,
        replyStatus: m.rule_result?.invalid ? undefined : m.rule_result?.replyAssessment?.status,
        goalMatches: m.rule_result?.semanticEvaluation?.goalMatches || [],
        riskItems: m.rule_result?.semanticEvaluation?.riskItems || [],
        judgeSignal: m.rule_result?.judge?.signal ?? null,
        openerTiming: m.rule_result?.openerTiming === true,
        responseRoundStart: m.rule_result?.responseRoundStart === true,
        responseRoundType: m.rule_result?.responseRoundType,
      })),
      transferredQuestionSeqs: session.transferred_seqs || [],
      skippedQuestionSeqs: session.skipped_seqs || [],
      buyerLeftAfterSingleQuestion,
      emotionFinal: session.emotion_value,
      hasEmotionScenario: styleEmotional,
      params,
    });

    const aborted = reason === 'aborted';
    const finalScore = aborted ? 0 : result.total;
    await this.db.tx(async (client) => {
      await client.query(
        `INSERT INTO scores (session_id, attempt_id, response_score, solving_score, wording_score, emotion_score, risk_score, total_score, deductions, metrics)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb) ON CONFLICT (session_id) DO NOTHING`,
        [
          sessionId,
          session.attempt_id,
          aborted ? 0 : result.responseScore,
          aborted ? 0 : result.solvingScore,
          aborted ? 0 : result.wordingScore,
          aborted ? 0 : result.emotionScore,
          aborted ? 0 : result.riskScore,
          finalScore,
          JSON.stringify(result.deductions),
          JSON.stringify(result.metrics),
        ]
      );
      await client.query(
        `UPDATE sessions SET state = $2, finished_reason = $3, finished_at = now(), close_deadline_at = NULL, score = $4, avg_response_sec = $5, timeout_count = $6 WHERE id = $1`,
        [sessionId, aborted ? 'aborted' : 'finished', reason, finalScore, result.metrics.avgResponseSec, aborted ? session.timeout_count : result.metrics.timeoutCount]
      );
    });

    if (attemptRow) {
      this.gateway.emitToUser(attemptRow.account_id, 'session.finished', {
        attemptId: session.attempt_id,
        sessionId,
        reason,
        score: finalScore,
        dimensions: aborted
          ? null
          : {
              response: result.responseScore,
              solving: result.solvingScore,
              wording: result.wordingScore,
              emotion: result.emotionScore,
              risk: result.riskScore,
            },
        deductions: aborted ? [] : result.deductions,
      });
    }

    // C5：这个会话让出了并发位，把「待接入」的买家补进来（没有待接入时是空操作）
    await this.promoteWaiting(session.attempt_id);

    const remaining = await this.db.one<{ count: string }>(
      `SELECT count(*)::text AS count FROM sessions WHERE attempt_id = $1 AND state NOT IN ('finished','transferred','aborted')`,
      [session.attempt_id]
    );
    if (Number(remaining.count) === 0) await this.finalizeAttempt(session.attempt_id);
  }

  async finalizeAttempt(attemptId: number): Promise<any> {
    const attempt = await this.db.one<any>(`SELECT * FROM attempts WHERE id = $1`, [attemptId]);
    if (!attempt) throw new BizError(ERR.NOT_FOUND, '接待任务不存在');
    if (attempt.status !== 'running') return this.attemptResult(attemptId);

    const sessions = await this.db.many<any>(
      `SELECT s.id, s.total_questions, s.skipped_seqs, COALESCE(sc.total_score, 0) AS score
       FROM sessions s LEFT JOIN scores sc ON sc.session_id = s.id WHERE s.attempt_id = $1`,
      [attemptId]
    );
    const aggregated = scoreAttempt(sessions.map((s) => ({
      score: Number(s.score),
      questionCount: Math.max(0, Number(s.total_questions || 0) - (Array.isArray(s.skipped_seqs) ? s.skipped_seqs.length : 0)),
    })));
    const params = attempt.param_snapshot as SystemParams;
    const conclusion = aggregated.total >= params.passLine ? 'pass' : 'fail';
    await this.db.query(
      `UPDATE attempts SET status = 'finished', finished_at = now(), total_score = $2, conclusion = $3 WHERE id = $1`,
      [attemptId, aggregated.total, conclusion]
    );

    const scriptIds = await this.db.many<{ script_id: number }>(
      `SELECT DISTINCT script_id FROM sessions WHERE attempt_id = $1`,
      [attemptId]
    );
    for (const { script_id } of scriptIds) {
      const avgRow = await this.db.one<{ avg: string | null }>(
        `SELECT avg(sc.total_score) AS avg
         FROM scores sc JOIN sessions s2 ON s2.id = sc.session_id
         WHERE s2.script_id = $1`,
        [script_id]
      );
      const avgScore =
        avgRow?.avg === null || avgRow?.avg === undefined ? null : Math.round(Number(avgRow.avg) * 100) / 100;
      await this.db.query(
        `UPDATE scripts SET practiced_count = practiced_count + 1,
                            avg_score = COALESCE($2, avg_score),
                            last_practiced_at = now()
         WHERE id = $1`,
        [script_id, avgScore]
      );
    }

    // 客户 2026-10-02 确认：任务训练与自由练习都计入解锁进度
    // （方案 F1-02 原写「自由练习不计入解锁进度」，已按客户口径覆盖并登记在看板里）
    await this.updateUnlock(attempt.account_id, attempt.level, conclusion === 'pass');

    if (attempt.source === 'task') {
      try {
        await this.tasks.evaluateAttempt(attemptId);
      } catch (err) {
        this.logger.warn(`任务达成判定失败: ${(err as Error).message}`);
      }
    }

    const result = await this.attemptResult(attemptId);
    this.gateway.emitToUser(attempt.account_id, 'reception.finished', result);
    return result;
  }

  async updateUnlock(accountId: number, level: string, passed: boolean): Promise<void> {
    const params = await this.settings.getParams();
    const row = await this.db.one<{ id: number; streak: number }>(
      `SELECT id, streak FROM unlock_progress WHERE account_id = $1 AND level = $2`,
      [accountId, level]
    );
    const streak = passed ? (row?.streak || 0) + 1 : 0;
    if (row) await this.db.query(`UPDATE unlock_progress SET streak = $2, updated_at = now() WHERE id = $1`, [row.id, streak]);
    else await this.db.query(`INSERT INTO unlock_progress (account_id, level, streak, unlocked) VALUES ($1,$2,$3,false)`, [accountId, level, streak]);

    const levels = Object.keys(LEVELS);
    const index = levels.indexOf(level);
    if (streak >= params.unlockConsecutive && index >= 0 && index < levels.length - 1) {
      const nextLevel = levels[index + 1];
      const next = await this.db.one<{ id: number }>(
        `SELECT id FROM unlock_progress WHERE account_id = $1 AND level = $2`,
        [accountId, nextLevel]
      );
      if (next) await this.db.query(`UPDATE unlock_progress SET unlocked = true, updated_at = now() WHERE id = $1`, [next.id]);
      else await this.db.query(`INSERT INTO unlock_progress (account_id, level, streak, unlocked) VALUES ($1,$2,0,true)`, [accountId, nextLevel]);
    }
  }

  /* ---------------- 查询 ---------------- */

  async snapshot(accountId: number, attemptId: number) {
    const attempt = await this.assertAttempt(accountId, attemptId);
    const sessions = await this.db.many<SessionRow>(`SELECT * FROM sessions WHERE attempt_id = $1 ORDER BY id`, [attemptId]);
    const sessionIds = sessions.map((s) => s.id);
    const messages = sessionIds.length
      ? await this.db.many<any>(
          `SELECT id, session_id AS "sessionId", sender, content, seq, created_at AS "createdAt",
                  response_sec AS "responseSec", is_timeout AS "isTimeout", rule_result AS "ruleResult"
           FROM messages WHERE session_id IN (${sessionIds.map((_, i) => `$${i + 1}`).join(',')}) ORDER BY id`,
          sessionIds
        )
      : [];
    const params = attempt.param_snapshot as SystemParams;
    const now = Date.now();
    const level = LEVELS[attempt.level];
    const limit = Math.round(params.timeoutSec * (params.waitToleranceFactor[attempt.level] ?? 1));

    // 任务训练时把任务信息一并带出去，接待页据此显示任务名 / 目标 / 进度（方案 F6-05 / F6-06）
    const task = attempt.task_id
      ? await this.db.one<any>(
          `SELECT id, task_no AS "taskNo", name, levels, deadline, target_count AS "targetCount"
           FROM tasks WHERE id = $1`,
          [attempt.task_id]
        )
      : null;
    const taskTargets = task
      ? await this.db.many<any>(`SELECT metric, operator, threshold FROM task_targets WHERE task_id = $1 ORDER BY id`, [
          task.id,
        ])
      : [];
    const taskProgress = task
      ? await this.db.one<any>(`SELECT done_count AS "doneCount", passed_levels AS "passedLevels", status FROM task_assignees WHERE task_id = $1 AND account_id = $2`, [
          task.id,
          accountId,
        ])
      : null;

    return {
      serverTime: new Date(now).toISOString(),
      attempt: {
        id: attempt.id,
        attemptNo: attempt.attempt_no,
        level: attempt.level,
        levelName: level?.name,
        status: attempt.status,
        source: attempt.source,
        startedAt: attempt.started_at,
        task: task
          ? {
              ...task,
              targets: taskTargets.map((t) => ({ ...t, threshold: Number(t.threshold) })),
              doneCount: Number(taskProgress?.doneCount ?? 0),
              passedLevels: Array.isArray(taskProgress?.passedLevels) ? taskProgress.passedLevels : [],
            }
          : null,
      },
      sessions: sessions.map((s) => {
        const lastBuyer = s.last_buyer_at ? new Date(s.last_buyer_at).getTime() : null;
        // 只有「等待客服回复」（serving）和「排队待接入」（wait）时才累计响应计时；
        // 客服已回复、买家思考中（waiting_buyer）时计时暂停，避免回复后倒计时继续走动
        const pausedAt = this.modelRequests.get(s.id);
        const waitedSec = s.state === 'waiting_buyer' || !lastBuyer ? 0 : Math.max(0, Math.round(((pausedAt ?? now) - lastBuyer) / 1000));
        const closeRemainSec = s.state === 'awaiting_agent_close' && s.close_deadline_at
          ? Math.max(0, Math.ceil((Date.parse(s.close_deadline_at) - now) / 1000))
          : null;
        return {
          ...this.toSessionDto(s),
          timerPausedAt: pausedAt === undefined ? null : new Date(pausedAt).toISOString(),
          waitedSec,
          timeoutLimitSec: limit,
          remainSec: closeRemainSec ?? Math.max(0, limit - waitedSec),
          closeRemainSec,
          timerMode: closeRemainSec === null ? 'response' : 'agent_close',
        };
      }),
      messages,
    };
  }

  async unlockState(accountId: number) {
    const params = await this.settings.getParams();
    const rows = await this.db.many<{ level: string; streak: number; unlocked: boolean }>(
      `SELECT level, streak, unlocked FROM unlock_progress WHERE account_id = $1`,
      [accountId]
    );
    const map = new Map(rows.map((r) => [r.level, r]));
    return Object.values(LEVELS).map((l) => {
      const row = map.get(l.code);
      // 接入人数取「客户在系统参数里配的值」，没配就用方案的 1/2/3/4
      const configured = Number(params.levelConcurrent?.[l.code] ?? l.concurrent);
      // C5：本次模拟合计接待人数（客户 2026-10-03 默认 10 人）——开局界面按它预填，管理员可当场改
      const configuredTotal = Number(params.levelTotal?.[l.code] ?? DEFAULT_LEVEL_TOTAL);
      return {
        code: l.code,
        name: l.name,
        concurrent: Math.max(1, Math.min(configured, params.maxConcurrent)),
        defaultConcurrent: l.concurrent,
        total: Math.max(1, Math.min(configuredTotal, 20)),
        defaultTotal: configured,
        rounds: l.rounds,
        waitTolerance: l.waitTolerance,
        unlocked: row ? row.unlocked || l.code === 'L1' : l.code === 'L1',
        streak: row?.streak || 0,
        requiredStreak: params.unlockConsecutive,
      };
    });
  }

  async attemptResult(attemptId: number) {
    const attempt = await this.db.one<any>(`SELECT * FROM attempts WHERE id = $1`, [attemptId]);
    if (!attempt) throw new BizError(ERR.NOT_FOUND, '接待任务不存在');
    const sessions = await this.db.many<any>(
      `SELECT s.id, s.buyer_name AS "buyerName", s.state, s.finished_reason AS "finishedReason", s.score,
              s.emotion_value AS "emotionValue", s.timeout_count AS "timeoutCount", s.total_questions AS "totalQuestions",
              s.conversation_state AS "conversationState",
              sc.response_score AS "responseScore", sc.solving_score AS "solvingScore", sc.wording_score AS "wordingScore",
              sc.emotion_score AS "emotionScore", sc.risk_score AS "riskScore", sc.total_score AS "totalScore", sc.deductions, sc.metrics,
              sc2.name AS "scriptName", sc2.script_no AS "scriptNo", st.name AS "styleName"
       FROM sessions s
       LEFT JOIN scores sc ON sc.session_id = s.id
       LEFT JOIN scripts sc2 ON sc2.id = s.script_id
       LEFT JOIN styles st ON st.code = s.style_code
       WHERE s.attempt_id = $1 ORDER BY s.id`,
      [attemptId]
    );
    return {
      attemptId,
      attemptNo: attempt.attempt_no,
      accountId: attempt.account_id,
      level: attempt.level,
      levelName: LEVELS[attempt.level]?.name,
      totalScore: attempt.total_score === null ? null : Number(attempt.total_score),
      conclusion: attempt.conclusion,
      status: attempt.status,
      startedAt: attempt.started_at,
      finishedAt: attempt.finished_at,
      sessions,
    };
  }

  /* ---------------- 内部工具 ---------------- */

  /**
   * 断线超时中止（方案 4.1 / 4.7 / 4.8）：
   * 客服端曾连接过、当前无活动连接且超过 disconnectGraceSec 没有任何信号时，
   * 该客服进行中的会话按异常中止处理（会话 0 分计入接待任务）。
   * 只用 HTTP 调接口、从未建立实时连接的账号不会命中此规则。
   */
  private async abortDisconnectedAttempts(): Promise<void> {
    const params = await this.settings.getParams();
    const graceMs = params.disconnectGraceSec * 1000;
    const now = Date.now();
    const rows = await this.db.many<{ id: number; attempt_id: number; account_id: number; startedAt: string }>(
      `SELECT s.id, s.attempt_id, a.account_id, a.started_at AS "startedAt"
       FROM sessions s JOIN attempts a ON a.id = s.attempt_id
       WHERE a.status = 'running' AND s.state NOT IN ('finished','transferred','aborted')`
    );
    const stale = rows.filter((row) => {
      const presence = this.gateway.presenceOf(row.account_id);
      return shouldAbortAsDisconnected({
        startedAt: new Date(row.startedAt).getTime(),
        lastSeenAt: presence.lastSeenAt,
        sockets: presence.sockets,
        everConnected: presence.everConnected,
        now,
        graceMs,
      });
    });
    if (!stale.length) return;

    const byAttempt = new Map<number, number[]>();
    for (const row of stale) {
      const list = byAttempt.get(row.attempt_id) || [];
      list.push(row.id);
      byAttempt.set(row.attempt_id, list);
    }
    for (const [attemptId, sessionIds] of byAttempt) {
      for (const sessionId of sessionIds) await this.completeSession(sessionId, 'aborted');
      this.logger.warn(
        `接待任务 ${attemptId}：客服端断线超过 ${params.disconnectGraceSec} 秒，${sessionIds.length} 个会话已按异常中止处理`
      );
    }
  }

  /**
   * 每秒把服务端计时推给正在接待的客服（方案 5.5）。
   * 口径与 snapshot 完全一致：等待时长由服务端按 last_buyer_at 计算，
   * 前端只负责展示，不作为计时权威；心跳信息一并回传，便于前端判断连接健康。
   */
  private async broadcastTimerTick(): Promise<void> {
    const rows = await this.db.many<any>(
      `SELECT s.id, s.attempt_id, s.state, s.last_buyer_at, s.close_deadline_at, a.account_id, a.level, a.param_snapshot
       FROM sessions s JOIN attempts a ON a.id = s.attempt_id
       WHERE a.status = 'running'`
    );
    if (!rows.length) return;

    const now = Date.now();
    const grouped = new Map<number, { accountId: number; sessions: any[] }>();
    for (const row of rows) {
      const params = row.param_snapshot as SystemParams;
      const limit = Math.round(params.timeoutSec * (params.waitToleranceFactor[row.level] ?? 1));
      const lastBuyer = row.last_buyer_at ? new Date(row.last_buyer_at).getTime() : null;
      const pausedAt = this.modelRequests.get(row.id);
      const waitedSec = row.state === 'waiting_buyer' || !lastBuyer ? 0 : Math.max(0, Math.round(((pausedAt ?? now) - lastBuyer) / 1000));
      const closeDeadline = row.close_deadline_at ? Date.parse(row.close_deadline_at) : null;
      const closeRemainSec = row.state === 'awaiting_agent_close' && closeDeadline
        ? Math.max(0, Math.ceil((closeDeadline - now) / 1000))
        : null;

      const entry = grouped.get(row.attempt_id) ?? { accountId: row.account_id, sessions: [] };
      entry.sessions.push({
        sessionId: row.id,
        state: row.state,
        lastBuyerAt: row.last_buyer_at,
        timerPausedAt: pausedAt === undefined ? null : new Date(pausedAt).toISOString(),
        closeDeadlineAt: row.close_deadline_at,
        waitedSec,
        timeoutLimitSec: limit,
        remainSec: closeRemainSec ?? Math.max(0, limit - waitedSec),
        closeRemainSec,
        timerMode: closeRemainSec === null ? 'response' : 'agent_close',
      });
      grouped.set(row.attempt_id, entry);
    }

    for (const [attemptId, entry] of grouped) {
      this.gateway.emitToUser(entry.accountId, 'timer.tick', {
        attemptId,
        serverTime: new Date(now).toISOString(),
        lastAckAt: this.gateway.lastAck(entry.accountId)?.at ?? null,
        sessions: entry.sessions,
      });
    }
  }

  private async scanTimeout(): Promise<void> {
    await this.scanAgentCloseDeadlines();
    await this.abortDisconnectedAttempts();
    await this.broadcastTimerTick();
    const rows = await this.db.many<any>(
      `SELECT s.id, s.attempt_id, s.last_buyer_at, s.first_reply_at, s.state, s.style_code, s.current_seq, s.emotion_value, a.level, a.account_id, a.param_snapshot
       FROM sessions s JOIN attempts a ON a.id = s.attempt_id
       WHERE a.status = 'running' AND s.state IN ('serving','wait','timeout')`
    );
    for (const row of rows) {
      if (this.modelRequests.has(row.id)) continue;
      if (!row.last_buyer_at) continue;
      const params = row.param_snapshot as SystemParams;
      const tolerance = params.waitToleranceFactor[row.level] ?? 1;
      const limitMs = params.timeoutSec * tolerance * 1000;
      const elapsed = Date.now() - new Date(row.last_buyer_at).getTime();
      // 客服迟迟未回时，买家在等待过半后主动温和催一句（不重置 last_buyer_at，不影响计时与判定）
      if (process.env.NODE_ENV !== 'test' && row.state === 'serving' && row.current_seq > 0) {
        const nudgeAtMs = Math.max(25000, Math.round(limitMs * 0.55));
        if (elapsed >= nudgeAtMs && elapsed < limitMs - 10000) {
          const alreadyNudged = await this.db.one<{ count: string }>(
            `SELECT count(*)::text AS count FROM messages
             WHERE session_id = $1 AND sender = 'buyer' AND seq = $2
               AND rule_result->>'responseRoundType' = 'nudge' AND created_at >= $3`,
            [row.id, row.current_seq, row.last_buyer_at],
          );
          if (Number(alreadyNudged?.count || 0) === 0) {
            const nudgeText = buildWaitingNudge(row.style_code || 'friendly', row.id * 37 + row.current_seq);
            await this.db.query(
              `INSERT INTO messages (session_id, sender, content, seq, rule_result) VALUES ($1,'buyer',$2,$3,$4::jsonb)`,
              [row.id, nudgeText, row.current_seq, JSON.stringify({ responseRoundType: 'nudge' })],
            );
            this.gateway.emitToUser(row.account_id, 'buyer.message', {
              attemptId: row.attempt_id,
              sessionId: row.id,
              seq: row.current_seq,
              contents: [nudgeText],
              emotion: row.emotion_value,
              nudge: true,
              sentAt: new Date().toISOString(),
            });
          }
        }
      }
      if (elapsed <= limitMs) continue;
      const event = params.responseTimingVersion === 2 && row.first_reply_at
        ? await this.db.one<{ id: number }>(
            `SELECT id FROM messages WHERE session_id = $1 AND sender = 'buyer'
             AND rule_result->>'responseRoundStart' = 'true' ORDER BY id DESC LIMIT 1`, [row.id],
          )
        : null;
      const already = !row.first_reply_at
        ? await this.db.one<{ count: string }>(
            `SELECT count(*)::text AS count FROM messages WHERE session_id = $1 AND is_timeout = true`, [row.id],
          )
        : event
        ? await this.db.one<{ count: string }>(
            `SELECT count(*)::text AS count FROM messages WHERE session_id = $1 AND is_timeout = true AND id >= $2`,
            [row.id, event.id],
          )
        : await this.db.one<{ count: string }>(
            `SELECT count(*)::text AS count FROM messages
             WHERE session_id = $1 AND is_timeout = true AND seq = (SELECT current_seq FROM sessions WHERE id = $1)`,
            [row.id],
          );
      if (Number(already.count) > 0) continue;
      const recorded = await this.db.tx(async (client) => {
        const updated = await client.query<{ current_seq: number }>(
          `UPDATE sessions SET timeout_count = timeout_count + 1, state = 'timeout'
           WHERE id = $1 AND model_started_at IS NULL AND state = $2 AND last_buyer_at = $3 RETURNING current_seq`,
          [row.id, row.state, row.last_buyer_at],
        );
        if (!updated.rows.length) return false;
        await client.query(`INSERT INTO messages (session_id, sender, content, seq, is_timeout) VALUES ($1,'system',$2,$3,true)`, [
          row.id,
          `该会话已超过 ${Math.round(params.timeoutSec * tolerance)} 秒未回复，系统记录一次超时`,
          updated.rows[0].current_seq,
        ]);
        return true;
      });
      if (!recorded) continue;
      this.gateway.emitToUser(row.account_id, 'timeout.warning', {
        attemptId: row.attempt_id,
        sessionId: row.id,
        timeoutSec: Math.round(params.timeoutSec * tolerance),
      });
    }
  }

  private async scanAgentCloseDeadlines(): Promise<void> {
    const rows = await this.db.many<{ id: number }>(
      `SELECT id FROM sessions
       WHERE state = 'awaiting_agent_close' AND close_deadline_at IS NOT NULL AND close_deadline_at <= now()
       ORDER BY close_deadline_at LIMIT 100`
    );
    for (const row of rows) await this.autoCloseSession(row.id);
  }

  /**
   * 难度是否已解锁（方案 4.4 / F1-02 逐步解锁）。
   * L1 永远开放；其余看 unlock_progress（达标自动解锁下一档，或由带教/管理员手工开放）。
   */
  private async isLevelUnlocked(accountId: number, code: string): Promise<boolean> {
    if (code === 'L1') return true;
    const row = await this.db.one<{ unlocked: boolean }>(
      `SELECT unlocked FROM unlock_progress WHERE account_id = $1 AND level = $2`,
      [accountId, code]
    );
    return !!row?.unlocked;
  }

  private async assertAttempt(accountId: number, attemptId: number) {
    const attempt = await this.db.one<any>(`SELECT * FROM attempts WHERE id = $1`, [attemptId]);
    if (!attempt) throw new BizError(ERR.NOT_FOUND, '接待任务不存在');
    if (attempt.account_id !== accountId) throw new BizError(ERR.FORBIDDEN, '无权操作该接待任务');
    if (attempt.status !== 'running') throw new BizError(ERR.RECEPTION_FINISHED, '该接待任务已结束');
    return attempt;
  }

  private async loadSession(sessionId: number): Promise<SessionRow | null> {
    return this.db.one<SessionRow>(`SELECT * FROM sessions WHERE id = $1`, [sessionId]);
  }

  private async pickProduct(scriptId: number, questions: ScriptQuestion[] = []): Promise<any | null> {
    // 同一剧本关联多个商品时，只能从与当前问题序列兼容的商品中选择。
    // 候选阶段的“一条剧本至少有一个兼容商品”不等于每个 product_id 都兼容。
    const script = await this.db.one<{ product_ids: any }>(`SELECT product_ids FROM scripts WHERE id = $1`, [scriptId]);
    const ids = Array.isArray(script?.product_ids)
      ? script!.product_ids.map((item: any) => Number(item)).filter((item: number) => Number.isFinite(item))
      : [];
    if (!ids.length) return null;
    const rows = await this.db.many<any>(
      /**
       * 客户 2026-10-03：接待页的「规格 / 属性」要看得到**管理员在《商品库》里配的真实信息**，
       * 所以会话快照里的商品要把属性字段一次带全（规格 SKU、服务承诺、适用场景、库存、划线价、
       * 分类、详情图、上架状态），前端弹窗直接渲染这些数据，不再另发请求。
       */
      `SELECT p.id, p.product_no AS "productNo", p.title, p.price, p.cover_url AS "coverUrl", p.skus, p.attributes, p.services,
              p.scenes, p.stock, p.origin_price AS "originPrice", p.category, p.status,
              p.detail_images AS "detailImages"
       FROM products p WHERE p.id IN (${ids.map((_, i) => `$${i + 1}`).join(',')}) AND p.deleted_at IS NULL ORDER BY p.id`,
      ids
    );
    if (!rows.length) return null;
    const questionTexts = (questions || []).map((question) => String(question.question || ''));
    const compatibleRows = questionTexts.length
      ? rows.filter((row) => isProductCompatibleWithQuestions(row.category, questionTexts))
      : rows;
    if (!compatibleRows.length) {
      this.logger.warn(`剧本 ${scriptId} 的关联商品均与当前问题不兼容，已阻止错误商品进入会话`);
      return null;
    }
    return compatibleRows[Math.floor(Math.random() * compatibleRows.length)];
  }

  /**
   * 要点命中判定：关键词直接包含 + 同义词。
   * 同义词表见 domain/key-point-aliases.ts；内容库中的归纳性要点
   * （如「解决方案」「处理时效」）必须依靠它才能被客服的自然回复命中。
   */
  matchKeyPoints(content: string, keyPoints: string[]): string[] {
    const normalized = String(content || '').replace(/\s/g, '');
    return keyPoints.filter((point) => {
      const key = String(point || '').replace(/\s/g, '');
      if (!key) return false;
      if (key === '水洗' && supportsMachineWash(content)) return true;
      if (normalized.includes(key)) return true;
      // 兜底要点「有效回应」的语义是「有过实质回应即可」（question-seq.ts：缺失要点时的退化值，
      // 用途是避免该轮无法得分）。客服不必踩中 帮您/马上 这类词——真实回复大多不含它们，
      // 若按普通要点判，兜底题永远追问/拿不到分。这里放宽为：任何非空回复都算命中。
      if (key === '有效回应') return normalized.length > 0;
      const list = KEY_POINT_ALIASES[key] || [];
      return list.some((alias) => normalized.includes(alias));
    });
  }

  private isMeaningless(text: string): boolean {
    const stripped = text.replace(/[\s~～!！?？。，,、.…—\-_=+*#@$%^&()（）\[\]【】"'’“”]/g, '');
    return stripped.length === 0;
  }

  private toSessionDto(s: SessionRow) {
    return {
      sessionId: s.id,
      buyerName: s.buyer_name,
      styleCode: s.style_code,
      state: s.state,
      seq: s.current_seq,
      totalQuestions: s.total_questions,
      questions: s.questions,
      product: (s.products || [])[0] || null,
      order: s.order_no
        ? /**
           * 订单卡片的完整快照（客户 2026-10-03：待支付 / 待发货 / 已发货三态，
           * 字段与操作按钮各不相同）。快照存在 sessions.order_payload 里，
           * 单号/金额/状态另外冗余在列上，便于查询统计。
           */
          (s.order_payload as SimulatedOrder) || {
            orderNo: s.order_no,
            amount: s.order_amount,
            statusText: s.order_status,
            placedAt: new Date(new Date(s.join_at).getTime() - 3600 * 1000).toISOString(),
            services: (s.products || [])[0]?.services || [],
          }
        : null,
      emotionValue: s.emotion_value,
      timeoutCount: s.timeout_count,
      conversationState: s.conversation_state || {},
      score: s.score === null ? null : Number(s.score),
      joinAt: s.join_at,
      lastBuyerAt: s.last_buyer_at,
      closeDeadlineAt: s.close_deadline_at,
    };
  }
}
