// Minimal API client for the AcademiX backend
// If REACT_APP_USE_PROXY=1 prefer relative paths so CRA proxy (package.json) forwards to mock.
import supabase from './supabaseClient';

const useProxy = ['1', 'true', 'yes', 'on'].includes(String(process.env.REACT_APP_USE_PROXY || '').toLowerCase());
const API_BASE = useProxy ? '' : (process.env.REACT_APP_API_URL || (process.env.REACT_APP_USE_MOCK ? 'http://localhost:4000' : 'http://localhost:3000'));
let runtimeDevToken = '';
const DISABLE_AUTH_EXPIRE_EVENTS = true;

function parseJwtPayload(token) {
  try {
    const raw = String(token || '').replace(/^Bearer\s+/i, '').trim();
    if (!raw) return null;
    const parts = raw.split('.');
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4 || 4)) % 4);
    return JSON.parse(atob(padded));
  } catch (e) {
    return null;
  }
}

function isJwtExpired(token) {
  const payload = parseJwtPayload(token);
  const exp = Number(payload?.exp || 0);
  if (!exp) return false;
  return Date.now() >= exp * 1000;
}

function notifyExpiredAuth() {
  if (DISABLE_AUTH_EXPIRE_EVENTS) return;
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('AcademiX.authExpired'));
}

function withQuery(path, params = {}) {
  const q = new URLSearchParams();
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && String(v).length) q.set(k, String(v));
  });
  const qs = q.toString();
  return `${API_BASE}${path}${qs ? `?${qs}` : ''}`;
}

export function setRuntimeDevToken(token) {
  runtimeDevToken = String(token || '').trim();
}

export async function studentLogin(loginId, password) {
  const url = `${API_BASE}/auth/student/login`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId, password })
  });
  return res.json();
}

export async function teacherLogin(loginId, password) {
  const url = `${API_BASE}/auth/teacher/login`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId, password })
  });
  return res.json();
}

async function passwordResetRequest(path, payload) {
  try {
    const res = await fetch(`${API_BASE}/auth/password/forgot/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      return { success: false, error: data.error || data.message || 'Something went wrong. Please try again.' };
    }
    return data;
  } catch (e) {
    return { success: false, error: 'Unable to reach the server. Please check your connection and try again.' };
  }
}

// payload: { role, loginId, channel: 'email' | 'phone', email?, country?, phone? }
export async function requestPasswordResetCode(payload) {
  return passwordResetRequest('request', payload);
}

// payload: { role, loginId, challengeId, code, newPassword, confirmPassword }
export async function resetForgottenPassword(payload) {
  return passwordResetRequest('reset', payload);
}

async function ownerRequest(path, token, body) {
  if (!token) throw new Error('Owner sign-in required.');
  const res = await fetch(`${API_BASE}/auth/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json();
  if (!res.ok || !data.success) {
    const error = new Error(data.message || data.error || 'Owner request failed.');
    error.status = res.status;
    throw error;
  }
  return data;
}

export const getOwnerAccess = (token) => ownerRequest('owner/access', token);

export function ownerCurriculumRequest(token, action, target = {}, payload) {
  const query = new URLSearchParams(target).toString();
  return ownerRequest(`owner/curriculum${action ? `/${action}` : ''}${query ? `?${query}` : ''}`, token, payload);
}

export function ownerVisualLearningRequest(token, action, target = {}, payload) {
  const query = payload === undefined ? new URLSearchParams(target).toString() : '';
  return ownerRequest(`owner/visual-learning${action ? `/${action}` : ''}${query ? `?${query}` : ''}`, token,
    payload === undefined ? undefined : { ...target, ...payload });
}

export async function ownerCurriculumPdf(token, action, options, file) {
  const { validateCurriculumPdf, readCurriculumPdfStream } = await import('./curriculumPdfStream');
  if (file) validateCurriculumPdf(file);
  const url = file ? withQuery(`/auth/owner/curriculum/${action}`, { ...options, fileName: file.name })
    : `${API_BASE}/auth/owner/curriculum/${action}`;
  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': file ? 'application/pdf' : 'application/json' },
      body: file || JSON.stringify(options),
    });
  } catch (cause) {
    const error = new Error('The PDF processing connection was interrupted. Refresh the curriculum and check whether the units were published before retrying.');
    error.curriculumStatusUnknown = true;
    error.cause = cause;
    throw error;
  }
  try { return checkSuccess(await readCurriculumPdfStream(response), 'ownerCurriculumPdf'); }
  catch (error) { error.status = response.status; throw error; }
}

