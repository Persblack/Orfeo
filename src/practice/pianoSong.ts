// ── Piano only: every song as the piano part you play, and nothing else ──────
// With the switch on (Settings › Playback), a song opens as two tracks, Piano
// Right Hand and Piano Left Hand: its own piano part as written; with no piano,
// its accordion or organ part; with neither, a piano part made from all its
// instruments (arranger.ts). Everything else is left out, not muted. Built into the song's
// bytes, so the piano roll, the sound, practice mode and exports all have the
// same two tracks. The file on disk is never touched (_fileRaw keeps it).
import { Midi } from '@tonejs/midi'
import type { ParsedMidi, ParsedNote, ParsedTrack } from '../types'
import { arrange, tidy } from './arranger'
import { fingerMeta } from '../utils/fingering'
import { setHandsApproved, setHandsUnchecked } from '../utils/handMetadata'
import { HAND_ASSIGN_GROUPS } from '../utils/keyboardGroups'
import { midiBytes, readMidi } from '../utils/midiBytes'
import { parseMidiBuffer } from '../utils/midiParser'
import { assignHands, type HandAssignOptions } from '../utils/handAssignment'
import { isPracticePiano, MAX_PRACTICE_PIANOS, MIN_PRACTICE_NOTES, nameHand, ownHandPair, trackHand, type SongPractice } from '../utils/practiceReadiness'
import { songCheckOf } from './songCheckOf'

type HandNote = { midi: number; time: number; duration: number; velocity: number; hand: 'L' | 'R'; finger?: number }
/** the same key struck again faster than this is a doubled note, not a repeat (songCheck.ts › TOO_FAST) */
const DOUBLED = 0.06

/** more presses a second than this in one hand: too busy to be a piano part made from several tracks */
const BUSY = 6
/** a track whose notes (any octave) are this much in the others only doubles them */
const COPY = 0.9

/** The tracks that are the song's keyboard part; none: the song has no such part */
function keyboardPart(m: ParsedMidi): ParsedTrack[] {
  const sounding = m.tracks.filter(t => !t.isDrum && t.notes.length > 0)
  for (const isPart of [isPracticePiano, (t: ParsedTrack) => HAND_ASSIGN_GROUPS.has(t.group ?? '')]) {
    const part = sounding.filter(isPart)
    const enough = part.reduce((n, t) => n + t.notes.length, 0) >= MIN_PRACTICE_NOTES
    if (!part.length || (!enough && part.length < sounding.length)) continue
    // one left hand and one right hand among them: that's the piano, the rest plays along
    const named = part.map(t => [nameHand(t as any), t] as const)
    const lefts = named.filter(([h]) => h === 'L'), rights = named.filter(([h]) => h === 'R')
    return lefts.length === 1 && rights.length === 1 ? [lefts[0][1], rights[0][1]] : part
  }
  return []
}

/** Several tracks without those that only double the others */
function withoutCopies(tracks: ParsedTrack[]): ParsedTrack[] {
  const slot = (midi: number, time: number) => `${midi % 12}:${Math.round(time / 0.06)}`
  const sets = new Map(tracks.map(t => [t, new Set(t.notes.map(n => slot(n.midi, n.time)))]))
  let kept = tracks
  for (const t of [...tracks].reverse()) {
    const others = kept.filter(o => o !== t).map(o => sets.get(o)!)
    const doubled = t.notes.filter(n => others.some(s => [-0.06, 0, 0.06].some(d => s.has(slot(n.midi, n.time + d))))).length
    if (doubled / t.notes.length >= COPY) kept = kept.filter(o => o !== t)
  }
  return kept
}

/** Several tracks as one piano part two hands can play: the tune on top, the
 *  rest thinned under it (arranger.ts). Too busy that way: only the song's main
 *  keyboard tracks, or the tune, the bass and the chords of its band. */
function fromSeveral(m: ParsedMidi, tracks: ParsedTrack[], keyboards: boolean, options: HandAssignOptions): HandNote[] {
  const asTracks = (ts: ParsedTrack[]) => ts.map(t => ({ index: t.index, isDrum: !!t.isDrum, program: t.program, notes: t.notes, name: t.name ?? '', group: t.group ?? '' })) as any[]
  const all = tracks.flatMap(t => t.notes.map(n => ({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity, track: t.index }))).sort((a, b) => a.time - b.time || a.midi - b.midi)
  const full = arrange(asTracks(tracks), { duration: m.duration, mode: 'tune', piano: { tracks: tracks.map(t => t.index), notes: assignHands(all, options).assignments.map(a => ({ ...a.note, hand: a.hand })) } }).notes
  const presses = (h: 'L' | 'R') => new Set(full.filter(n => n.hand === h).map(n => Math.round(n.time * 30))).size
  if (Math.max(presses('L'), presses('R')) <= BUSY * m.duration) return full
  const main = keyboards ? songCheckOf(asTracks(tracks), m._stavePairs ?? [], options, (m as any)._source).pianos : []
  const simple = main.length ? handNotes(m, tracks.filter(t => main.includes(t.index)), options) : arrange(asTracks(m.tracks), { duration: m.duration, mode: 'tune' }).notes
  return simple.some(n => n.hand === 'L') && simple.some(n => n.hand === 'R') ? simple : full
}

