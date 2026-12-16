import { create } from 'zustand'
import { useStore } from '../store'
import { FINGER_VERSION } from '../utils/fingering'
import { suggestFingering } from './suggestFingering'
import { currentSongPractice } from './practiceMode'
import { handColouredTracks } from '../utils/handColouredTracks'

// ── Suggested fingering on the song (Settings › Practice › Fingering) ───────
// On by default. When on, each hand of the piano part gets a suggested
// finger for every note you haven't fingered yourself (practice/
// suggestFingering.ts), kept on the note as `fingerHint`, never saved into the
// file. Wherever fingering shows (the notes, the keyboard, the score, a lighted keyboard
// that lights per finger), your own number wins and a suggestion is drawn so
// you can tell it's one. Worked out again when the song, its hands, your own
// fingering or the hand size change.

type HNote = { midi: number; time: number; duration: number; hand?: 'L' | 'R'; finger?: number; fingerHint?: number }

/** Bumped when the suggestions change, so whatever shows them redraws */
export const useFingerHints = create<{ v: number }>(() => ({ v: 0 }))

/** The finger to show for a note: your own, else a suggestion when they're on */
export function shownFinger(n: { finger?: number; fingerHint?: number }, hintsOn = useStore.getState().fingerHints): { finger: number; suggested: boolean } | null {
  if (n.finger) return { finger: n.finger, suggested: false }
  if (hintsOn && n.fingerHint) return { finger: n.fingerHint, suggested: true }
  return null
}

let lastKey = ''
let lastMidi: unknown = null   // the same song opened again comes with new notes
function update() {
  const s = useStore.getState()
  // the practice part's hands; outside practice mode, the hand tracks of a song
  // ready for practice, or else the piano you'd play
  let parts = s.tracks.filter(t => t.practicePart && t.practiceHand).map(ts => ({ index: ts.index, hand: ts.practiceHand! }))
  const sp = s.fingerHints ? currentSongPractice() : null
  // a track is one hand only in a song ready for practice; in any other, each note says its own
  const oneHandTracks = sp?.state === 'ready' || sp?.state === 'check' || sp?.state === 'one-hand'
  if (!parts.length && s.fingerHints) {
    if (sp?.state === 'ready' || sp?.state === 'check') parts = [{ index: sp.left, hand: 'L' }, { index: sp.right, hand: 'R' }]
    else if (sp?.state === 'one-hand') parts = [{ index: sp.track, hand: sp.hand }]
    else parts = [...handColouredTracks(s.midi, s.tracks)].map(index => ({ index, hand: 'R' }))
  }
  const hands: Record<'L' | 'R', HNote[]> = { L: [], R: [] }
  for (const p of parts) for (const n of (s.midi?.tracks.find(t => t.index === p.index)?.notes ?? []) as HNote[]) hands[oneHandTracks ? p.hand : n.hand ?? p.hand].push(n)
  // transposed, you play other keys (other black keys): fingered as you play it
  const shift = s.detectedKey?.transpose ?? 0
  const songKey = s.detectedKey ? { tonic: (((s.detectedKey.semitone + shift) % 12) + 12) % 12, minor: s.detectedKey.isMinor } : undefined   // for the scale tables
  const key = [s.fingerHints, s.handSize, FINGER_VERSION.n, songKey ? `${songKey.tonic}${songKey.minor}` : '', shift, s.midi ? (s.midi as any)._filePath ?? s.midi.fileName : '',
    ...parts.map(p => `${p.index}${p.hand}`), ...(['L', 'R'] as const).map(h => hands[h].map(n => `${n.midi}@${n.time}`).join())].join('|')
  if (key === lastKey && s.midi === lastMidi) return
  lastKey = key; lastMidi = s.midi
  for (const tr of s.midi?.tracks ?? []) for (const n of tr.notes as HNote[]) delete n.fingerHint
  if (s.fingerHints) for (const hand of ['L', 'R'] as const) {
    const notes = hands[hand]
    const hint = suggestFingering(notes.map(n => ({ midi: n.midi + shift, time: n.time, dur: n.duration, finger: n.finger })), hand, s.handSize, songKey)
    notes.forEach((n, i) => { if (!n.finger && hint[i]) n.fingerHint = hint[i] })
  }
  useFingerHints.setState(h => ({ v: h.v + 1 }))
}

useStore.subscribe((s, prev) => {
  if (s.fingerHints !== prev.fingerHints || s.handSize !== prev.handSize || s.midi !== prev.midi || s.tracks !== prev.tracks || s.detectedKey !== prev.detectedKey) update()
})
update()