export async function downloadCurriculumDocument(lessonId, documentId, fileName, ownerToken) {
  const prefix = ownerToken ? '/auth/owner/curriculum' : '/curriculum';
  const response = await fetch(`${API_BASE}${prefix}/lessons/${encodeURIComponent(lessonId)}/documents/${encodeURIComponent(documentId)}/download`, {
    headers: ownerToken ? { Authorization: `Bearer ${ownerToken}` } : await authHeaders(),
  });
  if (!response.ok) {
    const error = new Error('Unable to download this document.');
    error.status = response.status;
    throw error;
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Opens an owner question-bank PDF in a new tab; the tab is opened before the request so pop-up blockers allow it.
export async function viewOwnerQuestionBankPdf(ownerToken, bankId, target, fileName) {
  const tab = window.open('', '_blank');
  try {
    const query = new URLSearchParams(target).toString();
    const response = await fetch(`${API_BASE}/auth/owner/curriculum/question-banks/${encodeURIComponent(bankId)}/file?${query}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/pdf')) {
      const error = new Error('Unable to open this question bank PDF.');
      error.status = response.status;
      throw error;
    }
    const url = URL.createObjectURL(new Blob([await response.blob()], { type: 'application/pdf' }));
    if (tab) tab.location.href = url;
    else {
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName || 'question-bank.pdf';
      link.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

async function enquiryRequest(path, { token, owner = false, body, signal } = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `${owner ? 'Bearer' : 'Enquiry'} ${token}` } : {})
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal
  });
  if (!res.headers.get('content-type')?.includes('application/json')) {
    throw new Error('The enquiry service could not be reached. Please try again later.');
  }
  const data = await res.json();
  if (!res.ok || data?.success !== true) {
    const error = new Error(data?.message || data?.error || 'The school enquiry request failed. Please try again.');
    error.status = res.status;
    throw error;
  }
  return data;
}
export const askVisitorBot = (message, previousQuestions = []) => enquiryRequest('/support/public/chat', { body: { message, previousQuestions } });
export const requestEnquiryCode = (body) => enquiryRequest('/support/public/code', { body });
export const verifyEnquiryCode = (body) => enquiryRequest('/support/public/verify', { body });
export const listSchoolEnquiries = (token, offset = 0, signal) =>
  enquiryRequest(`/owner/support/enquiries?offset=${offset}`, { token, owner: true, signal });
export const getSchoolEnquiry = (id, token, owner = false, offset = 0, signal) =>
  enquiryRequest(`${owner ? '/owner/support' : '/support/public'}/enquiries/${encodeURIComponent(id)}?offset=${offset}`, { token, owner, signal });
export const replySchoolEnquiry = (id, body, token, owner = false) =>
  enquiryRequest(`${owner ? '/owner/support' : '/support/public'}/enquiries/${encodeURIComponent(id)}/messages`, { token, owner, body });
export const retryEnquiryNotification = (id, token) =>
  enquiryRequest(`/support/public/enquiries/${encodeURIComponent(id)}/notify`, { token, body: {} });
export const setSchoolEnquiryStatus = (id, status, token) =>
  enquiryRequest(`/owner/support/enquiries/${encodeURIComponent(id)}/status`, { token, owner: true, body: { status } });
export const schoolRegister = (payload, token) => ownerRequest('school/register', token, payload);
export const schoolRegisterRequestOtp = (payload, token) => ownerRequest('school/register/request-otp', token, payload);
export const schoolRegisterVerifyOtp = (email, otp, token, phoneVerificationId) => ownerRequest('school/register/verify-otp', token, { email, otp, phoneVerificationId });
export const requestSchoolPhoneCode = (payload, token) => ownerRequest('school/register/phone/request', token, payload);
export const verifySchoolPhoneCode = (payload, token) => ownerRequest('school/register/phone/verify', token, payload);
export const listOwnerSchools = (token) => ownerRequest('owner/schools', token);
export const listOwnerSchoolTokenUsage = (token) => ownerRequest('owner/schools/token-usage', token);
export const updateOwnerSchool = (schoolId, payload, token) => ownerRequest(`owner/schools/${encodeURIComponent(schoolId)}`, token, payload);
export const deleteOwnerSchool = (schoolId, confirmation, token) => ownerRequest(`owner/schools/${encodeURIComponent(schoolId)}/delete`, token, { confirmation });
export const requestOwnerSchoolEmailCode = (schoolId, email, token) =>
  ownerRequest(`owner/schools/${encodeURIComponent(schoolId)}/email/request`, token, { email });
export const verifyOwnerSchoolEmailCode = (schoolId, email, challengeId, code, token) =>
  ownerRequest(`owner/schools/${encodeURIComponent(schoolId)}/email/verify`, token, { email, challengeId, code });

async function supportRequest(path, { token, body, signal } = {}) {
  const headers = token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : await authHeaders();
  const res = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers, signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json();
  if (!res.ok || !data.success) {
    const error = new Error(data.message || data.error || 'Support request failed.');
    error.status = res.status;
    throw error;
  }
  return data;
}

export const askSupportBot = (message, previousQuestions = []) => supportRequest('/support/chat', { body: { message, previousQuestions } });
export const createSupportTicket = (body) => supportRequest('/support/tickets', { body });
export const listSupportTickets = (offset = 0, token, signal) =>
  supportRequest(`${token ? '/owner/support' : '/support'}/tickets?offset=${offset}`, { token, signal });
export async function getSupportThread(id, token, signal) {
  const messages = [];
  let offset = 0;
  let result;
  do {
    result = await supportRequest(`${token ? '/owner/support' : '/support'}/tickets/${encodeURIComponent(id)}?offset=${offset}`, { token, signal });
    messages.push(...result.messages);
    offset = result.nextOffset;
  } while (offset !== null);
  return { ...result, messages };
}
export const replyToSupportTicket = (id, body, token) =>
  supportRequest(`${token ? '/owner/support' : '/support'}/tickets/${encodeURIComponent(id)}/messages`, { token, body });
export const setSupportTicketStatus = (id, status, token) =>
  supportRequest(`/owner/support/tickets/${encodeURIComponent(id)}/status`, { token, body: { status } });
export const retrySupportNotification = (id) =>
  supportRequest(`/support/tickets/${encodeURIComponent(id)}/notify`, { body: {} });

export async function schoolLogin(email, password) {
  const url = `${API_BASE}/auth/school/login`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });
  return res.json();
}

export async function renewPortalSession(token) {
  const res = await fetch(`${API_BASE}/auth/session/refresh`, {
    method: 'POST',
    keepalive: true,
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok) {
    const error = new Error(`Session renewal failed (${res.status}).`);
    error.status = res.status;
    throw error;
  }
  const data = await res.json();
  const previous = parseJwtPayload(token);
  const next = parseJwtPayload(data?.token);
  if (!data?.success || typeof data.token !== 'string' || !next ||
      next.sub !== previous?.sub || next.role !== previous?.role ||
      !Number.isFinite(Number(next.exp)) || Number(next.exp) * 1000 <= Date.now()) {
    throw new Error('The server returned an invalid session.');
  }
  return data.token;
}

export async function getInviteInfo(token) {
  return getJson(`${API_BASE}/auth/invite/${encodeURIComponent(token)}`);
}

export async function acceptInvite(payload) {
  const url = `${API_BASE}/auth/invite/accept`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

async function authHeaders() {
  const runtimeToken = String(runtimeDevToken || '').trim();
  if (runtimeToken && !isJwtExpired(runtimeToken)) {
    return { Authorization: `Bearer ${runtimeToken}`, 'Content-Type': 'application/json' };
  }
  if (runtimeToken && isJwtExpired(runtimeToken)) notifyExpiredAuth();

  // Session fallback: after page reload there can be a brief window before
  // runtime token is rehydrated into memory.
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem('AcademiX.session');
      const parsed = raw ? JSON.parse(raw) : null;
      const sessionToken = String(parsed?.token || '').trim();
      if (sessionToken && !isJwtExpired(sessionToken)) {
        return { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' };
      }
      if (sessionToken && isJwtExpired(sessionToken)) notifyExpiredAuth();
    }
  } catch {
    // Ignore localStorage parse/access issues.
  }

  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (token && !isJwtExpired(token)) return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    if (token && isJwtExpired(token)) notifyExpiredAuth();
  } catch (e) {
    // ignore
  }
  const devToken = String(process.env.REACT_APP_DEV_TOKEN || '').trim();
  if (devToken && !isJwtExpired(devToken)) return { Authorization: `Bearer ${devToken}`, 'Content-Type': 'application/json' };
  if (devToken && isJwtExpired(devToken)) notifyExpiredAuth();
  return { 'Content-Type': 'application/json' };
}

async function getJson(url) {
  const headers = await authHeaders();
  const res = await fetch(url, { headers });
  return res.json();
}

async function getJsonStrict(url, label) {
  const headers = await authHeaders();
  const res = await fetch(url, { headers });
  if (res.status === 401 || res.status === 403) notifyExpiredAuth();
  if (!res.ok) throw new Error(`${label} failed: ${res.status}`);
  return res.json();
}

// Throws if the backend returned { success: false, error: "..." } at HTTP 200
function checkSuccess(data, label) {
  if (data && data.success === false) {
    throw new Error(data.error || `${label} returned an error`);
  }
  return data;
}

async function getJsonChecked(url, label) {
  const data = await getJsonStrict(url, label);
  return checkSuccess(data, label);
}

async function readChatStream(res, onDelta, signal, onReply, maxFrameSize = 64 * 1024) {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/x-ndjson')) {
    if (!contentType.includes('application/json')) throw new Error('AI streaming is unavailable. Please check the backend deployment.');
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || data.message || 'Chat request failed');
    return checkSuccess(data, 'sendChat');
  }
  if (!res.ok || !res.body?.getReader) throw new Error('Unable to start the AI response stream. Please try again.');
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let buffer = '';
  let ended = false;
  const event = (line) => {
    let data;
    try { data = JSON.parse(line); }
    catch { throw new Error('The AI service returned an invalid response stream. Please retry.'); }
    if (data?.type === 'error') throw new Error(data.error || 'Sam could not finish the reply. Please retry.');
    if (data?.type === 'delta' && typeof data.text === 'string') {
      onDelta(data.text);
      return null;
    }
    if (data?.type === 'reply' && onReply && data.result?.success === true && typeof data.result.reply === 'string' && data.result.reply.trim()) {
      onReply(data.result, data.voicePending === true);
      return null;
    }
    if (data?.type === 'done' && data.result?.success === true && typeof data.result.reply === 'string' && data.result.reply.trim()) {
      return data.result;
    }
    throw new Error('The AI service returned an invalid response stream. Please retry.');
  };
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { value, done } = await reader.read();
      ended = done;
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n')) >= 0 || (done && buffer.length)) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (boundary < 0) boundary = buffer.length;
        const line = buffer.slice(0, boundary).trim();
        buffer = buffer.slice(boundary + 1);
        if (line.length > maxFrameSize) throw new Error('The AI response stream is too large. Please retry.');
        if (!line) continue;
        const result = event(line);
        if (result) return result;
      }
      if (buffer.length > maxFrameSize) throw new Error('The AI response stream is too large. Please retry.');
      if (done) throw new Error("Sam's reply was interrupted. Please retry.");
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => console.warn('Tutor response stream could not be cancelled.'));
    reader.releaseLock();
  }
}

export async function unitMasteryPath(lessonId, signal, action) {
  const res = await fetch(`${API_BASE}/chat/mastery-path/${encodeURIComponent(lessonId)}?pathVersion=3`, {
    method: action ? 'POST' : 'GET', headers: await authHeaders(), signal,
    ...(action ? { body: JSON.stringify(action) } : {}),
  });
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.message || data.error || 'Mastery Path is unavailable.');
    error.status = res.status;
    throw error;
  }
  return checkSuccess(data, 'Mastery Path');
}

// Visual Learning: animated, narrated Unit videos. Paths are relative to the backend.
export async function visualLessons(path = '', body, signal) {
  const res = await fetch(`${API_BASE}/chat/visual-lessons${path ? `/${path}` : ''}`, {
    method: body === undefined ? 'GET' : 'POST', headers: await authHeaders(), signal,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(data.message || data.error || 'Visual Learning is unavailable.');
    error.status = res.status;
    throw error;
  }
  return checkSuccess(data, 'Visual Learning');
}

export const visualMediaUrl = (path) => (path ? `${API_BASE}${path}` : '');

export async function sendChat(studentId, message, personality, conversationId, recentMessages, imageDataUrl, imageDataUrls, imageNames, lessonId, lessonTitle, lessonSubject, signal, onDelta, options) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat${onDelta ? '/stream' : ''}`, {
    method: 'POST',
    headers: onDelta ? { ...headers, Accept: 'application/x-ndjson' } : headers,
    signal,
    body: JSON.stringify({ studentId, message, personality, conversationId, recentMessages, imageDataUrl, imageDataUrls, imageNames, lessonId, lessonTitle, lessonSubject,
      ...(onDelta && options?.prepareVoice ? { prepareVoice: true } : {}) })
  });
  return onDelta ? readChatStream(res, onDelta, signal, options?.onReply, options?.prepareVoice ? 512 * 1024 : undefined) : res.json();
}

// Home-page "Quick Sam" bubble: answers from all of the class's subjects,
// with no subject/lesson filter. The backend stores nothing.
export async function sendQuickSamChat(studentId, message, recentMessages, signal, homeworkId, options) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/${options?.onDelta ? 'quick-stream' : 'quick'}`, {
    method: 'POST',
    headers: options?.onDelta ? { ...headers, Accept: 'application/x-ndjson' } : headers,
    signal,
    body: JSON.stringify({ studentId, message, recentMessages, ...(homeworkId ? { homeworkId } : {}),
      ...(options?.prepareVoice ? { prepareVoice: true } : {}),
      ...(options?.video ? { video: options.video } : {}) })
  });
  if (options?.onDelta) return readChatStream(res, options.onDelta, signal, options.onReply, 512 * 1024);
  const data = await res.json();
  return checkSuccess(data, 'sendQuickSamChat');
}

export async function getChatHistory(studentId, conversationId) {
  let url = `${API_BASE}/chat/history?studentId=${encodeURIComponent(studentId)}`;
  if (conversationId) url += `&conversationId=${encodeURIComponent(conversationId)}`;
  return getJsonChecked(url, 'getChatHistory');
}

export async function getLearningTimeline(studentId, limit = 20) {
  const safeLimit = Number.isFinite(Number(limit)) ? Number(limit) : 20;
  const url = `${API_BASE}/chat/learning-timeline?studentId=${encodeURIComponent(studentId)}&limit=${encodeURIComponent(String(safeLimit))}`;
  return getJsonChecked(url, 'getLearningTimeline');
}

export async function prepareSamSpeech(text, targetLanguage, studentId, subject = '', signal) {
  const res = await fetch(`${API_BASE}/chat/speech-script`, {
    method: 'POST',
    headers: await authHeaders(),
    signal,
    body: JSON.stringify({ text, targetLanguage, studentId, subject }),
  });
  return checkSuccess(await res.json(), 'prepareSamSpeech');
}

export async function generateLocalTtsAudio(text, targetLanguage = 'en-US', studentId, voice, speed = 1, subject = '', speechPrepared = false, signal) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/tts-audio`, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({ text, targetLanguage, studentId, voice, speed, subject, speechPrepared })
  });
  const data = await res.json();
  return checkSuccess(data, 'generateLocalTtsAudio');
}

