/**
 * Offline verification for tools/dsh-scroll-tune/lib/client.js.
 *
 * Runs the real browser bundle against a minimal DOM + rAF stub: checks the
 * module registration contract the host's client-module system requires, drives
 * wheel/keyboard events through the installed handler, and steps the animation
 * clock frame by frame to assert where the transcript actually lands.
 * No browser, no DSH needed: node tools/dsh-scroll-tune/verify.mjs
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, 'lib/client.js'), 'utf8')

// #region DOM stub
class Element {
  constructor() {
    this.parentElement = null
    this.scrollHeight = 0
    this.clientHeight = 0
    this.isConnected = true
  }
  closest() { return null }
}

const listeners = { wheel: [], keydown: [] }
const documentStub = {
  addEventListener(type, handler) { (listeners[type] ??= []).push(handler) },
  createElement() {
    return { style: {}, setAttribute() {}, isConnected: true, textContent: '' }
  },
  body: { appendChild() {} },
}

const rafQueue = []
let rafSerial = 1
const windowStub = {
  localStorage: undefined,
  getComputedStyle: () => ({ overflowY: 'visible' }),
  setTimeout: () => 0,
  clearTimeout: () => {},
  requestAnimationFrame(callback) {
    const id = rafSerial++
    rafQueue.push({ id, callback })
    return id
  },
  cancelAnimationFrame(id) {
    const at = rafQueue.findIndex((job) => job.id === id)
    if (at >= 0) rafQueue.splice(at, 1)
  },
  __ModuleLoader__: { load(registration) { windowStub.registration = registration } },
}

const sandbox = {
  window: windowStub,
  document: documentStub,
  Element,
  console,
  performance: { now: () => 0 },
}
vm.createContext(sandbox)
vm.runInContext(source, sandbox, { filename: 'client.js' })

const registration = windowStub.registration
assert.ok(registration, 'bundle must register through window.__ModuleLoader__.load')
assert.equal(registration.id, 'dsh-scroll-tune')
assert.equal(typeof registration.factory, 'function')

const exportsObject = registration.factory(() => { throw new Error('unexpected require') })
assert.equal(typeof exportsObject.apply, 'function', 'exports.apply is the Cordis plugin face')
assert.ok(Array.isArray(exportsObject.inject), 'exports.inject must be an array')
const { apply, __test: test } = exportsObject
// #endregion

// #region fixtures
const clock = { now: 1_000 }
sandbox.performance = { now: () => clock.now }

function makeScroller({ top = 500, height = 2_000, view = 800 } = {}) {
  const scroller = new Element()
  scroller.scrollTop = top
  scroller.scrollHeight = height
  scroller.clientHeight = view
  scroller.closest = (selector) => (selector === '[data-conversation-scroll]' ? scroller : null)
  return scroller
}

function makeTarget(scroller) {
  const target = new Element()
  target.closest = (selector) => (selector === '[data-conversation-scroll]' ? scroller : null)
  target.parentElement = scroller
  return target
}

function wheel(scroller, overrides = {}) {
  const event = {
    type: 'wheel', deltaY: 100, deltaX: 0, deltaMode: 0,
    ctrlKey: false, altKey: false, shiftKey: false,
    defaultPrevented: false,
    target: makeTarget(scroller),
    preventDefault() { this.defaultPrevented = true },
    ...overrides,
  }
  for (const handler of listeners.wheel) handler(event)
  return event
}

/** Step the animation clock until the queued frames run out. */
function settle({ frames = 80, step = 16 } = {}) {
  for (let i = 0; i < frames && rafQueue.length > 0; i++) {
    clock.now += step
    const jobs = rafQueue.splice(0)
    for (const job of jobs) job.callback(clock.now)
  }
  assert.equal(rafQueue.length, 0, 'animation must terminate instead of creeping forever')
}

