import { useStore } from '../store'
import { rangeOf, viewOfRange, isPortableSize, foldIntoRange, whitesBelow, type KeyView } from './keyLayout'
import type { KeyboardSize } from '../types'

// ── What the keyboard and the piano roll show, and how they get there ─────────
// The keys a keyboard size holds (its range, moved by the octave buttons for a
// portable size) are the TARGET. What is drawn is the store's keyView: when the
// target changes, the view glides there over GLIDE_MS — keys, lanes, grid and
// key height all follow the same view, so they scale as one. keyViewLo/Hi are
// the keys to draw meanwhile (both the old and the new range), so keys slide
// in and out at the edges instead of popping.

const GLIDE_MS = 260

export interface KeyRangeState { keyboardSize: KeyboardSize; keyboardOctave: number }

export function targetRange(s: KeyRangeState): { min: number; max: number } {
  return rangeOf(s.keyboardSize, isPortableSize(s.keyboardSize) ? s.keyboardOctave : 0)
}

// Notes past a portable keyboard's edges move onto it an octave at a time (and
// are drawn fainter). Standard sizes keep their keys exactly: null.
export function foldRange(s: KeyRangeState): { min: number; max: number } | null {
  return isPortableSize(s.keyboardSize) ? targetRange(s) : null
}

export { foldIntoRange }

const easeOutCubic = (x: number) => 1 - Math.pow(1 - x, 3)

let raf: number | null = null
let fromView: KeyView | null = null
let glideLo = 0, glideHi = 0
let startAt = 0
let lastTarget = ''

function settle(view: KeyView, min: number, max: number) {
  useStore.setState({ keyView: view, keyViewLo: min, keyViewHi: max })
}

// ── Real-size keys (practice mode) ───────────────────────────────────────────
// The screen stands right behind a real piano, each key drawn over its own. In
// the screen's own pixels, so Orfeo's zoom never changes it: how wide a white
// key is, and where middle C's left edge lies from the window's left edge.
export interface RealKeys { key: number; c: number }
let real: RealKeys | null = null
export function setRealKeys(r: RealKeys | null): void { real = r; onTargetChange() }

export function realKeysView(r: RealKeys, widthPx: number): KeyView {
  return { v0: whitesBelow(60) - r.c / r.key, vw: widthPx / r.key, real: true }
}
/** Where to start: 23.5 mm keys on a screen of 96 dots an inch, the screen's middle over the piano's */
export function firstRealKeys(): RealKeys {
  const px = window.devicePixelRatio, key = 23.5 / 25.4 * 96 * px
  return { key, c: window.innerWidth * px / 2 - 3 * key }   // middle C is three white keys left of the middle of 88
}

function onTargetChange(): void {
  const s = useStore.getState()
  const { min, max } = targetRange(s)
  const to = real ? realKeysView(real, window.innerWidth * window.devicePixelRatio) : viewOfRange(min, max)
  const key = `${min}-${max}/${to.v0}/${to.vw}`
  if (key === lastTarget) return
  const first = lastTarget === ''
  lastTarget = key
  // moving or sizing real-size keys: at once, under your hand
  const canAnimate = typeof requestAnimationFrame === 'function' && !first && !(to.real && s.keyView.real)
  if (!canAnimate) { if (raf !== null) cancelAnimationFrame(raf); raf = null; settle(to, min, max); return }

  // start from wherever the view is now (a glide may already be under way)
  fromView = { ...s.keyView }
  glideLo = Math.min(s.keyViewLo, min)
  glideHi = Math.max(s.keyViewHi, max)
  startAt = performance.now()
  if (raf !== null) cancelAnimationFrame(raf)
  const step = () => {
    const p = Math.min(1, (performance.now() - startAt) / GLIDE_MS)
    if (p >= 1 || !fromView) { raf = null; settle(to, min, max); return }
    const e = easeOutCubic(p)
    useStore.setState({
      keyView: { v0: fromView.v0 + (to.v0 - fromView.v0) * e, vw: fromView.vw + (to.vw - fromView.vw) * e, ...(to.real || fromView.real ? { real: true } : {}) },
      keyViewLo: glideLo, keyViewHi: glideHi,
    })
    raf = requestAnimationFrame(step)
  }
  raf = requestAnimationFrame(step)
}

let started = false
// Called by the keyboard and the piano roll as they mount; once is enough.
export function startKeyView(): void {
  if (started) return
  started = true
  onTargetChange()
  window.addEventListener('resize', onTargetChange)   // real-size keys keep their size; more or fewer of them fit
  useStore.subscribe((s, prev) => {
    if (s.keyboardSize !== prev.keyboardSize || s.keyboardOctave !== prev.keyboardOctave) onTargetChange()
  })
}

// ── Key height ───────────────────────────────────────────────────────────────
// Keys are 4 times as tall as they are wide, between 80 and 140 px, on every
// size. A portable keyboard's keys are wider but no taller than a full
// keyboard's (the user found 25 and 37 keys "enormous" when they grew).
// Real-size keys are as long as a real piano's too (150 mm to 23.5 mm), up to
// 40 % of the window, so the falling notes keep the larger part.
export function keyHeightFor(containerWidth: number, view: KeyView, windowHeight: number): number {
  const whiteW = containerWidth / view.vw
  if (view.real) return Math.round(Math.min(whiteW * 150 / 23.5, windowHeight * 0.4))
  return Math.round(Math.max(80, Math.min(140, whiteW * 4.0)))
}

// Labels on the keys grow a little on a smaller keyboard (1 = as before)
export function labelScaleFor(view: KeyView): number {
  return view.vw >= 36 ? 1 : Math.min(1.2, Math.sqrt(36 / view.vw))
}