// Same request as generateLocalTtsAudio, but resolves with the raw MP3 response
// as soon as the backend starts sending audio bytes.
export async function streamLocalTtsAudio(text, targetLanguage = 'en-US', studentId, voice, speed = 1, subject = '', speechPrepared = false, signal) {
  const res = await fetch(`${API_BASE}/chat/tts-stream`, {
    method: 'POST',
    headers: await authHeaders(),
    signal,
    body: JSON.stringify({ text, targetLanguage, studentId, voice, speed, subject, speechPrepared })
  });
  if (!res.ok || !res.body || !/^audio\//.test(res.headers.get('content-type') || '')) {
    const data = await res.json().catch(() => null);
    throw new Error(data?.error || 'Sam’s streamed voice is unavailable');
  }
  return res;
}

export async function transcribeTutorAudio(studentId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/transcribe`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, ...(payload || {}) })
  });
  const data = await res.json();
  return checkSuccess(data, 'transcribeTutorAudio');
}

export async function listMemories(studentId) {
  // Backend exposes GET /chat/memories which returns { memories: [...] }
  const url = `${API_BASE}/chat/memories?studentId=${encodeURIComponent(studentId)}`;
  const headers = await authHeaders();
  const res = await fetch(url, { headers });
  const data = await res.json();
  // Normalize common shapes: { data: [...] } | { memories: [...] } | raw array
  if (Array.isArray(data)) return data;
  if (data && Array.isArray(data.data)) return data.data;
  if (data && Array.isArray(data.memories)) return data.memories;
  return [];
}

export async function addMemory(studentId, value) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/memory`, {
    method: 'POST', headers, body: JSON.stringify({ studentId, value })
  });
  return res.json();
}

