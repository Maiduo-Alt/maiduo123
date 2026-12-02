import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ScriptsService } from './scripts.service';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators';

@Controller('api/scripts')
export class ScriptsController {
  constructor(private readonly scripts: ScriptsService) {}

  @Get()
  list(@Query() query: any) {
    return this.scripts.list(query);
  }

  /** 剧本统计（方案 F3-12）：被练次数、平均分、超时率与难点剧本排行。 */
  @Get('stats')
  stats(@Query('limit') limit?: string) {
    return this.scripts.stats(limit ? Number(limit) : undefined);
  }

  /** 内置可复用女装场景模板包列表。 */
  @Get('packs')
  packs() {
    return this.scripts.listPacks();
  }

  /** 一键套用内置场景模板包。 */
  @Roles('admin', 'leader')
  @Post('packs/:packId/apply')
  applyPack(@Param('packId') packId: string, @Body() body: any, @CurrentUser() user: AuthUser) {
    return this.scripts.applyPack(packId, body || {}, user.id);
  }

  /** 导出可复用剧本包（JSON / Markdown）。 */
  @Roles('admin', 'leader')
  @Post('export')
  exportScripts(@Body() body: any) {
    return this.scripts.exportScripts(body || {});
  }

  /** 导入可复用剧本包（JSON / Markdown）。 */
  @Roles('admin', 'leader')
  @Post('import')
  importScripts(@Body() body: any, @CurrentUser() user: AuthUser) {
    return this.scripts.importScripts(body || {}, user.id);
  }

  /** 剧本编辑器右侧实时试跑沙盒（Dry-Run）。 */
  @Roles('admin', 'leader')
  @Post('dry-run')
  dryRun(@Body() body: any) {
    return this.scripts.dryRun(body || {});
  }

  /** 按「买家背景为基调 + 咨询问题」实时预览将生成的剧本内容（只读）。 */
  @Roles('admin', 'leader')
  @Post('preview-compose')
  previewCompose(@Body() body: any) {
    return this.scripts.previewCompose(body || {});
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.scripts.detail(Number(id));
  }

  @Get(':id/preview')
  preview(@Param('id') id: string) {
    return this.scripts.detail(Number(id));
  }

  /** 一键克隆剧本或生成情境化差异变体。 */
  @Roles('admin', 'leader')
  @Post(':id/clone')
  clone(@Param('id') id: string, @Body() body: any, @CurrentUser() user: AuthUser) {
    return this.scripts.clone(Number(id), body || {}, user.id);
  }

  @Roles('admin', 'leader')
  @Post()
  create(@Body() body: any, @CurrentUser() user: AuthUser) {
    return this.scripts.create(body, user.id);
  }

  /** 按案例创建剧本（方案 F3-07）。 */
  @Roles('admin', 'leader')
  @Post('from-case')
  createFromCase(@Body() body: any, @CurrentUser() user: AuthUser) {
    return this.scripts.createFromCase(body, user.id);
  }

  @Roles('admin', 'leader')
  @Post('batch-generate')
  batchGenerate(@Body() body: any, @CurrentUser() user: AuthUser) {
    return this.scripts.batchGenerate(user.id, body);
  }

  /** 异步批量生成的任务进度（方案 7.2 / 5.7） */
  @Roles('admin', 'leader')
  @Get('batch-generate/tasks/:id')
  genTask(@Param('id') id: string) {
    return this.scripts.genTask(Number(id));
  }

  /** 取消异步批量生成任务，已生成剧本保留 */
  @Roles('admin', 'leader')
  @Post('batch-generate/tasks/:id/cancel')
  cancelGenTask(@Param('id') id: string) {
    return this.scripts.cancelGenTask(Number(id));
  }

  @Roles('admin', 'leader')
  @Put(':id')
  update(@Param('id') id: string, @Body() body: any) {
    return this.scripts.update(Number(id), body);
  }

  @Roles('admin', 'leader')
  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.scripts.remove(Number(id));
  }

  /** 批量删除剧本：无接待记录的物理删除，有接待记录的改为停用（与单个删除同一口径）。 */
  @Roles('admin', 'leader')
  @Post('batch-delete')
  removeMany(@Body() body: { ids: number[] }) {
    return this.scripts.removeMany(body.ids || []);
  }

  /** 批量修改剧本分类（2026-10-09 客户新增）：勾选剧本后统一归到一个分类。 */
  @Roles('admin', 'leader')
  @Post('batch-update-category')
  updateCategoryMany(@Body() body: { ids: number[]; category?: string }) {
    return this.scripts.updateCategoryMany(body.ids || [], body.category || '');
  }
}