const APPROX = (actual, expected, message, tolerance = 0.001) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${message}: expected ${expected}, got ${actual}`)
// #endregion

// #region contract + behaviour
apply()
assert.equal(windowStub.__dshScrollTuneInstalled, true)
assert.ok(windowStub.dshScrollTune, 'runtime tuning handle is exposed')
assert.equal(listeners.wheel.length, 1)
assert.equal(listeners.keydown.length, 1)
assert.equal(test.getConfig().mode, 'smooth', 'default is the eased follow')
assert.equal(test.getConfig().notchPx, 64)

// Default (smooth): one notch is 64px, taken from the native scroll, and the
// position arrives over a few frames instead of in one lurch.
{
  const scroller = makeScroller()
  clock.now = 2_000
  const event = wheel(scroller)
  assert.equal(event.defaultPrevented, true, 'notch must be taken from the native scroll')
  assert.equal(scroller.scrollTop, 500, 'smooth mode does not jump on the event itself')
  assert.ok(rafQueue.length > 0, 'smooth mode schedules an animation frame')
  clock.now += 16
  const first = rafQueue.splice(0)
  for (const job of first) job.callback(clock.now)
  assert.ok(scroller.scrollTop > 500 && scroller.scrollTop < 564, 'the first frame moves part of the way')
  settle()
  APPROX(scroller.scrollTop, 564, 'settles on exactly one notch')
}

// Two notches inside the ease merge into a single 128px glide.
{
  const scroller = makeScroller()
  clock.now = 3_000
  wheel(scroller)
  clock.now += 20
  wheel(scroller)
  settle()
  APPROX(scroller.scrollTop, 628, 'rapid notches accumulate into one glide')
}

// Snap mode is the deterministic Win7/8 feel: the event itself is the position.
{
  windowStub.dshScrollTune.set({ mode: 'snap' })
  const scroller = makeScroller()
  clock.now = 4_000
  wheel(scroller)
  APPROX(scroller.scrollTop, 564, 'snap mode writes on the event')
  assert.equal(rafQueue.length, 0, 'snap mode schedules nothing')
  windowStub.dshScrollTune.set({ mode: 'smooth' })
}

// Shift fast, Alt fine.
{
  const scroller = makeScroller()
  clock.now = 5_000
  wheel(scroller, { shiftKey: true })
  settle()
  APPROX(scroller.scrollTop, 500 + 64 * 4, 'shift jumps 4x')
  const fine = makeScroller()
  clock.now = 6_000
  wheel(fine, { altKey: true })
  settle()
  APPROX(fine.scrollTop, 500 + 32, 'alt steps finely')
}

// Trackpad glide is proportional, never notch-stepped.
{
  const scroller = makeScroller()
  clock.now = 7_000
  wheel(scroller, { deltaY: 17.3 })
  settle()
  APPROX(scroller.scrollTop, 500 + 17.3 * 0.85, 'trackpad delta is scaled, not snapped')
}

// Gestures that must stay native.
{
  const scroller = makeScroller()
  const horizontal = wheel(scroller, { deltaY: 12, deltaX: 90 })
  assert.equal(horizontal.defaultPrevented, false, 'horizontal gesture stays native')
  const zoom = wheel(scroller, { ctrlKey: true })
  assert.equal(zoom.defaultPrevented, false, 'ctrl+wheel stays native (zoom)')
  const outside = wheel(scroller, { target: new Element() })
  assert.equal(outside.defaultPrevented, false, 'wheel outside the transcript is untouched')
  assert.equal(rafQueue.length, 0, 'untouched gestures schedule nothing')
}

// A nested scroll area (code block, composer) keeps its own semantics.
{
  const scroller = makeScroller()
  const target = makeTarget(scroller)
  const nested = new Element()
  nested.scrollHeight = 900
  nested.clientHeight = 200
  nested.parentElement = scroller
  target.parentElement = nested
  sandbox.window.getComputedStyle = () => ({ overflowY: 'auto' })
  const event = wheel(scroller, { target })
  assert.equal(event.defaultPrevented, false, 'nested scrollable is not hijacked')
  sandbox.window.getComputedStyle = () => ({ overflowY: 'visible' })
}

// Clamping at both edges keeps the scroller inside its range.
{
  const scroller = makeScroller({ top: 1_200 })
  clock.now = 8_000
  wheel(scroller)
  settle()
  APPROX(scroller.scrollTop, 1_200, 'bottom edge clamps')
  scroller.scrollTop = 0
  clock.now = 9_000
  wheel(scroller, { deltaY: -100 })
  settle()
  APPROX(scroller.scrollTop, 0, 'top edge clamps')
}

// Anything that moves the scroller behind our back wins: the host's auto-follow
// to the newest message must never be yanked back by a stale glide.
{
  const scroller = makeScroller()
  clock.now = 10_000
  wheel(scroller)
  clock.now += 16
  for (const job of rafQueue.splice(0)) job.callback(clock.now)
  const midGlide = scroller.scrollTop
  assert.ok(midGlide > 500, 'glide is in flight')
  scroller.scrollTop = 500 // host jumps/tail follow or scrollbar drag
  clock.now += 16
  for (const job of rafQueue.splice(0)) job.callback(clock.now)
  APPROX(scroller.scrollTop, 500, 'external movement cancels the glide')
  assert.equal(rafQueue.length, 0, 'cancelled glide stops scheduling frames')
}

// stepToward: frame-rate independent, monotonic, no overshoot, terminates.
{
  const oneShot = test.stepToward(0, 1000, 16, 55)
  const halves = test.stepToward(test.stepToward(0, 1000, 8, 55), 1000, 8, 55)
  APPROX(halves, oneShot, 'two 8ms frames equal one 16ms frame', 0.01)
  assert.ok(oneShot > 0 && oneShot < 1000, 'one frame only moves part of the way')
  assert.equal(test.stepToward(0, 1000, 5000, 55), test.stepToward(0, 1000, 48, 55), 'a stalled frame is capped at 48ms, never a teleport')
  assert.equal(test.stepToward(1000, 0, 16, 55) < 1000, true, 'works upwards too')
  let position = 0
  let frames = 0
  while (position !== 1000 && frames < 400) {
    position = test.stepToward(position, 1000, 16, 55)
    frames++
  }
  assert.ok(frames < 100, `converges in a fraction of a second (${frames} frames)`)
}

// The acceleration ramp is opt-in: default is flat, so one notch always = 64px.
{
  const flat = test.getConfig().accel
  assert.deepEqual([...flat], [1, 1, 1], 'default ramp is flat')
  windowStub.dshScrollTune.set({ accel: [1, 1.8, 2.6] })
  const scroller = makeScroller()
  clock.now = 11_000
  wheel(scroller)
  clock.now += 100
  wheel(scroller)
  settle()
  APPROX(scroller.scrollTop - 500, 64 + 64 * 1.8, 'configured ramp accelerates a spin')
  windowStub.dshScrollTune.set({ accel: [1, 1, 1] })
}

// Runtime shortcuts: step trim, mode toggle, reset — and the runtime handle clamps.
{
  const before = test.getConfig()
  const press = (key) => {
    const event = { ctrlKey: true, shiftKey: true, key, target: new Element(), preventDefault() {} }
    for (const handler of listeners.keydown) handler(event)
  }
  press('ArrowDown')
  assert.equal(test.getConfig().notchPx, before.notchPx + 8, 'Ctrl+Shift+Down raises the notch step')
  press('m')
  assert.equal(test.getConfig().mode, 'snap', 'Ctrl+Shift+M toggles the mode')
  press('M')
  assert.equal(test.getConfig().mode, 'smooth', 'the toggle works both ways')
  press('ArrowUp')
  assert.equal(test.getConfig().notchPx, before.notchPx, 'Ctrl+Shift+Up lowers it back')
  assert.equal(windowStub.dshScrollTune.set({ notchPx: 999 }).notchPx, 200, 'notch step is clamped')
  assert.equal(windowStub.dshScrollTune.set({ tauMs: 1 }).tauMs, before.tauMin ?? __testTauMin(), 'tau is clamped')
  assert.equal(windowStub.dshScrollTune.set({ mode: 'bogus' }).mode, 'smooth', 'unknown mode is ignored')
  assert.equal(windowStub.dshScrollTune.reset().notchPx, before.notchPx, 'reset restores the default step')
  assert.equal(windowStub.dshScrollTune.reset().mode, 'smooth', 'reset restores the default mode')
}

function __testTauMin() {
  return 16
}

// isNotch classifier spot checks.
assert.equal(test.isNotch({ deltaMode: 0, deltaY: 100 }), true)
assert.equal(test.isNotch({ deltaMode: 0, deltaY: 17 }), false)
assert.equal(test.isNotch({ deltaMode: 1, deltaY: 3 }), true, 'line-mode deltas are notches')
// #endregion

console.log('dsh-scroll-tune: contract + smooth/snap wheel behaviour OK')