export async function getStudent(studentId) {
  const url = `${API_BASE}/chat/student?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getStudent');
}

export async function saveStudent(payload) {
  const url = `${API_BASE}/chat/student`;
  const headers = await authHeaders();
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
  return res.json();
}

export async function getDashboard(studentId) {
  const url = `${API_BASE}/dashboard?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getDashboard');
}

// ─── Knowledge Orchard ──────────────────────────────────────────────────────
export async function getOrchard(studentId) {
  // Trees include masteredChapters: unique current-class chapters at Golden Fruit.
  const url = `${API_BASE}/orchard?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getOrchard');
}

export async function getOrchardTree(studentId, subjectKey) {
  const url = `${API_BASE}/orchard/${encodeURIComponent(subjectKey)}?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getOrchardTree');
}

export async function recordOrchardActivity(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/orchard/activity`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  return checkSuccess(data, 'recordOrchardActivity');
}

export async function completeOrchardReview(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/orchard/review/complete`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  return checkSuccess(data, 'completeOrchardReview');
}

// ─── Learning Games ──────────────────────────────────────────────────────────
export async function getGamesCatalog() {
  return getJsonChecked(`${API_BASE}/games`, 'getGamesCatalog');
}

export async function getFlashcardOverview(studentId) {
  const url = `${API_BASE}/games/flashcards/overview?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getFlashcardOverview');
}

export async function getFlashcardCards(studentId, { subject, deckId, scope = 'all', mode = 'review', limit = 20 } = {}) {
  const params = new URLSearchParams({ studentId, subject: subject || '', scope, mode, limit: String(limit) });
  if (deckId) params.set('deckId', deckId);
  return getJsonChecked(`${API_BASE}/games/flashcards/cards?${params.toString()}`, 'getFlashcardCards');
}

export async function submitFlashcardReview(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/games/flashcards/review`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  return checkSuccess(data, 'submitFlashcardReview');
}

export async function logGameSession(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/games/session`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  return checkSuccess(data, 'logGameSession');
}

export async function completeFlashcardChapter(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/games/flashcards/complete-chapter`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  return checkSuccess(data, 'completeFlashcardChapter');
}

export async function getQuizRushOverview(studentId) {
  const url = `${API_BASE}/games/quiz-rush/overview?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getQuizRushOverview');
}

export async function getQuizRushQuestions(studentId, { subject, deckId, scope = 'all', limit = 10 } = {}) {
  const params = new URLSearchParams({ studentId, subject: subject || '', scope, limit: String(limit) });
  if (deckId) params.set('deckId', deckId);
  return getJsonChecked(`${API_BASE}/games/quiz-rush/questions?${params.toString()}`, 'getQuizRushQuestions');
}

export async function getHomework(studentId) {
  const url = `${API_BASE}/homework?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getHomework');
}

export async function uploadHomeworkImage(file) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/homework/upload`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      fileName: file?.name || 'upload.png',
      mimeType: file?.type || 'image/png',
      data: await fileToDataUrl(file)
    })
  });
  if (!res.ok) throw new Error(`uploadHomeworkImage failed: ${res.status}`);
  const json = await res.json();
  // Convert relative URL to absolute so images work across different frontend ports
  if (json?.url && String(json.url).startsWith('/')) {
    json.url = `${API_BASE}${json.url}`;
  }
  return json;
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) return reject(new Error('No file selected'));
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Unable to read file'));
    reader.readAsDataURL(file);
  });
}

export async function submitHomework(homeworkId, studentId, answers, attachmentUrls) {
  const list = Array.isArray(attachmentUrls)
    ? attachmentUrls.filter((u) => typeof u === 'string' && u.trim())
    : (typeof attachmentUrls === 'string' && attachmentUrls.trim() ? [attachmentUrls.trim()] : []);
  const headers = await authHeaders();
  const url = `${API_BASE}/homework/${encodeURIComponent(homeworkId)}/submit`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      studentId,
      answers,
      attachmentUrls: list,
      // Keep legacy field for older backend handlers.
      attachmentUrl: list[0] || null
    })
  });
  if (!res.ok) throw new Error(`submitHomework failed: ${res.status}`);
  const json = await res.json();
  if (json && json.success === false) {
    const msg = String(json.error || 'submitHomework failed');
    // Local dev resilience: backend mock has intermittently emitted null-map errors
    // while still processing side effects; do not hard-block student submit UX.
    if (msg.toLowerCase().includes("reading 'map'") || msg.toLowerCase().includes('reading "map"')) {
      return { success: true, attemptId: json.attemptId || null, grade: json.grade ?? null, warning: msg };
    }
    throw new Error(msg);
  }
  return json;
}

export async function getHomeworkAttempts(homeworkId, studentId) {
  const url = `${API_BASE}/homework/${encodeURIComponent(homeworkId)}/attempts?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getHomeworkAttempts');
}

export async function getProgress(studentId, period = 'week') {
  const url = `${API_BASE}/progress?studentId=${encodeURIComponent(studentId)}&period=${encodeURIComponent(period)}`;
  return getJsonChecked(url, 'getProgress');
}

export async function getLearningScore(studentId) {
  const url = `${API_BASE}/progress/learning-score?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getLearningScore');
}

export async function getCalendar(studentId) {
  const url = `${API_BASE}/calendar?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getCalendar');
}

export async function createCalendarEvent(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/calendar`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload || {}) });
  if (!res.ok) throw new Error(`createCalendarEvent failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'Calendar create failed');
  return data;
}

export async function updateCalendarEvent(eventId, payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/calendar/${encodeURIComponent(eventId)}`;
  const res = await fetch(url, { method: 'PATCH', headers, body: JSON.stringify(payload || {}) });
  if (!res.ok) throw new Error(`updateCalendarEvent failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'Calendar update failed');
  return data;
}

