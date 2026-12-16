import { useStore } from '../store'
import type { ParsedMidi, ParsedNote, TrackState } from '../types'
import './fingerHints'

type HNote = ParsedNote & { finger?: number; fingerHint?: number }
const C = [60, 62, 64, 65, 67, 69, 71, 72]
const seq = (midis: number[], hand: 'L' | 'R'): HNote[] =>
  midis.map((midi, i) => ({ midi, time: i * 0.25, duration: 0.2, velocity: 0.7, trackIndex: 0, hand } as HNote))
const piano = (index: number): TrackState => ({
  index, name: 'Piano', gmName: 'Piano', trackName: 'Piano', program: 0, group: 'piano', isDrum: false, color: '#888', colorSource: 'default',
  muted: false, solo: false, visible: true, showOnKeyboard: true, volume: 100, pan: 64, chorus: 0, reverb: 0,
})
const open = (fileName: string, tracks: HNote[][]) => useStore.setState({
  midi: { fileName, duration: 10, tracks: tracks.map((notes, index) => ({ index, group: 'piano', notes })) } as unknown as ParsedMidi,
  tracks: tracks.map((_, i) => piano(i)),
})
const hints = (ns: HNote[]) => ns.map(n => n.fingerHint ?? '-').join(' ')

export function runFingerHintsTest(): number {
  console.group('[finger hints] self-check')
  let pass = 0, fail = 0
  const check = (c: boolean, m: string) => { c ? pass++ : (fail++, console.error('FAIL:', m)) }

  check(useStore.getState().fingerHints, 'suggested fingering is on from the start')

  // an ordinary piano file: both hands in one track, each fingered as its own hand
  const right = seq(C, 'R'), left = seq(C.map(m => m - 12), 'L')
  open('One track.mid', [[...right, ...left].sort((a, b) => a.time - b.time)])
  check(hints(right) === '1 2 3 1 2 3 4 5', `one track, right hand: ${hints(right)}`)
  check(hints(left) === '5 4 3 2 1 3 2 1', `one track, left hand: ${hints(left)}`)

  // a hand changed: worked out again as the other hand
  for (const n of left) n.hand = 'R'
  for (const n of right) n.hand = 'L'
  useStore.setState({ tracks: [...useStore.getState().tracks] })
  check(hints(left) === '1 2 3 1 2 3 4 5', `hands swapped: ${hints(left)}`)

  // the same song opened again: new notes, fingered again
  const again = seq(C, 'R'), twice = seq(C, 'R')
  open('Again.mid', [again])
  open('Again.mid', [twice])
  check(hints(twice) === '1 2 3 1 2 3 4 5', `the same song opened again: ${hints(twice)}`)

  // your own number wins, and switching the suggestions off clears them
  const mine = seq(C, 'R')
  mine[0].finger = 2
  open('Mine.mid', [mine])
  check(mine[0].fingerHint === undefined && mine[1].fingerHint !== undefined, 'your own number gets no suggestion')
  useStore.setState({ fingerHints: false })
  check(mine.every(n => n.fingerHint === undefined), 'off: no suggestions left')
  useStore.setState({ fingerHints: true })

  console.log(`finger hints: ${pass} passed, ${fail} failed`)
  console.groupEnd()
  return fail
}
