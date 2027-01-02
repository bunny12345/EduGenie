import { BadRequestException, Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { requireStudentIdentity } from '../auth/student-identity';
import { CurriculumService } from '../curriculum/curriculum.service';
import { ChatService } from '../chat/chat.service';
import { VisualLearningService } from './visual-learning.service';

// Under /chat so the existing CloudFront route and strict-exam restrictions apply.
@Controller('chat/visual-lessons')
export class VisualLearningController {
  constructor(private readonly visual: VisualLearningService, private readonly chat: ChatService) {}

  @Get()
  @UseGuards(AuthGuard)
  async list(@Req() req: any) {
    return { success: true, ...(await this.visual.studentLibrary(requireStudentIdentity(req))) };
  }

  // Public but signed: <audio> elements cannot send a bearer token.
  @Get('media/:id/:scene')
  async media(@Param('id') id: string, @Param('scene') scene: string, @Query('exp') exp: string, @Query('sig') sig: string, @Res() res: Response) {
    const file = await this.visual.mediaFile(id, Number(scene), Number(exp), String(sig || ''));
    res.setHeader('Cache-Control', 'private, max-age=21600');
    res.setHeader('Content-Type', 'audio/mpeg');
    return res.sendFile(file);
  }

  @Get(':lessonId')
  @UseGuards(AuthGuard)
  async video(@Req() req: any, @Param('lessonId') lessonId: string, @Query('multipart') multipart: string) {
    return { success: true, ...(await this.visual.studentVideo(requireStudentIdentity(req), lessonId, multipart === '1')) };
  }

  // Exam questions from the Unit's Mastery Path, placed on the scene that teaches each concept.
  @Get(':lessonId/questions')
  @UseGuards(AuthGuard)
  async questions(@Req() req: any, @Param('lessonId') lessonId: string) {
    return this.chat.visualQuestions(requireStudentIdentity(req), lessonId);
  }

  @Post(':lessonId/progress')
  @UseGuards(AuthGuard)
  async progress(@Req() req: any, @Param('lessonId') lessonId: string, @Body() body: { scene?: number; completed?: boolean }) {
    return { success: true, ...(await this.visual.saveProgress(requireStudentIdentity(req), lessonId, body?.scene, body?.completed)) };
  }
}

type Selection = { schoolId?: string; syllabus?: string };

@Controller('auth/owner/visual-learning')
@UseGuards(OwnerGuard)
export class OwnerVisualLearningController {
  constructor(private readonly visual: VisualLearningService, private readonly curriculum: CurriculumService) {}

  private target(selection: Selection) {
    try { return this.curriculum.ownerTarget(String(selection?.schoolId || ''), String(selection?.syllabus || '')); }
    catch (error) { throw new BadRequestException((error as Error).message); }
  }

  @Get()
  async list(@Query() selection: Selection) {
    return { success: true, ...(await this.visual.ownerList(this.target(selection))) };
  }

  @Get('versions/:id')
  async version(@Param('id') id: string, @Query() selection: Selection) {
    return { success: true, video: await this.visual.ownerVersion(this.target(selection), id) };
  }

  @Post('generate')
  async generate(@Body() body: Selection & { lessonId?: string }) {
    return { success: true, video: await this.visual.generate(this.target(body), String(body?.lessonId || '')) };
  }

  @Post('versions/:id/approve')
  async approve(@Param('id') id: string, @Body() body: Selection) {
    return { success: true, video: await this.visual.approve(this.target(body), id) };
  }

  @Post('versions/:id/stop')
  async stop(@Param('id') id: string, @Body() body: Selection) {
    return { success: true, video: await this.visual.stop(this.target(body), id) };
  }

  @Post('versions/:id/resume')
  async resume(@Param('id') id: string, @Body() body: Selection) {
    return { success: true, video: await this.visual.resume(this.target(body), id) };
  }

  @Post('versions/:id/delete')
  async remove(@Param('id') id: string, @Body() body: Selection) {
    return { success: true, video: await this.visual.remove(this.target(body), id) };
  }

  @Post('versions/:id/reject')
  async reject(@Param('id') id: string, @Body() body: Selection) {
    return { success: true, video: await this.visual.reject(this.target(body), id) };
  }
}