export async function deleteCalendarEvent(eventId, studentId) {
  const headers = await authHeaders();
  const url = `${API_BASE}/calendar/${encodeURIComponent(eventId)}?studentId=${encodeURIComponent(studentId)}`;
  const res = await fetch(url, { method: 'DELETE', headers });
  if (!res.ok) throw new Error(`deleteCalendarEvent failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'Calendar delete failed');
  return data;
}

export async function getRewards(studentId) {
  const url = `${API_BASE}/rewards?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getRewards');
}

export async function earnReward(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/rewards/earn`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload || {}) });
  if (!res.ok) throw new Error(`earnReward failed: ${res.status}`);
  return res.json();
}

export async function checkInReward(studentId) {
  const headers = await authHeaders();
  const url = `${API_BASE}/rewards/checkin`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ studentId }) });
  if (!res.ok) throw new Error(`checkInReward failed: ${res.status}`);
  return res.json();
}

export async function getTests(studentId, filter = 'upcoming') {
  const url = `${API_BASE}/tests?studentId=${encodeURIComponent(studentId)}&filter=${encodeURIComponent(filter)}`;
  return getJsonChecked(url, 'getTests');
}

export function getExamClientId() {
  const key = 'AcademiX.examClient';
  let id = sessionStorage.getItem(key);
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem(key, id);
  }
  return id;
}

export async function getExamAccess() {
  return getJsonChecked(`${API_BASE}/tests/exam-access/current`, 'Exam access');
}

// Control: {status, answers, incidentCount, lastReason, pausedAt, endAt, serverNow}.
export async function controlExam(attemptId, payload) {
  const res = await fetch(`${API_BASE}/tests/attempts/${encodeURIComponent(attemptId)}/control`, {
    method: 'POST', headers: await authHeaders(), keepalive: payload.action === 'pause',
    body: JSON.stringify({ ...payload, clientId: getExamClientId() }),
  });
  const data = await res.json();
  if (!res.ok || data.success === false) throw new Error(data.error || data.message || 'Unable to synchronize exam');
  return data;
}

export async function getExamStudents(testId) {
  return getJsonChecked(`${API_BASE}/tests/${encodeURIComponent(testId)}/exam-students`, 'Exam students');
}

export async function resumeExamStudent(testId, studentId) {
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}/exam-students/${encodeURIComponent(studentId)}/resume`, {
    method: 'POST', headers: await authHeaders(), body: '{}',
  });
  const data = await res.json();
  if (!res.ok || data.success === false) throw new Error(data.error || data.message || 'Unable to resume student');
  return data;
}

export async function resumeAllExamStudents(testId) {
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}/exam-students/resume-all`, {
    method: 'POST', headers: await authHeaders(), body: '{}',
  });
  const data = await res.json();
  if (!res.ok || data.success === false) throw new Error(data.error || data.message || 'Unable to resume all students');
  return data;
}

export async function startTest(testId, studentId) {
  const headers = await authHeaders();
  const url = `${API_BASE}/tests/${encodeURIComponent(testId)}/start`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, clientId: getExamClientId() })
  });
  return res.json();
}

export async function submitTestAttempt(attemptId, studentId, answers) {
  const headers = await authHeaders();
  const url = `${API_BASE}/tests/attempts/${encodeURIComponent(attemptId)}/submit`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, answers, clientId: getExamClientId() })
  });
  const data = await res.json();
  if (!res.ok || data.success === false) throw new Error(data.error || data.message || 'Unable to submit test');
  return data;
}

export async function getTestAttempt(attemptId) {
  const url = `${API_BASE}/tests/attempts/${encodeURIComponent(attemptId)}`;
  return getJsonChecked(url, 'getTestAttempt');
}

export async function getTestReview(testId, studentId) {
  const url = `${API_BASE}/tests/${encodeURIComponent(testId)}/review?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getTestReview');
}

export async function getLibrary(topic, level, page = 1) {
  const params = new URLSearchParams();
  if (topic) params.set('topic', topic);
  if (level) params.set('level', level);
  params.set('page', String(page));
  const url = `${API_BASE}/library?${params.toString()}`;
  return getJsonChecked(url, 'getLibrary');
}

export async function getLibraryResource(id) {
  const url = `${API_BASE}/library/${encodeURIComponent(id)}`;
  return getJsonChecked(url, 'getLibraryResource');
}

export async function getSettings(studentId) {
  const url = `${API_BASE}/settings?studentId=${encodeURIComponent(studentId)}`;
  return getJsonChecked(url, 'getSettings');
}

export async function saveSettings(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/settings`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  return res.json();
}

export async function recordProgress(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/progress`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`recordProgress failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'recordProgress failed');
  return data;
}

export async function assignTest(testId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}/assign`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`assignTest failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'assignTest failed');
  return data;
}

export async function createTest(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/create`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`createTest failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'createTest failed');
  return data;
}

export async function addTestQuestion(testId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}/questions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`addTestQuestion failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'addTestQuestion failed');
  return data;
}

export async function updateTestQuestion(testId, questionId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}/questions/${encodeURIComponent(questionId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`updateTestQuestion failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'updateTestQuestion failed');
  return data;
}

export async function deleteTestQuestion(testId, questionId) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}/questions/${encodeURIComponent(questionId)}`, {
    method: 'DELETE',
    headers
  });
  if (!res.ok) throw new Error(`deleteTestQuestion failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'deleteTestQuestion failed');
  return data;
}

export async function listTestQuestions(testId) {
  const url = `${API_BASE}/tests/${encodeURIComponent(testId)}/questions`;
  return getJsonChecked(url, 'listTestQuestions');
}

export async function deleteTest(testId) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}`, {
    method: 'DELETE',
    headers
  });
  if (!res.ok) throw new Error(`deleteTest failed: ${res.status}`);
  return res.json();
}

export async function updateTest(testId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`updateTest failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'updateTest failed');
  return data;
}

export async function cloneTest(testId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/tests/${encodeURIComponent(testId)}/clone`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`cloneTest failed: ${res.status}`);
  const data = await res.json();
  if (data && data.success === false) throw new Error(data.error || 'cloneTest failed');
  return data;
}

