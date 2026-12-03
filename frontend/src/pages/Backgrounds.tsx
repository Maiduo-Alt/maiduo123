import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Popconfirm,
  Radio,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  Upload,
  message,
} from 'antd';
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  ClearOutlined,
  DeleteOutlined,
  DownloadOutlined,
  PlusOutlined,
  ReloadOutlined,
  UploadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { api, uploadImage } from '../api/client';
import { downloadTextFile } from '../utils/scriptCodec';

interface QaRoundDraft {
  question: string;
  keyPoints: string[];
}

export default function Backgrounds() {
  const [tab, setTab] = useState('bg');
  const [bgList, setBgList] = useState<any[]>([]);
  const [qaList, setQaList] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [creators, setCreators] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [bgModal, setBgModal] = useState<{ open: boolean; record?: any }>({ open: false });
  const [qaModal, setQaModal] = useState<{ open: boolean; record?: any }>({ open: false });
  /** 问题库结构化问答卡编辑模式（cards 问答卡 / text 分号速录） */
  const [qaEditMode, setQaEditMode] = useState<'cards' | 'text'>('cards');
  const [qaRounds, setQaRounds] = useState<QaRoundDraft[]>([
    { question: '', keyPoints: [] },
    { question: '', keyPoints: [] },
    { question: '', keyPoints: [] },
  ]);
  /** 问题库批量导入（CSV / JSON）弹窗状态 */
  const [qaImportOpen, setQaImportOpen] = useState(false);
  const [qaImportFormat, setQaImportFormat] = useState<'csv' | 'json'>('csv');
  const [qaImportMode, setQaImportMode] = useState<'skip' | 'overwrite'>('skip');
  const [qaImportText, setQaImportText] = useState('');
  const [qaImporting, setQaImporting] = useState(false);
  /** 问题库智能查重与一键去重弹窗状态 */
  const [dedupOpen, setDedupOpen] = useState(false);
  const [dedupLoading, setDedupLoading] = useState(false);
  const [dedupSubmitting, setDedupSubmitting] = useState(false);
  const [dedupLevel, setDedupLevel] = useState<'similar' | 'high' | 'exact'>('similar');
  const [dedupOnlyCurrentCat, setDedupOnlyCurrentCat] = useState(false);
  const [dedupReport, setDedupReport] = useState<any>(null);
  const [dedupKeepByGroup, setDedupKeepByGroup] = useState<Record<string, number>>({});
  const [dedupRemoveIds, setDedupRemoveIds] = useState<number[]>([]);
  const [dedupIntraIds, setDedupIntraIds] = useState<number[]>([]);
  const [resettingDefaults, setResettingDefaults] = useState(false);

  const [keyword, setKeyword] = useState('');
  const [creatorId, setCreatorId] = useState<number | null>(null);
  const [activeCategory, setActiveCategory] = useState('');
  const [categoryKeyword, setCategoryKeyword] = useState('');
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [dragId, setDragId] = useState<number | null>(null);
  /** 新建分类弹窗（替代 window.prompt） */
  const [categoryModal, setCategoryModal] = useState<{ open: boolean; name: string }>({ open: false, name: '' });
  /**
   * 分类维度（客户 2026-10-10，多维分类 B 类）：/dimensions 返回维度树，
   * dimValueModal.dimId = 0 表示新建维度，> 0 表示给该维度加可选值。
   */
  const [dimensions, setDimensions] = useState<any[]>([]);
  const [dimValueModal, setDimValueModal] = useState<{ open: boolean; dimId: number; dimName: string; value: string }>({
    open: false,
    dimId: 0,
    dimName: '',
    value: '',
  });
  const [total, setTotal] = useState(0);

  const loadDimensions = async () => {
    try {
      setDimensions(await api<any[]>('/dimensions'));
    } catch {
      setDimensions([]);
    }
  };
  const [bgForm] = Form.useForm();
  const [qaForm] = Form.useForm();
  const qaImageUrl = Form.useWatch('imageUrl', qaForm);

  /** 加载当前页签的素材、分类（含数量）与创建人筛选。 */
  const load = async () => {
    setLoading(true);
    try {
      const query = {
        pageSize: 500,
        keyword,
        creatorId: creatorId ?? undefined,
        category: activeCategory || undefined,
      };
      const [list, cats] = await Promise.all([
        tab === 'bg' ? api<any>('/backgrounds', { query }) : api<any>('/contents', { query }),
        api<any>('/categories', { query: { type: tab } }),
      ]);
      const items = list.list || [];
      if (tab === 'bg') setBgList(items);
      else setQaList(items);
      setTotal(list.total ?? items.length);
      setCategories(cats || []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api<any>('/accounts', { query: { pageSize: 100 } })
      .then((data) => setCreators(data.list || []))
      .catch(() => setCreators([]));
    loadDimensions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 新建维度 / 给维度加可选值（共用一个小弹窗） */
  const saveDimValue = async () => {
    const value = dimValueModal.value.trim();
    if (!value) {
      message.warning('请输入名称');
      return;
    }
    try {
      if (dimValueModal.dimId === 0) await api('/dimensions', { method: 'POST', body: { name: value } });
      else await api(`/dimensions/${dimValueModal.dimId}/values`, { method: 'POST', body: { name: value } });
      message.success('已添加');
      setDimValueModal({ open: false, dimId: 0, dimName: '', value: '' });
      loadDimensions();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  useEffect(() => {
    setSelectedIds([]);
    setActiveCategory('');
    setKeyword('');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const resetFilter = () => {
    setKeyword('');
    setCreatorId(null);
    setActiveCategory('');
    setTimeout(load, 0);
  };

  const selectCategory = (name: string) => {
    setActiveCategory(name);
    setTimeout(load, 0);
  };

  // 用页面内弹窗而不是 window.prompt：内嵌浏览器 / 沙箱 iframe 会直接忽略原生 prompt，
  // 表现为「点了新建分类没反应」；无头自检时也无人应答会导致页面挂住。
  const createCategory = () => {
    setCategoryModal({ open: true, name: '' });
  };

  const saveCategory = async () => {
    const name = categoryModal.name.trim();
    if (!name) {
      message.warning('请输入分类名称');
      return;
    }
    try {
      await api('/categories', { method: 'POST', body: { type: tab, name } });
      message.success('分类已创建');
      setCategoryModal({ open: false, name: '' });
      load();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  /** 拖拽排序：把被拖动的分类移到目标分类之前并保存。 */
  const dropCategory = async (targetId: number) => {
    if (!dragId || dragId === targetId) return;
    const list = [...categories];
    const from = list.findIndex((c) => c.id === dragId);
    const to = list.findIndex((c) => c.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    setCategories(list);
    setDragId(null);
    try {
      await api('/categories/reorder', {
        method: 'PUT',
        body: { items: list.map((c, index) => ({ id: c.id, sort: index })) },
      });
    } catch (e) {
      message.error((e as Error).message);
      load();
    }
  };

  const openQaEditor = (record?: any) => {
    setQaModal({ open: true, record });
    setQaEditMode('cards');
    qaForm.resetFields();
    if (record) {
      const qList: string[] = Array.isArray(record.questionList) && record.questionList.length
        ? record.questionList
        : String(record.question || '').split(/[；;]/u).map((s) => s.trim()).filter(Boolean);
      const kpList: string[][] = Array.isArray(record.keyPoints) ? record.keyPoints : [];
      const builtRounds: QaRoundDraft[] = qList.map((q, idx) => ({
        question: q,
        keyPoints: Array.isArray(kpList[idx]) ? kpList[idx].filter((k) => k && k !== '有效回应') : [],
      }));
      setQaRounds(builtRounds.length ? builtRounds : [{ question: '', keyPoints: [] }]);
      qaForm.setFieldsValue({
        templateName: record.templateName,
        question: qList.join('；'),
        acceptedAnswer: record.acceptedAnswer,
        imageUrl: record.imageUrl || '',
        stage: record.stage || 'presale',
        category: record.category || '女装专项',
        dims: record.dims || {},
        redLines: record.dims?.['红线雷区'] || '',
      });
    } else {
      setQaRounds([
        { question: '', keyPoints: [] },
        { question: '', keyPoints: [] },
        { question: '', keyPoints: [] },
      ]);
      qaForm.setFieldsValue({
        stage: 'presale',
        category: activeCategory || '女装专项',
        redLines: '',
      });
    }
  };

  const switchQaEditMode = (nextMode: 'cards' | 'text') => {
    if (nextMode === qaEditMode) return;
    if (nextMode === 'text') {
      const text = qaRounds.map((r) => r.question.trim()).filter(Boolean).join('；');
      qaForm.setFieldValue('question', text);
    } else {
      const rawText = String(qaForm.getFieldValue('question') || '');
      const list = rawText.split(/[；;\n]/u).map((s) => s.trim()).filter(Boolean);
      const merged: QaRoundDraft[] = list.map((q, idx) => ({
        question: q,
        keyPoints: qaRounds[idx]?.keyPoints || [],
      }));
      setQaRounds(merged.length ? merged : [{ question: '', keyPoints: [] }]);
    }
    setQaEditMode(nextMode);
  };

  const openCreate = () => {
    if (tab === 'bg') {
      setBgModal({ open: true });
      bgForm.resetFields();
      bgForm.setFieldsValue({ category: activeCategory || '女装专项' });
    } else {
      openQaEditor(undefined);
    }
  };

  const batchRemove = async () => {
    if (!selectedIds.length) return;
    await remove(tab as 'bg' | 'qa', selectedIds);
    setSelectedIds([]);
  };

  const visibleCategories = categories.filter(
    (c) => !categoryKeyword.trim() || String(c.name).includes(categoryKeyword.trim())
  );
  const categoryTotal = categories.reduce((sum, c) => sum + Number(c.count || 0), 0);

  const saveBackground = async () => {
    const values = await bgForm.validateFields();
    const body = { name: values.name, description: values.description, category: values.category };
    if (bgModal.record) await api(`/backgrounds/${bgModal.record.id}`, { method: 'PUT', body });
    else await api('/backgrounds', { method: 'POST', body });
    message.success('已保存');
    setBgModal({ open: false });
    load();
  };

  const saveContent = async () => {
    const fields = qaEditMode === 'text' ? undefined : ['templateName', 'stage', 'category'];
    const values = await qaForm.validateFields(fields);
    const allValues = qaForm.getFieldsValue(true);

    let questionList: string[];
    let keyPoints: string[][];
    if (qaEditMode === 'cards') {
      const validRounds = qaRounds.filter((r) => r.question.trim());
      if (!validRounds.length) {
        message.warning('请至少填写 1 轮买家咨询问题');
        return;
      }
      questionList = validRounds.map((r) => r.question.trim());
      keyPoints = validRounds.map((r) => (r.keyPoints.length ? r.keyPoints : ['有效回应']));
    } else {
      questionList = String(values.question || '').split(/[；;\n]/u).map((s) => s.trim()).filter(Boolean);
      if (!questionList.length) {
        message.warning('请输入买家咨询问题');
        return;
      }
      keyPoints = questionList.map((_, idx) => (qaRounds[idx]?.keyPoints?.length ? qaRounds[idx].keyPoints : ['有效回应']));
    }

    const body = {
      templateName: allValues.templateName,
      question: questionList.join('；'),
      questionList,
      keyPoints,
      acceptedAnswer: allValues.acceptedAnswer || '',
      imageUrl: allValues.imageUrl || '',
      stage: allValues.stage || 'presale',
      category: allValues.category || '通用',
      dims: allValues.dims || {},
      redLines: allValues.redLines || '',
    };
    if (qaModal.record) await api(`/contents/${qaModal.record.id}`, { method: 'PUT', body });
    else await api('/contents', { method: 'POST', body });
    message.success('问题库条目已保存');
    setQaModal({ open: false });
    load();
  };

  const exportQas = async (format: 'csv' | 'json') => {
    try {
      const res = await api<any>('/contents/export', {
        query: {
          format,
          category: selectedIds.length ? undefined : (activeCategory || undefined),
          keyword: selectedIds.length ? undefined : (keyword || undefined),
          ids: selectedIds.length ? selectedIds.join(',') : undefined,
        },
      });
      downloadTextFile(
        res.filename,
        res.content,
        format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
      );
      message.success(`已导出 ${res.count} 条问题库（${format.toUpperCase()}）`);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const submitQaImport = async () => {
    if (!qaImportText.trim()) {
      message.warning('请先粘贴或上传 CSV / JSON 问题库内容');
      return;
    }
    setQaImporting(true);
    try {
      const res = await api<any>('/contents/batch-import', {
        method: 'POST',
        body: { format: qaImportFormat, content: qaImportText, mode: qaImportMode },
      });
      message.success(`导入完成：新增 ${res.created} 条，更新 ${res.updated} 条，跳过 ${res.skipped} 条`);
      if (res.errors?.length) {
        message.warning(`部分行解析有提示：${res.errors[0]}`);
      }
      setQaImportOpen(false);
      setQaImportText('');
      load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setQaImporting(false);
    }
  };

  const loadDuplicates = async (
    level: 'similar' | 'high' | 'exact' = dedupLevel,
    onlyCurrentCat: boolean = dedupOnlyCurrentCat,
  ) => {
    setDedupLoading(true);
    try {
      const report = await api<any>('/contents/duplicates', {
        query: {
          level,
          category: onlyCurrentCat && activeCategory ? activeCategory : undefined,
        },
      });
      setDedupReport(report);
      const keepMap: Record<string, number> = {};
      const defaultRemove: number[] = [];
      for (const g of report?.groups || []) {
        keepMap[g.groupId] = g.recommendedKeepId;
        if (g.level === 'exact' || g.level === 'high') {
          for (const item of g.items || []) {
            if (item.id !== g.recommendedKeepId) {
              defaultRemove.push(item.id);
            }
          }
        }
      }
      setDedupKeepByGroup(keepMap);
      setDedupRemoveIds(defaultRemove);
      setDedupIntraIds((report?.intraDuplicates || []).map((item: any) => item.id));
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setDedupLoading(false);
    }
  };

  const openDedupModal = () => {
    setDedupOpen(true);
    setDedupOnlyCurrentCat(false);
    loadDuplicates(dedupLevel, false);
  };

  const applyDedupPreset = (preset: 'all' | 'high' | 'exact' | 'none') => {
    const groups: any[] = dedupReport?.groups || [];
    if (preset === 'none') {
      setDedupRemoveIds([]);
      setDedupIntraIds([]);
      return;
    }
    const nextIds: number[] = [];
    for (const g of groups) {
      const include =
        preset === 'all' ||
        (preset === 'high' && (g.level === 'exact' || g.level === 'high')) ||
        (preset === 'exact' && g.level === 'exact');
      if (!include) continue;
      const keepId = dedupKeepByGroup[g.groupId] ?? g.recommendedKeepId;
      for (const item of g.items || []) {
        if (item.id !== keepId) nextIds.push(item.id);
      }
    }
    setDedupRemoveIds(nextIds);
    if (preset === 'all' || preset === 'high') {
      setDedupIntraIds((dedupReport?.intraDuplicates || []).map((item: any) => item.id));
    }
  };

  const setGroupKeep = (group: any, nextKeepId: number) => {
    const prevKeepId = dedupKeepByGroup[group.groupId] ?? group.recommendedKeepId;
    setDedupKeepByGroup((prev) => ({ ...prev, [group.groupId]: nextKeepId }));
    setDedupRemoveIds((prev) => {
      const next = prev.filter((id) => id !== nextKeepId);
      if (prevKeepId && prevKeepId !== nextKeepId && !next.includes(prevKeepId)) {
        next.push(prevKeepId);
      }
      return next;
    });
  };

  const toggleDedupRemove = (itemId: number, checked: boolean) => {
    setDedupRemoveIds((prev) => {
      if (checked) return prev.includes(itemId) ? prev : [...prev, itemId];
      return prev.filter((id) => id !== itemId);
    });
  };

  const dedupSummary = (() => {
    const removeSet = new Set(dedupRemoveIds);
    let deleteCount = 0;
    let migrateScriptCount = 0;
    const merges: Array<{ keepId: number; removeIds: number[] }> = [];
    for (const g of dedupReport?.groups || []) {
      const keepId = dedupKeepByGroup[g.groupId] ?? g.recommendedKeepId;
      const removeIds: number[] = [];
      for (const item of g.items || []) {
        if (item.id !== keepId && removeSet.has(item.id)) {
          removeIds.push(item.id);
          deleteCount += 1;
          migrateScriptCount += Number(item.scriptCount || 0);
        }
      }
      if (removeIds.length) {
        merges.push({ keepId, removeIds });
      }
    }
    const cleanIntraIds = dedupIntraIds.filter((id) => !removeSet.has(id));
    return { merges, deleteCount, migrateScriptCount, cleanIntraIds };
  })();

  const submitDeduplicate = async () => {
    if (!dedupSummary.merges.length && !dedupSummary.cleanIntraIds.length) {
      message.warning('请先勾选至少一条要删除的重复问题或要清理的内部重复句');
      return;
    }
    setDedupSubmitting(true);
    try {
      const res = await api<any>('/contents/deduplicate', {
        method: 'POST',
        body: {
          merges: dedupSummary.merges,
          cleanIntraIds: dedupSummary.cleanIntraIds,
        },
      });
      const parts: string[] = [];
      if (res.deletedCount > 0) parts.push(`已删除 ${res.deletedCount} 条重复问题`);
      if (res.migratedScripts > 0) parts.push(`自动迁移 ${res.migratedScripts} 个剧本引用`);
      if (res.cleanedIntraCount > 0) parts.push(`清理 ${res.cleanedIntraCount} 条内部重复句`);
      message.success(parts.length ? parts.join('，') : '去重完成');
      setSelectedIds([]);
      await Promise.all([load(), loadDuplicates(dedupLevel, dedupOnlyCurrentCat)]);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setDedupSubmitting(false);
    }
  };

  const resetToApparelDefaults = async () => {
    setResettingDefaults(true);
    try {
      const res = await api<any>('/materials/reset-apparel-defaults', { method: 'POST' });
      message.success(
        `已清空并重新生成服装类目通用素材：背景 ${res.backgrounds} 条、咨询内容 ${res.contents} 条${res.remappedScripts ? `（已自动平滑重映射 ${res.remappedScripts} 个存量剧本）` : ''}`,
      );
      setActiveCategory('');
      setSelectedIds([]);
      await load('');
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setResettingDefaults(false);
    }
  };

  const remove = async (type: 'bg' | 'qa', ids: number[]) => {
    try {
      await api(`/${type === 'bg' ? 'backgrounds' : 'contents'}/batch-delete`, { method: 'POST', body: { ids } });
      message.success('已删除');
      load();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  return (
    <div className="library-page">
      {/* 顶部页签（参考图 2 / 3） */}
      <div className="library-tabs">
        <div className={`library-tab ${tab === 'bg' ? 'active' : ''}`} onClick={() => setTab('bg')}>
          买家咨询背景
        </div>
        <div className={`library-tab ${tab === 'qa' ? 'active' : ''}`} onClick={() => setTab('qa')}>
          买家咨询内容
        </div>
      </div>

      {/* 筛选条 */}
      <div className="library-filter">
        <Input
          allowClear
          style={{ width: 320 }}
          placeholder={tab === 'bg' ? '买家咨询背景 请输入' : '名称/咨询问题/接受方案 请输入'}
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          onPressEnter={() => load()}
        />
        <Select
          allowClear
          style={{ width: 220 }}
          placeholder="创建人 请选择"
          value={creatorId ?? undefined}
          onChange={(value) => setCreatorId((value as number) ?? null)}
          options={creators.map((item) => ({ value: item.id, label: item.displayName || item.username }))}
        />
        <Button type="primary" onClick={() => load()}>
          查询
        </Button>
        <Button onClick={resetFilter}>重置</Button>
      </div>

      <div className="library-body">
        {/* 模板分类（支持拖拽排序） */}
        <div className="library-categories">
          <div className="library-categories-head">
            <span>模板分类</span>
            <Button type="link" size="small" onClick={createCategory}>
              新建分类
            </Button>
          </div>
          <Input
            size="small"
            allowClear
            placeholder="请输入分类关键词"
            value={categoryKeyword}
            onChange={(e) => setCategoryKeyword(e.target.value)}
          />
          <div className="library-categories-label">分类（支持拖拽排序）</div>
          <div className="category-list">
            <div
              className={`category-item ${activeCategory === '' ? 'active' : ''}`}
              onClick={() => selectCategory('')}
            >
              <span>全部</span>
              <span className="category-count">{categoryTotal}</span>
            </div>
            {visibleCategories.map((category) => (
              <div
                key={category.id}
                draggable
                className={`category-item ${activeCategory === category.name ? 'active' : ''}`}
                onDragStart={() => setDragId(category.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => dropCategory(category.id)}
                onClick={() => selectCategory(category.name)}
              >
                <span>{category.name}</span>
                <span className="category-count">{category.count}</span>
              </div>
            ))}
          </div>
        </div>

        {/* 素材表格 */}
        <div className="library-table">
          <Space style={{ marginBottom: 12 }} wrap>
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              {tab === 'bg' ? '新建咨询背景' : '新建咨询内容'}
            </Button>
            {tab === 'qa' && (
              <>
                <Button icon={<ClearOutlined />} onClick={openDedupModal}>
                  查重与去重
                </Button>
                <Button
                  icon={<UploadOutlined />}
                  onClick={() => {
                    setQaImportOpen(true);
                    setQaImportFormat('csv');
                    setQaImportMode('skip');
                  }}
                >
                  批量导入 (CSV/JSON)
                </Button>
                <Dropdown
                  menu={{
                    items: [
                      { key: 'csv', label: '导出 CSV (Excel 可直接编辑)' },
                      { key: 'json', label: '导出 JSON 结构化题库' },
                    ],
                    onClick: ({ key }) => exportQas(key as 'csv' | 'json'),
                  }}
                >
                  <Button icon={<DownloadOutlined />}>
                    导出问题库{selectedIds.length ? `（已选 ${selectedIds.length}）` : ''}
                  </Button>
                </Dropdown>
              </>
            )}
            <Button danger disabled={!selectedIds.length} onClick={batchRemove}>
              批量删除{tab === 'bg' ? '咨询背景' : '咨询内容'}
            </Button>
            <Popconfirm
              title="重置为服装类目通用素材库？"
              description="将清空现有全部买家咨询背景与买家咨询内容，并重新生成无重复的服装类目通用库（材质类问题在回复页面按商品库材质动态生成）。历史训练记录不受影响。"
              okText="确认清空并重生成"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              onConfirm={resetToApparelDefaults}
            >
              <Button icon={<ReloadOutlined />} loading={resettingDefaults}>
                重置为服装通用库
              </Button>
            </Popconfirm>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              共 {total} 条记录
            </Typography.Text>
          </Space>

          {tab === 'bg' ? (
            <Table
              rowKey="id"
              loading={loading}
              dataSource={bgList}
              rowSelection={{ selectedRowKeys: selectedIds, onChange: (keys) => setSelectedIds(keys as number[]) }}
              pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (t) => `共 ${t} 条记录` }}
              columns={[
                {
                  title: '买家咨询背景',
                  dataIndex: 'name',
                  render: (_, row: any) => (
                    <div>
                      <div style={{ fontWeight: 500 }}>{row.name}</div>
                      {row.description ? <div className="cell-sub">{row.description}</div> : null}
                    </div>
                  ),
                },
                { title: '创建人', dataIndex: 'createdByName', width: 120, render: (v) => v || '系统' },
                {
                  title: '最后修改时间',
                  dataIndex: 'updatedAt',
                  width: 190,
                  sorter: (a: any, b: any) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime(),
                  render: (v) => new Date(v).toLocaleString('zh-CN'),
                },
                {
                  title: '操作',
                  width: 140,
                  render: (_, row: any) => (
                    <Space size={4}>
                      <Button
                        type="link"
                        size="small"
                        onClick={() => {
                          setBgModal({ open: true, record: row });
                          bgForm.setFieldsValue(row);
                        }}
                      >
                        编辑
                      </Button>
                      <Popconfirm title="确认删除该背景？" onConfirm={() => remove('bg', [row.id])}>
                        <Button type="link" size="small" danger>
                          删除
                        </Button>
                      </Popconfirm>
                    </Space>
                  ),
                },
              ]}
            />
          ) : (
            <Table
              rowKey="id"
              loading={loading}
              dataSource={qaList}
              rowSelection={{ selectedRowKeys: selectedIds, onChange: (keys) => setSelectedIds(keys as number[]) }}
              pagination={{ pageSize: 10, showSizeChanger: true, showTotal: (t) => `共 ${t} 条记录` }}
              columns={[
                {
                  title: '模板名称',
                  dataIndex: 'templateName',
                  width: 240,
                  render: (v, row: any) => {
                    const roundCount = Array.isArray(row.questionList) && row.questionList.length
                      ? row.questionList.length
                      : String(row.question || '').split(/[；;]/u).filter((s) => s.trim()).length;
                    return (
                      <div>
                        <div style={{ fontWeight: 500, marginBottom: 4 }}>{v}</div>
                        <Space size={4} wrap>
                          {row.builtin ? <Tag color="blue" style={{ marginRight: 0 }}>官</Tag> : null}
                          <Tag color={row.stage === 'aftersale' ? 'orange' : 'green'} style={{ marginRight: 0 }}>
                            {row.stage === 'aftersale' ? '售后' : '售前'}
                          </Tag>
                          <Tag style={{ marginRight: 0 }}>{roundCount} 轮</Tag>
                        </Space>
                      </div>
                    );
                  },
                },
                {
                  title: '买家咨询问题与考核要点',
                  dataIndex: 'question',
                  render: (v, row: any) => {
                    const flatPoints = Array.from(
                      new Set(
                        (Array.isArray(row.keyPoints) ? row.keyPoints : [])
                          .flat()
                          .map((k: any) => String(k || '').trim())
                          .filter((k: string) => k && k !== '有效回应'),
                      ),
                    ) as string[];
                    const redLine = row.dims?.['红线雷区'];
                    return (
                      <div>
                        <Typography.Paragraph ellipsis={{ rows: 2 }} style={{ marginBottom: 4, fontSize: 13 }}>
                          {v}
                        </Typography.Paragraph>
                        <Space size={4} wrap>
                          {flatPoints.slice(0, 6).map((kp) => (
                            <Tag key={kp} color="geekblue" style={{ fontSize: 11, marginRight: 0 }}>
                              {kp}
                            </Tag>
                          ))}
                          {flatPoints.length > 6 ? (
                            <Typography.Text type="secondary" style={{ fontSize: 11 }}>
                              +{flatPoints.length - 6}
                            </Typography.Text>
                          ) : null}
                          {redLine ? (
                            <Tag color="red" icon={<WarningOutlined />} style={{ fontSize: 11, marginRight: 0 }}>
                              红线：{redLine}
                            </Tag>
                          ) : null}
                        </Space>
                      </div>
                    );
                  },
                },
                {
                  title: '图片',
                  dataIndex: 'imageUrl',
                  width: 72,
                  render: (v) =>
                    v ? (
                      <img src={v} alt="" style={{ width: 40, height: 40, borderRadius: 4, objectFit: 'cover' }} />
                    ) : (
                      '-'
                    ),
                },
                { title: '买家接受方案', dataIndex: 'acceptedAnswer', width: 200, ellipsis: true, render: (v) => v || '-' },
                { title: '创建人', dataIndex: 'createdByName', width: 100, render: (v) => v || '系统' },
                {
                  title: '最后修改时间',
                  dataIndex: 'updatedAt',
                  width: 170,
                  render: (v) => new Date(v).toLocaleString('zh-CN'),
                },
                {
                  title: '操作',
                  width: 130,
                  render: (_, row: any) => (
                    <Space size={4}>
                      <Button type="link" size="small" onClick={() => openQaEditor(row)}>
                        编辑
                      </Button>
                      <Popconfirm title="确认删除该咨询内容？" onConfirm={() => remove('qa', [row.id])}>
                        <Button type="link" size="small" danger>
                          删除
                        </Button>
                      </Popconfirm>
                    </Space>
                  ),
                },
              ]}
            />
          )}
        </div>
      </div>

      <Modal
        open={categoryModal.open}
        title="新建模板分类"
        onCancel={() => setCategoryModal({ open: false, name: '' })}
        onOk={saveCategory}
        okText="创建"
        width={420}
        destroyOnClose
      >
        <Input
          autoFocus
          placeholder="请输入分类名称，例如：物流快递相关"
          value={categoryModal.name}
          onChange={(e) => setCategoryModal({ open: true, name: e.target.value })}
          onPressEnter={saveCategory}
        />
      </Modal>

      <Modal
        open={bgModal.open}
        title={bgModal.record ? '编辑买家咨询背景' : '新建买家咨询背景'}
        onCancel={() => setBgModal({ open: false })}
        onOk={saveBackground}
        destroyOnClose
      >
        <Form form={bgForm} layout="vertical">
          <Form.Item name="name" label="背景名称" rules={[{ required: true, message: '请输入背景名称' }]}>
            <Input placeholder="例如：使用场景：出差/旅行/外出" />
          </Form.Item>
          <Form.Item name="description" label="需求描述">
            <Input.TextArea rows={3} placeholder="例如：需求：便携小巧、轻便易携、不占行李" />
          </Form.Item>
          <Form.Item name="category" label="模板分类">
            <Select options={categories.map((c) => ({ value: c.name, label: c.name }))} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        open={qaModal.open}
        title={qaModal.record ? '编辑买家咨询内容（结构化题库）' : '新建买家咨询内容（结构化题库）'}
        onCancel={() => setQaModal({ open: false })}
        onOk={saveContent}
        okText="保存条目"
        width={760}
        destroyOnClose
      >
        <Form form={qaForm} layout="vertical">
          <Form.Item name="templateName" label="模板名称" rules={[{ required: true, message: '请输入模板名称' }]}>
            <Input placeholder="例如：女装咨询-梨形身材连衣裙选码与遮胯" />
          </Form.Item>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
            <Typography.Text strong style={{ fontSize: 13 }}>
              多轮提问与每轮考核要点（建议 3～8 轮）
            </Typography.Text>
            <Segmented
              size="small"
              value={qaEditMode}
              onChange={(v) => switchQaEditMode(v as 'cards' | 'text')}
              options={[
                { value: 'cards', label: '结构化问答卡（推荐）' },
                { value: 'text', label: '分号文本速录' },
              ]}
            />
          </div>

          {qaEditMode === 'cards' ? (
            <div style={{ marginBottom: 16 }}>
              <div style={{ maxHeight: 310, overflowY: 'auto', paddingRight: 4 }}>
                {qaRounds.map((round, idx) => (
                  <div key={`qa-round-${idx}`} className="qa-round-card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                      <Tag color="blue" style={{ marginRight: 0, fontWeight: 600 }}>
                        第 {idx + 1} 轮
                      </Tag>
                      <Space size={2}>
                        <Button
                          size="small"
                          type="text"
                          disabled={idx === 0}
                          icon={<ArrowUpOutlined />}
                          onClick={() => {
                            const next = [...qaRounds];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            setQaRounds(next);
                          }}
                        />
                        <Button
                          size="small"
                          type="text"
                          disabled={idx === qaRounds.length - 1}
                          icon={<ArrowDownOutlined />}
                          onClick={() => {
                            const next = [...qaRounds];
                            [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                            setQaRounds(next);
                          }}
                        />
                        <Button
                          size="small"
                          type="text"
                          danger
                          disabled={qaRounds.length <= 1}
                          icon={<DeleteOutlined />}
                          onClick={() => setQaRounds(qaRounds.filter((_, i) => i !== idx))}
                        />
                      </Space>
                    </div>
                    <Input
                      value={round.question}
                      placeholder="请输入该轮买家提问，例如：这件连衣裙机洗会不会缩水变形？"
                      onChange={(e) => {
                        const val = e.target.value;
                        setQaRounds((prev) => prev.map((r, i) => (i === idx ? { ...r, question: val } : r)));
                      }}
                      style={{ marginBottom: 6 }}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Typography.Text type="secondary" style={{ fontSize: 12, flexShrink: 0 }}>
                        必答要点：
                      </Typography.Text>
                      <Select
                        mode="tags"
                        size="small"
                        style={{ flex: 1 }}
                        placeholder="按回车添加关键词（例：冷水手洗、平铺阴干），留空则按通用语义判定"
                        value={round.keyPoints}
                        onChange={(vals) =>
                          setQaRounds((prev) => prev.map((r, i) => (i === idx ? { ...r, keyPoints: vals } : r)))
                        }
                        tokenSeparators={[',', '，', '、', '；', ';']}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <Button
                type="dashed"
                block
                size="small"
                icon={<PlusOutlined />}
                style={{ marginTop: 8 }}
                onClick={() => setQaRounds((prev) => [...prev, { question: '', keyPoints: [] }])}
              >
                添加一轮问题
              </Button>
            </div>
          ) : (
            <Form.Item
              name="question"
              label="买家咨询问题（多个问句用分号分隔，切回「结构化问答卡」可逐轮配置必答要点）"
              rules={[{ required: true, message: '请输入买家咨询问题' }]}
            >
              <Input.TextArea rows={4} placeholder="赠品发货时间，是跟所购商品一起发吗；如果分开发，什么时候能到" />
            </Form.Item>
          )}

          <Form.Item name="acceptedAnswer" label="买家接受方案（作为评分时的标准回复参考）">
            <Input.TextArea rows={2} placeholder="明确告知洗涤方式与护理建议，避免做无依据承诺" />
          </Form.Item>

          <Form.Item
            name="redLines"
            label="红线雷区提示（可选）"
            tooltip="记录该问题下客服绝对禁止的承诺或违规话术，便于质检与剧本编排参考"
          >
            <Input maxLength={64} placeholder="例如：禁止承诺绝对不缩水、禁止承诺剪吊牌也能无条件退" />
          </Form.Item>

          <Form.Item label="配图（可选）" tooltip="买家发来的截图或示意图，接待时可作为参考">
            <Space align="start">
              <Upload
                listType="picture-card"
                accept="image/*"
                showUploadList={false}
                customRequest={async ({ file, onSuccess, onError }: any) => {
                  try {
                    const url = await uploadImage(file as File);
                    qaForm.setFieldValue('imageUrl', url);
                    onSuccess?.({});
                  } catch (e) {
                    message.error((e as Error).message);
                    onError?.(e as Error);
                  }
                }}
              >
                {qaImageUrl ? (
                  <img src={qaImageUrl} alt="配图" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                ) : (
                  <div>
                    <PlusOutlined />
                    <div style={{ marginTop: 8 }}>上传配图</div>
                  </div>
                )}
              </Upload>
              <Space direction="vertical" size={4}>
                <Input
                  value={qaImageUrl}
                  onChange={(e) => qaForm.setFieldValue('imageUrl', e.target.value)}
                  placeholder="也可直接填写图片地址"
                  style={{ width: 320 }}
                />
                {qaImageUrl ? (
                  <Button size="small" type="link" onClick={() => qaForm.setFieldValue('imageUrl', '')}>
                    清除配图
                  </Button>
                ) : null}
              </Space>
            </Space>
          </Form.Item>
          <Space size={16} wrap>
            <Form.Item name="stage" label="接待阶段">
              <Select
                style={{ width: 140 }}
                options={[
                  { value: 'presale', label: '售前' },
                  { value: 'aftersale', label: '售后' },
                ]}
              />
            </Form.Item>
            <Form.Item name="category" label="模板分类">
              <Select style={{ width: 180 }} options={categories.map((c) => ({ value: c.name, label: c.name }))} />
            </Form.Item>
            {/* 多维分类（客户 2026-10-10）：每个维度选一个值，可组合筛选；+ 号给该维度加新值 */}
            {dimensions.map((dim) => (
              <Space key={dim.id} size={4} align="end">
                <Form.Item name={['dims', dim.name]} label={dim.name}>
                  <Select
                    style={{ width: 160 }}
                    allowClear
                    placeholder={`选择${dim.name}`}
                    options={(dim.values || []).map((v: any) => ({ value: v.name, label: v.name }))}
                  />
                </Form.Item>
                <Button
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={() => setDimValueModal({ open: true, dimId: dim.id, dimName: dim.name, value: '' })}
                />
              </Space>
            ))}
            <Form.Item label=" ">
              <Button size="small" onClick={() => setDimValueModal({ open: true, dimId: 0, dimName: '', value: '' })}>
                新建维度
              </Button>
            </Form.Item>
          </Space>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 0 }}>
            提示：保存后将同步存储每轮问题与对应必答要点；生成剧本时会自动带入每轮考核规则。
          </Typography.Paragraph>
        </Form>
      </Modal>

      {/* 问题库批量导入弹窗（CSV / JSON） */}
      <Modal
        open={qaImportOpen}
        title="问题库批量导入（Excel CSV / JSON）"
        onCancel={() => !qaImporting && setQaImportOpen(false)}
        onOk={submitQaImport}
        okText="开始导入"
        confirmLoading={qaImporting}
        width={740}
        destroyOnClose
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="支持直接上传 Excel 导出的 UTF-8 CSV 表格或 JSON 题库文件，新分类会自动建档"
          description="CSV 列顺序：模板名称, 接待阶段(售前/售后), 模板分类, 买家咨询问题(分号分隔多轮), 每轮必答要点(分号分轮/顿号分要点), 买家接受方案, 红线雷区提示。"
        />

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <Segmented
            value={qaImportFormat}
            onChange={(v) => setQaImportFormat(v as 'csv' | 'json')}
            options={[
              { value: 'csv', label: 'CSV (Excel 表格)' },
              { value: 'json', label: 'JSON 题库' },
            ]}
          />
          <Space size={6} wrap>
            <Upload
              accept=".csv,.json,.txt"
              showUploadList={false}
              beforeUpload={(file) => {
                const reader = new FileReader();
                reader.onload = () => {
                  const text = String(reader.result || '');
                  setQaImportText(text);
                  if (file.name.endsWith('.json') || text.trim().startsWith('{') || text.trim().startsWith('[')) {
                    setQaImportFormat('json');
                  } else {
                    setQaImportFormat('csv');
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
              icon={<DownloadOutlined />}
              onClick={() => {
                const sampleCsv = `\uFEFF模板名称,接待阶段,模板分类,买家咨询问题(分号分隔多轮),每轮必答要点(分号分轮/顿号分要点),买家接受方案,红线雷区提示\n女装专项-真丝衬衣机洗与防勾丝,售前,女装专项,这件真丝衬衣可以丢洗衣机洗吗；平时穿着容易勾丝或发黄吗；收到试穿不合适有运费险吗,冷水手洗、轻柔；避免尖锐物、阴干；运费险、退换,建议冷水轻柔手洗并平铺阴干，说明日常防勾丝要点及七天退换政策,禁止承诺绝对不缩水、禁止承诺可机洗暴晒`;
                downloadTextFile('qa-import-template.csv', sampleCsv, 'text/csv;charset=utf-8');
                message.success('已下载 CSV 导入模板');
              }}
            >
              下载 CSV 模板
            </Button>
            <Button
              size="small"
              icon={<DownloadOutlined />}
              onClick={() => {
                const sampleJson = JSON.stringify(
                  {
                    version: '1.0',
                    items: [
                      {
                        templateName: '女装专项-羊毛大衣起球与干洗咨询',
                        stage: 'presale',
                        category: '女装专项',
                        rounds: [
                          { question: '这件羊毛大衣穿久了袖口和腋下容易起球吗？', keyPoints: ['摩擦', '去球'] },
                          { question: '平时怎么打理，可以自己在家水洗吗？', keyPoints: ['干洗', '水洗'] },
                          { question: '收到后尺码偏大能免费换小一码吗？', keyPoints: ['换码', '运费险'] },
                        ],
                        acceptedAnswer: '客观说明羊毛摩擦处轻微起球属正常并给去球建议，推荐专业干洗，告知换码流程',
                        redLines: '禁止承诺永不起球',
                      },
                    ],
                  },
                  null,
                  2,
                );
                downloadTextFile('qa-import-template.json', sampleJson, 'application/json;charset=utf-8');
                message.success('已下载 JSON 导入模板');
              }}
            >
              下载 JSON 模板
            </Button>
          </Space>
        </div>

        <div style={{ marginBottom: 10 }}>
          <Space size={8}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              同名模板处理策略：
            </Typography.Text>
            <Radio.Group
              size="small"
              value={qaImportMode}
              onChange={(e) => setQaImportMode(e.target.value)}
              options={[
                { value: 'skip', label: '同名跳过（保留已有）' },
                { value: 'overwrite', label: '同名覆盖更新' },
              ]}
            />
          </Space>
        </div>

        <Input.TextArea
          value={qaImportText}
          onChange={(e) => setQaImportText(e.target.value)}
          rows={11}
          placeholder={
            qaImportFormat === 'csv'
              ? '粘贴 CSV 内容，或点击上方「选择本地文件」上传 .csv 文件'
              : '粘贴 JSON 题库数组或 { "items": [...] }，或点击上方「选择本地文件」上传 .json 文件'
          }
          style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5 }}
        />
      </Modal>

      {/* 问题库智能查重与一键去重 */}
      <Modal
        open={dedupOpen}
        title="问题库智能查重与一键去重"
        onCancel={() => !dedupSubmitting && setDedupOpen(false)}
        width={940}
        destroyOnClose
        footer={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {dedupSummary.deleteCount > 0 || dedupSummary.cleanIntraIds.length > 0 ? (
                <>
                  即将删除 <Typography.Text strong type="danger">{dedupSummary.deleteCount}</Typography.Text> 条重复问题
                  {dedupSummary.migrateScriptCount > 0 && (
                    <>，自动迁移 <Typography.Text strong>{dedupSummary.migrateScriptCount}</Typography.Text> 个剧本引用</>
                  )}
                  {dedupSummary.cleanIntraIds.length > 0 && (
                    <>，清理 <Typography.Text strong>{dedupSummary.cleanIntraIds.length}</Typography.Text> 条内部重复问句</>
                  )}
                </>
              ) : (
                '请勾选要删除的重复问题，或选择下方内部重复句清理'
              )}
            </Typography.Text>
            <Space>
              <Button disabled={dedupSubmitting} onClick={() => setDedupOpen(false)}>
                关闭
              </Button>
              <Popconfirm
                title="确认执行问题库去重？"
                description={
                  dedupSummary.migrateScriptCount > 0
                    ? `将删除 ${dedupSummary.deleteCount} 条重复问题，并把 ${dedupSummary.migrateScriptCount} 个剧本的引用自动迁移到每组保留条目（历史训练记录不受影响）。`
                    : `将删除 ${dedupSummary.deleteCount} 条重复问题${dedupSummary.cleanIntraIds.length ? `并清理 ${dedupSummary.cleanIntraIds.length} 条内部重复句` : ''}，此操作不可撤销。`
                }
                okText="确认去重"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                disabled={dedupSubmitting || (dedupSummary.deleteCount === 0 && dedupSummary.cleanIntraIds.length === 0)}
                onConfirm={submitDeduplicate}
              >
                <Button
                  type="primary"
                  danger
                  loading={dedupSubmitting}
                  disabled={dedupSummary.deleteCount === 0 && dedupSummary.cleanIntraIds.length === 0}
                >
                  确认执行去重
                </Button>
              </Popconfirm>
            </Space>
          </div>
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12 }}
          message="安全去重说明：每组保留 1 条主问题，删除其余重复条目时，系统会在事务内自动把相关剧本的引用迁移到保留条目，不会导致剧本失效，也不会影响历史训练报告。"
        />

        <div className="qa-dedup-toolbar">
          <Space wrap size={8}>
            <Segmented
              size="small"
              value={dedupLevel}
              onChange={(val) => {
                const next = val as 'similar' | 'high' | 'exact';
                setDedupLevel(next);
                loadDuplicates(next, dedupOnlyCurrentCat);
              }}
              options={[
                { value: 'similar', label: '全部可疑重复' },
                { value: 'high', label: '完全重复 + 高度相似' },
                { value: 'exact', label: '仅完全重复' },
              ]}
            />
            {activeCategory && (
              <Checkbox
                checked={dedupOnlyCurrentCat}
                onChange={(e) => {
                  setDedupOnlyCurrentCat(e.target.checked);
                  loadDuplicates(dedupLevel, e.target.checked);
                }}
              >
                仅查当前分类「{activeCategory}」
              </Checkbox>
            )}
          </Space>
          <Space wrap size={6}>
            <Button size="small" onClick={() => applyDedupPreset('all')} disabled={dedupLoading}>
              全选可删
            </Button>
            <Button size="small" onClick={() => applyDedupPreset('high')} disabled={dedupLoading}>
              仅选高置信
            </Button>
            <Button size="small" onClick={() => applyDedupPreset('exact')} disabled={dedupLoading}>
              仅选完全重复
            </Button>
            <Button size="small" onClick={() => applyDedupPreset('none')} disabled={dedupLoading}>
              清空勾选
            </Button>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={dedupLoading}
              onClick={() => loadDuplicates(dedupLevel, dedupOnlyCurrentCat)}
            >
              重新扫描
            </Button>
          </Space>
        </div>

        <Spin spinning={dedupLoading} tip="正在扫描问题库重复项...">
          {dedupReport && (
            <div style={{ marginBottom: 10, fontSize: 12, color: '#64748b' }}>
              已扫描 <Typography.Text strong>{dedupReport.totalContents}</Typography.Text> 条问题，发现{' '}
              <Typography.Text strong>{dedupReport.duplicateGroupCount}</Typography.Text> 组重复（可清理{' '}
              <Typography.Text strong type="danger">{dedupReport.removableCount}</Typography.Text> 条），另有{' '}
              <Typography.Text strong>{dedupReport.intraDuplicateCount}</Typography.Text> 条存在单条内部重复问句。
            </div>
          )}

          {!dedupLoading && (!dedupReport || (!dedupReport.groups?.length && !dedupReport.intraDuplicates?.length)) ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="当前扫描条件下未发现重复问题，问题库非常干净"
              style={{ padding: '28px 0' }}
            />
          ) : (
            <>
              {(dedupReport?.groups || []).length > 0 && (
                <div className="qa-dedup-list">
                  {(dedupReport.groups as any[]).map((group, idx) => {
                    const keepId = dedupKeepByGroup[group.groupId] ?? group.recommendedKeepId;
                    const levelMeta =
                      group.level === 'exact'
                        ? { color: 'red', label: '完全重复' }
                        : group.level === 'high'
                          ? { color: 'orange', label: '高度相似' }
                          : { color: 'blue', label: '主题重叠' };
                    return (
                      <div key={group.groupId} className="qa-dedup-group">
                        <div className="qa-dedup-group-head">
                          <Space size={6} wrap>
                            <Tag color={levelMeta.color} style={{ marginInlineEnd: 0 }}>
                              {levelMeta.label}
                            </Tag>
                            <Typography.Text strong style={{ fontSize: 13 }}>
                              第 {idx + 1} 组（{group.items.length} 条）
                            </Typography.Text>
                            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                              {group.reason} · 相似度 {Math.round(Number(group.similarity || 0) * 100)}%
                            </Typography.Text>
                          </Space>
                          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                            单选「保留」作为主条目，勾选其余条目删除
                          </Typography.Text>
                        </div>
                        <div className="qa-dedup-items">
                          {(group.items as any[]).map((item) => {
                            const isKeep = item.id === keepId;
                            const isRemove = !isKeep && dedupRemoveIds.includes(item.id);
                            return (
                              <div
                                key={item.id}
                                className={`qa-dedup-item ${isKeep ? 'keep' : isRemove ? 'remove' : ''}`}
                              >
                                <Space size={8} style={{ paddingTop: 2 }}>
                                  <Radio
                                    checked={isKeep}
                                    onChange={() => setGroupKeep(group, item.id)}
                                  >
                                    保留
                                  </Radio>
                                  <Checkbox
                                    disabled={isKeep}
                                    checked={isRemove}
                                    onChange={(e) => toggleDedupRemove(item.id, e.target.checked)}
                                  >
                                    删除
                                  </Checkbox>
                                </Space>
                                <div className="qa-dedup-item-main">
                                  <div className="qa-dedup-item-title">
                                    <span>#{item.id} {item.templateName}</span>
                                    {item.id === group.recommendedKeepId && (
                                      <Tag color="green" style={{ marginInlineEnd: 0 }}>推荐保留</Tag>
                                    )}
                                    <Tag style={{ marginInlineEnd: 0 }}>
                                      {item.stage === 'aftersale' ? '售后' : '售前'}
                                    </Tag>
                                    <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                                      {item.category}
                                    </Tag>
                                    <Tag style={{ marginInlineEnd: 0 }}>{item.roundCount} 轮问句</Tag>
                                    {item.scriptCount > 0 && (
                                      <Tag color="purple" style={{ marginInlineEnd: 0 }}>
                                        关联 {item.scriptCount} 个剧本
                                      </Tag>
                                    )}
                                  </div>
                                  <div className="qa-dedup-item-question">{item.question}</div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {(dedupReport?.intraDuplicates || []).length > 0 && (
                <div className="qa-dedup-intra-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <Typography.Text strong style={{ fontSize: 13 }}>
                      单条内部重复问句清理（{dedupReport.intraDuplicates.length} 条）
                    </Typography.Text>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      自动移除同一条问题库中反复出现的相同问句，并保持核心得分点对齐
                    </Typography.Text>
                  </div>
                  <Space direction="vertical" size={6} style={{ width: '100%' }}>
                    {(dedupReport.intraDuplicates as any[]).map((item) => {
                      const willBeDeleted = dedupRemoveIds.includes(item.id);
                      return (
                        <div key={item.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 12 }}>
                          <Checkbox
                            disabled={willBeDeleted}
                            checked={!willBeDeleted && dedupIntraIds.includes(item.id)}
                            onChange={(e) => {
                              setDedupIntraIds((prev) =>
                                e.target.checked
                                  ? (prev.includes(item.id) ? prev : [...prev, item.id])
                                  : prev.filter((id) => id !== item.id),
                              );
                            }}
                          />
                          <div>
                            <Typography.Text strong>
                              #{item.id} {item.templateName}
                            </Typography.Text>{' '}
                            <Tag style={{ marginInlineEnd: 4 }}>{item.category}</Tag>
                            <Typography.Text type="secondary">
                              {item.originalCount} 轮 → {item.cleanedCount} 轮，将移除重复句：
                              {(item.removedQuestions || []).join(' / ')}
                            </Typography.Text>
                          </div>
                        </div>
                      );
                    })}
                  </Space>
                </div>
              )}
            </>
          )}
        </Spin>
      </Modal>

      {/* 新建维度 / 给维度加可选值（客户 2026-10-10 多维分类） */}
      <Modal
        open={dimValueModal.open}
        title={dimValueModal.dimId === 0 ? '新建分类维度' : `给「${dimValueModal.dimName}」添加可选值`}
        onCancel={() => setDimValueModal({ open: false, dimId: 0, dimName: '', value: '' })}
        onOk={saveDimValue}
        okText="添加"
        cancelText="取消"
        width={400}
        destroyOnClose
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          {dimValueModal.dimId === 0
            ? '维度是分类的「列」，例如：问题类型、商品类目、买家人群。建好后可在编辑咨询内容时为每条内容选择每个维度的一个值。'
            : '新增后，所有咨询内容都可以选择这个值；保存过的内容不受影响。'}
        </Typography.Paragraph>
        <Input
          placeholder={dimValueModal.dimId === 0 ? '例如：买家人群' : '例如：物流破损'}
          value={dimValueModal.value}
          maxLength={dimValueModal.dimId === 0 ? 32 : 64}
          onChange={(e) => setDimValueModal((prev) => ({ ...prev, value: e.target.value }))}
        />
      </Modal>
    </div>
  );
}