function handNotes(m: ParsedMidi, part: ParsedTrack[], options: HandAssignOptions): HandNote[] {
  const note = (n: ParsedNote, hand: 'L' | 'R'): HandNote => ({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity, hand, ...((n as any).finger ? { finger: (n as any).finger } : {}) })
  // the file's own two hands, or one track whose hands are read already
  const own = ownHandPair(part as any, m._stavePairs ?? [])
  if (own) return part.flatMap(t => t.index === own.left || t.index === own.right ? t.notes.map(n => note(n, t.index === own.left ? 'L' : 'R')) : [])
  const hands = part.map(t => trackHand(t as any))
  if (part.length === 2 && m._handsApproved && hands[0] && hands[1] && hands[0] !== hands[1]) return part.flatMap((t, i) => t.notes.map(n => note(n, hands[i]!)))
  if (part.length === 1 && part[0].notes.every(n => n.hand)) return part[0].notes.map(n => note(n, n.hand!))
  // otherwise read across the whole part, as if it were one piano; hands you set stay
  const all = part.flatMap(t => t.notes).sort((a, b) => a.time - b.time || a.midi - b.midi)
  const read = assignHands(all.filter(n => n.handSource !== 'manual').map(n => ({ midi: n.midi, time: n.time, duration: n.duration, src: n })), options)
  return [...all.filter(n => n.handSource === 'manual').map(n => note(n, n.hand ?? 'R')), ...read.assignments.map(a => note(a.note.src, a.hand))]
}

/** The song as its piano part alone, or null when it has nothing to play (drums only) */
export function pianoSong(m: ParsedMidi, options: HandAssignOptions = {}): ParsedMidi | null {
  const raw = m._raw
  if (!raw) return null
  const keyboards = keyboardPart(m)
  const pool = keyboards.length ? keyboards : m.tracks.filter(t => !t.isDrum && t.notes.length > 0)
  const part = pool.length > MAX_PRACTICE_PIANOS ? withoutCopies(pool) : pool
  let notes: HandNote[] = keyboards.length && part.length <= MAX_PRACTICE_PIANOS ? handNotes(m, part, options) : fromSeveral(m, part, keyboards.length > 0, options)
  // a key doubled by two parts is asked for once, and let go before it's struck again
  const all = (notes as any[]).filter(n => n.midi >= 21 && n.midi <= 108).map(n => ({ part: 'piano' as const, from: 0, ...n }))
  const once = tidy(all, DOUBLED)
  // a key both hands strike together stays in both, so each hand is whole when practised
  // alone (played together, it's asked for once: listen.ts)
  const other = new Map(once.map(n => [`${n.midi}:${n.hand}:${Math.round(n.time / DOUBLED)}`, n]))
  const kept = new Set(once)
  notes = [...once, ...all.filter(n => !kept.has(n)).flatMap(n => {
    const k = [-1, 0, 1].map(d => other.get(`${n.midi}:${n.hand === 'L' ? 'R' : 'L'}:${Math.round(n.time / DOUBLED) + d}`)).find(x => x && Math.abs(x.time - n.time) < DOUBLED)
    return k ? [{ ...n, time: k.time, duration: k.duration }] : []
  })].sort((a, b) => a.time - b.time || a.midi - b.midi)
  if (!notes.length) return null

  const src = readMidi(new Uint8Array(raw))
  const out = new Midi()
  out.fromJSON({ header: src.header.toJSON(), tracks: [] })
  let meta: any[] = out.header.meta.filter(x => !String(x.text ?? '').startsWith('ORFEO_'))
  // the pedal of the part you play (the track that uses it most)
  const pedal = part.map(t => ((src.tracks.filter(x => x.notes.length)[t.index]?.controlChanges as any)?.[64] ?? []) as { time: number; value: number }[]).sort((a, b) => b.length - a.length)[0] ?? []
  for (const [name, hand] of [['Piano Right Hand', 'R'], ['Piano Left Hand', 'L']] as const) {
    const mine = notes.filter(n => n.hand === hand)
    if (!mine.length) continue
    const t = out.addTrack()
    t.name = name; t.channel = 0; t.instrument.number = 0
    for (const n of mine) t.addNote({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity })
    if (out.tracks.length === 1) for (const c of pedal) t.addCC({ number: 64, time: c.time, value: c.value })
    // the fingering kept in the file goes along
    const fingers = new Map(mine.filter(n => (n as HandNote).finger).map(n => [`${n.midi}:${Math.round(out.header.secondsToTicks(n.time))}`, (n as HandNote).finger]))
    if (fingers.size) {
      const fm = fingerMeta(out.tracks.length - 1, t.notes.map(n => ({ midi: n.midi, finger: fingers.get(`${n.midi}:${n.ticks}`), fingerSource: 'manual' })) as any)
      if (fm) meta.push(fm)
    }
  }
  meta = setHandsApproved(setHandsUnchecked(meta, false), true)
  ;(out.header as any).meta = meta
  const u8 = midiBytes(out)
  const song = parseMidiBuffer(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer, m.fileName, (m as any)._filePath ?? '')
  song._fileRaw = raw
  return song
}

/** A song opened as its piano part is ready to play as it is: no check, no approval */
export function pianoSongPractice(m: ParsedMidi): SongPractice | null {
  if (!m._fileRaw) return null
  const index = (h: 'L' | 'R') => m.tracks.find(t => trackHand({ name: t.name, notes: [] }) === h)?.index
  const left = index('L'), right = index('R')
  if (left !== undefined && right !== undefined) return { state: 'ready', left, right }
  return left !== undefined ? { state: 'one-hand', track: left, hand: 'L' } : { state: 'one-hand', track: right!, hand: 'R' }
}

/** For saves that start from the file on disk by track number: the piano
 *  version instead, when that is what's open (its tracks are other tracks) */
export function openPianoBase64(m: ParsedMidi | null | undefined): string | undefined {
  if (!m?._fileRaw) return undefined
  let s = ''
  for (const b of new Uint8Array((m._origRaw ?? m._unmovedRaw ?? m._raw)!)) s += String.fromCharCode(b)
  return btoa(s)
}
