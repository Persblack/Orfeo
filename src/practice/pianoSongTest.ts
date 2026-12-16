import { readFileSync } from 'node:fs'
import { Midi } from '@tonejs/midi'
import type { ParsedMidi } from '../types'
import { useStore } from '../store'
import { useMidiSettings } from '../store/midiSettings'
import { parseMidiBuffer } from '../utils/midiParser'
import { fileBytes, prepareSong } from '../utils/prepareSong'
import { readMidi } from '../utils/midiBytes'
import { fingerMeta } from '../utils/fingering'
import { handsPlayable } from './songCheck'
import { openPianoBase64, pianoSong, pianoSongPractice } from './pianoSong'
import { enterPractice, leavePractice, practiceGate, usePractice } from './practiceMode'
import { expectedNotes } from './listen'

type Part = { name: string; program: number; channel?: number; notes: [midi: number, beat: number, beats?: number][] }
const PPQ = 480
function song(parts: Part[], meta: any[] = []): ParsedMidi {
  const m = new Midi()
  m.header.tempos.push({ ticks: 0, bpm: 120 }); m.header.timeSignatures.push({ ticks: 0, timeSignature: [4, 4] }); m.header.update()
  ;(m.header as any).meta = meta
  parts.forEach((p, i) => {
    const t = m.addTrack(); t.name = p.name; t.channel = p.channel ?? i; t.instrument.number = p.program
    for (const [midi, beat, beats = 0.9] of p.notes) t.addNote({ midi, ticks: beat * PPQ, durationTicks: beats * PPQ, velocity: 0.7 })
  })
  const a = m.toArray()
  return parseMidiBuffer(a.buffer.slice(a.byteOffset, a.byteOffset + a.byteLength) as ArrayBuffer, 'x.mid', 'C:/x.mid')
}
const beats = (n: number, f: (i: number) => [number, number, number?]): Part['notes'] => Array.from({ length: n }, (_, i) => f(i))
const names = (m: ParsedMidi | null) => m?.tracks.map(t => t.name).join(' + ')
const keys = (m: ParsedMidi, hand: string) => (m.tracks.find(t => t.name.includes(hand))?.notes ?? []).map(n => n.midi)

