import { Controller, Post, Body, Get, Param, Query, Headers, UseGuards, Req, Res } from '@nestjs/common';
import { Response } from 'express';
import { once } from 'events';
import { ChatService } from './chat.service';
import { AuthGuard } from '../auth/auth.guard';
import { LocalFeedService } from '../shared/local-feed.service';
import { requireStudentIdentity } from '../auth/student-identity';
import { requireChatIdentity } from '../auth/chat-identity';
import { spokenLanguage } from './sam-languages';

type ChatPayload = {
  studentId?: string;
  message: string;
  personality?: string;
  conversationId?: string;
  recentMessages?: Array<{ role: string; content: string }>;
  imageDataUrl?: string;
  imageDataUrls?: string[];
  imageNames?: string[];
  lessonId?: string;
  lessonTitle?: string;
  lessonSubject?: string;
  prepareVoice?: boolean;
};

type QuickChatPayload = {
  studentId?: string;
  message: string;
  recentMessages?: Array<{ role: string; content: string }>;
  homeworkId?: string;
  prepareVoice?: boolean;
  // The Visual Learning video the student paused; its content is read on the server.
  video?: { lessonId: string; scene?: number; timeMs?: number };
};

type StreamHooks = {
  signal: AbortSignal;
  onDelta: (text: string, metadata?: { speechLanguage: string; speechSubject: string }) => Promise<void>;
  onDraft?: (text: string, metadata: { speechLanguage: string; speechSubject: string }) => void;
};

function plainSamSpeech(text: string) {
  return text.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]/gu, ' ')
    .replace(/[ \t]+/g, ' ').replace(/[ \t]+([.!?,;:])/g, '$1').trimStart();
}

