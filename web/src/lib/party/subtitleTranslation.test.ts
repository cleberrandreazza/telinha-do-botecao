import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addSpan, cleanCue, coveredUntil, firstHole, looksEnglish, nextChunk, parseTimedText, pickEnglishTrack, pickReferenceTrack, placeUnit, planUnits, shouldPublish, splitByWeight, splitSentences, toSrt, unlabelledTracks, type EmbeddedSubtitleTrack, wrapLines } from './subtitleTranslation.ts';

const track = (partial: Partial<EmbeddedSubtitleTrack> & { number: number }): EmbeddedSubtitleTrack => ({
  lang: 'eng', name: '', codec: 'S_TEXT/UTF8', text: true, forced: false, hearing_impaired: false, indexed: 1000, ...partial,
});
const cue = (start: number, end: number, text: string) => ({ start, end, text });

test('ingles: prefere a comum a SDH e ignora forcada, comentario, imagem e a curta demais', () => {
  const tracks = [
    track({ number: 1, forced: true }), track({ number: 2, name: 'Director Commentary' }), track({ number: 3, text: false, codec: 'S_HDMV/PGS' }),
    track({ number: 4, indexed: 40 }), track({ number: 5, name: 'SDH', indexed: 1900 }), track({ number: 6 }), track({ number: 7, lang: 'pt-BR' }),
  ];
  assert.equal(pickEnglishTrack(tracks)?.number, 6);
  assert.equal(pickEnglishTrack(tracks.slice(0, 5))?.number, 5);
  assert.equal(pickEnglishTrack([track({ number: 1, lang: 'en-US' })])?.number, 1);
  assert.equal(pickEnglishTrack([track({ number: 1, lang: 'rus' })]), null);
});

test('faixa sem idioma vai para a conferencia e a de imagem serve de referencia de tempo', () => {
  const tracks = [track({ number: 1, lang: 'und', indexed: 900 }), track({ number: 2, lang: 'eng', text: false, indexed: 1200 })];
  assert.deepEqual(unlabelledTracks(tracks).map((item) => item.number), [1]);
  assert.equal(pickReferenceTrack(tracks)?.number, 2);
  assert.equal(pickReferenceTrack([track({ number: 1, indexed: 20 })]), null);
});

test('reconhece ingles pelo texto e nao chuta com poucas palavras', () => {
  assert.equal(looksEnglish(['Come with me.']), null);
  const english = "I know what you want and it is not in this house. Do you have the money that we need? No, I don't. He was with me and she was not. That is what I know, and you are not going to like it.";
  const spanish = 'No sé qué quieres pero no está en esta casa. ¿Tienes el dinero que necesitamos? No, no lo tengo. Él estaba conmigo y ella no estaba. Eso es lo que sé y no te va a gustar nada, amigo mío.';
  assert.equal(looksEnglish([english]), true);
  assert.equal(looksEnglish([spanish, spanish]), false);
});

test('limpa marcacao, sons e nome de quem fala, e separa duas pessoas', () => {
  assert.deepEqual(cleanCue('<i>MAN: Hi, baby.</i>\\NYeah, it\'s me.'), ["Hi, baby. Yeah, it's me."]);
  assert.deepEqual(cleanCue('- Sarah Connor?\n- Yes?'), ['Sarah Connor?', 'Yes?']);
  assert.deepEqual(cleanCue('{\\an8}[wind blowing]'), []);
  assert.deepEqual(cleanCue('(DOG BARKING)'), []);
  assert.deepEqual(cleanCue('♪ In love again ♪'), ['♪ In love again ♪']);
  assert.deepEqual(cleanCue('Subtitles by explosiveskull'), []);
  assert.deepEqual(cleanCue('LOS ANGELES POLICE'), ['Los angeles police']);
  assert.deepEqual(cleanCue('At 10:30, okay?'), ['At 10:30, okay?']);
});

test('separa frases sem quebrar em abreviacao', () => {
  assert.deepEqual(splitSentences('Dr. Silberman is here. Come in.'), ['Dr. Silberman is here.', 'Come in.']);
  assert.deepEqual(splitSentences('What? No!'), ['What?', 'No!']);
  assert.deepEqual(splitSentences('Wait... what is it?'), ['Wait... what is it?']);
});

test('frase que atravessa duas legendas e traduzida junto e volta para os dois horarios', () => {
  const { units } = planUnits([
    cue(1, 3, 'Just touch the trigger, and you put the red dot'), cue(3.1, 5, 'where you want the bullet to go.'), cue(6, 7, 'Anything else?'),
  ]);
  assert.equal(units.length, 2);
  assert.deepEqual(units[0]!.sentences, ['Just touch the trigger, and you put the red dot where you want the bullet to go.']);
  const placed = placeUnit(units[0]!, ['Basta tocar no gatilho e colocar o ponto vermelho onde quer que a bala vá.']);
  assert.deepEqual(placed.map((item) => [item.start, item.end]), [[1, 3], [3.1, 5]]);
  assert.equal(placed.map((item) => item.text.replace('\n', ' ')).join(' '), 'Basta tocar no gatilho e colocar o ponto vermelho onde quer que a bala vá.');
});

