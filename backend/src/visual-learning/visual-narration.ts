import fetch from 'node-fetch';
import { ServiceUnavailableException } from '@nestjs/common';
import { ELEVENLABS_DEFAULT_MODEL_ID, ELEVENLABS_DEFAULT_VOICE_ID, ElevenLabsVoiceConfig, elevenLabsSpeechText } from '../chat/elevenlabs-sam-voice';
import { VisualAlignment } from './visual-storyboard';
import { setTimeout as delay } from 'timers/promises';

// Visual Learning always narrates with ElevenLabs, independently of Sam's live SAM_TTS_PROVIDER choice.
export function visualVoiceConfig(env: NodeJS.ProcessEnv = process.env): ElevenLabsVoiceConfig | null {
  const apiKey = String(env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey) return null;
  return {
    apiKey,
    voiceId: String(env.VISUAL_LEARNING_VOICE_ID || env.ELEVENLABS_VOICE_ID || '').trim() || ELEVENLABS_DEFAULT_VOICE_ID,
    modelId: String(env.VISUAL_LEARNING_MODEL_ID || env.ELEVENLABS_MODEL_ID || '').trim() || ELEVENLABS_DEFAULT_MODEL_ID,
    baseUrl: (String(env.ELEVENLABS_BASE_URL || '').trim() || 'https://api.elevenlabs.io').replace(/\/+$/, ''),
  };
}

// The model sometimes writes a script-style "Sam:" label, which would be read aloud and captioned.
export const visualSpokenText = (narration: string) => elevenLabsSpeechText(narration).replace(/\s+/g, ' ')
  .replace(/(^|[.!?]["'”’]? ?)\s*Sam\s*:\s*/gi, '$1').trim();

export type VisualNarration = { audio: Buffer; alignment: VisualAlignment | null; spoken: string };

export async function narrateScene(
  config: ElevenLabsVoiceConfig,
  narration: string,
  context: { previous?: string; next?: string; signal?: AbortSignal } = {},
  attempts = 3,
): Promise<VisualNarration> {
  const spoken = visualSpokenText(narration);
  const url = `${config.baseUrl}/v1/text-to-speech/${encodeURIComponent(config.voiceId)}/with-timestamps?output_format=mp3_44100_128`;
  let lastError = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    context.signal?.throwIfAborted();
    let response: Awaited<ReturnType<typeof fetch>>;
    try {
      response = await fetch(url, {
      method: 'POST',
      signal: context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
      headers: { 'xi-api-key': config.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        text: spoken,
        model_id: config.modelId,
        language_code: 'en',
        voice_settings: { speed: 0.95 },
        ...(context.previous ? { previous_text: visualSpokenText(context.previous).slice(-400) } : {}),
        ...(context.next ? { next_text: visualSpokenText(context.next).slice(0, 400) } : {}),
      }),
      });
    } catch (error) {
      context.signal?.throwIfAborted();
      lastError = (error as Error).message;
      if (attempt < attempts) await delay(1500 * attempt, undefined, { signal: context.signal });
      continue;
    }
    if (response.ok) {
      const data = await response.json() as { audio_base64?: string; alignment?: VisualAlignment | null; normalized_alignment?: VisualAlignment | null };
      const audio = Buffer.from(String(data.audio_base64 || ''), 'base64');
      if (!audio.length) throw new ServiceUnavailableException('ElevenLabs returned no narration audio.');
      return { audio, alignment: data.alignment || null, spoken };
    }
    lastError = `${response.status} ${String(await response.text()).slice(0, 200)}`;
    if (response.status && response.status < 500 && response.status !== 429) break;
    if (attempt < attempts) await delay(1500 * attempt, undefined, { signal: context.signal });
  }
  throw new ServiceUnavailableException(`ElevenLabs narration failed: ${lastError}`);
}
