import { ForbiddenException } from '@nestjs/common';
import { requireStudentIdentity } from './student-identity';

type ChatRequest = {
  user?: { sub?: unknown; role?: unknown };
  studentId?: unknown;
};

export function requireChatIdentity(req: ChatRequest, requestedId?: unknown, conversationId?: string): string {
  if (req.user?.role !== 'teacher') return requireStudentIdentity(req, requestedId);
  const teacherId = req.user.sub;
  if (typeof teacherId !== 'string' || !teacherId.trim()) throw new ForbiddenException('Teacher access required');
  const actorId = `teacher-${teacherId}`;
  if (requestedId !== undefined && requestedId !== null && requestedId !== '' && requestedId !== actorId) {
    throw new ForbiddenException('Cannot access another chat account');
  }
  if (conversationId && conversationId !== `conv-${actorId}` && !conversationId.startsWith(`conv-${actorId}:`)) {
    throw new ForbiddenException('Cannot access another chat conversation');
  }
  return actorId;
}
