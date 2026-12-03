import { useEffect, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Drawer,
  Dropdown,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Timeline,
  Typography,
  Upload,
  message,
} from 'antd';
import {
  AppstoreOutlined,
  BarChartOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
  ShoppingOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import { api } from '../api/client';
import SemanticGoalBuilder, { semanticQuestionsToRows, semanticRowsToGoalsBySeq } from '../components/SemanticGoalBuilder';
import ScriptStudioDrawer from '../components/ScriptStudioDrawer';
import { downloadTextFile } from '../utils/scriptCodec';

/**
 * 把背景 / 咨询内容 / 商品按「分类」分组，供 Select 分组展示。
 * 优先把「女装专项」与「女装」排在最前面，其余按组内条数降序。
 */
function groupByCategory(items: any[], labelKey: string, groupKey = 'category', searchExtraKey?: string) {
  const groups = new Map<string, { value: number; label: string; searchText?: string }[]>();
  for (const item of items || []) {
    const cat = item[groupKey] || '通用';
    if (!groups.has(cat)) groups.set(cat, []);
    const label = String(item[labelKey] || '');
    const extra = searchExtraKey ? String(item[searchExtraKey] || '') : '';
    groups.get(cat)!.push({
      value: item.id,
      label,
      searchText: `${label} ${extra} ${cat}`.toLowerCase(),
    });
  }
  const priority = (cat: string) => (cat === '女装专项' || cat === '女装' ? 1 : 0);
  return [...groups.entries()]
    .sort((a, b) => priority(b[0]) - priority(a[0]) || b[1].length - a[1].length)
    .map(([cat, opts]) => ({ label: `${cat}（${opts.length}）`, options: opts }));
}

export default function Scripts() {
  const [list, setList] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState<any>({ page: 1, pageSize: 10 });
  const [batchOpen, setBatchOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** 表格勾选的剧本 id（批量删除用） */
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  /** 批量改分类弹窗（2026-10-09 客户新增） */
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [categoryValue, setCategoryValue] = useState<string>('');
  const [categorySaving, setCategorySaving] = useState(false);
  const [detail, setDetail] = useState<any>(null);
  /** 剧本双视图可视化编排工作台（卡片流 / Markdown / JSON + 实时试跑） */
  const [studioScript, setStudioScript] = useState<any>(null);
  /** 内置可复用女装场景模板包弹窗 */
  const [packsOpen, setPacksOpen] = useState(false);
  const [packs, setPacks] = useState<any[]>([]);
  const [packsLoading, setPacksLoading] = useState(false);
  const [applyingPackId, setApplyingPackId] = useState<string | null>(null);
  const [packDiversify, setPackDiversify] = useState(false);
  const [packProductIds, setPackProductIds] = useState<number[]>([]);
  /** 剧本 JSON / Markdown 导入弹窗 */
  const [importOpen, setImportOpen] = useState(false);
  const [importFormat, setImportFormat] = useState<'markdown' | 'json'>('markdown');
  const [importText, setImportText] = useState('');
  const [importCategory, setImportCategory] = useState('培训');
  const [importDiversify, setImportDiversify] = useState(false);
  const [importing, setImporting] = useState(false);
  const [goalConfigOpen, setGoalConfigOpen] = useState(false);
  const [savingGoals, setSavingGoals] = useState(false);
  const [options, setOptions] = useState<{
    backgrounds: any[];
    contents: any[];
    products: any[];
    cases: any[];
    /** 剧本分类：来自《数据字典》type=script，与筛选、新建表单的分类选项共用一份数据（客户 2026-10-09） */
    scriptCategories: any[];
    /** 分类维度（客户 2026-10-10 多维分类 B 类）：咨询内容筛选用 */
    dimensions: any[];
    /** 买家沟通风格（客户 2026-10-14）：新建剧本可指定，默认友善随和型 */
    styles: any[];
  }>({
    backgrounds: [],
    contents: [],
    products: [],
    cases: [],
    scriptCategories: [],
    dimensions: [],
    styles: [],
  });
  const [form] = Form.useForm();
  const [goalForm] = Form.useForm();
  /** 异步批量生成任务（超过阈值时后端返回任务 ID） */
  const [genTask, setGenTask] = useState<any>(null);
  /** 剧本统计（方案 F3-12） */
  const [stats, setStats] = useState<any>(null);
  /** 使用说明：剧本管理操作说明卡（2026-10-08 客户新增） */
  const [guideOpen, setGuideOpen] = useState(false);
  const createWay = Form.useWatch('createWay', form) || 'custom';
  const autoMatchBg = Form.useWatch('autoMatchBg', form) ?? false;
  const productIds = Form.useWatch('productIds', form) as number[] | undefined;
  const qaIds = Form.useWatch('qaIds', form) as number[] | undefined;
  const bgIds = Form.useWatch('bgIds', form) as number[] | undefined;
  const composeMode = (Form.useWatch('composeMode', form) as 'split' | 'combine' | undefined) || 'combine';
  const customQuestionsText = String(Form.useWatch('customQuestionsText', form) || '');
  const stageWatch = Form.useWatch('stage', form) || 'auto';
  const styleCodeWatch = Form.useWatch('styleCode', form) || 'friendly';
  const customNameWatch = String(Form.useWatch('name', form) || '');
  const scriptCount = Number(Form.useWatch('scriptCount', form) || 1);
  const customQuestionsList = customQuestionsText
    .split(/[；;\n]/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const selectedProducts = (options.products || []).filter((p) => (productIds || []).includes(p.id));
  const selectedBackgrounds = (options.backgrounds || []).filter((b) => (bgIds || []).includes(b.id));
  const womenProductIds = (options.products || []).filter((p) => p.category === '女装').map((p) => p.id);
  const shortContents = (options.contents || []).filter((content) =>
    (qaIds || []).includes(content.id) && Array.isArray(content.questionList) && content.questionList.length < 3
  );
  /** 多维分类筛选（可选，不阻断选择） */
  const [qaDimFilters, setQaDimFilters] = useState<Record<string, string>>({});
  /** 咨询内容分类快捷筛选（默认全部直接可选，不再强制先选分类） */
  const [qaCatFilter, setQaCatFilter] = useState<string | undefined>(undefined);
  /** 买家背景分类快捷筛选（默认全部直接可选） */
  const [bgCatFilter, setBgCatFilter] = useState<string | undefined>(undefined);
  /** 实时「以买家背景为基调 + 咨询问题」生成预览状态 */
  const [composeSeed, setComposeSeed] = useState<number>(20261202);
  const [useLocalModel, setUseLocalModel] = useState<boolean>(true);
  const [composePreview, setComposePreview] = useState<any>(null);
  const [composePreviewWarnings, setComposePreviewWarnings] = useState<string[]>([]);
  const [composePreviewLoading, setComposePreviewLoading] = useState(false);

  const bgCategories = Array.from(new Set((options.backgrounds || []).map((b) => b.category || '通用'))).sort((a, b) =>
    a === '女装专项' ? -1 : b === '女装专项' ? 1 : 0
  );
  const filteredBackgrounds = (options.backgrounds || []).filter(
    (b) => !bgCatFilter || (b.category || '通用') === bgCatFilter
  );
  /** 高频女装与核心客服买家背景快捷点选 */
  const quickPickBackgrounds = [
    ...(options.backgrounds || []).filter((b) => b.category === '女装专项').slice(0, 4),
    ...(options.backgrounds || []).filter((b) =>
      /微胖与梨形|日常通勤|挑剔型买家|已收到货不满意/u.test(String(b.name || ''))
    ),
  ].filter((b, idx, arr) => arr.findIndex((x) => x.id === b.id) === idx).slice(0, 6);

  const qaCategoryCounts = (options.contents || []).reduce<Record<string, number>>((acc, item) => {
    const cat = item.category || '通用';
    acc[cat] = (acc[cat] || 0) + 1;
    return acc;
  }, {});
  const qaCategories = Object.keys(qaCategoryCounts).sort((a, b) =>
    a === '女装专项' ? -1 : b === '女装专项' ? 1 : (qaCategoryCounts[b] || 0) - (qaCategoryCounts[a] || 0)
  );
  const filteredContents = (options.contents || []).filter(
    (c) =>
      (!qaCatFilter || (c.category || '通用') === qaCatFilter) &&
      Object.entries(qaDimFilters).every(([k, v]) => !v || (c.dims || {})[k] === v)
  );

  const hasQuestionInput = (qaIds || []).length > 0 || customQuestionsList.length > 0;
  const effectiveQaUnits = (() => {
    if (!hasQuestionInput) return 0;
    if (composeMode === 'combine' || (qaIds || []).length <= 1) return 1;
    return (qaIds || []).length;
  })();

  const estimatedTotal = (() => {
    if (createWay === 'case') return 1;
    if (!effectiveQaUnits) return 0;
    const count = Math.max(1, scriptCount || 1);
    if (autoMatchBg) return effectiveQaUnits * count;
    const bgLen = (bgIds || []).length;
    if (!bgLen) return 0;
    return bgLen * Math.max(count, effectiveQaUnits);
  })();

  const openCreateModal = (way: 'custom' | 'case') => {
    setBatchOpen(true);
    setQaCatFilter(undefined);
    setBgCatFilter(undefined);
    setQaDimFilters({});
    setComposePreview(null);
    setComposePreviewWarnings([]);
    setComposeSeed(Date.now() % 1000000);
    setUseLocalModel(true);
    form.resetFields();
    form.setFieldsValue({
      createWay: way,
      category: way === 'case' ? '案例回流' : '培训',
      stage: 'auto',
      autoMatchBg: false,
      composeMode: 'combine',
      customQuestionsText: '',
      bgIds: [],
      qaIds: [],
      scriptCount: 1,
      styleCode: 'friendly',
      // 默认预选上架女装商品，选好背景与问题即可一键生成（也可点清空自由更换品类）
      productIds: womenProductIds.length ? womenProductIds : undefined,
    });
  };

  // 实时预览「买家咨询背景为基调 + 咨询问题」的生成效果（防抖 350ms）
  const previewDepsKey = JSON.stringify({
    open: batchOpen,
    way: createWay,
    autoMatchBg,
    bgIds: bgIds || [],
    qaIds: qaIds || [],
    customQuestionsList,
    composeMode,
    productIds: productIds || [],
    stage: stageWatch,
    styleCode: styleCodeWatch,
    name: customNameWatch,
    seed: composeSeed,
    useLocalModel,
  });

  useEffect(() => {
    if (!batchOpen || createWay !== 'custom') {
      setComposePreview(null);
      setComposePreviewWarnings([]);
      return;
    }
    const ready = hasQuestionInput && (autoMatchBg || (bgIds || []).length > 0);
    if (!ready) {
      setComposePreview(null);
      setComposePreviewWarnings([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setComposePreviewLoading(true);
      try {
        const res = await api<any>('/scripts/preview-compose', {
          method: 'POST',
          body: {
            bgIds: autoMatchBg ? [] : bgIds || [],
            autoMatchBg: !!autoMatchBg,
            qaIds: qaIds || [],
            customQuestions: customQuestionsList,
            composeMode,
            productIds: productIds || [],
            stage: stageWatch,
            styleCode: styleCodeWatch,
            name: customNameWatch || undefined,
            seed: composeSeed,
            useLocalModel,
          },
        });
        if (!cancelled) {
          setComposePreview(res.preview || null);
          setComposePreviewWarnings(res.warnings || []);
        }
      } catch {
        if (!cancelled) setComposePreview(null);
      } finally {
        if (!cancelled) setComposePreviewLoading(false);
      }
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewDepsKey]);

  const load = async (patch: any = {}) => {
    const next = { ...query, ...patch };
    setQuery(next);
    setSelectedIds([]);
    setLoading(true);
    try {
      const res = await api<any>('/scripts', { query: next });
      setList(res.list || []);
      setTotal(res.total || 0);
    } finally {
      setLoading(false);
    }
  };

  const loadOptions = async () => {
    const [backgrounds, contents, products, cases, scriptCategories, dimensions, styles] = await Promise.all([
      api<any>('/backgrounds', { query: { pageSize: 500 } }),
      api<any>('/contents', { query: { pageSize: 500 } }),
      // 方案 9.1：下架商品不应出现在新剧本的商品选择中
      api<any>('/products', { query: { pageSize: 500, status: 1 } }),
      // 按案例创建用（方案 F3-07）
      api<any>('/cases', { query: { pageSize: 200 } }).catch(() => ({ list: [] })),
      // 剧本分类：与《数据字典》里的「剧本分类」词条同源
      api<any[]>('/categories', { query: { type: 'script' } }).catch(() => []),
      // 分类维度（多维分类）：新建剧本时按维度组合筛选咨询内容
      api<any[]>('/dimensions').catch(() => []),
      // 买家沟通风格选项（客户 2026-10-14）：新建剧本可指定风格，默认友善随和型
      api<any[]>('/styles').catch(() => []),
    ]);
    setOptions({
      backgrounds: backgrounds.list || [],
      contents: contents.list || [],
      products: products.list || [],
      cases: cases.list || [],
      scriptCategories: Array.isArray(scriptCategories) ? scriptCategories : [],
      dimensions: Array.isArray(dimensions) ? dimensions : [],
      styles: (Array.isArray(styles) ? styles : []).filter((s: any) => s.status === 1),
    });
  };

  useEffect(() => {
    load({ page: 1 });
    loadOptions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 异步批量生成：轮询进度直到结束
  useEffect(() => {
    if (!genTask || genTask.status !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const data = await api<any>(`/scripts/batch-generate/tasks/${genTask.id}`);
        setGenTask(data);
        if (data.status !== 'running') {
          message.success(
            `批量生成${data.status === 'cancelled' ? '已取消' : '完成'}：新建 ${data.createdCount} 个剧本` +
              (data.failedCount ? `，失败 ${data.failedCount} 个` : '')
          );
          load({ page: 1 });
        }
      } catch {
        /* 轮询失败不中断，下次继续 */
      }
    }, 800);
    return () => window.clearInterval(timer);
  }, [genTask?.id, genTask?.status]);

  const cancelGenTask = async () => {
    if (!genTask) return;
    try {
      await api(`/scripts/batch-generate/tasks/${genTask.id}/cancel`, { method: 'POST' });
      message.info('已发送取消请求，已生成的剧本会保留');
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const generate = async (openStudioAfter = false) => {
    const way = form.getFieldValue('createWay') || 'custom';
    const currentAutoBg = !!form.getFieldValue('autoMatchBg');
    const fieldsToValidate =
      way === 'case'
        ? ['createWay', 'caseId', 'productIds']
        : currentAutoBg
          ? ['createWay', 'productIds', 'scriptCount', 'stage']
          : ['createWay', 'bgIds', 'productIds', 'scriptCount', 'stage'];
    await form.validateFields(fieldsToValidate);
    // 读取完整表单值，避免 validateFields(子集) 丢失 autoMatchBg / styleCode / name / composeMode 等字段
    const values = form.getFieldsValue(true);

    if (way !== 'case') {
      const hasQa = Array.isArray(values.qaIds) && values.qaIds.length > 0;
      const customQs = String(values.customQuestionsText || '')
        .split(/[；;\n]/u)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!hasQa && !customQs.length) {
        message.warning('请至少选择 1 条问题库内容，或输入自定义咨询问句');
        return;
      }
    }

    setSubmitting(true);
    try {
      const autoSemanticGoals = false;
      // 按案例创建（方案 F3-07）：案例的买家消息先沉淀成咨询内容，再走标准建剧本流程
      if (way === 'case') {
        const res = await api<any>('/scripts/from-case', {
          method: 'POST',
          body: {
            caseId: values.caseId,
            productIds: values.productIds,
            name: values.name || undefined,
            autoSemanticGoals,
          },
        });
        message.success('已按案例生成剧本');
        setBatchOpen(false);
        load({ page: 1 });
        if (openStudioAfter && res?.id) openStudio(res.id);
        return;
      }

      const selectedQas: number[] = Array.isArray(values.qaIds) ? values.qaIds : [];
      const selectedBgs: number[] = Array.isArray(values.bgIds) ? values.bgIds : [];
      const useAutoBg = !!values.autoMatchBg;
      const customQuestions = String(values.customQuestionsText || '')
        .split(/[；;\n]/u)
        .map((s) => s.trim())
        .filter(Boolean);
      const count = Number(values.scriptCount || 1);
      const customName = String(values.name || '').trim();
      const styleCode = values.styleCode && values.styleCode !== 'auto' ? values.styleCode : undefined;
      const mode: 'split' | 'combine' = values.composeMode === 'split' ? 'split' : 'combine';

      const res = await api<any>('/scripts/batch-generate', {
        method: 'POST',
        body: {
          bgIds: useAutoBg ? undefined : selectedBgs,
          autoMatchBg: useAutoBg,
          qaIds: selectedQas,
          customQuestions: customQuestions.length ? customQuestions : undefined,
          composeMode: mode,
          name: customName || undefined,
          productIds: values.productIds,
          scriptCount: count,
          stage: values.stage || 'auto',
          category: values.category || '培训',
          autoSemanticGoals,
          styleCode,
          seed: composeSeed,
          useLocalModel,
          previewRounds: estimatedTotal === 1 && composePreview?.rounds?.length ? composePreview.rounds : undefined,
        },
      });
      // 超过异步阈值时后端返回任务 ID，改为进度条展示（方案 3.3 / 5.7）
      if (res.async) {
        setBatchOpen(false);
        setGenTask({ id: res.taskId, total: res.total, createdCount: 0, failedCount: 0, status: 'running' });
        return;
      }
      message.success(`已生成 ${res.total} 个以买家背景为基调的问题剧本`);
      /**
       * 客户 2026-10-03：商品与问题必须一致——不匹配的内容会被跳过，
       * 这里把跳过的条数与原因告诉带教，避免"选了没生成"的困惑。
       */
      if (res.skipped?.length) {
        message.warning(
          `有 ${res.skipped.length} 条咨询内容因「商品与问题不匹配」被跳过：${res.skipped[0].templateName}（${res.skipped[0].reason}）`
        );
      }
      setBatchOpen(false);
      load({ page: 1 });
      if (openStudioAfter && res.preview?.[0]?.id) {
        openStudio(res.preview[0].id);
      }
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const openDetail = async (id: number) => {
    const data = await api<any>(`/scripts/${id}`);
    setDetail(data);
  };

  const openStudio = async (id: number) => {
    try {
      const data = await api<any>(`/scripts/${id}`);
      setDetail(null);
      setStudioScript(data);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const cloneScript = async (id: number, mode: 'copy' | 'variant') => {
    try {
      const res = await api<any>(`/scripts/${id}/clone`, { method: 'POST', body: { mode } });
      message.success(mode === 'variant' ? `已生成差异化变体：${res.name}` : `已复制剧本：${res.name}`);
      load({ page: 1 });
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const openPacksModal = async () => {
    setPacksOpen(true);
    setPackProductIds(womenProductIds);
    setPacksLoading(true);
    try {
      const data = await api<any[]>('/scripts/packs');
      setPacks(Array.isArray(data) ? data : []);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setPacksLoading(false);
    }
  };

  const applyPack = async (packId: string) => {
    setApplyingPackId(packId);
    try {
      const res = await api<any>(`/scripts/packs/${packId}/apply`, {
        method: 'POST',
        body: {
          productIds: packProductIds.length ? packProductIds : undefined,
          diversify: packDiversify,
        },
      });
      message.success(`已一键套用「${res.packName}」，生成 ${res.total} 套实战剧本`);
      setPacksOpen(false);
      load({ page: 1 });
      loadOptions();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setApplyingPackId(null);
    }
  };

  const exportScripts = async (format: 'json' | 'markdown') => {
    if (!selectedIds.length) {
      message.warning('请先在表格中勾选要导出的剧本');
      return;
    }
    try {
      const res = await api<any>('/scripts/export', {
        method: 'POST',
        body: { ids: selectedIds, format },
      });
      downloadTextFile(
        res.filename,
        res.content,
        format === 'markdown' ? 'text/markdown;charset=utf-8' : 'application/json;charset=utf-8',
      );
      message.success(`已导出 ${res.count} 个剧本（${format.toUpperCase()}）`);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const submitImportScripts = async () => {
    if (!importText.trim()) {
      message.warning('请先粘贴或上传剧本文件内容');
      return;
    }
    setImporting(true);
    try {
      const res = await api<any>('/scripts/import', {
        method: 'POST',
        body: {
          format: importFormat,
          content: importText,
          category: importCategory || '培训',
          productIds: womenProductIds.length ? womenProductIds : undefined,
          diversify: importDiversify,
        },
      });
      message.success(`成功导入 ${res.total} 套可复用剧本`);
      setImportOpen(false);
      setImportText('');
      load({ page: 1 });
      loadOptions();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const openGoalConfig = async (scriptId?: number) => {
    try {
      const script = scriptId && scriptId !== detail?.id ? await api<any>(`/scripts/${scriptId}`) : detail;
      if (!script) return;
      setDetail(script);
      goalForm.setFieldsValue({ semanticGoalRows: semanticQuestionsToRows(script.questionSeq || []) });
      setGoalConfigOpen(true);
    } catch (error) {
      message.error((error as Error).message);
    }
  };

  const saveGoalConfig = async () => {
    let bySeq: Record<string, any[]>;
    try {
      await goalForm.validateFields();
      bySeq = semanticRowsToGoalsBySeq(goalForm.getFieldValue('semanticGoalRows') || []);
    } catch (error) {
      message.error((error as Error).message || '请检查目标配置');
      return;
    }

    const goalsBySeq = new Map(Object.entries(bySeq).map(([seq, goals]) => [Number(seq), goals]));
    const questionSeq = (detail.questionSeq || []).map((question: any) => ({
      ...question,
      semanticGoals: goalsBySeq.get(question.seq) || [],
    }));
    setSavingGoals(true);
    try {
      await api(`/scripts/${detail.id}`, { method: 'PUT', body: { questionSeq } });
      const refreshed = await api<any>(`/scripts/${detail.id}`);
      setDetail(refreshed);
      setGoalConfigOpen(false);
      message.success('语义目标已保存；客户核心目标与主次目标已同步，新接待会使用此配置');
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setSavingGoals(false);
    }
  };

  /**
   * 删除剧本（含已被练过的）：物理删除，历史接待明细不受影响
   * （会话的问题/商品快照存在会话自己身上，《明细》剧本名兜底显示「已删除剧本」）。
   */
  const removeScripts = async (ids: number[]) => {
    if (!ids.length) return;
    try {
      const res = await api<any>('/scripts/batch-delete', { method: 'POST', body: { ids } });
      message.success(`已删除 ${res.deleted} 个剧本`);
      setSelectedIds([]);
      load({ page: 1 });
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  /** 批量改分类：勾选的剧本统一归到一个分类，新分类名会自动登记进《数据字典》 */
  const applyCategory = async () => {
    const name = categoryValue.trim();
    if (!name) {
      message.warning('请选择或输入分类名称');
      return;
    }
    setCategorySaving(true);
    try {
      const res = await api<any>('/scripts/batch-update-category', { method: 'POST', body: { ids: selectedIds, category: name } });
      message.success(`已将 ${res.updated} 个剧本的分类改为「${res.category}」`);
      setCategoryOpen(false);
      setCategoryValue('');
      setSelectedIds([]);
      load({ page: 1 });
      loadOptions();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setCategorySaving(false);
    }
  };

  return (
    <Card
      className="page-card"
      bordered={false}
      title="剧本列表"
      extra={
        <Space wrap size={8}>
          <Input.Search
            placeholder="搜索剧本名称 / 编号"
            allowClear
            style={{ width: 200 }}
            onSearch={(v) => load({ keyword: v, page: 1 })}
          />
          <Select
            allowClear
            placeholder="接待类型"
            style={{ width: 108 }}
            onChange={(v) => load({ stage: v, page: 1 })}
            options={[
              { value: 'presale', label: '售前' },
              { value: 'aftersale', label: '售后' },
            ]}
          />
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            placeholder="剧本分类"
            style={{ width: 120 }}
            onChange={(v) => load({ category: v, page: 1 })}
            options={(options.scriptCategories || []).map((c: any) => ({ value: c.name, label: c.name }))}
          />
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openCreateModal('custom')}>
            快速创建
          </Button>
          <Button icon={<AppstoreOutlined />} onClick={openPacksModal}>
            场景模板包
          </Button>
          <Button
            icon={<UploadOutlined />}
            onClick={() => {
              setImportOpen(true);
              setImportFormat('markdown');
              setImportCategory('培训');
              setImportDiversify(false);
            }}
          >
            导入剧本
          </Button>
          <Dropdown
            disabled={!selectedIds.length}
            menu={{
              items: [
                { key: 'json', label: '导出为 JSON 剧本包' },
                { key: 'markdown', label: '导出为 Markdown 大纲' },
              ],
              onClick: ({ key }) => exportScripts(key as 'json' | 'markdown'),
            }}
          >
            <Button icon={<DownloadOutlined />} disabled={!selectedIds.length}>
              导出{selectedIds.length ? `（${selectedIds.length}）` : ''}
            </Button>
          </Dropdown>
          <Button
            disabled={!selectedIds.length}
            onClick={() => {
              setCategoryValue('');
              setCategoryOpen(true);
            }}
          >
            改分类{selectedIds.length ? `（${selectedIds.length}）` : ''}
          </Button>
          <Popconfirm
            title={`确认删除选中的 ${selectedIds.length} 个剧本？`}
            description="删除后不可恢复；历史接待明细不受影响"
            onConfirm={() => removeScripts(selectedIds)}
            disabled={!selectedIds.length}
          >
            <Button danger icon={<DeleteOutlined />} disabled={!selectedIds.length}>
              删除{selectedIds.length ? `（${selectedIds.length}）` : ''}
            </Button>
          </Popconfirm>
          <Button onClick={() => openCreateModal('case')}>
            按案例创建
          </Button>
          <Button
            icon={<BarChartOutlined />}
            onClick={async () => {
              try {
                setStats(await api<any>('/scripts/stats'));
              } catch (e) {
                message.error((e as Error).message);
              }
            }}
          >
            统计
          </Button>
          <Button icon={<QuestionCircleOutlined />} onClick={() => setGuideOpen(true)}>
            说明
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => load()} />
        </Space>
      }
    >
      <Table
        rowKey="id"
        loading={loading}
        dataSource={list}
        rowSelection={{
          selectedRowKeys: selectedIds,
          onChange: (keys) => setSelectedIds(keys.map(Number)),
          preserveSelectedRowKeys: false,
        }}
        pagination={{
          total,
          current: query.page,
          pageSize: query.pageSize,
          showSizeChanger: true,
          showTotal: (t) => `共 ${t} 个剧本`,
          onChange: (page, pageSize) => load({ page, pageSize }),
        }}
        columns={[
          { title: '剧本编号', dataIndex: 'scriptNo', width: 160 },
          { title: '剧本名称', dataIndex: 'name', ellipsis: true },
          { title: '剧本分类', dataIndex: 'category', width: 105, render: (v) => v || '-' },
          { title: '接待类型', dataIndex: 'stage', width: 80, render: (v) => (v === 'aftersale' ? '售后' : '售前') },
          {
            title: '轮数',
            dataIndex: 'rounds',
            width: 80,
            render: (v: number) => <Tag color="blue">{v} 轮</Tag>,
          },
          { title: '被练次数', dataIndex: 'practicedCount', width: 85 },
          { title: '平均分', dataIndex: 'avgScore', width: 80, render: (v) => (v === null ? '-' : Number(v).toFixed(1)) },
          {
            title: '状态',
            dataIndex: 'status',
            width: 80,
            render: (v) => (v === 1 ? <Tag color="blue">启用</Tag> : <Tag>停用</Tag>),
          },
          {
            title: '操作',
            width: 260,
            render: (_, row: any) => (
              <Space size={0}>
                <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openStudio(row.id)}>
                  编辑
                </Button>
                <Button type="link" size="small" onClick={() => openDetail(row.id)}>
                  预览
                </Button>
                <Dropdown
                  menu={{
                    items: [
                      { key: 'variant', label: '生成差异化变体（换背景+改写）' },
                      { key: 'copy', label: '原样复制副本' },
                    ],
                    onClick: ({ key }) => cloneScript(row.id, key as 'copy' | 'variant'),
                  }}
                >
                  <Button type="link" size="small" icon={<CopyOutlined />}>
                    克隆
                  </Button>
                </Dropdown>
                <Popconfirm
                  title="确认删除该剧本？"
                  description="删除后不可恢复；历史接待明细不受影响"
                  onConfirm={() => removeScripts([row.id])}
                >
                  <Button type="link" size="small" danger>
                    删除
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />

      {/* 异步批量生成进度（方案 3.3：超过 100 条以进度条展示，支持中途取消） */}
      <Modal open={!!genTask} title="批量生成剧本" footer={null} closable={false} width={460}>
        <Progress
          percent={Math.round(((genTask?.createdCount || 0) / Math.max(1, genTask?.total || 1)) * 100)}
          status={genTask?.status === 'running' ? 'active' : genTask?.status === 'failed' ? 'exception' : 'success'}
        />
        <Typography.Text type="secondary">
          已生成 {genTask?.createdCount || 0} / {genTask?.total || 0} 个剧本
          {genTask?.failedCount ? `（失败 ${genTask.failedCount} 个）` : ''}
        </Typography.Text>
        {genTask?.message ? (
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginTop: 8, marginBottom: 0 }}>
            {genTask.message}
          </Typography.Paragraph>
        ) : null}
        <div style={{ marginTop: 16, textAlign: 'right' }}>
          {genTask?.status === 'running' ? (
            <Button onClick={cancelGenTask}>取消（已生成的保留）</Button>
          ) : (
            <Button type="primary" onClick={() => setGenTask(null)}>
              知道了
            </Button>
          )}
        </div>
      </Modal>

      {/* 批量改分类（2026-10-09 客户新增）：勾选剧本后统一归到一个分类，新分类自动登记进字典 */}
      <Modal
        open={categoryOpen}
        title={`批量修改分类（已选 ${selectedIds.length} 个剧本）`}
        onCancel={() => setCategoryOpen(false)}
        onOk={applyCategory}
        okText="确认修改"
        cancelText="取消"
        confirmLoading={categorySaving}
        width={420}
        destroyOnClose
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          从字典中选择已有分类，或直接输入新分类名（新分类会自动登记到《数据字典》的「剧本分类」中）。
        </Typography.Paragraph>
        <AutoComplete
          value={categoryValue}
          onChange={(v) => setCategoryValue(v)}
          style={{ width: '100%' }}
          placeholder="选择或输入分类名称"
          options={(options.scriptCategories || []).map((c: any) => ({ value: c.name, label: `${c.name}（现有 ${c.scriptCount ?? 0} 个剧本）` }))}
          filterOption={(input, option) => String(option?.value || '').includes(input)}
        />
      </Modal>

      <Modal
        open={batchOpen}
        title="新建问题剧本（背景基调 + 咨询问题）"
        onCancel={() => !submitting && setBatchOpen(false)}
        width={840}
        destroyOnClose
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {createWay === 'case'
                ? '将从所选真实案例提炼买家对话生成 1 个剧本'
                : estimatedTotal > 0
                  ? `预计生成 ${estimatedTotal} 个以买家背景为基调的问题剧本（与上方预览一致）`
                  : '第 1 步选买家背景（或开智能匹配）→ 第 2 步叠加咨询问题即可生成'}
            </Typography.Text>
            <Space>
              <Button disabled={submitting} onClick={() => setBatchOpen(false)}>取消</Button>
              {(createWay === 'case' || estimatedTotal === 1) && (
                <Button icon={<EditOutlined />} loading={submitting} onClick={() => generate(true)}>
                  生成并进入编排工作台
                </Button>
              )}
              <Button type="primary" loading={submitting} onClick={() => generate(false)}>
                {createWay === 'case'
                  ? '立即按案例生成'
                  : estimatedTotal > 0
                    ? `立即生成 ${estimatedTotal} 个剧本`
                    : '立即生成剧本'}
              </Button>
            </Space>
          </div>
        }
      >
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            createWay: 'custom',
            category: '培训',
            stage: 'auto',
            autoMatchBg: false,
            composeMode: 'combine',
            customQuestionsText: '',
            scriptCount: 1,
            styleCode: 'friendly',
          }}
        >
          <div style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Form.Item name="createWay" noStyle>
              <Segmented
                options={[
                  { value: 'custom', label: '背景基调 + 咨询问题（推荐）' },
                  { value: 'case', label: '按聊天案例创建' },
                ]}
              />
            </Form.Item>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {createWay === 'case'
                ? '选择 1 个案例 + 关联商品即可生成'
                : '流程：定买家背景基调 → 叠加咨询问题 → 预览并生成问题剧本'}
            </Typography.Text>
          </div>

          {createWay === 'case' ? (
            <>
              <Form.Item name="caseId" label="选择案例" rules={[{ required: true, message: '请选择案例' }]}>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder="从《案例收藏》里挑一个真实会话作为场景来源"
                  options={(options.cases || []).map((item: any) => ({
                    value: item.id,
                    label: `${item.title}（${item.messageCount} 条消息）`,
                  }))}
                />
              </Form.Item>
              <Form.Item
                name="productIds"
                label={
                  <Space size={8}>
                    <span>关联商品</span>
                    {womenProductIds.length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => form.setFieldValue('productIds', womenProductIds)}
                      >
                        一键全选女装（{womenProductIds.length}）
                      </Button>
                    )}
                    {(productIds || []).length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => form.setFieldValue('productIds', [])}
                      >
                        清空
                      </Button>
                    )}
                  </Space>
                }
                rules={[{ required: true, message: '请至少关联一个商品' }]}
              >
                <Select
                  mode="multiple"
                  maxTagCount="responsive"
                  showSearch
                  placeholder="直接搜索或按类目选择商品"
                  options={groupByCategory(options.products, 'title', 'category')}
                  filterOption={(input, option: any) =>
                    String(option?.searchText || option?.label || '').includes(input.trim().toLowerCase())
                  }
                />
              </Form.Item>
              <Form.Item name="name" label="自定义剧本名称（可选）">
                <Input placeholder="留空则按案例标题自动命名" maxLength={100} showCount />
              </Form.Item>
            </>
          ) : (
            <>
              {/* 步骤 1：以买家咨询背景为基调（定人设、需求与对话口吻） */}
              <div className="script-compose-step">
                <div className="script-compose-step-head">
                  <Space size={8} wrap>
                    <Tag color="blue" style={{ marginRight: 0, fontWeight: 600 }}>第 1 步</Tag>
                    <Typography.Text strong style={{ fontSize: 13.5 }}>
                      确定买家咨询背景（剧本基调）
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {autoMatchBg
                        ? '已切换为智能匹配：系统将按咨询问题自动搭配贴合的买家画像'
                        : '先定买家的身份/痛点/处境，后续问题将围绕此基调生成对话'}
                    </Typography.Text>
                  </Space>
                  <Form.Item name="autoMatchBg" valuePropName="checked" noStyle>
                    <Switch checkedChildren="智能匹配" unCheckedChildren="手动选基调" />
                  </Form.Item>
                </div>

                {!autoMatchBg ? (
                  <>
                    {quickPickBackgrounds.length > 0 && (
                      <div style={{ marginBottom: 8, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          高频基调速选：
                        </Typography.Text>
                        {quickPickBackgrounds.map((bg) => {
                          const active = (bgIds || []).includes(bg.id);
                          const shortLabel = String(bg.name || '').replace(/^[^：:]*[：:]/, '');
                          return (
                            <Tag.CheckableTag
                              key={bg.id}
                              checked={active}
                              onChange={(checked) => {
                                const current = (form.getFieldValue('bgIds') || []) as number[];
                                const next = checked
                                  ? Array.from(new Set([...current, bg.id]))
                                  : current.filter((id) => id !== bg.id);
                                form.setFieldValue('bgIds', next);
                              }}
                              style={{
                                border: active ? '1px solid #1677ff' : '1px solid #d9d9d9',
                                borderRadius: 12,
                                padding: '0 9px',
                              }}
                            >
                              {shortLabel}
                            </Tag.CheckableTag>
                          );
                        })}
                      </div>
                    )}

                    <Space wrap size={6} style={{ marginBottom: 8 }}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        按分类筛选：
                      </Typography.Text>
                      <Tag.CheckableTag
                        checked={!bgCatFilter}
                        onChange={() => setBgCatFilter(undefined)}
                        style={{ border: '1px solid #d9d9d9', borderRadius: 12, padding: '0 8px' }}
                      >
                        全部（{options.backgrounds.length}）
                      </Tag.CheckableTag>
                      {bgCategories.map((cat) => (
                        <Tag.CheckableTag
                          key={cat}
                          checked={bgCatFilter === cat}
                          onChange={(checked) => setBgCatFilter(checked ? cat : undefined)}
                          style={{
                            border: cat === '女装专项' ? '1px solid #1677ff' : '1px solid #d9d9d9',
                            borderRadius: 12,
                            padding: '0 8px',
                          }}
                        >
                          {cat}
                        </Tag.CheckableTag>
                      ))}
                      {(bgIds || []).length > 0 && (
                        <Button
                          type="link"
                          size="small"
                          style={{ padding: 0, height: 'auto' }}
                          onClick={() => form.setFieldValue('bgIds', [])}
                        >
                          清空已选（{(bgIds || []).length}）
                        </Button>
                      )}
                    </Space>

                    <Form.Item
                      name="bgIds"
                      style={{ marginBottom: selectedBackgrounds.length ? 8 : 0 }}
                      rules={[{ required: true, message: '请至少选择 1 个买家咨询背景（或点击右上角开启「智能匹配」）' }]}
                    >
                      <Select
                        mode="multiple"
                        maxTagCount="responsive"
                        showSearch
                        placeholder="搜索或勾选买家背景（如：梨形身材、小个子155、通勤、黄黑皮、挑剔型买家）"
                        options={groupByCategory(filteredBackgrounds, 'name', 'category', 'description')}
                        filterOption={(input, option: any) =>
                          String(option?.searchText || option?.label || '').includes(input.trim().toLowerCase())
                        }
                      />
                    </Form.Item>

                    {selectedBackgrounds.length > 0 && (
                      <div className="script-bg-tone-box">
                        {selectedBackgrounds.slice(0, 3).map((bg) => (
                          <div key={bg.id} style={{ fontSize: 12, lineHeight: 1.5 }}>
                            <Tag color="geekblue" style={{ marginRight: 6 }}>{bg.name}</Tag>
                            <span style={{ color: '#475467' }}>{bg.description || '围绕该买家处境与诉求展开对话'}</span>
                          </div>
                        ))}
                        {selectedBackgrounds.length > 3 && (
                          <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                            另有 {selectedBackgrounds.length - 3} 个已选背景将分别作为独立剧本基调生成
                          </Typography.Text>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <Alert
                    type="info"
                    showIcon
                    message="智能匹配已开启：每个选中的咨询问题会自动匹配最贴合的买家背景作为基调（如售前匹配女装人群画像，售后匹配售后/谨慎画像）"
                  />
                )}
              </div>

              {/* 步骤 2：叠加咨询问题（问题库 + 可选补充自定义问句） */}
              <div className="script-compose-step">
                <div className="script-compose-step-head">
                  <Space size={8} wrap>
                    <Tag color="blue" style={{ marginRight: 0, fontWeight: 600 }}>第 2 步</Tag>
                    <Typography.Text strong style={{ fontSize: 13.5 }}>
                      叠加咨询问题（生成对话轮次）
                    </Typography.Text>
                    {qaCatFilter ? (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => {
                          const existing = (form.getFieldValue('qaIds') || []) as number[];
                          const merged = Array.from(new Set([...existing, ...filteredContents.map((c) => c.id)]));
                          form.setFieldValue('qaIds', merged);
                        }}
                      >
                        全选「{qaCatFilter}」（{filteredContents.length}）
                      </Button>
                    ) : (
                      (qaCategoryCounts['女装专项'] || 0) > 0 && (
                        <Button
                          type="link"
                          size="small"
                          style={{ padding: 0, height: 'auto' }}
                          onClick={() => {
                            const existing = (form.getFieldValue('qaIds') || []) as number[];
                            const womenQaIds = (options.contents || [])
                              .filter((c) => c.category === '女装专项')
                              .map((c) => c.id);
                            form.setFieldValue('qaIds', Array.from(new Set([...existing, ...womenQaIds])));
                          }}
                        >
                          一键全选女装专项（{qaCategoryCounts['女装专项']}）
                        </Button>
                      )
                    )}
                    {(qaIds || []).length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => form.setFieldValue('qaIds', [])}
                      >
                        清空已选（{(qaIds || []).length}）
                      </Button>
                    )}
                  </Space>
                </div>

                <div style={{ marginBottom: 8, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    快捷分类：
                  </Typography.Text>
                  <Tag.CheckableTag
                    checked={!qaCatFilter}
                    onChange={() => setQaCatFilter(undefined)}
                    style={{ border: '1px solid #d9d9d9', borderRadius: 12, padding: '0 10px' }}
                  >
                    全部（{options.contents.length}）
                  </Tag.CheckableTag>
                  {qaCategories.slice(0, 8).map((cat) => (
                    <Tag.CheckableTag
                      key={cat}
                      checked={qaCatFilter === cat}
                      onChange={(checked) => setQaCatFilter(checked ? cat : undefined)}
                      style={{
                        border: cat === '女装专项' ? '1px solid #1677ff' : '1px solid #d9d9d9',
                        borderRadius: 12,
                        padding: '0 10px',
                        fontWeight: cat === '女装专项' ? 600 : 400,
                      }}
                    >
                      {cat}（{qaCategoryCounts[cat] || 0}）
                    </Tag.CheckableTag>
                  ))}
                </div>

                <Form.Item name="qaIds" style={{ marginBottom: 8 }}>
                  <Select
                    mode="multiple"
                    maxTagCount="responsive"
                    showSearch
                    placeholder="从问题库勾选 1 条或多条咨询主题（如：尺码推荐、缩水机洗、色差实拍、梨形遮胯）"
                    options={groupByCategory(filteredContents, 'templateName', 'category', 'question')}
                    filterOption={(input, option: any) =>
                      String(option?.searchText || option?.label || '').includes(input.trim().toLowerCase())
                    }
                  />
                </Form.Item>

                <Form.Item
                  name="customQuestionsText"
                  style={{ marginBottom: (qaIds || []).length >= 2 ? 8 : 0 }}
                >
                  <Input
                    allowClear
                    placeholder="（可选）额外补充自定义问句，多句用分号「；」分隔，会自动按第 1 步背景基调融入对话"
                  />
                </Form.Item>

                {(qaIds || []).length >= 2 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      已选 {(qaIds || []).length} 条问题库，多问题组合方式：
                    </Typography.Text>
                    <Form.Item name="composeMode" noStyle>
                      <Segmented
                        size="small"
                        options={[
                          { value: 'combine', label: '同背景融合成 1 套综合剧本' },
                          { value: 'split', label: '按「背景 × 问题」批量拆分多套' },
                        ]}
                      />
                    </Form.Item>
                  </div>
                )}

                {shortContents.length > 0 && composeMode === 'split' && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginTop: 8 }}
                    message={`${shortContents.length} 条咨询内容不足 3 个原始问题，系统将自动围绕原主题补充追问`}
                  />
                )}
              </div>

              {/* 步骤 3：关联商品与风格参数 */}
              <div className="script-compose-step">
                <div className="script-compose-step-head">
                  <Space size={8} wrap>
                    <Tag color="blue" style={{ marginRight: 0, fontWeight: 600 }}>第 3 步</Tag>
                    <Typography.Text strong style={{ fontSize: 13.5 }}>
                      关联商品与对话风格
                    </Typography.Text>
                    {womenProductIds.length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => form.setFieldValue('productIds', womenProductIds)}
                      >
                        一键全选女装（{womenProductIds.length}）
                      </Button>
                    )}
                    {(productIds || []).length > 0 && (
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0, height: 'auto' }}
                        onClick={() => form.setFieldValue('productIds', [])}
                      >
                        清空（已选 {(productIds || []).length}）
                      </Button>
                    )}
                  </Space>
                </div>

                <Form.Item
                  name="productIds"
                  style={{ marginBottom: 10 }}
                  rules={[{ required: true, message: '请至少关联 1 个商品' }]}
                >
                  <Select
                    mode="multiple"
                    maxTagCount="responsive"
                    showSearch
                    placeholder="按类目分组展示，支持搜索商品标题"
                    options={groupByCategory(options.products, 'title', 'category')}
                    filterOption={(input, option: any) =>
                      String(option?.searchText || option?.label || '').includes(input.trim().toLowerCase())
                    }
                  />
                </Form.Item>

                {selectedProducts.length > 0 && (
                  <div className="script-product-preview" style={{ marginTop: -4, marginBottom: 10 }}>
                    {selectedProducts.slice(0, 5).map((p) => (
                      <div key={p.id} className="script-product-thumb" title={p.title}>
                        {p.coverUrl ? <img src={p.coverUrl} alt="" /> : <ShoppingOutlined />}
                      </div>
                    ))}
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      已选 {selectedProducts.length} 个商品（生成时自动替换贴合商品称呼并校验品类一致）
                    </Typography.Text>
                  </div>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
                  <Form.Item name="styleCode" label="买家沟通风格" style={{ marginBottom: 0 }}>
                    <Select
                      options={[
                        { value: 'auto', label: '自动按系统占比分配' },
                        ...(options.styles || []).map((s: any) => ({ value: s.code, label: s.name })),
                      ]}
                    />
                  </Form.Item>
                  <Form.Item name="stage" label="接待类型" style={{ marginBottom: 0 }}>
                    <Select
                      options={[
                        { value: 'auto', label: '自动按问题识别（推荐）' },
                        { value: 'presale', label: '强制设为售前' },
                        { value: 'aftersale', label: '强制设为售后' },
                      ]}
                    />
                  </Form.Item>
                  <Form.Item
                    name="scriptCount"
                    label={autoMatchBg ? '每组问题生成变体数' : '每个背景生成变体数'}
                    rules={[{ required: true, message: '请输入数量' }]}
                    style={{ marginBottom: 0 }}
                  >
                    <InputNumber min={1} max={50} precision={0} addonAfter="个" style={{ width: '100%' }} />
                  </Form.Item>
                </div>
              </div>

              {/* 实时剧本效果预览（所见即所得，预览即最终生成） */}
              {(composePreview || composePreviewLoading) && (
                <div className="script-compose-preview">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
                    <Space size={6} wrap>
                      <Tag color="green" style={{ marginRight: 0 }}>实时剧本预览</Tag>
                      <Typography.Text strong style={{ fontSize: 13 }}>
                        {composePreview?.name || (useLocalModel ? '正在调用服务器本地小模型改写…' : '正在融合背景基调与咨询问题…')}
                      </Typography.Text>
                      {composePreview?.autoMatchedBg && <Tag color="blue">智能匹配基调</Tag>}
                      {composePreview?.rewriteSource === 'local-llm' && (
                        <Tag color="purple" style={{ marginRight: 0 }}>
                          本地小模型改写{composePreview.rewriteModel ? ` (${composePreview.rewriteModel})` : ''}
                        </Tag>
                      )}
                      {composePreview?.rewriteSource === 'rule-fallback' && (
                        <Tag color="cyan" title={composePreview.rewriteFallbackReason || ''} style={{ marginRight: 0 }}>
                          已触发规则去重兜底
                        </Tag>
                      )}
                    </Space>
                    <Space size={8}>
                      <Space size={4}>
                        <Switch
                          size="small"
                          checked={useLocalModel}
                          onChange={(checked) => setUseLocalModel(checked)}
                        />
                        <Typography.Text style={{ fontSize: 12 }}>小模型改写</Typography.Text>
                      </Space>
                      <Button
                        size="small"
                        icon={<ReloadOutlined />}
                        loading={composePreviewLoading}
                        onClick={() => setComposeSeed(Date.now() % 1000000)}
                      >
                        换一种改写
                      </Button>
                    </Space>
                  </div>

                  {composePreviewWarnings.map((w, i) => (
                    <Alert key={i} type="warning" showIcon message={w} style={{ marginBottom: 8 }} />
                  ))}

                  {composePreview && (
                    <>
                      <div style={{ fontSize: 12, color: '#475467', marginBottom: 8 }}>
                        <b>基调人设：</b>{composePreview.bgName}
                        {composePreview.bgDescription ? `（${composePreview.bgDescription}）` : ''}
                        {composePreview.productTitle ? ` · 关联商品：${composePreview.productTitle}` : ''}
                      </div>
                      <div className="script-compose-preview-rounds">
                        {(composePreview.rounds || []).map((r: any, idx: number) => (
                          <div key={idx} className="script-compose-preview-round">
                            <Tag color="blue" style={{ marginRight: 6, fontSize: 11 }}>第 {idx + 1} 轮</Tag>
                            <span style={{ fontSize: 12.5, color: '#1d2939' }}>{r.question}</span>
                          </div>
                        ))}
                      </div>
                      <Typography.Text type="secondary" style={{ display: 'block', fontSize: 11.5, marginTop: 8 }}>
                        说明：剧本仅提供开场人设与不重复主线问题；模拟接待中系统仍会根据客服实时回复的上下文自动跳过已答问题并动态追问，互不冲突。
                      </Typography.Text>
                    </>
                  )}
                </div>
              )}

              <details style={{ marginTop: 8 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12, color: '#666', marginBottom: 8 }}>
                  更多设置（剧本分类、自定义名称、多维筛选）
                </summary>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <Form.Item name="category" label="剧本分类" style={{ marginBottom: 8 }}>
                    <Select
                      placeholder="请选择剧本分类"
                      options={(options.scriptCategories.length
                        ? options.scriptCategories.map((c: any) => c.name)
                        : ['培训', '售前', '售后', '退款', '物流', '其他']
                      ).map((v) => ({ value: v, label: v }))}
                    />
                  </Form.Item>
                  <Form.Item
                    name="name"
                    label="自定义剧本名称（仅生成 1 个剧本时生效）"
                    style={{ marginBottom: 8 }}
                  >
                    <Input placeholder="留空自动按「阶段-背景-主题」命名" maxLength={100} />
                  </Form.Item>
                </div>
                {options.dimensions.length > 0 && (
                  <Space wrap size={8} style={{ marginTop: 4 }}>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      按维度筛选问题库：
                    </Typography.Text>
                    {options.dimensions.map((dim) => (
                      <Select
                        key={dim.id}
                        size="small"
                        allowClear
                        style={{ width: 140 }}
                        placeholder={dim.name}
                        value={qaDimFilters[dim.name]}
                        options={(dim.values || []).map((v: any) => ({ value: v.name, label: v.name }))}
                        onChange={(v) => setQaDimFilters((p) => ({ ...p, [dim.name]: v }))}
                      />
                    ))}
                  </Space>
                )}
              </details>
            </>
          )}
        </Form>
      </Modal>

      <Drawer
        open={!!detail}
        title="剧本预览"
        width={620}
        onClose={() => setDetail(null)}
        extra={
          detail && (
            <Space>
              <Button icon={<CopyOutlined />} onClick={() => cloneScript(detail.id, 'variant')}>
                生成变体
              </Button>
              <Button type="primary" icon={<EditOutlined />} onClick={() => openStudio(detail.id)}>
                进入编排工作台
              </Button>
            </Space>
          )
        }
      >
        {detail && (
          <>
            <Typography.Title level={5}>{detail.name}</Typography.Title>
            <Space wrap style={{ marginBottom: 12 }}>
              <Tag>{detail.scriptNo}</Tag>
              {detail.category ? <Tag color="geekblue">{detail.category}</Tag> : null}
              <Tag color="blue">{detail.stage === 'aftersale' ? '售后' : '售前'}</Tag>
              <Tag>{detail.roundsWarning || '轮数符合要求'}</Tag>
            </Space>
            <Typography.Paragraph type="secondary">
              买家背景：{detail.bgName}
              <br />
              咨询内容：{detail.qaTemplate}
              <br />
              买家接受方案：{detail.acceptedAnswer || '未填写'}
            </Typography.Paragraph>
            {(detail.questionSeq || []).some((q: any) => q.sourceType === 'derived' &&
              /^关于“.+”，(?:还有哪些需要注意的呢|可以再帮我确认一下吗)？$/u.test(q.question)) && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 12 }}
                message="部分自动补充的问题较笼统"
                description="建议在对应咨询内容中补充具体问题，或点击右上角「进入编排工作台」直接编辑改写。"
              />
            )}
            <Timeline
              items={(detail.questionSeq || []).map((q: any) => ({
                color: 'blue',
                children: (
                  <div>
                    <Typography.Text strong>
                      第 {q.seq} 轮：{q.question}
                    </Typography.Text>
                    {q.sourceType === 'core' && <Tag color="blue">核心问题</Tag>}
                    {q.sourceType === 'derived' && <Tag color="cyan">衍生追问</Tag>}
                    {q.sourceType === 'optional' && <Tag color="purple">条件触发</Tag>}
                    {q.needTransfer && <Tag color="orange">需转接主管</Tag>}
                    {Array.isArray(q.keyPoints) && q.keyPoints.filter((k: string) => k && k !== '有效回应').length > 0 && (
                      <div style={{ marginTop: 4 }}>
                        {q.keyPoints.map((kp: string) => (
                          <Tag key={kp} color="geekblue" style={{ fontSize: 11 }}>
                            {kp}
                          </Tag>
                        ))}
                      </div>
                    )}
                    {q.triggerConditions && (
                      <div style={{ fontSize: 12, color: '#8c8c8c', marginTop: 4 }}>
                        触发条件：
                        {q.triggerConditions.stages?.length ? ` 阶段 ${q.triggerConditions.stages.join(' / ')}` : ''}
                        {q.triggerConditions.minResolutionScore !== undefined
                          ? `；解决度 ≥ ${q.triggerConditions.minResolutionScore}%`
                          : ''}
                        {q.triggerConditions.minPurchaseIntent !== undefined
                          ? `；购买意愿 ≥ ${q.triggerConditions.minPurchaseIntent}`
                          : ''}
                        {q.triggerConditions.afterBusinessAction?.length
                          ? `；业务动作 ${q.triggerConditions.afterBusinessAction.join(' / ')}`
                          : ''}
                        {q.triggerConditions.requiresOrder ? '；需要订单上下文' : ''}
                      </div>
                    )}
                  </div>
                ),
              }))}
            />
          </>
        )}
      </Drawer>

      {/* 双视图剧本可视化编排工作台（卡片流 / Markdown / JSON + 右侧实时试跑） */}
      <ScriptStudioDrawer
        open={!!studioScript}
        script={studioScript}
        options={{
          backgrounds: options.backgrounds,
          products: options.products,
          styles: options.styles,
          scriptCategories: options.scriptCategories,
        }}
        onClose={() => setStudioScript(null)}
        onSaved={() => {
          load();
          loadOptions();
        }}
        onCloned={(newId) => {
          load({ page: 1 });
          openStudio(newId);
        }}
      />

      {/* 内置可复用女装场景模板包库（借鉴 tau-bench 任务集 + TextUs 课程方案） */}
      <Modal
        open={packsOpen}
        title="可复用女装场景模板包（一键套用）"
        onCancel={() => !applyingPackId && setPacksOpen(false)}
        footer={null}
        width={920}
        destroyOnClose
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 14 }}
          message="参考 tau-bench / TextUs 实战范式构建的开箱即用场景包，套用后自动绑定当前店铺女装商品，并可在编排工作台二次修改"
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
            flexWrap: 'wrap',
            background: '#fafafa',
            border: '1px solid #f0f0f0',
            borderRadius: 8,
            padding: '10px 12px',
            marginBottom: 16,
          }}
        >
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ fontSize: 12, color: '#595959', marginBottom: 4 }}>套用时绑定商品（留空则自动匹配女装上架商品）：</div>
            <Select
              mode="multiple"
              maxTagCount="responsive"
              style={{ width: '100%' }}
              value={packProductIds}
              onChange={(v) => setPackProductIds(v)}
              placeholder="默认自动匹配上架女装商品"
              options={groupByCategory(options.products, 'title', 'category')}
              filterOption={(input, option: any) =>
                String(option?.searchText || option?.label || '').includes(input.trim().toLowerCase())
              }
            />
          </div>
          <Space>
            <Switch checked={packDiversify} onChange={setPackDiversify} />
            <span style={{ fontSize: 12 }}>套用时自动口语化改写变体（降低相似度）</span>
          </Space>
        </div>

        <div className="scenario-pack-grid">
          {packsLoading ? (
            <Typography.Text type="secondary">正在加载场景模板包…</Typography.Text>
          ) : (
            packs.map((pack) => (
              <div key={pack.id} className="scenario-pack-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                  <div>
                    <Space size={6} wrap>
                      <Typography.Text strong style={{ fontSize: 15 }}>
                        {pack.name}
                      </Typography.Text>
                      <Tag color="blue">{pack.tag}</Tag>
                      <Tag color={pack.stage === 'aftersale' ? 'orange' : 'green'}>
                        {pack.stage === 'aftersale' ? '售后抗压' : '售前实战'}
                      </Tag>
                      <Tag>{pack.difficulty}</Tag>
                    </Space>
                  </div>
                  <Button
                    type="primary"
                    size="small"
                    loading={applyingPackId === pack.id}
                    disabled={!!applyingPackId && applyingPackId !== pack.id}
                    onClick={() => applyPack(pack.id)}
                  >
                    一键导入（{pack.scriptCount} 套）
                  </Button>
                </div>
                <Typography.Paragraph type="secondary" style={{ fontSize: 12.5, margin: '8px 0' }}>
                  {pack.description}
                </Typography.Paragraph>
                <Space wrap size={4} style={{ marginBottom: 8 }}>
                  {(pack.highlights || []).map((h: string) => (
                    <Tag key={h} style={{ fontSize: 11 }}>
                      {h}
                    </Tag>
                  ))}
                </Space>
                <div className="scenario-pack-preview-list">
                  {(pack.previewScripts || []).map((s: any, idx: number) => (
                    <div key={`${pack.id}-${idx}`} className="scenario-pack-preview-item">
                      <span style={{ fontWeight: 500 }}>
                        {idx + 1}. {s.name}
                      </span>
                      <span style={{ color: '#8c8c8c', marginLeft: 6 }}>({s.roundsCount}轮)</span>
                      <div style={{ color: '#595959', fontSize: 11.5, marginTop: 2 }}>{s.firstQuestion}</div>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </Modal>

      {/* 导入可复用剧本包（支持 JSON / Markdown 文件上传或直接粘贴） */}
      <Modal
        open={importOpen}
        title="导入可复用剧本（Markdown 大纲 / JSON 剧本包）"
        onCancel={() => !importing && setImportOpen(false)}
        onOk={submitImportScripts}
        okText="确认导入"
        confirmLoading={importing}
        width={720}
        destroyOnClose
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <Segmented
            value={importFormat}
            onChange={(v) => setImportFormat(v as 'markdown' | 'json')}
            options={[
              { value: 'markdown', label: 'Markdown 大纲 (.md)' },
              { value: 'json', label: 'JSON 剧本包 (.json)' },
            ]}
          />
          <Space size={8}>
            <Upload
              accept=".md,.markdown,.txt,.json"
              showUploadList={false}
              beforeUpload={(file) => {
                const reader = new FileReader();
                reader.onload = () => {
                  const text = String(reader.result || '');
                  setImportText(text);
                  if (file.name.endsWith('.json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
                    setImportFormat('json');
                  } else {
                    setImportFormat('markdown');
                  }
                  message.success(`已读取文件：${file.name}`);
                };
                reader.readAsText(file, 'utf-8');
                return false;
              }}
            >
              <Button size="small" icon={<UploadOutlined />}>
                选择本地文件
              </Button>
            </Upload>
            <Button
              size="small"
              onClick={() => {
                if (importFormat === 'markdown') {
                  setImportText(`# 售前-梨形身材-连衣裙尺码与遮胯咨询
- 接待类型: 售前
- 剧本分类: 女装实战
- 买家背景: 人群特征：微胖与梨形身材
- 沟通风格: friendly
- 适用品类: 女装

## 第1轮 [核心]
我偏梨形身材假胯宽，这条连衣裙穿上去会不会卡胯紧绷呀？
- 要点: 版型, 遮胯

## 第2轮 [核心]
腰细胯宽选尺码，应该优先看腰围还是臀围更准？
- 要点: 臀围, 尺码

## 第3轮 [衍生追问]
如果不合适支持换码吗，运费险能抵扣吗？
- 要点: 换码, 运费险
- 雷区: 保证一定能退, 剪吊牌也包退`);
                } else {
                  setImportText(
                    JSON.stringify(
                      {
                        version: '1.0',
                        packName: '示例女装剧本包',
                        scripts: [
                          {
                            name: '售前-小个子155-风衣裙长比例咨询',
                            category: '女装实战',
                            stage: 'presale',
                            styleCode: 'friendly',
                            bgName: '女装人群：小个子155以下',
                            productCategories: ['女装'],
                            rounds: [
                              { seq: 1, sourceType: 'core', question: '我身高155体重90斤，这件穿起来会不会压身高？', keyPoints: ['身高', '比例'] },
                              { seq: 2, sourceType: 'core', question: 'S码实测长度大概到哪，配平底鞋拖不拖地？', keyPoints: ['长度', '平底'] },
                              { seq: 3, sourceType: 'derived', question: '如果长度不合适支持七天无理由退换吗？', keyPoints: ['退换', '运费险'] },
                            ],
                          },
                        ],
                      },
                      null,
                      2,
                    ),
                  );
                }
              }}
            >
              填入示例模板
            </Button>
          </Space>
        </div>

        <div style={{ display: 'flex', gap: 12, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <Space size={6}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              归入分类：
            </Typography.Text>
            <AutoComplete
              size="small"
              style={{ width: 150 }}
              value={importCategory}
              onChange={setImportCategory}
              options={(options.scriptCategories || []).map((c: any) => ({ value: c.name }))}
            />
          </Space>
          <Space size={6}>
            <Switch size="small" checked={importDiversify} onChange={setImportDiversify} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              导入时自动情境化改写（多套防雷同）
            </Typography.Text>
          </Space>
        </div>

        <Input.TextArea
          value={importText}
          onChange={(e) => setImportText(e.target.value)}
          rows={13}
          placeholder={
            importFormat === 'markdown'
              ? '粘贴 Markdown 剧本大纲（多套剧本可用 --- 分隔），或点右上角「填入示例模板」查看格式'
              : '粘贴 JSON 剧本包内容，或点右上角「选择本地文件」上传 .json'
          }
          style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5 }}
        />
      </Modal>

      <Modal
        open={goalConfigOpen}
        title="配置语义目标"
        width={880}
        onCancel={() => setGoalConfigOpen(false)}
        onOk={saveGoalConfig}
        confirmLoading={savingGoals}
        okText="保存配置"
      >
        <Form form={goalForm} layout="vertical">
          <div style={{ maxHeight: '65vh', overflowY: 'auto', paddingRight: 8 }}>
            <SemanticGoalBuilder
              roundLabels={Object.fromEntries((detail?.questionSeq || []).map((question: any) => [question.seq, question.question]))}
            />
          </div>
        </Form>
      </Modal>

      {/* 剧本统计（方案 F3-12）：被练次数、平均分、超时率，用来识别难点剧本 */}
      <Drawer open={!!stats} title="剧本统计" width={760} onClose={() => setStats(null)}>
        {stats && (
          <>
            <Space size={24} style={{ marginBottom: 16 }} wrap>
              <Typography.Text>
                剧本总数 <b>{stats.totals.scripts}</b>
              </Typography.Text>
              <Typography.Text>
                练过的剧本 <b>{stats.totals.practicedScripts}</b>
              </Typography.Text>
              <Typography.Text>
                累计会话 <b>{stats.totals.sessions}</b>
              </Typography.Text>
              <Typography.Text>
                整体超时率 <b>{stats.totals.timeoutRate}%</b>
              </Typography.Text>
              <Typography.Text>
                平均分 <b>{stats.totals.avgScore ?? '—'}</b>
              </Typography.Text>
            </Space>
            {stats.totals.sessions === 0 ? (
              <Alert
                type="info"
                showIcon
                message="还没有已结束的接待，练过之后这里会给出每个剧本的被练次数、平均分与超时率。"
              />
            ) : (
              <>
                <Typography.Title level={5}>最需要补练的剧本</Typography.Title>
                <Table
                  rowKey="id"
                  size="small"
                  pagination={false}
                  style={{ marginBottom: 20 }}
                  dataSource={stats.hardest}
                  columns={[
                    { title: '剧本', dataIndex: 'name', ellipsis: true },
                    { title: '被练次数', dataIndex: 'practicedCount', width: 100 },
                    {
                      title: '超时率',
                      dataIndex: 'timeoutRate',
                      width: 100,
                      render: (value: number) => <Tag color={value >= 30 ? 'red' : value > 0 ? 'orange' : 'green'}>{value}%</Tag>,
                    },
                    { title: '平均分', dataIndex: 'avgScore', width: 100, render: (value: any) => value ?? '—' },
                  ]}
                />
                <Typography.Title level={5}>
                  剧本明细（按被练次数排序，展示前 {stats.totals.listed ?? stats.rows.length} 个）
                </Typography.Title>
                <Table
                  rowKey="id"
                  size="small"
                  dataSource={stats.rows}
                  pagination={{ pageSize: 10, showTotal: (t) => `共 ${t} 个剧本` }}
                  columns={[
                    { title: '编号', dataIndex: 'scriptNo', width: 150 },
                    { title: '剧本', dataIndex: 'name', ellipsis: true },
                    { title: '分类', dataIndex: 'category', width: 110 },
                    { title: '被练次数', dataIndex: 'practicedCount', width: 100 },
                    { title: '会话数', dataIndex: 'sessionCount', width: 90 },
                    { title: '超时会话', dataIndex: 'timeoutSessions', width: 100 },
                    {
                      title: '超时率',
                      dataIndex: 'timeoutRate',
                      width: 90,
                      render: (value: number) => `${value}%`,
                    },
                    { title: '平均分', dataIndex: 'avgScore', width: 90, render: (value: any) => value ?? '—' },
                  ]}
                />
              </>
            )}
          </>
        )}
      </Drawer>

      {/* 使用说明（2026-10-08 客户新增）：剧本管理操作说明卡 */}
      <Modal
        open={guideOpen}
        title="剧本管理 · 使用说明"
        onCancel={() => setGuideOpen(false)}
        footer={null}
        width={560}
        destroyOnClose
      >
        <div style={{ maxHeight: '70vh', overflow: 'auto', textAlign: 'center' }}>
          <img src="/guide/script-manage-guide.png" alt="剧本管理使用说明" style={{ width: '100%', maxWidth: 460 }} />
        </div>
      </Modal>
    </Card>
  );
}