export function runPianoSongTest(): number {
  console.group('[pianoSong] self-check')
  let pass = 0, fail = 0
  const check = (c: boolean, m: string) => { c ? pass++ : (fail++, console.error('FAIL:', m)) }

  const right = beats(64, i => [72 + [0, 2, 4, 5][i % 4], i]), left = beats(64, i => [48 + [0, 7][i % 2], i])
  const drums: Part = { name: 'Drums', program: 0, channel: 9, notes: beats(64, i => [36, i]) }

  // a piano and its band: the piano as written, the band gone
  const band = song([{ name: 'Strings', program: 48, notes: beats(64, i => [60, i]) }, { name: 'Right', program: 0, notes: right }, { name: 'Left', program: 0, notes: left }, drums])
  const p = pianoSong(band)!
  check(names(p) === 'Piano Right Hand + Piano Left Hand', `two piano tracks only, got ${names(p)}`)
  check(p.tracks.every(t => t.program === 0 && !t.isDrum), 'all on the piano sound')
  check(keys(p, 'Right').join() === right.map(n => n[0]).join() && keys(p, 'Left').join() === left.map(n => n[0]).join(), 'every note as written, in its hand')
  check(pianoSongPractice(p)?.state === 'ready', 'ready to practise, nothing to approve')
  check(pianoSongPractice(band) === null, 'a song opened with its band is read as before')

  // no piano, two accordions (Tiersen): they are the piano part
  const acc = pianoSong(song([{ name: 'Accordion', program: 21, notes: right }, { name: 'Accordion 2', program: 21, notes: left }, { name: 'Lead', program: 80, notes: beats(64, i => [90, i]) }]))!
  check(acc.noteCount === 128 && !acc.tracks.some(t => t.notes.some(n => n.midi === 90)), 'the accordions, without the lead')

  // the same key in both parts at once is asked for once
  const twice = pianoSong(song([{ name: 'Piano 1', program: 0, notes: right }, { name: 'Piano 2', program: 0, notes: [...left, ...right] }]))!
  check(twice.noteCount === 128, `doubled keys once, got ${twice.noteCount}`)

  // the Amelie theme: two unnamed tracks, the left hand's figure all through, and a tune that
  // dips into it for a while. The hands stay the file's own, every note of both
  const figure = beats(400, i => [[52, 59, 55, 59][i % 4], i / 2, 0.45]), thumb = beats(200, i => [64, i, 0.45])
  const tune2 = beats(160, i => [i < 148 ? 72 + (i % 5) : 55, i])
  const amelie = pianoSong(song([{ name: '', program: 0, channel: 0, notes: tune2 }, { name: '', program: 0, channel: 2, notes: [...figure, ...thumb] }]))!
  check(keys(amelie, 'Left').length === 600 && keys(amelie, 'Right').length === 160, `each hand keeps all its notes, got ${keys(amelie, 'Left').length} left, ${keys(amelie, 'Right').length} right`)
  const both = amelie.tracks[0].notes.filter(n => amelie.tracks[1].notes.some(x => x.midi === n.midi && x.time === n.time)).length
  check(both === 6, `with the keys both hands strike together, got ${both}`)
  useMidiSettings.setState({ devices: [{ key: 'k', name: 'Keys', connected: true, portIds: ['p'] }] })
  useStore.setState({ pianoOnly: true, practiceModeEnabled: true, noteEditorActive: false })
  useStore.getState().setMidi(parseMidiBuffer(amelie._fileRaw!, 'Amelie.mid', 'C:/Amelie.mid'))
  enterPractice()
  const asks = (hand: 'L' | 'R' | 'B') => { usePractice.setState({ hand }); return expectedNotes().length }
  check(asks('L') === 600 && asks('R') === 160, 'one hand practised: asked for all of it')
  check(asks('B') === 760 - both, 'both hands: a shared key is one press')
  leavePractice()
  useStore.setState({ pianoOnly: false }); useStore.getState().setMidi(null); useMidiSettings.setState({ devices: [] })

  // no keyboard at all: made from the instruments, for two hands
  const strings = pianoSong(song([{ name: 'Violin', program: 40, notes: right }, { name: 'Viola', program: 41, notes: beats(32, i => [60 + (i % 3), i * 2]) }, { name: 'Cello', program: 42, notes: left }, drums]))!
  check(names(strings) === 'Piano Right Hand + Piano Left Hand', 'strings become a piano part')
  check(right.every(([k, b]) => strings.tracks[0].notes.some(n => n.midi === k && Math.abs(n.time - b / 2) < 0.02)), 'with the tune complete in the right hand')
  check(handsPlayable(strings.tracks.flatMap((t, i) => t.notes.map(n => ({ midi: n.midi, time: n.time, duration: n.duration, hand: i ? 'L' as const : 'R' as const })))).bad === 0, 'and hands that can play it')

  // one hand only, and nothing at all
  const tune = pianoSong(song([{ name: 'Right Hand', program: 0, notes: right }]))!
  check(tune.noteCount === 64 && !!pianoSongPractice(tune), 'a tune alone can be practised')
  check(pianoSong(song([drums])) === null, 'drums only: left as it is')

  // your own fingering stays on its notes
  const fingered = pianoSong(song([{ name: 'Piano Right Hand', program: 0, notes: right }, { name: 'Piano Left Hand', program: 0, notes: left }], [fingerMeta(0, right.map((_, i) => ({ finger: (i % 4) + 1 })))]))!
  check((fingered.tracks[0].notes as any[]).every((n, i) => n.finger === (i % 4) + 1), 'fingers kept')

  // a saved piano version opens the same again
  const again = pianoSong(parseMidiBuffer(p._raw!, 'x_ORFEO_v1.mid', 'C:/x_ORFEO_v1.mid'))!
  check(JSON.stringify(again.tracks.map(t => t.notes.map(n => [n.midi, +n.time.toFixed(3)]))) === JSON.stringify(p.tracks.map(t => t.notes.map(n => [n.midi, +n.time.toFixed(3)]))), 'saved and opened again: the same notes')

  // through the store: known by the file's bytes, off = the whole band, a lead-in cut keeps the piano
  const raw = band._raw!
  check(fileBytes(prepareSong(parseMidiBuffer(raw, 'x.mid'), { skip: false, keepCountIn: true, correction: null, pianoOnly: true })) === raw, 'the song is still known by its file')
  check(prepareSong(parseMidiBuffer(raw, 'x.mid'), { skip: false, keepCountIn: true, correction: null }).tracks.length === 4, 'off: every track')
  const late = song([{ name: 'Strings', program: 48, notes: beats(8, i => [60, i + 16]) }, { name: 'Piano', program: 0, notes: right.map(([k, b]) => [k, b + 16]) }])
  const cut = prepareSong(parseMidiBuffer(late._raw!, 'x.mid'), { skip: true, keepCountIn: true, correction: null, pianoOnly: true })
  check((cut._leadTick ?? 0) > 0 && !!pianoSongPractice(cut) && fileBytes(cut) === late._raw, 'empty bars skipped: still the piano version')
  // saves by track number start from what is open, with its empty bars, not from the file's other tracks
  check(openPianoBase64(band) === undefined, 'the whole band open: saves read the file')
  const saved = readMidi(new Uint8Array(Buffer.from(openPianoBase64(cut)!, 'base64')))
  check(saved.tracks.length === 1 && saved.tracks[0].notes[0].ticks === 16 * PPQ, 'saves start from the piano version, lead-in kept')

  // practice mode opens it at once
  useMidiSettings.setState({ devices: [{ key: 'k', name: 'Keys', connected: true, portIds: ['p'] }] })
  useStore.setState({ pianoOnly: true, practiceModeEnabled: true, noteEditorActive: false })
  const b = readFileSync('public/Demo/Vivaldi - Summer (Presto).mid')
  useStore.getState().setMidi(parseMidiBuffer(b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer, 'Vivaldi.mid', 'C:/Vivaldi.mid'))
  const gate = practiceGate()
  check(gate.ok && Object.values(gate.hands).sort().join() === 'L,R', `five string parts: both hands, ready (${JSON.stringify(gate)})`)
  useStore.setState({ pianoOnly: false }); useStore.getState().setMidi(null); useMidiSettings.setState({ devices: [] })

  console.log(`${pass} passed, ${fail} failed`)
  console.groupEnd()
  return fail
}