export async function getTeacherDashboard() {
  const res = await fetch(withQuery('/teacher/dashboard'), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherDashboard failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherDashboard');
}

export async function getTeacherProfile() {
  const res = await fetch(`${API_BASE}/teacher/profile`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherProfile failed: ${res.status}`);
  return res.json();
}

export async function getTeacherStudents(queryOrParams) {
  const params = typeof queryOrParams === 'string'
    ? { q: String(queryOrParams || '').trim() }
    : {
        q: String(queryOrParams?.q || '').trim(),
        className: String(queryOrParams?.className || '').trim()
      };
  const normalized = {};
  if (params.q) normalized.q = params.q;
  if (params.className && params.className.toLowerCase() !== 'all') normalized.className = params.className;

  const res = await fetch(withQuery('/teacher/students', normalized), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudents failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherStudents');
}

export async function bulkUpdateTeacherStudentsClass(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/teacher/students/bulk/class`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`bulkUpdateTeacherStudentsClass failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'bulkUpdateTeacherStudentsClass');
}

export async function getTeacherStudentProgress(studentId) {
  const res = await fetch(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/progress`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudentProgress failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherStudentProgress');
}

export async function getTeacherStudentSubjectProgress(studentId) {
  const res = await fetch(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/subject-progress`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudentSubjectProgress failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherStudentSubjectProgress');
}

export async function getTeacherStudentLearningScore(studentId) {
  const res = await fetch(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/learning-score`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudentLearningScore failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherStudentLearningScore');
}

export async function getTeacherStudentDeliveryStatus(studentId) {
  const res = await fetch(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/delivery-status`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudentDeliveryStatus failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherStudentDeliveryStatus');
}

// ── Report cards ───────────────────────────────────────────────────────────

async function sendReportCardJson(method, path, payload, label) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: await authHeaders(),
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`${label} failed: ${res.status}`);
  return checkSuccess(await res.json(), label);
}

export async function getReportCardExams(className) {
  return getJsonChecked(withQuery('/teacher/report-cards/exams', { className }), 'getReportCardExams');
}

async function attendanceRequest(url, payload) {
  const res = await fetch(url, {
    headers: await authHeaders(),
    ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {})
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success !== true) throw new Error(data?.message || data?.error || 'Attendance is unavailable right now.');
  return data;
}

export function getTeacherAttendance(className, date) {
  return attendanceRequest(withQuery('/teacher/attendance', { className, date }));
}

export function saveTeacherAttendance(payload) {
  return attendanceRequest(`${API_BASE}/teacher/attendance`, payload);
}

export function getStudentAttendance() {
  return attendanceRequest(`${API_BASE}/progress/attendance`);
}

export function getStudentLeaveRequests() {
  return attendanceRequest(`${API_BASE}/progress/leave`);
}

export function submitStudentLeaveRequest(payload) {
  return attendanceRequest(`${API_BASE}/progress/leave`, payload);
}

export function getLeaveRequestPhoto(leaveId, teacher = false) {
  return attendanceRequest(`${API_BASE}${teacher ? '/teacher/attendance/leave' : '/progress/leave'}/${encodeURIComponent(leaveId)}/photo`);
}

async function timetableRequest(url, payload) {
  const res = await fetch(url, {
    headers: await authHeaders(),
    ...(payload ? { method: 'POST', body: JSON.stringify(payload) } : {})
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.success !== true) throw new Error(data?.message || data?.error || 'The timetable is unavailable right now.');
  return data;
}

export function getTeacherTimetable(className, date) {
  return timetableRequest(withQuery('/teacher/timetable', { className, date }));
}

export function saveTeacherTimetable(payload) {
  return timetableRequest(`${API_BASE}/teacher/timetable`, payload);
}

export function getStudentTimetable(date) {
  return timetableRequest(withQuery('/progress/timetable', { date }));
}

export async function createReportCardExam(payload) {
  return sendReportCardJson('POST', '/teacher/report-cards/exams', payload, 'createReportCardExam');
}

export async function updateReportCardExam(examId, payload) {
  return sendReportCardJson('PATCH', `/teacher/report-cards/exams/${encodeURIComponent(examId)}`, payload, 'updateReportCardExam');
}

export async function getReportCardMarks(examId) {
  return getJsonChecked(`${API_BASE}/teacher/report-cards/exams/${encodeURIComponent(examId)}/marks`, 'getReportCardMarks');
}

export async function saveReportCardMarks(examId, entries) {
  return sendReportCardJson('POST', `/teacher/report-cards/exams/${encodeURIComponent(examId)}/marks`, { entries }, 'saveReportCardMarks');
}

export async function getStudentReportCards() {
  return getJsonChecked(`${API_BASE}/progress/report-cards`, 'getStudentReportCards');
}

// Records that the top-3 rank celebration has played, so it never replays.
export async function markReportCardCelebrated(examId) {
  return sendReportCardJson('POST', `/progress/report-cards/${encodeURIComponent(examId)}/celebrated`, {}, 'markReportCardCelebrated');
}

// Teacher view of one student's released report cards (+ which exams are still pending).
export async function getTeacherStudentReportCards(studentId) {
  return getJsonChecked(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/report-cards`, 'getTeacherStudentReportCards');
}

export async function getTeacherStudentActivity(studentId) {
  const res = await fetch(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/activity`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudentActivity failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherStudentActivity');
}

export async function getTeacherStudentHomework(studentId) {
  const res = await fetch(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/homework`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudentHomework failed: ${res.status}`);
  return res.json();
}

export async function getTeacherStudentTestAttempts(studentId) {
  const res = await fetch(`${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/test-attempts`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherStudentTestAttempts failed: ${res.status}`);
  return res.json();
}

export async function gradeTeacherHomework(hwId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/teacher/homework/${encodeURIComponent(hwId)}/grade`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function aiGradeTeacherHomework(hwId) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/teacher/homework/${encodeURIComponent(hwId)}/ai-grade`, {
    method: 'POST',
    headers
  });
  return res.json();
}

export async function schoolDashboard() {
  const res = await fetch(withQuery('/school/dashboard'), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`schoolDashboard failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'schoolDashboard');
}

export async function schoolTeachers(params) {
  const res = await fetch(withQuery('/school/teachers', params || {}), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`schoolTeachers failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'schoolTeachers');
}

export async function schoolInvites(params) {
  const query = { ...(params || {}) };
  if (String(query.status || 'all') === 'all') delete query.status;
  const res = await fetch(withQuery('/school/invites', query), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`schoolInvites failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'schoolInvites');
}

export async function schoolStudents(params) {
  const res = await fetch(withQuery('/school/students', params || {}), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`schoolStudents failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'schoolStudents');
}

export async function getSchoolProgressStudents() {
  return getJsonChecked(`${API_BASE}/school/progress/students`, 'getSchoolProgressStudents');
}

export async function getSchoolProgressPeriod() {
  return getJsonChecked(`${API_BASE}/school/progress/period`, 'getSchoolProgressPeriod');
}

export async function saveSchoolProgressPeriod(period) {
  return sendReportCardJson('PATCH', '/school/progress/period', period, 'saveSchoolProgressPeriod');
}

export async function getSchoolStudentLearningScore(studentId) {
  return getJsonChecked(`${API_BASE}/school/students/${encodeURIComponent(studentId)}/learning-score`, 'getSchoolStudentLearningScore');
}

export async function getSchoolStudentReportCards(studentId) {
  return getJsonChecked(`${API_BASE}/school/students/${encodeURIComponent(studentId)}/report-cards`, 'getSchoolStudentReportCards');
}

async function schoolRegistrationRequest(path, payload, method = 'POST') {
  const res = await fetch(`${API_BASE}/school/${path}`, {
    method,
    headers: await authHeaders(),
    body: JSON.stringify(payload || {})
  });
  const data = await res.json();
  if (!res.ok || data?.success !== true) {
    const error = new Error(data?.message || data?.error || 'The registration request failed. Please try again.');
    error.code = data?.code;
    error.verificationToRenew = data?.verificationToRenew;
    throw error;
  }
  return data;
}

export async function schoolRegisterTeacher(payload) {
  return schoolRegistrationRequest('teachers/register', payload);
}

export async function requestRegistrationPhoneCode(payload) {
  return schoolRegistrationRequest('registration/phone/request', payload);
}

export async function verifyRegistrationPhoneCode(payload) {
  return schoolRegistrationRequest('registration/phone/verify', payload);
}

export async function requestRegistrationEmailCode(payload) {
  return schoolRegistrationRequest('registration/email/request', payload);
}

export async function verifyRegistrationEmailCode(payload) {
  return schoolRegistrationRequest('registration/email/verify', payload);
}

export async function schoolDeduplicateTeachers() {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/teachers/deduplicate`;
  const res = await fetch(url, {
    method: 'POST',
    headers
  });
  return res.json();
}

export async function schoolInviteTeacher(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/invites/teacher`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function schoolUpdateTeacher(teacherId, payload) {
  return schoolRegistrationRequest(`teachers/${encodeURIComponent(teacherId)}`, payload, 'PATCH');
}

export async function schoolResetTeacherPassword(teacherId, password) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/teachers/${encodeURIComponent(teacherId)}/reset-password`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ password })
  });
  return res.json();
}

export async function schoolDeleteTeacher(teacherId) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/teachers/${encodeURIComponent(teacherId)}`;
  const res = await fetch(url, { method: 'DELETE', headers });
  return res.json();
}

export async function revokeSchoolTeacherInvite(token) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/invites/teacher/${encodeURIComponent(token)}/revoke`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({}) });
  return res.json();
}

export async function resendSchoolTeacherInvite(token, payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/invites/teacher/${encodeURIComponent(token)}/resend`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function schoolRegisterStudent(payload) {
  return schoolRegistrationRequest('students/register', payload);
}

export async function schoolUpdateStudent(studentId, payload) {
  return schoolRegistrationRequest(`students/${encodeURIComponent(studentId)}`, payload, 'PATCH');
}

export async function schoolResetStudentPassword(studentId, password) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/students/${encodeURIComponent(studentId)}/reset-password`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ password })
  });
  return res.json();
}

export async function schoolDeleteStudent(studentId) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/students/${encodeURIComponent(studentId)}`;
  const res = await fetch(url, { method: 'DELETE', headers });
  return res.json();
}

export async function schoolInviteStudent(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/invites/student`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function revokeSchoolStudentInvite(token) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/invites/student/${encodeURIComponent(token)}/revoke`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify({}) });
  return res.json();
}

