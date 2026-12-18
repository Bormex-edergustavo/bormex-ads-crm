import test from 'node:test';
import assert from 'node:assert/strict';
import { hasAudioTrack, prepareWhatsAppMedia as prepare } from '../media-tools.js';

const MB = 1024 * 1024;
const file = (name, type, data = 'fixture') => new File([data], name, { type });
const options = { type: 'document' };

test('Accept supported documents and normalize unknown browser MIME without touching the original', async () => {
  for (const ext of ['pdf', 'txt', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']) {
    const input = file('Prueba.' + ext, 'application/octet-stream');
    const output = await prepare(input, options);
    assert.equal(output.name, input.name);
    assert.notEqual(output.type, input.type);
    assert.equal(await output.text(), await input.text());
    assert.equal(await prepare(output, options), output);
  }
  const doc = file('NOTA.PDF', 'application/pdf');
  assert.equal(await prepare(doc, options), doc);
});

test('Unsupported documents, mismatched MIME, missing files and excess size are rejected locally', async () => {
  for (const ext of ['zip', 'emb', 'exe', 'rar', 'csv', 'constructor']) {
    await assert.rejects(prepare(file('diseño.' + ext, ''), options), /WhatsApp/);
  }
  await assert.rejects(prepare(file('archivo.pdf', 'application/zip'), options), /extensión/);
  await assert.rejects(prepare(file('archivo.txt', 'text/plain', ''), options), /vacío/);
  await assert.rejects(prepare({ size: 100 * MB + 1 }, options), /100 MB/);
});

test('Only unsupported documents up to 50 MB can be offered as an optional link', async () => {
  for (const [name, type] of [['diseño.EMB', ''], ['diseño.emb', 'application/octet-stream'], ['pedido.zip', 'application/zip']]) {
    const error = { message: 'WhatsApp no acepta este formato como documento.', canShareLink: true };
    await assert.rejects(prepare(file(name, type), options), error);
    await assert.rejects(prepare({ name, type, size: 50 * MB }, options), error);
    await assert.rejects(prepare({ name, type, size: 50 * MB + 1 }, options), { ...error, canShareLink: false });
  }
});

test('Preserve compatible images, including the 5 MB boundary', async () => {
  const jpg = new Uint8Array(5 * MB);
  jpg.set([255, 216, 255]);
  const input = file('foto.jpg', 'image/jpeg', jpg);
  assert.equal(await prepare(input, { type: 'image' }), input);
  const png = file('foto.png', 'image/png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR42mNgYGBgAAAABAAAAfYXOFUAAAAASUVORK5CYII=', 'base64'));
  assert.equal(await prepare(png, { type: 'image' }), png);
});

test('Preserve supported audio, correct M4A MIME and identify a mono Opus header', async () => {
  for (const [ext, mime] of [['m4a', 'audio/mp4'], ['mp3', 'audio/mpeg'], ['amr', 'audio/amr'], ['aac', 'audio/aac']]) {
    const audio = file('música.' + ext, mime);
    assert.equal(await prepare(audio, { type: 'audio' }), audio);
  }
  const m4a = file('audio.m4a', 'audio/x-m4a');
  assert.equal((await prepare(m4a, { type: 'audio' })).type, 'audio/mp4');
  const sample = Buffer.alloc(48);
  sample.write('OggS');
  sample.set([1, 19], 26);
  sample.write('OpusHead', 28);
  sample.set([1, 1], 36);
  const voice = file('voz.ogg', 'audio/ogg', sample);
  const result = await prepare(voice, { type: 'audio', voice: true });
  assert.match(result.type, /^audio\/ogg; ?codecs=opus$/);
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), sample);
});

// ISO media fixture with only the track metadata the client reads.
function box(name, ...children) {
  const header = Buffer.alloc(8);
  header.write(name, 4);
  const value = Buffer.concat([header, ...children]);
  value.writeUInt32BE(value.length);
  return value;
}

