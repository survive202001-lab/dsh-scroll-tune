/**
 * Browser half of dsh-scroll-tune: precise, tunable wheel scrolling for the
 * chat transcript.
 *
 * Why a capture-phase wheel handler instead of CSS: Chromium on Windows turns
 * every wheel notch into its own smoothed animation of ~100px, and the chat
 * viewport's bottom-follow reads the resulting scroll events. Taking the event
 * (preventDefault + our own positioning) gives three things CSS cannot:
 *
 *   1. a notch step the reader chooses, smaller than the OS 100px;
 *   2. a follow animation we own, so rapid notches merge into one continuous
 *      glide instead of separate lurches (tauMs tunes how silky it feels);
 *   3. the movement is attributed to the reader, so the follow controller lets
 *      go of the tail on the very first notch instead of yanking it back.
 *
 * Two modes, switched live with Ctrl+Shift+M:
 *   - smooth (default): eased follow with time constant tauMs (55ms). Reads as
 *     an app-style glide; a fast spin streams instead of stacking jumps.
 *   - snap: one immediate scrollTop write per notch, no animation. The
 *     deterministic Win7/8 feel — the position is exactly the gesture.
 *
 * The handler never stops propagation: the host's own wheel-intent listener
 * still runs (it interrupts an outstanding follow animation), and any position
 * change we did not write ourselves (scrollbar drag, keyboard, the host jumping
 * to the newest message) cancels our animation so the host keeps the wheel.
 *
 * Runtime knobs (no rebuild):
 *   - Ctrl+Shift+ArrowUp / ArrowDown: notch step -8px / +8px (24..200), Ctrl+Shift+0 resets.
 *   - Ctrl+Shift+M: toggle smooth / snap.
 *   - Shift+wheel: fast jump. Alt+wheel: fine step.
 *   - window.dshScrollTune.set({ notchPx: 48, mode: 'snap' }) for programmatic tuning.
 * Values persist in localStorage under `dsh.scrollTune`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-scroll-tune',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    // #region config
    const STORAGE_KEY = 'dsh.scrollTune'
    const DEFAULT_CONFIG = Object.freeze({
      /** Pixels per mouse-wheel notch (Windows default is 100). */
      notchPx: 64,
      /** 'smooth' = eased follow (app-like glide), 'snap' = one instant jump per notch. */
      mode: 'smooth',
      /** Time constant of the eased follow, in ms. Smaller = snappier. */
      tauMs: 55,
      /** Multiplier for trackpad-style proportional deltas. */
      trackpadScale: 0.85,
      /** Notch multipliers while the wheel keeps spinning, fastest last. */
      accel: Object.freeze([1, 1, 1]),
      /** A gap under this keeps the acceleration chain going. */
      accelGapMs: 180,
      /** A gap over this starts a new chain. */
      chainResetMs: 320,
      /** Shift+wheel multiplier. */
      fastFactor: 4,
      /** Alt+wheel multiplier on proportional deltas and notches. */
      fineFactor: 0.5,
      /** Alt+wheel notch size, in pixels. */
      fineNotchPx: 32,
      notchMin: 24,
      notchMax: 200,
      tauMin: 16,
      tauMax: 320,
    })

    function readStored() {
      try {
        const raw = window.localStorage?.getItem(STORAGE_KEY)
        if (raw === null || raw === undefined) return {}
        const parsed = JSON.parse(raw)
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }

    function clampNumber(value, min, max) {
      return Math.max(min, Math.min(max, value))
    }

    function mergeConfig(base, extra) {
      const next = { ...base }
      if (typeof extra.notchPx === 'number' && Number.isFinite(extra.notchPx)) {
        next.notchPx = clampNumber(Math.round(extra.notchPx), base.notchMin, base.notchMax)
      }
      if (extra.mode === 'smooth' || extra.mode === 'snap') next.mode = extra.mode
      if (typeof extra.tauMs === 'number' && Number.isFinite(extra.tauMs)) {
        next.tauMs = clampNumber(Math.round(extra.tauMs), base.tauMin, base.tauMax)
      }
      if (typeof extra.trackpadScale === 'number' && Number.isFinite(extra.trackpadScale)) {
        next.trackpadScale = clampNumber(extra.trackpadScale, 0.2, 3)
      }
      if (Array.isArray(extra.accel) && extra.accel.length === 3 && extra.accel.every((n) => typeof n === 'number' && n >= 1)) {
        next.accel = extra.accel
      }
      return next
    }

    let config = mergeConfig(DEFAULT_CONFIG, readStored())

    function persist() {
      try {
        window.localStorage?.setItem(STORAGE_KEY, JSON.stringify({
          notchPx: config.notchPx,
          mode: config.mode,
          tauMs: config.tauMs,
          trackpadScale: config.trackpadScale,
          accel: [...config.accel],
        }))
      } catch {
        /* storage unavailable: tuning still applies for this page life */
      }
    }
    // #endregion

    // #region geometry helpers
    /** Vertical range the element can actually be scrolled by. */
    function scrollRange(element) {
      return Math.max(0, element.scrollHeight - element.clientHeight)
    }

    /**
     * Whether a wheel delta is a discrete mouse notch rather than a trackpad
     * glide. Chromium-on-Windows sends deltaMode 0 with whole 100s (120 for some
     * drivers); trackpads send small or fractional deltas.
     */
    function isNotch(event) {
      if (event.deltaMode !== 0) return true
      const amount = Math.abs(event.deltaY)
      if (amount < 40) return false
      return amount % 100 === 0 || amount % 120 === 0 || amount % 40 === 0
    }

    /** True when some element between the pointer target and the chat scroller scrolls on its own. */
    function nestedScrollable(target, scroller) {
      let element = target instanceof Element ? target : null
      while (element !== null && element !== scroller) {
        if (element.scrollHeight - element.clientHeight > 2) {
          const overflow = window.getComputedStyle(element).overflowY
          if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return true
        }
        element = element.parentElement
      }
      return false
    }

    /** Convert a wheel event into the pixel offset this plugin should apply. */
    function wheelPixels(event, state, now) {
      const direction = event.deltaY > 0 ? 1 : -1
      if (event.altKey) {
        return direction * (isNotch(event) ? config.fineNotchPx : Math.abs(event.deltaY) * config.trackpadScale * config.fineFactor)
      }
      if (!isNotch(event)) {
        const mode = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(1, event.target?.clientHeight ?? 600) : 1
        return event.deltaY * mode * config.trackpadScale
      }
      // Notch: fixed step, then a bounded ramp for a sustained spin. The default
      // ramp is flat, so one notch always travels exactly notchPx.
      if (now - state.lastTs > config.chainResetMs || direction !== state.direction) state.chain = 0
      else if (now - state.lastTs <= config.accelGapMs) state.chain = Math.min(state.chain + 1, config.accel.length - 1)
      state.lastTs = now
      state.direction = direction
      const step = config.notchPx * (config.accel[state.chain] ?? 1) * (event.shiftKey ? config.fastFactor : 1)
      return direction * step
    }

    /**
     * One frame of the eased follow: move `current` toward `target` by the share
     * of the remaining distance that elapses in `dtMs`, using a time constant of
     * `tauMs`. Frame-rate independent, never overshoots, and closes the last
     * sub-pixel so the animation terminates instead of creeping forever.
     */
    function stepToward(current, target, dtMs, tauMs) {
      const distance = target - current
      if (!Number.isFinite(distance) || distance === 0) return target
      const dt = clampNumber(dtMs, 0, 48)
      const share = 1 - Math.exp(-dt / Math.max(1, tauMs))
      const next = current + distance * share
      if (Math.abs(target - next) < 0.5) return target
      return distance > 0 ? Math.min(next, target) : Math.max(next, target)
    }
    // #endregion

    // #region toast
    let toastTimer = 0
    let toastElement = null
    function toast(text) {
      try {
        if (toastElement === null || !toastElement.isConnected) {
          toastElement = document.createElement('div')
          toastElement.setAttribute('data-dsh-scroll-tune-toast', '')
          Object.assign(toastElement.style, {
            position: 'fixed',
            left: '50%',
            bottom: '96px',
            transform: 'translateX(-50%)',
            zIndex: '2147483000',
            padding: '6px 14px',
            borderRadius: '999px',
            background: 'rgba(18, 20, 32, 0.88)',
            color: '#fff',
            font: '12px/1.6 system-ui, sans-serif',
            pointerEvents: 'none',
            transition: 'opacity 160ms ease',
            opacity: '1',
          })
          document.body.appendChild(toastElement)
        }
        toastElement.textContent = text
        toastElement.style.opacity = '1'
        window.clearTimeout(toastTimer)
        toastTimer = window.setTimeout(() => {
          if (toastElement !== null) toastElement.style.opacity = '0'
        }, 1100)
      } catch {
        /* a missing body during teardown must never break scrolling */
      }
    }
    // #endregion

    // #region animation
    const state = { chain: 0, lastTs: 0, direction: 0 }

    /** Target scroll position while an eased follow is in flight. */
    const anim = {
      scroller: null,
      target: 0,
      /** Last position this plugin wrote; anything else moved the scroller. */
      written: 0,
      raf: 0,
      /** rAF timestamp of the previous frame, 0 when the clock restarts. */
      lastFrame: 0,
    }

    function release() {
      if (anim.raf !== 0) {
        const cancel = window.cancelAnimationFrame ?? (() => {})
        try {
          cancel.call(window, anim.raf)
        } catch {
          /* a cancelled frame id is harmless */
        }
      }
      anim.raf = 0
      anim.scroller = null
      anim.lastFrame = 0
      return true
    }

    function frame(timestamp) {
      anim.raf = 0
      const scroller = anim.scroller
      if (!(scroller instanceof Element) || !scroller.isConnected) return release()
      // The first frame has no predecessor timestamp: charge it one 60Hz frame
      // so the glide starts immediately instead of idling for a frame.
      const dt = anim.lastFrame === 0 ? 16 : timestamp - anim.lastFrame
      anim.lastFrame = timestamp
      const range = scrollRange(scroller)
      const current = scroller.scrollTop
      // Our own write is the only position we own. A bigger jump than a pixel of
      // rounding is someone else (scrollbar drag, keyboard, host auto-follow or
      // the reader's own momentum) — hand the wheel back and never fight it.
      if (Math.abs(current - anim.written) > 2) return release()
      const target = clampNumber(anim.target, 0, range)
      const next = stepToward(current, target, dt, config.tauMs)
      if (next !== current) {
        anim.written = next
        scroller.scrollTop = next
      }
      if (Math.abs(target - next) < 0.5) return release()
      anim.raf = window.requestAnimationFrame(frame)
      return true
    }

    function glide(scroller, pixels) {
      const range = scrollRange(scroller)
      if (range <= 0) return
      const running = anim.raf !== 0 && anim.scroller === scroller
      const base = running ? anim.target : scroller.scrollTop
      const target = clampNumber(base + pixels, 0, range)
      if (config.mode === 'snap') {
        release()
        anim.scroller = scroller
        anim.written = target
        scroller.scrollTop = target
        return
      }
      anim.scroller = scroller
      anim.target = target
      if (!running) {
        anim.written = scroller.scrollTop
        if (Math.abs(target - anim.written) < 0.5) return
      }
      if (anim.raf === 0) {
        anim.lastFrame = 0
        anim.raf = window.requestAnimationFrame(frame)
      }
    }
    // #endregion

    // #region instalment
    function onWheel(event) {
      if (event.defaultPrevented || event.ctrlKey) return
      // Horizontal gestures (tilt wheels, two-finger swipe) stay native.
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) && event.deltaX !== 0) return
      const target = event.target instanceof Element ? event.target : null
      const scroller = target === null ? null : target.closest('[data-conversation-scroll]')
      if (scroller === null || scrollRange(scroller) <= 0) return
      // Composer, code blocks, nested panes: their own scroll semantics win.
      if (target !== null && nestedScrollable(target, scroller)) return
      const pixels = wheelPixels(event, state, performance.now())
      if (pixels === 0 || !Number.isFinite(pixels)) return
      event.preventDefault()
      glide(scroller, pixels)
    }

    function onKeyDown(event) {
      if (!event.ctrlKey || !event.shiftKey) return
      const key = typeof event.key === 'string' ? event.key : ''
      const lower = key.toLowerCase()
      if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== '0' && lower !== 'm') return
      if (event.target instanceof Element && event.target.closest('[data-composer-seat]') !== null) return
      event.preventDefault()
      if (key === '0') {
        config = mergeConfig(DEFAULT_CONFIG, { ...config, notchPx: DEFAULT_CONFIG.notchPx, mode: DEFAULT_CONFIG.mode, tauMs: DEFAULT_CONFIG.tauMs })
      } else if (lower === 'm') {
        config = mergeConfig(DEFAULT_CONFIG, { ...config, mode: config.mode === 'smooth' ? 'snap' : 'smooth' })
      } else {
        config = mergeConfig(DEFAULT_CONFIG, { ...config, notchPx: config.notchPx + (key === 'ArrowUp' ? -8 : 8) })
      }
      persist()
      toast(`滚轮 ${config.notchPx}px · ${config.mode === 'smooth' ? `平滑 ${config.tauMs}ms` : '直落'}（Ctrl+Shift+M 切换 / Shift 快翻 / Alt 微调）`)
    }

    let installed = false
    function install() {
      if (installed || typeof document === 'undefined') return
      installed = true
      window.__dshScrollTuneInstalled = true
      document.addEventListener('wheel', onWheel, { passive: false, capture: true })
      document.addEventListener('keydown', onKeyDown, { capture: true })
      window.dshScrollTune = {
        get config() {
          return { ...config, accel: [...config.accel], mode: config.mode }
        },
        set(partial) {
          config = mergeConfig(config, partial ?? {})
          persist()
          return { ...config }
        },
        reset() {
          config = mergeConfig(DEFAULT_CONFIG, {})
          persist()
          return { ...config }
        },
      }
    }
    // #endregion

    /** Cordis client plugin face. */
    function apply() {
      try {
        install()
      } catch (error) {
        console.warn('[dsh-scroll-tune] install failed', error)
      }
    }

    exports.apply = apply
    exports.inject = []
    // Test seam: the wheel maths, the follow curve and the handler, without any UI mount.
    exports.__test = { wheelPixels, isNotch, nestedScrollable, stepToward, onWheel, glide, DEFAULT_CONFIG, getConfig: () => config }
    return module.exports
  },
})