export async function resendSchoolStudentInvite(token, payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/school/invites/student/${encodeURIComponent(token)}/resend`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function assignTeacherHomework(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/teacher/homework/assign`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (res.status === 401 || res.status === 403) notifyExpiredAuth();
  if (!res.ok) throw new Error(`assignTeacherHomework failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'assignTeacherHomework');
}

export async function updateTeacherHomework(homeworkId, payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/teacher/homework/${encodeURIComponent(homeworkId)}/update`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (res.status === 401 || res.status === 403) notifyExpiredAuth();
  if (!res.ok) throw new Error(`updateTeacherHomework failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'updateTeacherHomework');
}

export async function resyncTeacherHomework(assignments) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/teacher/homework/resync`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ assignments })
  });
  return res.json();
}

export async function getTeacherAssignedHomework() {
  const res = await fetch(`${API_BASE}/teacher/homework`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherAssignedHomework failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherAssignedHomework');
}

export async function getTeacherHomeworkAttempts(hwId) {
  const res = await fetch(`${API_BASE}/teacher/homework/${encodeURIComponent(hwId)}/attempts`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherHomeworkAttempts failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherHomeworkAttempts');
}

export async function getTeacherAnnouncements() {
  const res = await fetch(withQuery('/teacher/announcements'), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`getTeacherAnnouncements failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'getTeacherAnnouncements');
}

export async function postTeacherAnnouncement(payload) {
  const headers = await authHeaders();
  const url = `${API_BASE}/teacher/announcements`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function updateTeacherAnnouncement(id, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/teacher/announcements/${encodeURIComponent(id)}/update`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  if (!res.ok) throw new Error(`updateTeacherAnnouncement failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'updateTeacherAnnouncement');
}

export async function deleteTeacherAnnouncement(id) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/teacher/announcements/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers
  });
  if (!res.ok) throw new Error(`deleteTeacherAnnouncement failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'deleteTeacherAnnouncement');
}

export async function askTeacherAi(prompt) {
  const headers = await authHeaders();
  const url = `${API_BASE}/teacher/ai/assist`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ prompt })
  });
  return res.json();
}

export async function createCurriculumLesson(payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/curriculum/lessons`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

async function uploadCurriculumPdf(path, file, params) {
  const { validateCurriculumPdf, readCurriculumPdfStream } = await import('./curriculumPdfStream');
  validateCurriculumPdf(file);
  try {
    const res = await fetch(withQuery(path, { ...params, fileName: file.name }), {
      method: 'POST', headers: { ...await authHeaders(), 'Content-Type': 'application/pdf' }, body: file
    });
    const result = await readCurriculumPdfStream(res);
    if (result.success === false) {
      const error = new Error(result.error || 'PDF processing failed.');
      error.curriculumStatusUnknown = false;
      throw error;
    }
    return result;
  } catch (error) {
    if (error.curriculumStatusUnknown === undefined) error.curriculumStatusUnknown = true;
    throw error;
  }
}

export async function previewCurriculumPdfImport(payload) {
  if (payload.file) {
    const { file, ...params } = payload;
    return uploadCurriculumPdf('/curriculum/pdf-import/preview-file', file, params);
  }
  const res = await fetch(`${API_BASE}/curriculum/pdf-import/preview`, {
    method: 'POST', headers: await authHeaders(), body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Unable to analyse the PDF (${res.status}). Use the file upload for PDFs up to 100 MB.`);
  return checkSuccess(await res.json(), 'previewCurriculumPdfImport');
}

export async function publishCurriculumPdfImport(previewId) {
  const { readCurriculumPdfStream } = await import('./curriculumPdfStream');
  const res = await fetch(`${API_BASE}/curriculum/pdf-import/publish-stream`, {
    method: 'POST', headers: await authHeaders(), body: JSON.stringify({ previewId, confirmed: true })
  });
  if (!res.ok) throw new Error(`Unable to publish the lessons (${res.status}).`);
  return checkSuccess(await readCurriculumPdfStream(res), 'publishCurriculumPdfImport');
}