test('nao junta falas distantes, de pessoas diferentes ou com frase terminada', () => {
  assert.equal(planUnits([cue(1, 2, 'I was going'), cue(9, 10, 'to say something.')]).units.length, 2);
  assert.equal(planUnits([cue(1, 2, 'Go.'), cue(2, 3, 'now you see.')]).units.length, 2);
  assert.equal(planUnits([cue(1, 2, '- Go\n- Where'), cue(2, 3, 'over there.')]).units.length, 2);
});

test('avisa quando a ultima frase pode continuar na proxima legenda', () => {
  assert.equal(planUnits([cue(1, 2, 'You put the red dot')]).open, true);
  assert.equal(planUnits([cue(1, 2, 'Done.')]).open, false);
});

test('duas pessoas na mesma legenda continuam em duas linhas', () => {
  const { units } = planUnits([cue(1, 2, '- Like a robot?\n- Not a robot. A cyborg.')]);
  assert.deepEqual(units[0]!.sentences, ['Like a robot?', 'Not a robot.', 'A cyborg.']);
  assert.equal(placeUnit(units[0]!, ['Como um robô?', 'Não um robô.', 'Um ciborgue.'])[0]!.text, '- Como um robô?\n- Não um robô. Um ciborgue.');
});

test('traducao vazia mostra o original', () => {
  const { units } = planUnits([cue(1, 2, 'Okay.')]);
  assert.equal(placeUnit(units[0]!, [' ⁇ '])[0]!.text, 'Okay.');
});

test('divide sem perder palavra, mesmo com menos palavras que legendas', () => {
  assert.equal(splitByWeight('um dois tres quatro', [1, 1]).join(' '), 'um dois tres quatro');
  const few = splitByWeight('sim', [5, 5, 5]);
  assert.equal(few.length, 3);
  assert.equal(few.filter(Boolean).join(' '), 'sim');
});

test('srt vai e volta', () => {
  const cues = [cue(3661.5, 3663, 'Olá\nmundo'), cue(1, 2.25, 'Oi')];
  assert.deepEqual(parseTimedText(toSrt(cues)), [cues[1], cues[0]]);
  assert.deepEqual(parseTimedText('WEBVTT\n\n00:01.000 --> 00:02.500 line:80%\nHello'), [cue(1, 2.5, 'Hello')]);
});

test('trechos traduzidos se juntam', () => {
  assert.deepEqual(addSpan(addSpan([[0, 10]], 20, 30), 10, 20), [[0, 30]]);
  assert.equal(coveredUntil([[0, 30]], 12), 30);
  assert.equal(coveredUntil([[0, 30]], 40), 40);
});

test('proximo trecho comeca onde se esta e nao passa do que foi baixado', () => {
  assert.deepEqual(nextChunk([], 0, 30, 6000), [0, 30]);
  assert.deepEqual(nextChunk([], 100, 500, 6000), [92, 152]);
  assert.deepEqual(nextChunk([[92, 152]], 100, 500, 6000), [152, 212]);
  // Pulou para frente: traduz ali primeiro. Voltou: o que ja foi feito nao repete.
  assert.deepEqual(nextChunk([[0, 200]], 3000, 3100, 6000), [2992, 3052]);
  assert.deepEqual(nextChunk([[0, 40], [60, 200]], 30, 300, 6000), [40, 60]);
  assert.equal(nextChunk([[0, 100]], 10, 100, 6000), null);
  // Pouca coisa nova e longe da hora: espera juntar.
  assert.equal(nextChunk([[0, 100]], 10, 105, 6000), null);
  assert.deepEqual(nextChunk([[0, 5990]], 5900, 6000, 6000), [5990, 6000]);
});

test('so troca a legenda no player quando a de la esta acabando', () => {
  assert.equal(shouldPublish([], [[0, 30]], 0, 6000), true);
  assert.equal(shouldPublish([[0, 100]], [[0, 160]], 10, 6000), false);
  assert.equal(shouldPublish([[0, 100]], [[0, 160]], 70, 6000), true);
  assert.equal(shouldPublish([[0, 100]], [[0, 6000]], 10, 6000), true);
  assert.equal(shouldPublish([[0, 100]], [[0, 100]], 95, 6000), false);
});

test('legenda inteira: depois do que vem pela frente, preenche o que ficou para tras', () => {
  assert.deepEqual(firstHole([[92, 6000]], 6000), [0, 60]);
  assert.deepEqual(firstHole([[0, 60], [92, 6000]], 6000), [60, 92]);
  assert.equal(firstHole([[0, 6000]], 6000), null);
});

test('texto enorme nao trava a reparticao das falas', () => {
  const text = Array.from({ length: 30_000 }, (_, index) => `palavra${index}`).join(' ');
  const started = performance.now();
  assert.equal(splitByWeight(text, [1, 1, 1, 1]).join(' '), text);
  assert.equal(wrapLines(text).replace('\n', ' '), text);
  assert.ok(performance.now() - started < 3_000);
});

test('tempo nao finito vira zero no SRT', () => {
  assert.ok(!/NaN|Infinity/.test(toSrt([{ start: Number.POSITIVE_INFINITY, end: Number.NaN, text: 'oi' }])));
});