function track(kind, codec) {
  const handler = box('hdlr', Buffer.alloc(8), Buffer.from(kind));
  const samples = box('stsd', Buffer.alloc(8), box(codec));
  return box('trak', box('mdia', handler, box('minf', box('stbl', samples))));
}

test('No recompression at exactly 16 MB even when a title mentions hvc1', async () => {
  const metadata = box('moov', track('vide', 'avc1'), track('soun', 'mp4a'), box('name', Buffer.from('hvc1')));
  const video = new File([metadata, Buffer.alloc(16 * MB - metadata.length)], 'original.mp4', { type: 'video/mp4' });
  assert.equal(await prepare(video, { type: 'video' }), video);
  const silent = file('silencio.3gp', 'video/3gpp', box('moov', track('vide', 'avc1')));
  assert.equal(await prepare(silent, { type: 'video' }), silent);
});

test('Incompatible video requires explicit conversion and never silently changes the original', async () => {
  for (const metadata of [
    box('moov', track('vide', 'hvc1')), box('moov', track('vide', 'vp09')),
    box('moov', track('vide', 'avc1'), track('soun', 'mp4a'), track('soun', 'mp4a')),
    box('moov', track('vide', 'avc1'), track('soun', 'Opus')),
    Buffer.from('not a movie'),
  ]) {
    const input = file('cámara.mp4', 'video/mp4', metadata);
    await assert.rejects(prepare(input, { type: 'video' }), { code: 'VIDEO_INCOMPATIBLE' });
  }
});

test('Abort before conversion prevents all local worker and upload work', async () => {
  for (const type of ['audio', 'image', 'video', 'document']) {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(prepare(file('prueba', ''), { type, signal: controller.signal }), { name: 'AbortError' });
  }
});

test('Read audio from track headers, even with media data before the track table', async () => {
  const video = track('vide', 'avc1'), audio = track('soun', 'mp4a');
  const payload = box('mdat', Buffer.from('soun and mp4a can occur inside a silent frame'));
  const silent = file('sin-sonido.mp4', 'video/mp4', Buffer.concat([payload, box('moov', video)]));
  assert.equal(await hasAudioTrack(silent), false);
  assert.equal(await prepare(silent, { type: 'video', mute: true }), silent);
  const camera = file('toma.mov', 'video/quicktime', Buffer.concat([payload, box('moov', video, audio, audio)]));
  assert.equal(await hasAudioTrack(camera), true);
  const unsupported = file('toma.webm', 'video/webm');
  assert.equal(await hasAudioTrack(unsupported), null);
  await assert.rejects(prepare(unsupported, { type: 'video', mute: true }), { code: 'VIDEO_INCOMPATIBLE' });
  const hevc = file('toma.mp4', 'video/mp4', box('moov', track('vide', 'hvc1'), audio));
  assert.equal(await hasAudioTrack(hevc), true);
  await assert.rejects(prepare(hevc, { type: 'video', mute: true }), { code: 'VIDEO_INCOMPATIBLE' });
});

test('A cancelled read never authorizes muting, even for cached tracks', async () => {
  const input = file('video.mp4', 'video/mp4', box('moov', track('vide', 'avc1'), track('soun', 'mp4a')));
  const controller = new AbortController();
  const progress = hasAudioTrack(input, controller.signal);
  controller.abort();
  await assert.rejects(progress, { name: 'AbortError' });
  assert.equal(await hasAudioTrack(input), true);
  await assert.rejects(hasAudioTrack(input, controller.signal), { name: 'AbortError' });
  assert.equal(await prepare(input, { type: 'video' }), input);
});

test('Muting can remove unsupported audio tracks without requesting video conversion', async () => {
  const input = file('prueba.mov', 'video/quicktime',
    box('moov', track('vide', 'avc3'), track('soun', 'Opus'), track('soun', 'mp4a')));
  const controller = new AbortController();
  await assert.rejects(prepare(input, { type: 'video', mute: true, signal: controller.signal,
    onProgress: () => controller.abort() }), { name: 'AbortError' });
  await assert.rejects(prepare(input, { type: 'video', mute: false }), { code: 'VIDEO_INCOMPATIBLE' });
});