function samSpeechOpening(text: string) {
  const speech = plainSamSpeech(text);
  const boundary = speech.search(/[.!?](?=\s)/);
  const end = boundary >= 0 && boundary < 160 ? boundary + 1
    : speech.length > 160 ? speech.lastIndexOf(' ', 160) : -1;
  if (end <= 0) return '';
  const opening = speech.slice(0, end);
  // Only pre-synthesize a stable, plain opening; formatted speech keeps its existing client preparation.
  if (/[\\$*`#[\]{}<>\n]/.test(opening) || /^-\s/.test(opening)) return '';
  return opening.replace(/\s+/g, ' ').trim();
}

@Controller('chat')
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    private readonly localFeed: LocalFeedService
  ) {}

  private logVoiceActivity(studentId: string, language: string, voice: string, speed: number) {
    this.localFeed.logStudentActivity(studentId, {
      type: 'chat', action: 'tts-local', title: 'Voice playback', details: language,
      meta: { targetLanguage: language, voice: voice || null, speed },
    });
  }

  @Post()
  @UseGuards(AuthGuard)
  async chat(
    @Req() req: any,
    @Body() payload: ChatPayload
  ) {
    return this.handleChat(req, payload);
  }

  @Post('stream')
  @UseGuards(AuthGuard)
  async stream(@Req() req: any, @Body() payload: ChatPayload, @Res() response: Response) {
    const actorId = requireChatIdentity(req, payload.studentId, payload.conversationId);
    if (payload.prepareVoice === true && req.user?.role === 'student') {
      return this.streamWithVoice(req, response, actorId, { enabled: true, speed: 1, singleShortReply: true },
        (hooks) => this.handleChat(req, payload, (text) => hooks.onDelta(text), hooks));
    }
    return this.streamResponse(response, (publish) => this.handleChat(req, payload,
      (text, signal) => publish({ type: 'delta', text }, signal)));
  }

  private async streamResponse(
    response: Response,
    generate: (publish: (frame: Record<string, unknown>, signal: AbortSignal) => Promise<void>) => Promise<{ success: boolean; error?: string } | undefined>,
  ) {
    response.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store, no-transform');
    response.flushHeaders();
    const heartbeat = setInterval(() => {
      if (!response.destroyed && !response.writableEnded && !response.writableNeedDrain) response.write('\n');
    }, 10_000);
    try {
      const result = await generate(async (frame, signal) => {
        signal.throwIfAborted();
        if (!response.write(JSON.stringify(frame) + '\n')) {
          await once(response, 'drain', { signal });
        }
      });
      if (!response.destroyed && !response.writableEnded) {
        response.end(JSON.stringify(result?.success
          ? { type: 'done', result }
          : { type: 'error', error: result?.error || 'Sam could not complete the reply. Please retry.' }) + '\n');
      }
      return result;
    } finally {
      clearInterval(heartbeat);
    }
  }

  private requestCancellation(req: any) {
    const abortController = new AbortController();
    const onClose = () => {
      if (!req.res?.writableEnded) abortController.abort();
    };
    req.res?.on('close', onClose);
    if (req.res?.destroyed) abortController.abort();
    return { abortController, dispose: () => req.res?.off('close', onClose) };
  }

  private async handleChat(
    req: any,
    payload: ChatPayload,
    onDelta?: (text: string, signal: AbortSignal) => Promise<void>,
    options?: Pick<StreamHooks, 'signal' | 'onDraft'>,
  ) {
    const { message, personality, conversationId, recentMessages, imageDataUrl, imageDataUrls, imageNames, lessonId, lessonTitle, lessonSubject } = payload;
    const studentId = requireChatIdentity(req, payload.studentId, conversationId);
    const cancellation = options?.signal ? undefined : this.requestCancellation(req);
    const signal = options?.signal || cancellation!.abortController.signal;
    try {
      const response = await this.chatService.handleMessage(studentId, message, {
        personality,
        conversationId,
        recentMessages,
        imageDataUrl,
        imageDataUrls,
        imageNames,
        lessonId,
        lessonTitle,
        lessonSubject,
        signal,
        onDraft: options?.onDraft,
        onDelta: onDelta ? (text) => onDelta(text, signal) : undefined,
      });
      if (req.user?.role === 'student') this.localFeed.logStudentActivity(studentId, {
        type: 'chat',
        action: 'sent',
        title: 'Chat message',
        details: String(message || '').slice(0, 120),
        meta: { conversationId: conversationId || null }
      });
      return { success: true, ...response, speechLanguage: response.speechLanguage || spokenLanguage(message, recentMessages, lessonSubject) };
    } catch (error) {
      if (signal.aborted) return;
      console.warn('AI Tutor request failed', error);
      return { success: false, error: error instanceof Error ? error.message : 'Sam could not answer right now. Please try again.' };
    } finally {
      cancellation?.dispose();
    }
  }

  // Home-page "Quick Sam" bubble: class-wide answers, nothing persisted.
  @Post('quick')
  @UseGuards(AuthGuard)
  async quickChat(
    @Req() req: any,
    @Body() payload: QuickChatPayload
  ) {
    return this.handleQuickChat(req, payload);
  }

  @Post('quick-stream')
  @UseGuards(AuthGuard)
  async quickStream(@Req() req: any, @Body() payload: QuickChatPayload, @Res() response: Response) {
    const studentId = requireStudentIdentity(req, payload?.studentId);
    return this.streamWithVoice(req, response, studentId, { enabled: payload.prepareVoice === true, speed: 1 },
      (hooks) => this.handleQuickChat(req, payload, hooks));
  }

  private async streamWithVoice(
    req: any,
    response: Response,
    actorId: string,
    voiceOptions: { enabled: boolean; speed: number; singleShortReply?: boolean },
    generate: (hooks: StreamHooks) => Promise<{ success: boolean; error?: string; reply?: string } | undefined>,
  ) {
    const { abortController, dispose } = this.requestCancellation(req);
    const voiceAbort = new AbortController();
    const cancelVoice = () => voiceAbort.abort();
    abortController.signal.addEventListener('abort', cancelVoice, { once: true });
    if (abortController.signal.aborted) cancelVoice();
    let firstVoice: {
      text: string;
      pending: Promise<{ audio: Awaited<ReturnType<ChatService['generateLocalTtsAudio']>>; error?: string }>;
    } | undefined;
    let draft = '';
    try {
      return await this.streamResponse(response, async (publish) => {
        const result = await generate({
          signal: abortController.signal,
          onDelta: (text, metadata) => publish({ type: 'delta', text, ...metadata }, abortController.signal),
          onDraft: voiceOptions.enabled ? (text, metadata) => {
            if (metadata.speechLanguage !== 'en-US' || firstVoice || voiceAbort.signal.aborted) return;
            draft += text;
            if (voiceOptions.singleShortReply && plainSamSpeech(draft).trim().length <= 160) return;
            const opening = samSpeechOpening(draft);
            if (!opening) return;
            firstVoice = {
              text: opening,
              pending: this.chatService.generateLocalTtsAudio(opening, 'en-US', 'shimmer', voiceOptions.speed, 'mp3', metadata.speechSubject, true, voiceAbort.signal)
                .then((audio) => ({ audio }), (error: unknown) => {
                  if (!voiceAbort.signal.aborted) console.warn('Sam opening audio failed', error);
                  return { audio: null, error: 'Sam could not prepare the opening audio.' };
                }),
            };
          } : undefined,
        });
        if (!result?.success || typeof result.reply !== 'string') return result;
        const prepared = firstVoice;
        const reusable = prepared && (!voiceOptions.singleShortReply || plainSamSpeech(result.reply).trim().length > 160)
          && samSpeechOpening(result.reply) === prepared.text;
        // Draft audio stays server-side until the complete reply passes homework approval.
        await publish({ type: 'reply', result, voicePending: !!reusable }, abortController.signal);
        if (!reusable || !prepared) {
          voiceAbort.abort();
          return result;
        }
        const voice = await prepared.pending;
        abortController.signal.throwIfAborted();
        if (voice.audio?.audioBase64) {
          this.logVoiceActivity(actorId, 'en-US', voice.audio.voice, voiceOptions.speed);
        }
        return {
          ...result,
          voiceStart: voice.audio?.audioBase64
            ? { ...voice.audio, text: prepared.text }
            : { text: prepared.text, error: voice.error || 'Sam returned empty opening audio.' },
        };
      });
    } catch (error) {
      if (abortController.signal.aborted) return;
      throw error;
    } finally {
      voiceAbort.abort();
      abortController.signal.removeEventListener('abort', cancelVoice);
      dispose();
    }
  }

  private async handleQuickChat(
    req: any,
    payload: QuickChatPayload,
    options?: Pick<NonNullable<Parameters<ChatService['handleQuickMessage']>[2]>, 'signal' | 'onDelta' | 'onDraft'>,
  ) {
    const studentId = requireStudentIdentity(req, payload?.studentId);
    const cancellation = options?.signal ? undefined : this.requestCancellation(req);
    const signal = options?.signal || cancellation!.abortController.signal;
    try {
      const response = await this.chatService.handleQuickMessage(studentId, payload?.message, {
        recentMessages: payload?.recentMessages,
        homeworkId: payload?.homeworkId,
        video: payload?.video,
        ...options,
        signal,
      });
      signal.throwIfAborted();
      return { success: true, ...response, speechLanguage: ('speechLanguage' in response ? response.speechLanguage : '') || spokenLanguage(payload.message, payload.recentMessages) };
    } catch (error) {
      if (signal.aborted) return;
      console.warn('Quick Sam request failed', error);
      return { success: false, error: error instanceof Error ? error.message : 'Sam could not answer right now' };
    } finally {
      cancellation?.dispose();
    }
  }

  @Get('history')
  @UseGuards(AuthGuard)
  async history(@Req() req: any, @Query('studentId') studentId?: string, @Query('conversationId') conversationId?: string) {
    const id = requireChatIdentity(req, studentId, conversationId);
    const messages = await this.chatService.getHistory(id, conversationId);
    return { success: true, messages };
  }

  @Get('learning-timeline')
  @UseGuards(AuthGuard)
  async learningTimeline(@Req() req: any, @Query('studentId') studentId?: string, @Query('limit') limit?: string) {
    const id = req.studentId || studentId || 'anon';
    const parsedLimit = Number(limit || 20);
    const result = await this.chatService.getLearningTimeline(id, {
      limit: Number.isFinite(parsedLimit) ? parsedLimit : 20,
    });
    return { success: true, ...result };
  }

  @Get('lesson-mastery')
  @UseGuards(AuthGuard)
  async lessonMastery(@Req() req: any, @Query('studentId') studentId?: string, @Query('lessonId') lessonId?: string) {
    const id = req.studentId || studentId || 'anon';
    const mastery = await this.chatService.getLessonMastery(id, lessonId);
    return { success: true, mastery };
  }

  @Post('tts-audio')
  @UseGuards(AuthGuard)
  async localTtsAudio(
    @Req() req: any,
    @Body() payload: { studentId?: string; text: string; targetLanguage?: string; voice?: string; speed?: number; format?: string; subject?: string; speechPrepared?: boolean }
  ) {
    const id = requireChatIdentity(req, payload.studentId);
    const { abortController, dispose } = this.requestCancellation(req);
    try {
      const tts = await this.chatService.generateLocalTtsAudio(payload?.text, payload?.targetLanguage, payload?.voice, payload?.speed, payload?.format, payload?.subject, payload?.speechPrepared === true, abortController.signal);
      abortController.signal.throwIfAborted();
      if (!tts?.audioBase64) {
        return {
          success: false,
          error: "Sam's voice explanation is unavailable. Please try again; you can still read the written reply."
        };
      }
      if (req.user?.role === 'student') this.logVoiceActivity(id, String(payload?.targetLanguage || 'en-US'), payload?.voice || tts.voice, payload?.speed ?? 1);
      return { success: true, ...tts };
    } catch (error) {
      if (abortController.signal.aborted) return;
      throw error;
    } finally {
      dispose();
    }
  }

  @Post('tts-stream')
  @UseGuards(AuthGuard)
  async localTtsStream(
    @Req() req: any,
    @Body() payload: { studentId?: string; text: string; targetLanguage?: string; voice?: string; speed?: number; subject?: string; speechPrepared?: boolean },
    @Res() response: Response,
  ) {
    const id = requireChatIdentity(req, payload.studentId);
    const { abortController, dispose } = this.requestCancellation(req);
    const { signal } = abortController;
    try {
      const audio = await this.chatService.streamLocalTtsAudio(payload?.text, payload?.targetLanguage, payload?.voice, payload?.speed, payload?.subject, payload?.speechPrepared === true, signal);
      signal.throwIfAborted();
      if (!audio) {
        response.status(502).json({ success: false, error: "Sam's voice explanation is unavailable. Please try again; you can still read the written reply." });
        return;
      }
      response.setHeader('Content-Type', audio.mimeType);
      response.setHeader('Cache-Control', 'no-store, no-transform');
      response.setHeader('X-Accel-Buffering', 'no');
      response.flushHeaders();
      if (req.user?.role === 'student') this.logVoiceActivity(id, String(payload?.targetLanguage || 'en-US'), payload?.voice || audio.voice, payload?.speed ?? 1);
      for await (const chunk of audio.body) {
        signal.throwIfAborted();
        if (!response.write(chunk)) await once(response, 'drain', { signal });
      }
      response.end();
    } catch (error) {
      if (signal.aborted) return;
      if (!response.headersSent) throw error;
      console.warn('Sam voice stream failed', error);
      response.destroy(error instanceof Error ? error : undefined);
    } finally {
      dispose();
    }
  }

  @Post('speech-script')
  @UseGuards(AuthGuard)
  async speechScript(
    @Req() req: any,
    @Body() payload: { studentId?: string; text: string; targetLanguage?: string; subject?: string },
  ) {
    requireChatIdentity(req, payload?.studentId);
    const { abortController, dispose } = this.requestCancellation(req);
    try {
      const speechText = await this.chatService.prepareSpokenExplanation(payload?.text, payload?.targetLanguage, payload?.subject, abortController.signal);
      abortController.signal.throwIfAborted();
      return { success: true, speechText };
    } catch (error) {
      if (abortController.signal.aborted) return;
      console.warn('Sam spoken explanation preparation failed', error);
      return { success: false, error: error instanceof Error ? error.message : 'Sam could not prepare the spoken explanation. Please try again.' };
    } finally {
      dispose();
    }
  }

  @Post('transcribe')
  @UseGuards(AuthGuard)
  async transcribeAudio(
    @Req() req: any,
    @Body() payload: {
      studentId?: string;
      audioBase64: string;
      mimeType?: string;
      lessonId?: string;
      lessonTitle?: string;
      lessonSubject?: string;
      conversationId?: string;
    }
  ) {
    const id = req.studentId || payload.studentId || 'anon';
    const result = await this.chatService.transcribeAudio(payload?.audioBase64, payload?.mimeType);

    if (result?.success && result?.text) {
      this.localFeed.logStudentActivity(id, {
        type: 'chat',
        action: 'voice-transcribed',
        title: 'Talk to Sam',
        details: String(result.text || '').slice(0, 120),
        meta: {
          lessonId: payload?.lessonId || null,
          lessonTitle: payload?.lessonTitle || null,
          lessonSubject: payload?.lessonSubject || null,
          conversationId: payload?.conversationId || null,
        }
      });
    }

    return result;
  }

  @Get('seed')
  async seed() {
    const student = await this.chatService.createTestStudent();
    return { success: true, student, id: student.id };
  }

  @Post('memory')
  @UseGuards(AuthGuard)
  async addMemory(@Req() req: any, @Body() payload: { key?: string; value: string }) {
    const { key, value } = payload;
    const studentId = req.studentId || 'anon';
    const mem = await this.chatService.addMemory(studentId, key || 'note', value);
    return { success: true, memory: mem };
  }

  @Post('student')
  async createStudent(@Body() payload: { name: string; age?: number; class?: string; board?: string }) {
    const student = await this.chatService.createStudent(payload);
    return { success: true, student };
  }

  @Get('student')
  @UseGuards(AuthGuard)
  async getStudent(@Req() req: any, @Query('studentId') studentId?: string) {
    const id = req.studentId || studentId;
    if (!id) return { success: false, message: 'missing studentId' };
    try {
      const students = await this.chatService.getStudentById(id);
      return { success: true, student: students };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }

  @Get('memories_all')
  async allMemories() {
    const mems = await this.chatService.listAllMemories();
    return { success: true, memories: mems };
  }

  @Get('seed_memories')
  async seedMemories() {
    const student = await this.chatService.createTestStudent();
    const mems = await this.chatService.seedMemories(student.id || 'anon');
    return { success: true, student, id: student.id, memoriesSeeded: mems };
  }

  @Get('memories')
  @UseGuards(AuthGuard)
  async listMemories(@Req() req: any, @Query('studentId') studentId?: string) {
    const id = req.studentId || studentId || 'anon';
    const mems = await this.chatService.listMemories(id);
    return { success: true, memories: mems };
  }

  @Post('prune_memories')
  async pruneMemories(@Headers('x-service-role-key') key?: string) {
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) return { success: false, message: 'Service role key not configured on server' };
    if (!key || key !== serviceKey) return { success: false, message: 'Missing or invalid service role header x-service-role-key' };

    const res = await this.chatService.pruneDuplicateMemories();
    // Logging for visibility
    try {
      let deletedCount = 0;
      if (res && res.result) {
        if (res.result.deleted) {
          deletedCount = res.result.deleted;
          console.log(`prune_memories: deleted ${res.result.deleted} duplicate memories`);
        } else if (typeof res.result.rowCount === 'number') {
          console.log(`prune_memories: rowCount ${res.result.rowCount}`);
        } else console.log('prune_memories: result', JSON.stringify(res.result));
      } else {
        console.log('prune_memories: result', JSON.stringify(res));
      }

      // Send Slack alert if configured and deletions occurred
      const slackUrl = process.env.SLACK_WEBHOOK_URL;
      if (slackUrl && deletedCount > 0) {
        try {
          // lazy require to avoid startup issues
          // eslint-disable-next-line @typescript-eslint/no-var-requires
          const fetch = require('node-fetch');
          const text = `AcademiX prune: deleted ${deletedCount} duplicate memories`;
          await fetch(slackUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
          console.log('prune_memories: slack notification sent');
        } catch (e) {
          console.warn('prune_memories: failed to send slack notification', e?.message || e);
        }
      }
    } catch (e) {}
    return res;
  }

  @Get('stats')
  async stats(@Headers('x-service-role-key') key?: string) {
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceKey) return { success: false, message: 'Service role key not configured on server' };
    if (!key || key !== serviceKey) return { success: false, message: 'Missing or invalid service role header x-service-role-key' };

    const res = await this.chatService.getStats();
    return res;
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // INTERACTIVE LEARNING ENDPOINTS
  // ═══════════════════════════════════════════════════════════════════════════════

  @Get('mastery-path/:lessonId')
  @UseGuards(AuthGuard)
  getMasteryPath(@Req() req: any, @Param('lessonId') lessonId: string, @Query('pathVersion') pathVersion?: string) {
    return this.chatService.getMasteryPath(requireStudentIdentity(req), lessonId, pathVersion === '3');
  }

  @Post('mastery-path/:lessonId')
  @UseGuards(AuthGuard)
  async advanceMasteryPath(
    @Req() req: any, @Res({ passthrough: true }) res: Response, @Param('lessonId') lessonId: string,
    @Body() body: { action?: unknown; version?: unknown; answer?: unknown; choice?: unknown; imageDataUrl?: unknown; itemId?: unknown },
    @Query('pathVersion') pathVersion?: string,
  ) {
    const studentId = requireStudentIdentity(req);
    const abort = new AbortController();
    const onClose = () => { if (!res.writableEnded) abort.abort(); };
    res.once('close', onClose);
    try {
      if (pathVersion === '3' && body?.action === 'story') return await this.chatService.masteryStory(studentId, lessonId, body.itemId, abort.signal);
      return await this.chatService.advanceMasteryPath(studentId, lessonId, body ?? {}, abort.signal, pathVersion === '3');
    } finally {
      res.off('close', onClose);
    }
  }

  @Post('check-question')
  @UseGuards(AuthGuard)
  async generateCheckQuestion(
    @Req() req: any,
    @Body() payload: { studentId?: string; conversationId?: string; lessonId?: string; lessonTitle?: string; lessonSubject?: string }
  ) {
    const studentId = req.studentId || payload.studentId || 'anon';
    return this.chatService.generateCheckQuestion(studentId, {
      conversationId: payload.conversationId,
      lessonId: payload.lessonId,
      lessonTitle: payload.lessonTitle,
      lessonSubject: payload.lessonSubject,
    });
  }

  @Post('answer-check')
  @UseGuards(AuthGuard)
  async answerCheckQuestion(
    @Req() req: any,
    @Body() payload: {
      studentId?: string;
      questionId: string;
      selectedIndex: number;
      correctIndex: number;
      question: string;
      correctAnswer: string;
      explanation?: string;
      lessonId?: string;
      subject?: string;
    }
  ) {
    const studentId = req.studentId || payload.studentId || 'anon';
    this.localFeed.logStudentActivity(studentId, {
      type: 'quiz',
      action: 'answer-check',
      title: 'Check Question Answered',
      details: payload.selectedIndex === payload.correctIndex ? 'correct' : 'incorrect',
      meta: { questionId: payload.questionId, subject: payload.subject }
    });
    return this.chatService.answerCheckQuestion(studentId, {
      questionId: payload.questionId,
      selectedIndex: payload.selectedIndex,
      correctIndex: payload.correctIndex,
      question: payload.question,
      correctAnswer: payload.correctAnswer,
      explanation: payload.explanation || '',
      lessonId: payload.lessonId,
      subject: payload.subject,
    });
  }

  @Post('explain-back')
  @UseGuards(AuthGuard)
  async evaluateExplainBack(
    @Req() req: any,
    @Body() payload: {
      studentId?: string;
      explanation: string;
      topic: string;
      conversationId?: string;
      lessonId?: string;
      subject?: string;
    }
  ) {
    const studentId = req.studentId || payload.studentId || 'anon';
    this.localFeed.logStudentActivity(studentId, {
      type: 'learning',
      action: 'explain-back',
      title: 'Explain Back Challenge',
      details: String(payload.topic || '').slice(0, 100),
      meta: { subject: payload.subject }
    });
    return this.chatService.evaluateExplainBack(studentId, {
      explanation: payload.explanation,
      topic: payload.topic,
      conversationId: payload.conversationId,
      lessonId: payload.lessonId,
      subject: payload.subject,
    });
  }

  @Post('story/generate')
  @UseGuards(AuthGuard)
  async generateLessonStory(
    @Req() req: any,
    @Body() payload: { studentId?: string; lessonId?: string; lessonTitle?: string; subject?: string }
  ) {
    const studentId = req.studentId || payload.studentId || 'anon';
    return this.chatService.generateLessonStory(studentId, {
      lessonId: payload.lessonId,
      lessonTitle: payload.lessonTitle,
      subject: payload.subject,
    });
  }

  @Post('story/complete')
  @UseGuards(AuthGuard)
  async completeLessonStory(
    @Req() req: any,
    @Body() payload: { studentId?: string; lessonId?: string; subject?: string }
  ) {
    const studentId = req.studentId || payload.studentId || 'anon';
    this.localFeed.logStudentActivity(studentId, {
      type: 'learning',
      action: 'story-complete',
      title: 'Story Mode',
      meta: { subject: payload.subject }
    });
    return this.chatService.completeLessonStory(studentId, { lessonId: payload.lessonId, subject: payload.subject });
  }

  @Post('quiz-rush/generate')
  @UseGuards(AuthGuard)
  async generateQuizRush(
    @Req() req: any,
    @Body() payload: { studentId?: string; lessonId?: string; lessonTitle?: string; subject?: string; count?: number }
  ) {
    const studentId = req.studentId || payload.studentId || 'anon';
    return this.chatService.generateQuizRush(studentId, {
      lessonId: payload.lessonId,
      lessonTitle: payload.lessonTitle,
      subject: payload.subject,
      count: payload.count,
    });
  }

  @Post('quiz-rush/submit')
  @UseGuards(AuthGuard)
  async submitQuizRush(
    @Req() req: any,
    @Body() payload: {
      studentId?: string;
      quizId: string;
      subject?: string;
      lessonId?: string;
      score: number;
      total: number;
      durationMs?: number;
      results?: Array<{
        question: string;
        correctAnswer: string;
        selectedIndex: number;
        correctIndex: number;
        correct: boolean;
        explanation?: string;
      }>;
    }
  ) {
    const studentId = req.studentId || payload.studentId || 'anon';
    this.localFeed.logStudentActivity(studentId, {
      type: 'game',
      action: 'quiz-rush-complete',
      title: 'Quiz Rush Completed',
      details: `${payload.score}/${payload.total}`,
      meta: { quizId: payload.quizId, subject: payload.subject }
    });

    if (Array.isArray(payload.results) && payload.results.length) {
      return this.chatService.submitQuizRushWithDetails(studentId, {
        quizId: payload.quizId,
        subject: payload.subject,
        lessonId: payload.lessonId,
        score: payload.score,
        total: payload.total,
        durationMs: payload.durationMs,
        results: payload.results,
      });
    }
    return this.chatService.submitQuizRush(studentId, {
      quizId: payload.quizId,
      subject: payload.subject,
      lessonId: payload.lessonId,
      score: payload.score,
      total: payload.total,
      durationMs: payload.durationMs,
    });
  }

  @Get('due-review')
  @UseGuards(AuthGuard)
  async dueReview(@Req() req: any, @Query('studentId') studentId?: string, @Query('subject') subject?: string) {
    const id = req.studentId || studentId || 'anon';
    return this.chatService.getDueReviewNudge(id, subject);
  }
}