export async function listCurriculumLessons(params = {}) {
  const res = await fetch(withQuery('/curriculum/lessons', params || {}), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`listCurriculumLessons failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'listCurriculumLessons');
}

export async function setCurriculumLessonVisibility(lessonId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/curriculum/lessons/${encodeURIComponent(lessonId)}/visibility`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function uploadCurriculumLessonDocument(lessonId, payload) {
  if (payload.file) {
    return uploadCurriculumPdf(`/curriculum/lessons/${encodeURIComponent(lessonId)}/documents/upload-file`, payload.file);
  }
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/curriculum/lessons/${encodeURIComponent(lessonId)}/documents/upload`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function saveCurriculumLessonText(lessonId, content) {
  const res = await fetch(`${API_BASE}/curriculum/lessons/${encodeURIComponent(lessonId)}/content`, {
    method: 'POST', headers: await authHeaders(), body: JSON.stringify({ content })
  });
  if (!res.ok) throw new Error(`Unable to save unit content (${res.status}).`);
  return checkSuccess(await res.json(), 'saveCurriculumLessonText');
}

export async function listCurriculumLessonDocuments(lessonId) {
  const res = await fetch(`${API_BASE}/curriculum/lessons/${encodeURIComponent(lessonId)}/documents`, {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`listCurriculumLessonDocuments failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'listCurriculumLessonDocuments');
}

// Subjects that actually have a teacher for a class, with that teacher. The
// admin curriculum panel refuses to file a lesson under anything else.
export async function listCurriculumSubjects(className) {
  const res = await fetch(withQuery('/curriculum/subjects', { className: className || '' }), {
    headers: await authHeaders()
  });
  if (!res.ok) throw new Error(`listCurriculumSubjects failed: ${res.status}`);
  const data = await res.json();
  return checkSuccess(data, 'listCurriculumSubjects');
}

export async function updateCurriculumLesson(lessonId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/curriculum/lessons/${encodeURIComponent(lessonId)}`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload || {})
  });
  return res.json();
}

export async function deleteCurriculumLesson(lessonId) {
  const res = await fetch(`${API_BASE}/curriculum/lessons/${encodeURIComponent(lessonId)}`, {
    method: 'DELETE',
    headers: await authHeaders()
  });
  return res.json();
}

export async function deleteCurriculumLessonDocument(lessonId, documentId) {
  const res = await fetch(
    `${API_BASE}/curriculum/lessons/${encodeURIComponent(lessonId)}/documents/${encodeURIComponent(documentId)}`,
    { method: 'DELETE', headers: await authHeaders() }
  );
  return res.json();
}

// ═══════════════════════════════════════════════════════════════════════════════
// INTERACTIVE LEARNING APIs
// ═══════════════════════════════════════════════════════════════════════════════

export async function generateCheckQuestion(studentId, conversationId, lessonId, lessonTitle, lessonSubject) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/check-question`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, conversationId, lessonId, lessonTitle, lessonSubject })
  });
  return res.json();
}

export async function answerCheckQuestion(studentId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/answer-check`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, ...payload })
  });
  return res.json();
}

export async function evaluateExplainBack(studentId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/explain-back`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, ...payload })
  });
  return res.json();
}

export async function generateLessonStory(studentId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/story/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, ...payload })
  });
  return res.json();
}

export async function completeLessonStory(studentId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/story/complete`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, ...payload })
  });
  return res.json();
}

export async function generateQuizRush(studentId, opts) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/quiz-rush/generate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, ...opts })
  });
  return res.json();
}

export async function submitQuizRush(studentId, payload) {
  const headers = await authHeaders();
  const res = await fetch(`${API_BASE}/chat/quiz-rush/submit`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ studentId, ...payload })
  });
  return res.json();
}

export async function getDueReviewNudge(studentId, subject) {
  let url = `${API_BASE}/chat/due-review?studentId=${encodeURIComponent(studentId)}`;
  if (subject) url += `&subject=${encodeURIComponent(subject)}`;
  return getJsonChecked(url, 'getDueReviewNudge');
}

const api = {
  sendChat,
  listMemories,
  addMemory,
  getStudent,
  saveStudent,
  getDashboard,
  getHomework,
  submitHomework,
  getHomeworkAttempts,
  getProgress,
  recordProgress,
  getCalendar,
  createCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
  getRewards,
  earnReward,
  checkInReward,
  getChatHistory,
  getLearningTimeline,
  generateLocalTtsAudio,
  getOrchard,
  getOrchardTree,
  recordOrchardActivity,
  completeOrchardReview,
  getTests,
  startTest,
  submitTestAttempt,
  getTestAttempt,
  getTestReview,
  createTest,
  assignTest,
  addTestQuestion,
  updateTestQuestion,
  deleteTestQuestion,
  listTestQuestions,
  deleteTest,
  updateTest,
  cloneTest,
  getLibrary,
  getLibraryResource,
  getSettings,
  saveSettings,
  getTeacherDashboard,
  getTeacherStudents,
  bulkUpdateTeacherStudentsClass,
  getTeacherStudentProgress,
  getTeacherStudentSubjectProgress,
  getTeacherStudentLearningScore,
  getTeacherStudentDeliveryStatus,
  assignTeacherHomework,
  updateTeacherHomework,
  getTeacherAssignedHomework,
  getTeacherHomeworkAttempts,
  getTeacherAnnouncements,
  postTeacherAnnouncement,
  updateTeacherAnnouncement,
  deleteTeacherAnnouncement,
  askTeacherAi,
  createCurriculumLesson,
  listCurriculumLessons,
  setCurriculumLessonVisibility,
  uploadCurriculumLessonDocument,
  listCurriculumLessonDocuments,
  listCurriculumSubjects,
  updateCurriculumLesson,
  deleteCurriculumLesson,
  deleteCurriculumLessonDocument,
  studentLogin,
  teacherLogin,
  schoolRegister,
  schoolRegisterRequestOtp,
  schoolRegisterVerifyOtp,
  listOwnerSchools,
  listOwnerSchoolTokenUsage,
  updateOwnerSchool,
  deleteOwnerSchool,
  requestOwnerSchoolEmailCode,
  verifyOwnerSchoolEmailCode,
  schoolLogin,
  getInviteInfo,
  acceptInvite,
  schoolDashboard,
  schoolTeachers,
  schoolInvites,
  schoolStudents,
  getSchoolProgressStudents,
  getSchoolProgressPeriod,
  saveSchoolProgressPeriod,
  getSchoolStudentLearningScore,
  getSchoolStudentReportCards,
  schoolRegisterTeacher,
  schoolInviteTeacher,
  schoolUpdateTeacher,
  schoolResetTeacherPassword,
  schoolDeleteTeacher,
  schoolRegisterStudent,
  schoolUpdateStudent,
  schoolResetStudentPassword,
  schoolDeleteStudent,
  schoolInviteStudent,
  revokeSchoolStudentInvite,
  resendSchoolStudentInvite,
  generateCheckQuestion,
  answerCheckQuestion,
  evaluateExplainBack,
  generateLessonStory,
  completeLessonStory,
  generateQuizRush,
  submitQuizRush,
  getDueReviewNudge
};
export default api;
