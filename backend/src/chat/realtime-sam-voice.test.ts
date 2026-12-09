import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { spawnSync } from 'child_process';
import { AddressInfo } from 'net';
import WebSocket, { WebSocketServer } from 'ws';
import { encodeRealtimeMp3, generateRealtimePcm, pcmToWav, speechMatchesScript } from './realtime-sam-voice';

const script = 'Leaves use sunlight.';
const pcm = Buffer.alloc(24000 * 2);

async function serverFixture(transcript: string, hold = false) {
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const messages: any[] = [];
  let responseStarted!: () => void;
  const responseRequested = new Promise<void>((resolve) => { responseStarted = resolve; });
  server.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      messages.push(event);
      if (event.type === 'session.update') socket.send(JSON.stringify({ type: 'session.updated' }));
      if (event.type === 'response.create') responseStarted();
      if (event.type === 'response.create' && !hold) {
        socket.send(JSON.stringify({ type: 'response.created', response: { id: 'response-1' } }));
        socket.send(JSON.stringify({
          type: 'response.output_audio.delta', response_id: 'response-1', item_id: 'item-1',
          output_index: 0, content_index: 0, delta: pcm.toString('base64'),
        }));
        socket.send(JSON.stringify({
          type: 'response.done',
          response: { id: 'response-1', status: 'completed', output: [
            { id: 'item-1', type: 'message', role: 'assistant', content: [{ type: 'output_audio', transcript }] },
          ] },
        }));
      }
    });
  });
  return {
    messages,
    responseRequested,
    connect: () => new WebSocket(`ws://127.0.0.1:${port}`),
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

test('Realtime buffers the complete matching script and retains configured voice and speed', async () => {
  const fixture = await serverFixture(script);
  try {
    const result = await generateRealtimePcm({
      apiKey: 'fixture-key', text: script, voice: 'shimmer', speed: 1.15, instructions: 'Warm tone.',
    }, fixture.connect);
    assert.deepEqual(result, pcm);
    assert.equal(fixture.messages[0].session.audio.output.voice, 'shimmer');
    assert.equal(fixture.messages[0].session.audio.output.speed, 1.15);
    assert.equal(fixture.messages[1].item.content[0].text, script);
  } finally {
    await fixture.close();
  }
});

test('Realtime rejects changed transcripts and aborts a pending response', async () => {
  const changed = await serverFixture('Leaves use sunlight. The answer is 42.');
  try {
    await assert.rejects(generateRealtimePcm({
      apiKey: 'fixture-key', text: script, voice: 'shimmer', speed: 1, instructions: '',
    }, changed.connect), /did not match/);
  } finally {
    await changed.close();
  }
  const waiting = await serverFixture(script, true);
  const abort = new AbortController();
  try {
    const pending = generateRealtimePcm({
      apiKey: 'fixture-key', text: script, voice: 'shimmer', speed: 1, instructions: '', signal: abort.signal,
    }, waiting.connect);
    await waiting.responseRequested;
    abort.abort();
    await assert.rejects(pending, (error: Error) => error.name === 'AbortError');
  } finally {
    await waiting.close();
  }
});

test('script matching keeps mathematical symbols and the PCM conversions produce playable formats', async () => {
  assert(speechMatchesScript('Leaves use sunlight.', '  leaves  use sunlight. '));
  assert(!speechMatchesScript('The result is -5.', 'The result is 5.'));
  assert(!speechMatchesScript('The result is 1.5.', 'The result is 15.'));
  assert(speechMatchesScript('The result is -5.', 'The result is negative five.'));
  assert(speechMatchesScript('We add 3 and 4 to get 7.', 'We add three and four to get seven.'));
  assert(!speechMatchesScript('We add 3 and 4 to get 7.', 'We add three and four to get eight.'));
  assert(speechMatchesScript('Hi, Jitta! \u{1F60A} Ask me anything about your class units.', 'Hi, Jida, ask me anything about your class units.'));
  assert(!speechMatchesScript('Leaves use sunlight to make food today.', 'Leaves use sunlight to make food today. The answer is 42.'));
  assert(!speechMatchesScript('The cat sat on the warm mat today.', 'The dog sat on the warm mat today.'));
  const wav = pcmToWav(pcm);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt32LE(40), pcm.length);
  const mp3 = await encodeRealtimeMp3(pcm);
  const decoded = spawnSync('ffmpeg', ['-v', 'error', '-f', 'mp3', '-i', 'pipe:0', '-f', 'null', '-'], { input: mp3 });
  assert.equal(decoded.status, 0, decoded.stderr.toString());
});

test('letters before digits are not read as multiplication', () => {
  assert(speechMatchesScript('Open box 2 and read six 3 times.', 'Open box two and read six three times.'));
  assert(speechMatchesScript('Work out 3 x 4 now please okay.', 'Work out three times four now please okay.'));
});

test('a misheard name in a short greeting passes but changed or added words still fail', () => {
  assert(speechMatchesScript('Hi, Jitta!', 'Hi, Jetta.'));
  assert(speechMatchesScript('Hi, Jitta!', 'Hi Jenna'));
  assert(!speechMatchesScript('Hi, Jitta!', 'Hi.'));
  assert(!speechMatchesScript('Hi, Jitta!', 'Hi Jitta, the answer is 42'));
  assert(!speechMatchesScript('Add 3 and 4.', 'Add 3 and 5.'));
  assert(!speechMatchesScript('Yes, correct.', 'No, correct.'));
});
