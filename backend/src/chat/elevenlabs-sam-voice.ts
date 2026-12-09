import fetch from 'node-fetch';

// "Jade - Upbeat and Natural": ElevenLabs' permanent (Infinity) replacement for its former young, upbeat default voice.
export const ELEVENLABS_DEFAULT_VOICE_ID = 'g7LVvkPWALzPxOQbF6OE';
export const ELEVENLABS_DEFAULT_MODEL_ID = 'eleven_v4_turbo';

// Sam languages listed for Eleven v4. Sanskrit, Maithili, Manipuri and Santali continue to use OpenAI.
const ELEVENLABS_SAM_LANGUAGES = new Set([
  'en', 'hi', 'te', 'ta', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa', 'ur', 'or', 'as', 'ne', 'kok', 'sd', 'ks', 'doi',
]);

export type ElevenLabsVoiceConfig = { apiKey: string; voiceId: string; modelId: string; baseUrl: string };

export function elevenLabsVoiceConfig(env: NodeJS.ProcessEnv = process.env): ElevenLabsVoiceConfig | null {
  if (String(env.SAM_TTS_PROVIDER || '').trim().toLowerCase() !== 'elevenlabs') return null;
  const apiKey = String(env.ELEVENLABS_API_KEY || '').trim();
  if (!apiKey) {
    console.warn('Sam TTS: SAM_TTS_PROVIDER=elevenlabs but ELEVENLABS_API_KEY is not set; using the OpenAI voice');
    return null;
  }
  return {
    apiKey,
    voiceId: String(env.ELEVENLABS_VOICE_ID || '').trim() || ELEVENLABS_DEFAULT_VOICE_ID,
    modelId: String(env.ELEVENLABS_MODEL_ID || '').trim() || ELEVENLABS_DEFAULT_MODEL_ID,
    baseUrl: (String(env.ELEVENLABS_BASE_URL || '').trim() || 'https://api.elevenlabs.io').replace(/\/+$/, ''),
  };
}

export function elevenLabsLanguage(targetLanguage?: string) {
  const code = String(targetLanguage || 'en-US').trim().toLowerCase().split('-')[0];
  return ELEVENLABS_SAM_LANGUAGES.has(code) ? code : null;
}

// Eleven v4 treats [bracketed] text as delivery or sound-effect cues, so approved text is kept as plain speech.
export function elevenLabsSpeechText(text: string) {
  return String(text || '')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .replace(/\p{Extended_Pictographic}/gu, ' ')
    .replace(/[\u200D\uFE0F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function elevenLabsSpeed(speed: number) {
  return Math.max(0.7, Math.min(1.2, Number.isFinite(speed) ? speed : 1));
}

export function requestElevenLabsSpeech(
  config: ElevenLabsVoiceConfig,
  options: { text: string; languageCode: string; speed: number; format: 'mp3' | 'pcm'; signal?: AbortSignal },
) {
  const pcm = options.format === 'pcm';
  const url = `${config.baseUrl}/v1/text-to-speech/${encodeURIComponent(config.voiceId)}${pcm ? '' : '/stream'}` +
    `?output_format=${pcm ? 'pcm_24000' : 'mp3_44100_128'}`;
  return fetch(url, {
    method: 'POST',
    signal: options.signal,
    headers: {
      'xi-api-key': config.apiKey,
      'Content-Type': 'application/json',
      Accept: pcm ? 'application/octet-stream' : 'audio/mpeg',
    },
    body: JSON.stringify({
      text: options.text,
      model_id: config.modelId,
      language_code: options.languageCode,
      voice_settings: { speed: options.speed },
    }),
  });
}
