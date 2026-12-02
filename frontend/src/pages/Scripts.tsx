import { useEffect, useState } from 'react';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Drawer,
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
  message,
} from 'antd';
import { BarChartOutlined, DeleteOutlined, PlusOutlined, QuestionCircleOutlined, ReloadOutlined, ShoppingOutlined } from '@ant-design/icons';
import { api } from '../api/client';
import SemanticGoalBuilder, { semanticQuestionsToRows, semanticRowsToGoalsBySeq } from '../components/SemanticGoalBuilder';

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
  const autoMatchBg = Form.useWatch('autoMatchBg', form) ?? true;
  const productIds = Form.useWatch('productIds', form) as number[] | undefined;
  const qaIds = Form.useWatch('qaIds', form) as number[] | undefined;
  const bgIds = Form.useWatch('bgIds', form) as number[] | undefined;
  const scriptCount = Number(Form.useWatch('scriptCount', form) || 1);
  const selectedProducts = (options.products || []).filter((p) => (productIds || []).includes(p.id));
  const womenProductIds = (options.products || []).filter((p) => p.category === '女装').map((p) => p.id);
  const shortContents = (options.contents || []).filter((content) =>
    (qaIds || []).includes(content.id) && Array.isArray(content.questionList) && content.questionList.length < 3
  );
  /** 多维分类筛选（可选，不阻断选择） */
  const [qaDimFilters, setQaDimFilters] = useState<Record<string, string>>({});
  /** 咨询内容分类快捷筛选（默认全部直接可选，不再强制先选分类） */
  const [qaCatFilter, setQaCatFilter] = useState<string | undefined>(undefined);
  /** 买家背景分类快捷筛选（手动指定背景时可选，默认全部直接可选） */
  const [bgCatFilter, setBgCatFilter] = useState<string | undefined>(undefined);

  const bgCategories = Array.from(new Set((options.backgrounds || []).map((b) => b.category || '通用'))).sort((a, b) =>
    a === '女装专项' ? -1 : b === '女装专项' ? 1 : 0
  );
  const filteredBackgrounds = (options.backgrounds || []).filter(
    (b) => !bgCatFilter || (b.category || '通用') === bgCatFilter
  );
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

  const estimatedTotal = (() => {
    if (createWay === 'case') return 1;
    const qaLen = (qaIds || []).length;
    if (!qaLen) return 0;
    const count = Math.max(1, scriptCount || 1);
    if (autoMatchBg) return qaLen * count;
    const bgLen = (bgIds || []).length;
    if (!bgLen) return 0;
    return bgLen * Math.max(count, qaLen);
  })();

  const openCreateModal = (way: 'custom' | 'case') => {
    setBatchOpen(true);
    setQaCatFilter(undefined);
    setBgCatFilter(undefined);
    setQaDimFilters({});
    form.resetFields();
    form.setFieldsValue({
      createWay: way,
      category: way === 'case' ? '案例回流' : '培训',
      stage: 'auto',
      autoMatchBg: true,
      scriptCount: 1,
      styleCode: 'friendly',
      // 默认预选上架女装商品，选完问题库即可一键生成（也可点清空自由更换品类）
      productIds: womenProductIds.length ? womenProductIds : undefined,
    });
  };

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

  const generate = async () => {
    const way = form.getFieldValue('createWay') || 'custom';
    const fieldsToValidate =
      way === 'case'
        ? ['createWay', 'caseId', 'productIds']
        : autoMatchBg
          ? ['createWay', 'qaIds', 'productIds', 'scriptCount', 'stage', 'category']
          : ['createWay', 'qaIds', 'bgIds', 'productIds', 'scriptCount', 'stage', 'category'];
    const values = await form.validateFields(fieldsToValidate);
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
        void res;
        return;
      }

      const selectedQas: number[] = values.qaIds || [];
      const selectedBgs: number[] = values.bgIds || [];
      const count = Number(values.scriptCount || 1);
      const customName = String(values.name || '').trim();
      const styleCode = values.styleCode && values.styleCode !== 'auto' ? values.styleCode : undefined;

      // 单条问题且只生成 1 个场景并填写了自定义名称时走单创建接口
      if (selectedQas.length === 1 && count === 1 && (values.autoMatchBg || selectedBgs.length === 1) && customName) {
        await api('/scripts', {
          method: 'POST',
          body: {
            bgId: values.autoMatchBg ? undefined : selectedBgs[0],
            autoMatchBg: !!values.autoMatchBg,
            qaId: selectedQas[0],
            productIds: values.productIds,
            stage: values.stage || 'auto',
            category: values.category || '培训',
            name: customName,
            autoSemanticGoals,
            styleCode,
          },
        });
        message.success('已生成 1 个差异化场景剧本');
        setBatchOpen(false);
        load({ page: 1 });
        return;
      }

      const res = await api<any>('/scripts/batch-generate', {
        method: 'POST',
        body: {
          bgIds: values.autoMatchBg ? undefined : selectedBgs,
          autoMatchBg: !!values.autoMatchBg,
          qaIds: selectedQas,
          productIds: values.productIds,
          scriptCount: count,
          stage: values.stage || 'auto',
          category: values.category || '培训',
          autoSemanticGoals,
          styleCode,
        },
      });
      // 超过异步阈值时后端返回任务 ID，改为进度条展示（方案 3.3 / 5.7）
      if (res.async) {
        setBatchOpen(false);
        setGenTask({ id: res.taskId, total: res.total, createdCount: 0, failedCount: 0, status: 'running' });
        return;
      }
      message.success(`已生成 ${res.total} 个差异化场景剧本`);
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
        <Space>
          <Input.Search
            placeholder="搜索剧本名称 / 编号"
            allowClear
            style={{ width: 220 }}
            onSearch={(v) => load({ keyword: v, page: 1 })}
          />
          <Select
            allowClear
            placeholder="接待类型"
            style={{ width: 120 }}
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
            style={{ width: 130 }}
            onChange={(v) => load({ category: v, page: 1 })}
            options={(options.scriptCategories || []).map((c: any) => ({ value: c.name, label: c.name }))}
          />
          <Button
            disabled={!selectedIds.length}
            onClick={() => {
              setCategoryValue('');
              setCategoryOpen(true);
            }}
          >
            批量改分类{selectedIds.length ? `（${selectedIds.length}）` : ''}
          </Button>
          <Popconfirm
            title={`确认删除选中的 ${selectedIds.length} 个剧本？`}
            description="删除后不可恢复；历史接待明细不受影响"
            onConfirm={() => removeScripts(selectedIds)}
            disabled={!selectedIds.length}
          >
            <Button danger icon={<DeleteOutlined />} disabled={!selectedIds.length}>
              批量删除{selectedIds.length ? `（${selectedIds.length}）` : ''}
            </Button>
          </Popconfirm>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => openCreateModal('custom')}>
            快速创建
          </Button>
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
            剧本统计
          </Button>
          <Button icon={<QuestionCircleOutlined />} onClick={() => setGuideOpen(true)}>
            使用说明
          </Button>
          <Button icon={<ReloadOutlined />} onClick={() => load()}>
            刷新
          </Button>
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
          { title: '剧本编号', dataIndex: 'scriptNo', width: 170 },
          { title: '剧本名称', dataIndex: 'name', ellipsis: true },
          { title: '剧本分类', dataIndex: 'category', width: 100, render: (v) => v || '-' },
          { title: '接待类型', dataIndex: 'stage', width: 100, render: (v) => (v === 'aftersale' ? '售后' : '售前') },
          {
            title: '轮数',
            dataIndex: 'rounds',
            width: 90,
            render: (v: number) => <Tag color="blue">{v} 轮</Tag>,
          },
          { title: '被练次数', dataIndex: 'practicedCount', width: 90 },
          { title: '平均分', dataIndex: 'avgScore', width: 90, render: (v) => (v === null ? '-' : Number(v).toFixed(1)) },
          {
            title: '状态',
            dataIndex: 'status',
            width: 90,
            render: (v) => (v === 1 ? <Tag color="blue">启用</Tag> : <Tag>停用</Tag>),
          },
          {
            title: '操作',
            width: 220,
            render: (_, row: any) => (
              <Space size={0}>
                <Button type="link" onClick={() => openDetail(row.id)}>
                  预览
                </Button>
                <Popconfirm
                  title="确认删除该剧本？"
                  description="删除后不可恢复；历史接待明细不受影响"
                  onConfirm={() => removeScripts([row.id])}
                >
                  <Button type="link" danger>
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
        title="新建训练场景"
        onCancel={() => !submitting && setBatchOpen(false)}
        width={780}
        destroyOnClose
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {createWay === 'case'
                ? '将从所选真实案例提炼买家对话生成 1 个场景'
                : estimatedTotal > 0
                  ? `预计生成 ${estimatedTotal} 个差异化场景（自动结合买家背景与商品情境化改写）`
                  : '选择问题库与关联商品后即可一键生成'}
            </Typography.Text>
            <Space>
              <Button disabled={submitting} onClick={() => setBatchOpen(false)}>取消</Button>
              <Button type="primary" loading={submitting} onClick={generate}>
                {createWay === 'case'
                  ? '立即按案例生成'
                  : estimatedTotal > 0
                    ? `立即生成 ${estimatedTotal} 个场景`
                    : '立即生成场景'}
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
            autoMatchBg: true,
            scriptCount: 1,
            styleCode: 'friendly',
          }}
        >
          <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Form.Item name="createWay" noStyle>
              <Segmented
                options={[
                  { value: 'custom', label: '快速生成场景（推荐）' },
                  { value: 'case', label: '按聊天案例创建' },
                ]}
              />
            </Form.Item>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {createWay === 'case' ? '选择 1 个案例 + 关联商品即可生成' : '选问题库即可生成，商品已默认选中女装、背景默认智能匹配'}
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
              <Form.Item name="name" label="自定义场景名称（可选）">
                <Input placeholder="留空则按案例标题自动命名" maxLength={100} showCount />
              </Form.Item>
            </>
          ) : (
            <>
              {/* 1. 选择问题库：默认全部直接可搜可选，顶部提供「女装专项」等一键分类筛选标签 */}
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
              <Form.Item
                name="qaIds"
                label={
                  <Space size={8}>
                    <span>1. 选择问题库（买家咨询内容）</span>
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
                }
                rules={[{ required: true, message: '请至少选择 1 条问题库内容' }]}
              >
                <Select
                  mode="multiple"
                  maxTagCount="responsive"
                  showSearch
                  placeholder="可直接输入关键词搜索（如：梨形、小个子、透肉、机洗、粉底、换码）或点上方「女装专项」一键筛选"
                  options={groupByCategory(filteredContents, 'templateName', 'category', 'question')}
                  filterOption={(input, option: any) =>
                    String(option?.searchText || option?.label || '').includes(input.trim().toLowerCase())
                  }
                />
              </Form.Item>

              {shortContents.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginBottom: 12 }}
                  message={`${shortContents.length} 条咨询内容不足 3 个原始问题，系统将自动围绕原主题补充追问`}
                />
              )}

              {/* 2. 选择关联商品：默认预选全部上架女装，支持一键全选/清空 */}
              <Form.Item
                name="productIds"
                label={
                  <Space size={8}>
                    <span>2. 关联商品</span>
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
                }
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
                <div className="script-product-preview" style={{ marginTop: -8, marginBottom: 12 }}>
                  {selectedProducts.slice(0, 5).map((p) => (
                    <div key={p.id} className="script-product-thumb" title={p.title}>
                      {p.coverUrl ? <img src={p.coverUrl} alt="" /> : <ShoppingOutlined />}
                    </div>
                  ))}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    已选 {selectedProducts.length} 个商品（生成时自动校验商品与问题品类一致）
                  </Typography.Text>
                </div>
              )}

              {/* 3. 买家背景：默认智能自动匹配，可一键切回手动多选 */}
              <div
                style={{
                  background: '#fafafa',
                  border: '1px solid #f0f0f0',
                  borderRadius: 8,
                  padding: '10px 12px',
                  marginBottom: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: autoMatchBg ? 0 : 10 }}>
                  <Space size={8}>
                    <Typography.Text strong style={{ fontSize: 13 }}>
                      3. 买家背景人设
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {autoMatchBg
                        ? '已开启智能匹配：自动为每条问题搭配贴合的女装/通用买家画像并情境化改写提问'
                        : '手动指定背景后，按「所选背景 × 问题库」生成差异化场景'}
                    </Typography.Text>
                  </Space>
                  <Form.Item name="autoMatchBg" valuePropName="checked" noStyle>
                    <Switch checkedChildren="智能匹配" unCheckedChildren="手动选择" />
                  </Form.Item>
                </div>

                {!autoMatchBg && (
                  <>
                    <Space wrap size={6} style={{ marginBottom: 8 }}>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        背景分类：
                      </Typography.Text>
                      <Tag.CheckableTag
                        checked={!bgCatFilter}
                        onChange={() => setBgCatFilter(undefined)}
                        style={{ border: '1px solid #d9d9d9', borderRadius: 12, padding: '0 8px' }}
                      >
                        全部
                      </Tag.CheckableTag>
                      {bgCategories.map((cat) => (
                        <Tag.CheckableTag
                          key={cat}
                          checked={bgCatFilter === cat}
                          onChange={(checked) => setBgCatFilter(checked ? cat : undefined)}
                          style={{ border: '1px solid #d9d9d9', borderRadius: 12, padding: '0 8px' }}
                        >
                          {cat}
                        </Tag.CheckableTag>
                      ))}
                    </Space>
                    <Form.Item
                      name="bgIds"
                      style={{ marginBottom: 0 }}
                      rules={[{ required: true, message: '请选择至少 1 个买家背景，或开启上方「智能匹配」' }]}
                    >
                      <Select
                        mode="multiple"
                        maxTagCount="responsive"
                        showSearch
                        placeholder="可直接搜索并勾选买家背景（如：小个子、梨形、通勤、约会、挑剔）"
                        options={groupByCategory(filteredBackgrounds, 'name', 'category', 'description')}
                        filterOption={(input, option: any) =>
                          String(option?.searchText || option?.label || '').includes(input.trim().toLowerCase())
                        }
                      />
                    </Form.Item>
                  </>
                )}
              </div>

              {/* 4. 紧凑一行参数配置 */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
                <Form.Item
                  name="scriptCount"
                  label={autoMatchBg ? '每条问题生成变体数' : '每个背景生成数量'}
                  rules={[{ required: true, message: '请输入数量' }]}
                  style={{ marginBottom: 8 }}
                >
                  <InputNumber min={1} max={50} precision={0} addonAfter="个" style={{ width: '100%' }} />
                </Form.Item>
                <Form.Item name="stage" label="接待类型" style={{ marginBottom: 8 }}>
                  <Select
                    options={[
                      { value: 'auto', label: '自动按问题库识别（推荐）' },
                      { value: 'presale', label: '强制设为售前' },
                      { value: 'aftersale', label: '强制设为售后' },
                    ]}
                  />
                </Form.Item>
                <Form.Item name="styleCode" label="买家沟通风格" style={{ marginBottom: 8 }}>
                  <Select
                    options={[
                      { value: 'auto', label: '自动按系统占比分配' },
                      ...(options.styles || []).map((s: any) => ({ value: s.code, label: s.name })),
                    ]}
                  />
                </Form.Item>
              </div>

              <details style={{ marginTop: 4 }}>
                <summary style={{ cursor: 'pointer', fontSize: 12, color: '#666', marginBottom: 8 }}>
                  更多设置（剧本分类、自定义名称、多维筛选）
                </summary>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <Form.Item name="category" label="剧本分类" rules={[{ required: true, message: '请选择剧本分类' }]} style={{ marginBottom: 8 }}>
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
                    label="自定义场景名称（单条生成时生效）"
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

      <Drawer open={!!detail} title="剧本预览" width={620} onClose={() => setDetail(null)}>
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
                description="建议在对应咨询内容中补充具体问题，再重新生成剧本，以便买家的提问更贴合场景。"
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
