import { Body, Controller, Delete, Get, Param, Post, Put, Query } from '@nestjs/common';
import { MaterialsService } from './materials.service';
import { AuthUser, CurrentUser, Roles } from '../../common/decorators';

@Controller('api')
export class MaterialsController {
  constructor(private readonly materials: MaterialsService) {}

  @Get('backgrounds')
  listBackgrounds(@Query() query: any) {
    return this.materials.listBackgrounds(query);
  }

  @Roles('admin', 'leader')
  @Post('backgrounds')
  createBackground(@Body() body: any, @CurrentUser() user: AuthUser) {
    return this.materials.createBackground(body, user.id);
  }

  @Roles('admin', 'leader')
  @Put('backgrounds/:id')
  updateBackground(@Param('id') id: string, @Body() body: any) {
    return this.materials.updateBackground(Number(id), body);
  }

  @Roles('admin', 'leader')
  @Post('backgrounds/batch-delete')
  removeBackgrounds(@Body() body: { ids: number[] }) {
    return this.materials.removeBackgrounds(body.ids || []);
  }

  @Get('contents')
  listContents(@Query() query: any) {
    return this.materials.listContents(query);
  }

  @Get('contents/export')
  exportContents(@Query() query: any) {
    return this.materials.exportContents(query);
  }

  /** 问题库智能查重：扫描完全重复、高度相似及条目内重复问句。 */
  @Get('contents/duplicates')
  findDuplicateContents(@Query() query: any) {
    return this.materials.findDuplicateContents(query);
  }

  /** 问题库安全去重：事务内自动迁移剧本引用至保留条目后删除重复项，并可选清理条目内重复句。 */
  @Roles('admin', 'leader')
  @Post('contents/deduplicate')
  deduplicateContents(@Body() body: any) {
    return this.materials.deduplicateContents(body || {});
  }

  @Roles('admin', 'leader')
  @Post('contents/batch-import')
  batchImportContents(@Body() body: any, @CurrentUser() user: AuthUser) {
    return this.materials.batchImportContents(body, user.id);
  }

  @Roles('admin', 'leader')
  @Post('contents')
  createContent(@Body() body: any, @CurrentUser() user: AuthUser) {
    return this.materials.createContent(body, user.id);
  }

  @Roles('admin', 'leader')
  @Put('contents/:id')
  updateContent(@Param('id') id: string, @Body() body: any) {
    return this.materials.updateContent(Number(id), body);
  }

  @Roles('admin', 'leader')
  @Post('contents/batch-delete')
  removeContents(@Body() body: { ids: number[] }) {
    return this.materials.removeContents(body.ids || []);
  }

  @Get('categories')
  listCategories(@Query('type') type: string) {
    return this.materials.listCategories(type || 'qa');
  }

  /** 分类维度（多维分类）：维度树，顶层是维度名，children 是可选值 */
  @Get('dimensions')
  dimensions() {
    return this.materials.listDimensions();
  }

  @Roles('admin', 'leader')
  @Post('dimensions')
  createDimension(@Body() body: { name?: string }) {
    return this.materials.createDimension(body?.name || '');
  }

  @Roles('admin', 'leader')
  @Post('dimensions/:id/values')
  createDimensionValue(@Param('id') id: string, @Body() body: { name?: string }) {
    return this.materials.createDimensionValue(Number(id), body?.name || '');
  }

  @Roles('admin', 'leader')
  @Post('categories')
  createCategory(@Body() body: any) {
    return this.materials.createCategory(body);
  }

  @Roles('admin', 'leader')
  @Put('categories/reorder')
  reorder(@Body() body: { items: { id: number; sort: number }[] }) {
    return this.materials.reorderCategories(body.items || []);
  }

  /** 字典项改名，并级联到已引用它的素材（方案 F8-11）。 */
  @Roles('admin', 'leader')
  @Put('categories/:id')
  updateCategory(@Param('id') id: string, @Body() body: { name?: string }) {
    return this.materials.updateCategory(Number(id), body);
  }

  @Roles('admin', 'leader')
  @Delete('categories/:id')
  removeCategory(@Param('id') id: string) {
    return this.materials.removeCategory(Number(id));
  }

  /** 清空现有买家咨询背景与买家咨询内容，重新生成服装类目通用素材库（材质动态按商品库生成）。 */
  @Roles('admin', 'leader')
  @Post('materials/reset-apparel-defaults')
  resetApparelDefaults() {
    return this.materials.resetToApparelDefaults();
  }
}
