import { BadRequestException, Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Request, Response } from 'express';
import { OwnerGuard } from '../auth/owner.guard';
import { CurriculumService } from '../curriculum/curriculum.service';
import { receivePdf, streamPdfOperation } from '../curriculum/pdf-transfer';

type Selection = { schoolId?: string; syllabus?: string; subject?: string; className?: string; title?: string; fileName?: string; unitId?: string };

@Controller('auth/owner/curriculum')
@UseGuards(OwnerGuard)
export class OwnerCurriculumController {
  constructor(private readonly curriculum: CurriculumService) {}

  private target(selection: Selection) {
    try { return this.curriculum.ownerTarget(String(selection.schoolId || ''), String(selection.syllabus || '')); }
    catch (error) { throw new BadRequestException((error as Error).message); }
  }

  @Get()
  async list(@Query() selection: Selection) {
    const target = this.target(selection);
    const [units, questionBanks] = await Promise.all([
      this.curriculum.listOwnerCurriculum(target), this.curriculum.listQuestionBanks(target),
    ]);
    return { success: true, units, questionBanks };
  }

  @Get('lessons/:lessonId/documents/:documentId/download')
  async download(@Param('lessonId') lessonId: string, @Param('documentId') documentId: string, @Res() res: Response) {
    res.setHeader('Cache-Control', 'private, no-store');
    return res.download(await this.curriculum.ownerDocumentPath(lessonId, documentId));
  }

  @Get('question-banks/:bankId/file')
  async questionBankFile(@Param('bankId') bankId: string, @Query() selection: Selection, @Res() res: Response) {
    const { filePath, fileName } = await this.curriculum.ownerQuestionBankFile(this.target(selection), String(bankId));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${fileName.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    return res.sendFile(filePath);
  }

  @Post('unit-text')
  async text(@Body() body: Selection & { text?: string }) {
    const target = this.target(body);
    try {
      const unit = await this.curriculum.withPdfProcessing(() => this.curriculum.createOwnerUnit(target, {
        subject: String(body.subject || ''), className: String(body.className || ''), title: String(body.title || ''),
        text: typeof body.text === 'string' ? body.text : '', fileName: 'unit.txt',
      }));
      return { success: true, unit };
    } catch (error) { throw new BadRequestException((error as Error).message); }
  }

  @Post('unit-pdf')
  upload(@Req() req: Request, @Res() res: Response, @Query() selection: Selection) {
    const target = this.target(selection);
    return this.curriculum.withPdfProcessing(() => receivePdf(req, (filePath) => streamPdfOperation(res, async () => ({
      success: true,
      unit: await this.curriculum.createOwnerUnit(target, {
        subject: String(selection.subject || ''), className: String(selection.className || ''),
        title: String(selection.title || ''), fileName: String(selection.fileName || 'unit.pdf'), filePath,
      }),
    }))));
  }

  @Post('preview')
  preview(@Req() req: Request & { owner: { id: string } }, @Res() res: Response, @Query() selection: Selection) {
    const target = this.target(selection);
    return this.curriculum.withPdfProcessing(() => receivePdf(req, (filePath) => streamPdfOperation(res, async () => ({
      success: true,
      ...await this.curriculum.previewMultiLessonPdf({
        schoolId: '', teacherId: '', owner: { id: req.owner.id, target },
        subject: String(selection.subject || '').trim(), className: String(selection.className || ''),
        fileName: String(selection.fileName || 'textbook.pdf'), filePath,
      }),
    }))));
  }

  @Post('publish')
  publish(@Req() req: Request & { owner: { id: string } }, @Res() res: Response,
    @Body() body: { previewId?: string; confirmed?: boolean }) {
    return this.curriculum.withPdfProcessing(() => streamPdfOperation(res, async () => ({
      success: true,
      ...await this.curriculum.publishMultiLessonPdf({
        schoolId: '', ownerId: req.owner.id, previewId: String(body?.previewId || ''), confirmed: body?.confirmed === true,
      }),
    })));
  }

  @Post('question-bank')
  uploadQuestionBank(@Req() req: Request, @Res() res: Response, @Query() selection: Selection) {
    const target = this.target(selection);
    return this.curriculum.withPdfProcessing(() => receivePdf(req, (filePath) => streamPdfOperation(res, async () => ({
      success: true,
      questionBank: await this.curriculum.uploadQuestionBank(target, {
        subject: String(selection.subject || ''), className: String(selection.className || ''),
        fileName: String(selection.fileName || 'question-bank.pdf'), filePath, unitId: String(selection.unitId || ''),
      }),
    }))));
  }

  @Post('question-bank-preview')
  previewQuestionBank(@Req() req: Request & { owner: { id: string } }, @Res() res: Response, @Query() selection: Selection) {
    const target = this.target(selection);
    return this.curriculum.withPdfProcessing(() => receivePdf(req, (filePath) => streamPdfOperation(res, async () => ({
      success: true,
      ...await this.curriculum.previewQuestionBankPdf({
        ownerId: req.owner.id, target, filePath,
        subject: String(selection.subject || '').trim(), className: String(selection.className || ''),
      }),
    }))));
  }

  @Post('question-bank-publish')
  publishQuestionBanks(@Req() req: Request & { owner: { id: string } }, @Res() res: Response,
    @Body() body: { previewId?: string; confirmed?: boolean }) {
    return this.curriculum.withPdfProcessing(() => streamPdfOperation(res, async () => ({
      success: true,
      ...await this.curriculum.publishQuestionBankPdf(req.owner.id, String(body?.previewId || ''), body?.confirmed === true),
    })));
  }

  @Post('question-bank-text')
  async uploadQuestionBankText(@Body() body: Selection & { text?: string }) {
    const target = this.target(body);
    try {
      return {
        success: true,
        questionBank: await this.curriculum.withPdfProcessing(() => this.curriculum.uploadQuestionBankText(target, {
          subject: String(body.subject || ''), className: String(body.className || ''),
          text: typeof body.text === 'string' ? body.text : '', unitId: String(body.unitId || ''),
        })),
      };
    } catch (error) { throw new BadRequestException((error as Error).message); }
  }

  @Post('delete-question-bank')
  async removeQuestionBank(@Body() body: Selection & { bankId?: string }) {
    const target = this.target(body);
    try { await this.curriculum.deleteQuestionBank(target, String(body.bankId || '')); }
    catch (error) { throw new BadRequestException((error as Error).message); }
    return { success: true };
  }

  @Post('visibility')
  async visibility(@Body() body: { schoolId: string; lessonId: string; hidden: boolean }) {
    if (typeof body.hidden !== 'boolean') throw new BadRequestException('Select hide or restore.');
    try { await this.curriculum.setOwnerUnitHidden(body.schoolId, body.lessonId, body.hidden); }
    catch (error) { throw new BadRequestException((error as Error).message); }
    return { success: true };
  }

  @Post('delete-unit')
  async remove(@Body() body: Selection & { lessonId: string }) {
    const target = this.target(body);
    try { await this.curriculum.withPdfProcessing(() => this.curriculum.deleteOwnerUnit(target, body.lessonId)); }
    catch (error) { throw new BadRequestException((error as Error).message); }
    return { success: true };
  }

  @Post('delete-school-document')
  async removeSchoolDocument(@Body() body: { schoolId: string; lessonId: string; documentId: string }) {
    try {
      await this.curriculum.withPdfProcessing(() => this.curriculum.deleteLessonDocumentAsSchoolAdmin(body));
    } catch (error) { throw new BadRequestException((error as Error).message); }
    return { success: true };
  }
}
