/**
 * dsh-voice-input-local browser module.
 *
 * One contribution: a microphone button in the `conversation.input.activity`
 * seat — the composer tool row, right after the model selector and before the
 * submit action. Clicking it opens a WebSocket on this page's own origin (`/voice-input-local/ws`,
 * owned by this bundle's Host half), captures the microphone with an
 * AudioWorklet as PCM16 16 kHz mono, and streams it while the Host relays to
 * the recognizer. `partial` deltas append to the draft live; the `final`
 * transcript replaces the dictated run. Escape or hiding the page discards.
 *
 * The recognizer URL and its token never reach this half: the browser speaks
 * only to the harness origin, with the page's own credentials.
 *
 * Controls are self-contained copies of the host's own patterns, per DSH
 * client plugin practices: no harness Client package is imported as a module,
 * markup and CSS are written here under this plugin's class prefix, and only
 * `--dsw-alias-*` theme tokens are referenced (each with a literal fallback,
 * so a renamed token degrades instead of breaking).
 */
window.__ModuleLoader__.load({
  id: 'dsh-voice-input-local',
  factory(require) {
    const React = require('react')
    // Portaled overlays need the body target; without it the bubble still
    // renders inline instead of taking the whole contribution down.
    const ReactDOM = (() => {
      try {
        return require('react-dom')
      } catch {
        return undefined
      }
    })()
    const { useState, useEffect, useCallback, useRef } = React
    const h = React.createElement

    const NS = 'voice-input-local'
    /** npm package name: the prefix of the plugin page's configuration key. */
    const PACKAGE_NAME = 'dsh-voice-input-local'
    /** Settings namespace of this plugin's row; also the section id. */
    const SETTINGS_NS = 'voice-input-local'
    /** Credential reference the recognizer token is stored under. */
    const TOKEN_REF = 'VOICE_INPUT_LOCAL_TOKEN'
    const WS_PATH = '/voice-input-local/ws'
    const CHECK_PATH = '/voice-input-local/check'
    const CHECK_TIMEOUT_MS = 15000
    const TARGET_SAMPLE_RATE = 16000
    const CHUNK_SAMPLES = 1600
    const PARTIAL_THROTTLE_MS = 150
    const FINAL_TIMEOUT_MS = 10000
    const CONNECT_TIMEOUT_MS = 5000

    const dictionaries = {
      en: {
        dictate: 'Dictate by voice',
        dictateHint: 'Record speech and stream it to the local recognizer; the transcript appears in the input field. Escape discards.',
        stop: 'Stop and transcribe',
        stopHint: 'Finish the recording; the final transcript lands in the input field',
        failedMic: 'Microphone unavailable: allow access, and open this page over localhost or HTTPS',
        failedMicPermission: 'Microphone access was denied: allow it in the browser and try again',
        failedConnection: 'The voice recognizer is unreachable through the harness',
        failedFinalTimeout: 'Recognition did not finish in time',
        failedBusy: 'Another recording is already using the recognizer',
        failedMaxDuration: 'The recording reached the maximum duration',
        failedUpstream: 'Recognition failed: {message}',
        urlLabel: 'Recognizer URL',
        urlHint: 'WebSocket endpoint of the local GigaAM-v4 streaming server, for example ws://example.com/v1/ws. The address stays on the Host and is never sent to the browser. Leave empty for the built-in default.',
        authLabel: 'Auth (optional)',
        authHint: 'The recognizer token, used when the server runs with API_TOKEN set. It is stored in the credential store, never in the plugin configuration; the equally named environment variable VOICE_INPUT_LOCAL_TOKEN works too.',
        tokenSave: 'Save token',
        tokenSaving: 'Saving…',
        tokenRemove: 'Remove',
        tokenStored: 'A token is stored ({source}).',
        tokenStoredMasked: 'A token is stored ({source}): {masked}',
        tokenNotSet: 'No token is stored.',
        tokenSaved: 'Token saved.',
        tokenRemoved: 'Token removed.',
        tokenFailed: 'The credential store refused the change: {message}',
        tokenUnavailable: 'The credential store is unavailable, so the token cannot be managed here.',
        tokenEnvHint: 'Leave the field empty and set VOICE_INPUT_LOCAL_TOKEN in the environment to keep the secret out of this profile, then restart DSH.',
        save: 'Save',
        saving: 'Saving…',
        saved: 'Saved. New recordings use these values.',
        saveFailed: 'The deployment did not accept these values; they were left for you to correct.',
        readOnly: 'This deployment stores plugin settings read-only.',
        settingsUnavailable: 'The settings of this plugin are not available right now.',
        summary: 'Local GigaAM speech recognition',
        show: 'Show',
        hide: 'Hide',
        check: 'Check connection',
        checking: 'Checking…',
        checkOk: 'Connected: the recognizer answered in {ms} ms.',
        checkAuth: 'The recognizer refused the token: check the Auth field.',
        checkNotReady: 'The server is reachable, but the model is still loading.',
        checkBusy: 'The server is reachable, but it is already serving another stream.',
        checkUnreachable: 'The server is unreachable: check the URL and that the service is running.',
        checkFailed: 'The check failed: {message}',
        sectionLabel: 'Voice input (local)',
      },
      ru: {
        dictate: 'Голосовой ввод',
        dictateHint: 'Записать речь и передать её на локальное распознавание; текст появится в поле ввода. Esc — отмена.',
        stop: 'Остановить и распознать',
        stopHint: 'Завершить запись: финальный текст попадёт в поле ввода',
        failedMic: 'Микрофон недоступен: разрешите доступ и откройте страницу по localhost или HTTPS',
        failedMicPermission: 'Доступ к микрофону запрещён: разрешите его в браузере и повторите',
        failedConnection: 'Распознаватель недоступен через harness',
        failedFinalTimeout: 'Распознавание не завершилось вовремя',
        failedBusy: 'Распознаватель уже занят другой записью',
        failedMaxDuration: 'Запись достигла максимальной длительности',
        failedUpstream: 'Ошибка распознавания: {message}',
        urlLabel: 'URL распознавателя',
        urlHint: 'WebSocket-эндпоинт локального потокового сервера GigaAM-v4, например ws://example.com/v1/ws. Адрес остаётся на Host и никогда не уходит в браузер. Пустое поле — встроенное значение по умолчанию.',
        authLabel: 'Auth (необязательно)',
        authHint: 'Токен распознавателя, если сервер запущен с API_TOKEN. Хранится в credential-store, а не в конфигурации плагина; переменная окружения VOICE_INPUT_LOCAL_TOKEN тоже работает.',
        tokenSave: 'Сохранить токен',
        tokenSaving: 'Сохранение…',
        tokenRemove: 'Удалить',
        tokenStored: 'Токен сохранён ({source}).',
        tokenStoredMasked: 'Токен сохранён ({source}): {masked}',
        tokenNotSet: 'Токен не задан.',
        tokenSaved: 'Токен сохранён.',
        tokenRemoved: 'Токен удалён.',
        tokenFailed: 'Хранилище учётных данных не приняло изменение: {message}',
        tokenUnavailable: 'Хранилище учётных данных недоступно, токен здесь не настроить.',
        tokenEnvHint: 'Можно оставить поле пустым и задать VOICE_INPUT_LOCAL_TOKEN в окружении, чтобы секрета не было в профиле, затем перезапустить DSH.',
        save: 'Сохранить',
        saving: 'Сохранение…',
        saved: 'Сохранено. Новые записи используют эти значения.',
        saveFailed: 'Развёртывание не приняло эти значения; они сохранены для исправления.',
        readOnly: 'В этом развёртывании настройки плагинов доступны только для чтения.',
        settingsUnavailable: 'Настройки этого плагина сейчас недоступны.',
        summary: 'Локальное распознавание речи GigaAM',
        show: 'Показать',
        hide: 'Скрыть',
        check: 'Проверить соединение',
        checking: 'Проверка…',
        checkOk: 'Соединение есть: сервер ответил за {ms} мс.',
        checkAuth: 'Сервер отклонил токен: проверьте поле Auth.',
        checkNotReady: 'Сервер доступен, но модель ещё загружается.',
        checkBusy: 'Сервер доступен, но уже обслуживает другой поток.',
        checkUnreachable: 'Сервер недоступен: проверьте URL и что сервис запущен.',
        checkFailed: 'Проверка не удалась: {message}',
        sectionLabel: 'Голосовой ввод (локальный)',
      },
    }

    const CSS = `
.dsh-voice-input-local-btn{display:grid;place-items:center;flex:none;padding:0;width:34px;height:34px;border:none;border-radius:999px;corner-shape:round;background:var(--dsw-alias-button-info-fill,#1f6feb);color:var(--dsw-alias-label-on-color,#fff);cursor:pointer;transition:background-color 100ms ease;transform:translateY(-2px);-webkit-app-region:no-drag}
@media (hover:hover){.dsh-voice-input-local-btn:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#1559c0)}}
.dsh-voice-input-local-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:2px}
.dsh-voice-input-local-btn:disabled{opacity:.4;cursor:default}
.dsh-voice-input-local-btn[data-state=recording],.dsh-voice-input-local-btn[data-state=finishing],.dsh-voice-input-local-btn[data-state=error]{background:var(--dsw-alias-state-error-primary,#c53030);color:var(--dsw-alias-label-on-color,#fff)}
.dsh-voice-input-local-btn[data-state=recording]{position:relative}
.dsh-voice-input-local-btn[data-state=recording]::after{content:"";position:absolute;inset:-1px;border-radius:inherit;border:1px solid var(--dsw-alias-state-error-primary,#c53030);animation:dsh-voice-input-local-pulse 1.6s var(--ds-ease-in-out,ease-out) infinite;pointer-events:none}
@keyframes dsh-voice-input-local-pulse{0%{opacity:.9}70%{opacity:0;transform:scale(1.35)}100%{opacity:0;transform:scale(1.35)}}
@media (prefers-reduced-motion:reduce){.dsh-voice-input-local-btn[data-state=recording]::after{animation:none}}
/* Host Tooltip copy: the composer's buttons carry a hover bubble on the
   tooltip material, portaled to the document body because the composer seat is
   a containing block for fixed descendants. */
.dsh-voice-input-local-tip{position:fixed;z-index:1100;box-sizing:border-box;display:inline-flex;align-items:center;max-width:min(320px,calc(100vw - 24px));padding:3px 7px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-tooltip-bg,#26282c);color:var(--dsw-alias-tooltip-label,#fff);font-size:13px;line-height:20px;white-space:pre-line;overflow-wrap:break-word;pointer-events:none;visibility:hidden;animation:dsh-voice-input-local-tip-in 150ms var(--ds-ease-in-out,ease-out);-webkit-app-region:no-drag}
.dsh-voice-input-local-tip[data-visible=true]{visibility:visible}
@keyframes dsh-voice-input-local-tip-in{0%{opacity:0}}
@media (prefers-reduced-motion:reduce){.dsh-voice-input-local-tip{animation:none}}
/* Settings page in Plugins: one labelled field per row, the shared form axis. */
.dsh-voice-input-local-field{box-sizing:border-box;display:flex;flex-direction:column;gap:6px;margin:0 0 14px}
.dsh-voice-input-local-field-label{font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary,#1f2328)}
.dsh-voice-input-local-field-row{display:flex;align-items:center;gap:8px}
.dsh-voice-input-local-input{box-sizing:border-box;flex:1 1 auto;min-width:0;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:13px}
.dsh-voice-input-local-input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:1px;border-color:transparent}
.dsh-voice-input-local-input:disabled{opacity:.6}
.dsh-voice-input-local-reveal{flex:0 0 auto;box-sizing:border-box;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-secondary,#57606a);font:inherit;font-size:13px;cursor:pointer}
.dsh-voice-input-local-reveal:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-voice-input-local-reveal:disabled{cursor:default;opacity:.5}
.dsh-voice-input-local-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsh-voice-input-local-actions{display:flex;align-items:center;gap:10px}
.dsh-voice-input-local-save{box-sizing:border-box;height:32px;padding:0 16px;border:none;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-button-info-fill,#1f6feb);color:var(--dsw-alias-label-on-color,#fff);font:inherit;font-size:13px;cursor:pointer;transition:background-color 100ms ease}
@media (hover:hover){.dsh-voice-input-local-save:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#1559c0)}}
.dsh-voice-input-local-save:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:2px}
.dsh-voice-input-local-save:disabled{opacity:.4;cursor:default}
.dsh-voice-input-local-token-action{box-sizing:border-box;height:32px;padding:0 14px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:13px;cursor:pointer;margin-right:8px}
.dsh-voice-input-local-token-action:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-voice-input-local-token-action:disabled{cursor:default;opacity:.5}
.dsh-voice-input-local-check{box-sizing:border-box;height:32px;padding:0 14px;border:1px solid var(--dsw-alias-border-l1,rgba(127,127,127,.25));border-radius:var(--dsw-radius-sm,6px);background:transparent;color:var(--dsw-alias-label-primary,#1f2328);font:inherit;font-size:13px;cursor:pointer}
.dsh-voice-input-local-check:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12))}
.dsh-voice-input-local-check:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary,#247bbf));outline-offset:2px}
.dsh-voice-input-local-check:disabled{cursor:default;opacity:.5}
.dsh-voice-input-local-note[data-ok=true]{color:var(--dsw-alias-state-success-primary,#1a7f37)}
.dsh-voice-input-local-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary,#6b7280)}
.dsh-voice-input-local-note[data-error=true]{color:var(--dsw-alias-state-error-primary,#c53030)}
`

    // AudioWorklet modules cannot be imported from a plugin client module, so
    // the processor ships as source text and loads through a Blob URL. It
    // decimates the context rate to 16 kHz by linear interpolation and posts
    // fixed 100 ms PCM16 mono chunks as transferable buffers.
    const PCM_WORKLET_SRC = `
class VoiceInputLocalPcm extends AudioWorkletProcessor {
  constructor() {
    super()
    this.chunk = new Int16Array(${CHUNK_SAMPLES})
    this.fill = 0
    this.step = (typeof sampleRate === 'number' ? sampleRate : 48000) / ${TARGET_SAMPLE_RATE}
    this.cursor = 0
  }
  process(inputs) {
    const samples = inputs[0] && inputs[0][0]
    if (!samples) return true
    while (this.cursor < samples.length) {
      const index = Math.min(Math.floor(this.cursor), samples.length - 1)
      const next = Math.min(index + 1, samples.length - 1)
      const frac = this.cursor - index
      const value = samples[index] + (samples[next] - samples[index]) * frac
      this.chunk[this.fill++] = Math.max(-32768, Math.min(32767, Math.round(value * 32767)))
      if (this.fill === this.chunk.length) {
        this.port.postMessage(this.chunk.buffer, [this.chunk.buffer])
        this.chunk = new Int16Array(${CHUNK_SAMPLES})
        this.fill = 0
      }
      this.cursor += this.step
    }
    this.cursor -= samples.length
    return true
  }
}
registerProcessor('voice-input-local-pcm', VoiceInputLocalPcm)
`

    /** This page's WebSocket URL of the Host-owned voice proxy. */
    function wsUrl() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      return protocol + '//' + window.location.host + WS_PATH
    }

    /**
     * Join dictated text onto a non-empty draft with one separating space.
     * @param {string} base - draft text captured when recording started.
     * @param {string} text - the dictated run.
     * @returns {string} the joined draft.
     */
    function joinDraft(base, text) {
      if (typeof base !== 'string' || base === '') return text
      if (typeof text !== 'string' || text === '') return base
      const needsSpace = !/\s$/.test(base) && !/^\s/.test(text)
      return base + (needsSpace ? ' ' : '') + text
    }

    /** Close one capture resource, ignoring a double close. */
    function closeQuietly(resource, method) {
      try {
        resource[method]()
      } catch {
        // Already closed or never fully opened.
      }
    }

    /**
     * Self-contained copy of the host Tooltip the composer's own Send/Stop
     * buttons use: a hover bubble after a delay, opened immediately on
     * keyboard focus, placed above the anchor and PORTALED to the document
     * body — the composer seat sets `will-change: transform`, so a fixed
     * bubble left inside it would be positioned against the seat.
     * @param {object} props - `label`, optional `delayMs`, and the trigger child.
     * @returns {object} the trigger with the bubble.
     */
    function Tooltip({ label, delayMs = 500, children }) {
      const [open, setOpen] = useState(false)
      const anchorRef = useRef(null)
      const bubbleRef = useRef(null)
      const timerRef = useRef(null)
      const tipId = typeof React.useId === 'function' ? React.useId() : 'dsh-voice-input-local-tip'
      const childProps = (children !== null && typeof children === 'object' && children.props) || {}

      const clearTimer = () => {
        if (timerRef.current !== null) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
      }
      const close = () => {
        clearTimer()
        setOpen(false)
      }
      const schedule = (delay) => {
        clearTimer()
        if (delay <= 0) {
          setOpen(true)
          return
        }
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          setOpen(true)
        }, delay)
      }
      useEffect(() => clearTimer, [])

      useEffect(() => {
        if (!open) return
        const bubble = bubbleRef.current
        const anchor = anchorRef.current
        if (bubble === null || anchor === null) return
        const place = () => {
          const box = anchor.getBoundingClientRect()
          const width = bubble.offsetWidth
          const height = bubble.offsetHeight
          const margin = 12
          const gap = 8
          const centered = box.left + box.width / 2 - width / 2
          const left = Math.max(margin, Math.min(centered, window.innerWidth - margin - width))
          const above = box.top - gap - height
          const top = above >= margin ? above : Math.min(box.bottom + gap, window.innerHeight - margin - height)
          bubble.style.left = left + 'px'
          bubble.style.top = top + 'px'
          bubble.dataset.visible = 'true'
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        }
      }, [open, label])

      useEffect(() => {
        if (!open) return
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          close()
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [open])

      const trigger = React.cloneElement(children, {
        ref: anchorRef,
        'aria-describedby': open ? tipId : childProps['aria-describedby'],
        onPointerEnter: (event) => {
          childProps.onPointerEnter?.(event)
          if (event.pointerType === 'touch') return
          schedule(delayMs)
        },
        onPointerLeave: (event) => {
          childProps.onPointerLeave?.(event)
          close()
        },
        onPointerDown: (event) => {
          childProps.onPointerDown?.(event)
          if (event.pointerType === 'touch') close()
        },
        onFocus: (event) => {
          childProps.onFocus?.(event)
          schedule(0)
        },
        onBlur: (event) => {
          childProps.onBlur?.(event)
          close()
        },
        onClick: (event) => {
          childProps.onClick?.(event)
          close()
        },
      })

      const bubble = h('span', {
        ref: bubbleRef,
        id: tipId,
        role: 'tooltip',
        className: 'dsh-voice-input-local-tip',
      }, label)

      return h(React.Fragment, null,
        trigger,
        open
          ? (ReactDOM === undefined
            ? bubble
            : ReactDOM.createPortal(bubble, document.body))
          : null)
    }

    /** A filled microphone glyph, drawn on the 14×14 host icon grid. */
    function MicGlyph({ size = 16 }) {
      return h('svg', { viewBox: '0 0 14 14', width: size, height: size, 'aria-hidden': 'true' },
        h('rect', { x: 5.3, y: 1.8, width: 3.4, height: 6.4, rx: 1.7, fill: 'currentColor' }),
        h('path', {
          d: 'M3.7 6.6a3.3 3.3 0 0 0 6.6 0',
          fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linecap': 'round',
        }),
        h('path', {
          d: 'M7 9.9v1.7M5 11.6h4',
          fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2, 'stroke-linecap': 'round',
        }))
    }

    /** A filled stop glyph: the recording counterpart on the same grid. */
    function StopGlyph({ size = 16 }) {
      return h('svg', { viewBox: '0 0 14 14', width: size, height: size, 'aria-hidden': 'true' },
        h('rect', { x: 3.6, y: 3.6, width: 6.8, height: 6.8, rx: 1.4, fill: 'currentColor' }))
    }

    /**
     * The recording state machine: idle → starting → recording → finishing,
     * with an error state that keeps the last failure for the tooltip. All
     * capture resources live in one run record; teardown is idempotent and
     * runs on unmount, on cancel, on settle, and on failure.
     * @param {object} props - slot kit (`useInput`, `inputActions`, `t`).
     * @returns {{ phase, failure, locked, start, stop, cancel }} control state.
     */
    function useVoiceInput(props) {
      const [phase, setPhase] = useState('idle')
      const [failure, setFailure] = useState(null)
      const draft = props.useInput(state => state.draft)
      const inputPhase = props.useInput(state => state.phase)

      const phaseRef = useRef(phase)
      phaseRef.current = phase
      const draftRef = useRef(draft)
      draftRef.current = draft
      const actionsRef = useRef(props.inputActions)
      actionsRef.current = props.inputActions
      const run = useRef({}).current

      const teardown = useCallback(() => {
        const current = run
        const ws = current.ws
        const node = current.node
        const mic = current.mic
        const audio = current.audio
        if (current.updateTimer !== undefined) clearTimeout(current.updateTimer)
        if (current.finalTimer !== undefined) clearTimeout(current.finalTimer)
        for (const key of Object.keys(current)) delete current[key]
        if (ws !== undefined) {
          ws.__voiceInputLocalIntentional = true
          closeQuietly(ws, 'close')
        }
        if (node !== undefined) {
          closeQuietly(node.port, 'close')
          closeQuietly(node, 'disconnect')
        }
        if (mic !== undefined) {
          for (const track of mic.getTracks()) track.stop()
        }
        if (audio !== undefined) closeQuietly(audio, 'close')
      }, [run])

      const fail = useCallback((message) => {
        setFailure(message)
        setPhase('error')
        teardown()
      }, [teardown])

      const settleIdle = useCallback(() => {
        setPhase('idle')
        teardown()
      }, [teardown])

      const applyLive = useCallback(() => {
        const current = run
        if (current.liveDirty !== true) return
        current.liveDirty = false
        const actions = actionsRef.current
        if (actions === undefined) return
        actions.setDraft(joinDraft(current.base, current.liveText))
      }, [run])

      const queueDelta = useCallback((delta) => {
        const current = run
        current.liveText = (current.liveText ?? '') + delta
        current.liveDirty = true
        if (current.updateTimer !== undefined) return
        current.updateTimer = setTimeout(() => {
          current.updateTimer = undefined
          applyLive()
        }, PARTIAL_THROTTLE_MS)
      }, [run, applyLive])

      /** Localize one Host error frame. */
      const failureText = useCallback((data) => {
        const t = props.t
        if (data?.code === 'busy') return t('failedBusy')
        if (data?.code === 'max-duration') return t('failedMaxDuration')
        const detail = typeof data?.message === 'string' && data.message !== ''
          ? data.message
          : typeof data?.code === 'string' ? data.code : 'unknown'
        return t('failedUpstream', { message: detail })
      }, [props])

      /** Map one capture/connect rejection to localized text. */
      const startFailureText = useCallback((error) => {
        const t = props.t
        if (error instanceof Error && error.message === 'connect') return t('failedConnection')
        if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'NotFoundError')) {
          return t('failedMicPermission')
        }
        return t('failedMic')
      }, [props])

      const onFinal = useCallback((text) => {
        if (phaseRef.current !== 'finishing') return
        const current = run
        if (current.finalTimer !== undefined) {
          clearTimeout(current.finalTimer)
          current.finalTimer = undefined
        }
        const actions = actionsRef.current
        if (actions !== undefined) {
          actions.setDraft(joinDraft(current.base, text))
          actions.persistDraft()
        }
        settleIdle()
      }, [run, settleIdle])

      const stop = useCallback(() => {
        const current = run
        if (phaseRef.current !== 'recording') return
        const ws = current.ws
        if (ws !== undefined && ws.readyState === WebSocket.OPEN) ws.send('{"type":"flush"}')
        if (current.node !== undefined) {
          closeQuietly(current.node.port, 'close')
          closeQuietly(current.node, 'disconnect')
          current.node = undefined
        }
        if (current.mic !== undefined) {
          for (const track of current.mic.getTracks()) track.stop()
          current.mic = undefined
        }
        if (current.audio !== undefined) {
          closeQuietly(current.audio, 'close')
          current.audio = undefined
        }
        if (current.updateTimer !== undefined) {
          clearTimeout(current.updateTimer)
          current.updateTimer = undefined
        }
        current.finalTimer = setTimeout(() => {
          fail(props.t('failedFinalTimeout'))
        }, FINAL_TIMEOUT_MS)
        setPhase('finishing')
      }, [run, fail, props])

      const cancel = useCallback(() => {
        const current = run
        const ws = current.ws
        if (ws !== undefined && ws.readyState === WebSocket.OPEN) ws.send('{"type":"stop"}')
        const actions = actionsRef.current
        if (actions !== undefined && current.base !== draftRef.current) {
          actions.setDraft(current.base)
          actions.persistDraft()
        }
        settleIdle()
      }, [run, settleIdle])

      const start = useCallback(async () => {
        if (phaseRef.current !== 'idle' && phaseRef.current !== 'error') return
        setFailure(null)
        setPhase('starting')
        const current = run
        current.base = draftRef.current
        current.liveText = ''
        try {
          if (typeof navigator === 'undefined' || navigator.mediaDevices?.getUserMedia === undefined) {
            throw new Error('mic')
          }
          const ws = new WebSocket(wsUrl())
          current.ws = ws
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              clearTimeout(timer)
              ws.onopen = null
              ws.onerror = null
              reject(new Error('connect'))
            }, CONNECT_TIMEOUT_MS)
            ws.onopen = () => {
              clearTimeout(timer)
              ws.onerror = null
              resolve()
            }
            ws.onerror = () => {
              clearTimeout(timer)
              ws.onopen = null
              reject(new Error('connect'))
            }
          })
          ws.onmessage = (event) => {
            let data
            try {
              data = JSON.parse(event.data)
            } catch {
              return
            }
            // A frame that arrives after the final transcript belongs to a
            // session that already settled; it must not tint the button.
            if (phaseRef.current !== 'starting' && phaseRef.current !== 'recording' && phaseRef.current !== 'finishing') return
            if (data?.type === 'partial' && typeof data.text === 'string') queueDelta(data.text)
            else if (data?.type === 'final' && typeof data.text === 'string') onFinal(data.text)
            else if (data?.type === 'error') fail(failureText(data))
          }
          ws.onclose = () => {
            if (ws.__voiceInputLocalIntentional === true) return
            if (phaseRef.current === 'starting' || phaseRef.current === 'recording' || phaseRef.current === 'finishing') {
              fail(props.t('failedConnection'))
            }
          }

          const mic = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          })
          current.mic = mic
          let audio
          try {
            audio = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE })
          } catch {
            audio = new AudioContext()
          }
          current.audio = audio
          if (audio.state === 'suspended') await audio.resume()
          const moduleUrl = URL.createObjectURL(new Blob([PCM_WORKLET_SRC], { type: 'text/javascript' }))
          try {
            await audio.audioWorklet.addModule(moduleUrl)
          } finally {
            URL.revokeObjectURL(moduleUrl)
          }
          const node = new AudioWorkletNode(audio, 'voice-input-local-pcm')
          current.node = node
          node.port.onmessage = (event) => {
            const socket = run.ws
            if (socket !== undefined && socket.readyState === WebSocket.OPEN) socket.send(event.data)
          }
          audio.createMediaStreamSource(mic).connect(node)
          setPhase('recording')
        } catch (error) {
          const message = error instanceof Error ? startFailureText(error) : props.t('failedMic')
          fail(message)
        }
      }, [run, queueDelta, onFinal, fail, failureText, startFailureText, props])

      useEffect(() => () => teardown(), [teardown])

      const cancelRef = useRef(cancel)
      cancelRef.current = cancel
      useEffect(() => {
        if (phase !== 'recording' && phase !== 'finishing') return
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          cancelRef.current()
        }
        const onVisibility = () => {
          if (document.visibilityState === 'hidden') cancelRef.current()
        }
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [phase])

      return {
        phase,
        failure,
        locked: inputPhase !== 'plain',
        start,
        stop,
        cancel,
      }
    }

    /**
     * The plugin's page in Plugins: the recognizer URL and its optional auth
     * token, written into this row's Config through the form the page owner
     * passes (`form.mutate`). Both fields are Host settings, so the address and
     * the token never reach the browser except as this form's own values.
     * @param {object} props - page kit: `view`, `form`, `t`.
     * @returns {object|null} the page, or null for the one-line summary.
     */
    /**
     * One line describing the stored recognizer token: presence, its source
     * layer, and a masked preview — the value itself never reaches this page.
     * @param {(key: string, values?: object) => string} t - page translator.
     * @param {object|null} info - credential description, or null while loading.
     * @param {object|null} notice - the last save/remove outcome.
     * @returns {string} the status line.
     */
    function tokenStatusText(t, info, notice) {
      if (notice?.kind === 'failed') return t('tokenFailed', { message: String(notice.message ?? '') })
      if (notice?.kind === 'saved') return t('tokenSaved')
      if (notice?.kind === 'removed') return t('tokenRemoved')
      if (info === null) return ''
      if (info.unavailable === true) return t('tokenUnavailable')
      if (info.configured !== true) return t('tokenNotSet')
      const source = typeof info.source === 'string' && info.source !== '' ? info.source : 'store'
      return typeof info.masked === 'string' && info.masked !== ''
        ? t('tokenStoredMasked', { source, masked: info.masked })
        : t('tokenStored', { source })
    }

    /**
     * The page's form view across its two owners. The Plugins row passes
     * `PluginConfigViewProps.form` — a `ConfigPageForm` whose `state` is
     * already reactive and whose `mutate` fences the revision the page owner
     * read — while the Settings section passes nothing and this plugin reads
     * the same namespace through the settings service, which needs an explicit
     * subscription.
     * @param {object|undefined} pageForm - the row owner's form.
     * @param {object|undefined} fallbackForm - this plugin's own ConfigForm.
     * @returns {{ snapshot: object|undefined, mutate: (ops: object[]) => Promise<boolean> }} the view.
     */
    function useConfigFormView(pageForm, fallbackForm) {
      const pageState = pageForm?.state
      const [snapshot, setSnapshot] = useState(() => pageState ?? fallbackForm?.getSnapshot())
      useEffect(() => {
        if (pageState !== undefined) {
          setSnapshot(pageState)
          return undefined
        }
        if (fallbackForm === undefined) {
          setSnapshot(undefined)
          return undefined
        }
        const update = () => setSnapshot(fallbackForm.getSnapshot())
        update()
        return fallbackForm.subscribe(update)
      }, [pageState, fallbackForm])
      const mutate = useCallback(
        ops => (pageState === undefined
          ? fallbackForm.mutate(ops, snapshot?.revision)
          : pageForm.mutate(ops)),
        [pageForm, pageState, fallbackForm, snapshot?.revision],
      )
      return { snapshot, mutate }
    }

    function SettingsPage(props) {
      // Two owners render this page: the Plugins row passes its own `form` and
      // a `view`, while the Settings section passes only the shell's `close`
      // and this plugin supplies the form from the settings service.
      const fallbackForm = props.fallbackForm ?? props.resolveForm?.()
      const { snapshot, mutate } = useConfigFormView(props.form, fallbackForm)
      const [draft, setDraft] = useState({})
      const [pending, setPending] = useState(false)
      const [notice, setNotice] = useState(null)
      const [revealed, setRevealed] = useState(false)
      const [probe, setProbe] = useState(null)
      const [tokenDraft, setTokenDraft] = useState('')
      const [tokenInfo, setTokenInfo] = useState(null)
      const [tokenPending, setTokenPending] = useState(false)
      const [tokenNotice, setTokenNotice] = useState(null)
      // `credentials` is a thunk: the settings half of the client loads lazily,
      // so the face is read at render time rather than captured at registration.
      const credential = props.credentials?.() ?? props.fallbackCredentials?.() ?? null

      // A new accepted revision means the Host took (or replaced) the values:
      // the drafts restart from it, so the fields leave a stale edit behind.
      const revision = snapshot?.revision
      useEffect(() => { setDraft({}) }, [revision])

      // Presence only: the credential service never returns the stored value.
      const refreshToken = useCallback(async () => {
        if (credential === null) {
          setTokenInfo({ unavailable: true })
          return
        }
        try {
          const info = await credential.describe()
          setTokenInfo(info ?? { configured: false })
        } catch (error) {
          setTokenInfo({ unavailable: true, message: String(error?.message ?? error) })
        }
      }, [credential])
      useEffect(() => { void refreshToken() }, [refreshToken])

      if ((props.view ?? 'page') === 'summary') return props.t('summary')

      const value = snapshot?.value ?? {}
      const url = draft.url ?? (typeof value.url === 'string' ? value.url : '')
      const dirty = draft.url !== undefined
      const ready = snapshot !== undefined && snapshot.status === 'ready'
      const writable = ready && snapshot.writable === true

      const edit = (field, next) => {
        setNotice(null)
        setDraft(current => ({ ...current, [field]: next }))
      }

      // The probe runs on the Host: the page hands over the unsaved draft, the
      // Host tests /ready and a real stream handshake, and the page learns only
      // the verdict — the address and the token stay out of the browser.
      const testConnection = async () => {
        if (probe?.status === 'checking') return
        setProbe({ status: 'checking' })
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
        try {
          const response = await fetch(CHECK_PATH, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            // A typed token is tested as-is; leaving the field untouched lets
            // the Host test the stored credential (or the env fallback).
            body: JSON.stringify(tokenDraft.trim() === ''
              ? { url: url.trim() }
              : { url: url.trim(), token: tokenDraft.trim() }),
            signal: controller.signal,
          })
          const verdict = await response.json().catch(() => undefined)
          if (verdict === undefined || verdict === null || typeof verdict !== 'object') {
            setProbe({ status: 'error', code: 'http', message: 'HTTP ' + response.status })
            return
          }
          if (verdict.ok === true) {
            setProbe({ status: 'ok', latencyMs: typeof verdict.latencyMs === 'number' ? verdict.latencyMs : 0 })
            return
          }
          setProbe({ status: 'error', code: verdict.code, message: verdict.message })
        } catch (error) {
          const aborted = error !== null && typeof error === 'object' && error.name === 'AbortError'
          setProbe({ status: 'error', code: aborted ? 'timeout' : 'unreachable', message: String(error?.message ?? error) })
        } finally {
          clearTimeout(timer)
        }
      }

      const save = async () => {
        if (pending) return
        const trimmedUrl = url.trim()
        const ops = [trimmedUrl === ''
          ? { op: 'unset', path: ['url'] }
          : { op: 'set', path: ['url'], value: trimmedUrl }]
        setPending(true)
        setNotice(null)
        try {
          const accepted = await mutate(ops)
          setNotice(accepted === true ? { kind: 'saved' } : { kind: 'failed' })
          if (accepted === true) setDraft({})
        } catch {
          setNotice({ kind: 'failed' })
        } finally {
          setPending(false)
        }
      }

      /** Store the typed token in the credential store (never in Config). */
      const saveToken = async () => {
        if (credential === null || tokenPending) return
        const value = tokenDraft.trim()
        if (value === '') return
        setTokenPending(true)
        setTokenNotice(null)
        try {
          await credential.set(value)
          setTokenDraft('')
          setTokenNotice({ kind: 'saved' })
          await refreshToken()
        } catch (error) {
          setTokenNotice({ kind: 'failed', message: String(error?.message ?? error) })
        } finally {
          setTokenPending(false)
        }
      }

      /** Remove the stored token so the server's ambient fallback applies again. */
      const removeToken = async () => {
        if (credential === null || tokenPending) return
        setTokenPending(true)
        setTokenNotice(null)
        try {
          await credential.unset()
          setTokenDraft('')
          setTokenNotice({ kind: 'removed' })
          await refreshToken()
        } catch (error) {
          setTokenNotice({ kind: 'failed', message: String(error?.message ?? error) })
        } finally {
          setTokenPending(false)
        }
      }

      const note = notice === null
        ? null
        : h('span', {
          className: 'dsh-voice-input-local-note',
          'data-error': notice.kind === 'failed',
          role: 'status',
          'aria-live': 'polite',
        }, notice.kind === 'saved' ? props.t('saved') : props.t('saveFailed'))

      /** One verdict line under the actions, or null while nothing was tested. */
      const probeLine = () => {
        if (probe === null) return null
        if (probe.status === 'checking') {
          return h('span', {
            className: 'dsh-voice-input-local-note',
            role: 'status',
            'aria-live': 'polite',
          }, props.t('checking'))
        }
        if (probe.status === 'ok') {
          return h('span', {
            className: 'dsh-voice-input-local-note',
            'data-ok': true,
            role: 'status',
            'aria-live': 'polite',
          }, props.t('checkOk', { ms: probe.latencyMs }))
        }
        const byCode = {
          auth: props.t('checkAuth'),
          'not-ready': props.t('checkNotReady'),
          busy: props.t('checkBusy'),
          unreachable: props.t('checkUnreachable'),
          timeout: props.t('checkUnreachable'),
        }
        const text = byCode[probe.code] ?? props.t('checkFailed', { message: probe.message ?? probe.code })
        return h('span', {
          className: 'dsh-voice-input-local-note',
          'data-error': true,
          role: 'status',
          'aria-live': 'polite',
        }, text)
      }

      return h(React.Fragment, null,
        h('style', null, CSS),
        h('div', { className: 'dsh-voice-input-local-field' },
          h('label', {
            className: 'dsh-voice-input-local-field-label',
            htmlFor: 'dsh-voice-input-local-url',
          }, props.t('urlLabel')),
          h('div', { className: 'dsh-voice-input-local-field-row' },
            h('input', {
              id: 'dsh-voice-input-local-url',
              className: 'dsh-voice-input-local-input',
              type: 'text',
              inputMode: 'url',
              spellCheck: false,
              autoComplete: 'off',
              placeholder: 'ws://example.com/v1/ws',
              value: url,
              disabled: !writable,
              onChange: event => edit('url', event.target.value),
            })),
          h('p', { className: 'dsh-voice-input-local-hint' }, props.t('urlHint'))),
        h('div', { className: 'dsh-voice-input-local-field' },
          h('label', {
            className: 'dsh-voice-input-local-field-label',
            htmlFor: 'dsh-voice-input-local-auth',
          }, props.t('authLabel')),
          h('div', { className: 'dsh-voice-input-local-field-row' },
            h('input', {
              id: 'dsh-voice-input-local-auth',
              className: 'dsh-voice-input-local-input',
              type: revealed ? 'text' : 'password',
              spellCheck: false,
              autoComplete: 'off',
              placeholder: tokenInfo?.configured === true ? '••••••••' : '',
              value: tokenDraft,
              disabled: credential === null || tokenPending,
              onChange: (event) => {
                setTokenNotice(null)
                setTokenDraft(event.target.value)
              },
            }),
            h('button', {
              type: 'button',
              className: 'dsh-voice-input-local-reveal',
              disabled: credential === null || tokenPending,
              'aria-pressed': revealed,
              onClick: () => setRevealed(current => !current),
            }, revealed ? props.t('hide') : props.t('show'))),
          h('div', { className: 'dsh-voice-input-local-field-row' },
            h('button', {
              type: 'button',
              className: 'dsh-voice-input-local-token-action',
              disabled: credential === null || tokenPending || tokenDraft.trim() === '',
              onClick: saveToken,
            }, tokenPending ? props.t('tokenSaving') : props.t('tokenSave')),
            h('button', {
              type: 'button',
              className: 'dsh-voice-input-local-token-action',
              disabled: credential === null || tokenPending || tokenInfo?.configured !== true,
              onClick: removeToken,
            }, props.t('tokenRemove'))),
          h('p', { className: 'dsh-voice-input-local-hint' }, props.t('authHint')),
          h('p', {
            className: 'dsh-voice-input-local-note',
            'data-error': tokenNotice?.kind === 'failed',
            'data-ok': tokenNotice === null && tokenInfo?.configured === true,
            role: 'status',
            'aria-live': 'polite',
          }, tokenStatusText(props.t, tokenInfo, tokenNotice)),
          h('p', { className: 'dsh-voice-input-local-hint' }, props.t('tokenEnvHint'))),
        h('div', { className: 'dsh-voice-input-local-actions' },
          h('button', {
            type: 'button',
            className: 'dsh-voice-input-local-save',
            disabled: !writable || !dirty || pending,
            onClick: save,
          }, pending ? props.t('saving') : props.t('save')),
          h('button', {
            type: 'button',
            className: 'dsh-voice-input-local-check',
            disabled: probe?.status === 'checking',
            onClick: testConnection,
          }, probe?.status === 'checking' ? props.t('checking') : props.t('check')),
          note),
        probeLine(),
        !ready || !snapshot
          ? h('p', { className: 'dsh-voice-input-local-hint' }, props.t('settingsUnavailable'))
          : (snapshot.writable === true
            ? null
            : h('p', { className: 'dsh-voice-input-local-hint' }, props.t('readOnly'))))
    }

    /** Composer control: dictate while idle, stop and transcribe while recording. */
    function MicButton(props) {
      const { phase, failure, locked, start, stop } = useVoiceInput(props)
      const recording = phase === 'recording'
      const busy = phase === 'starting' || phase === 'finishing'
      const label = recording ? props.t('stop') : props.t('dictate')
      const hint = failure !== null
        ? failure
        : (recording ? props.t('stopHint') : props.t('dictateHint'))
      return h(React.Fragment, null,
        h('style', null, CSS),
        h(Tooltip, { label: hint },
          h('button', {
            type: 'button',
            className: 'dsh-voice-input-local-btn',
            'data-state': phase,
            'aria-label': label,
            'aria-pressed': recording,
            disabled: busy || (phase === 'idle' && locked),
            onClick: recording ? stop : start,
          }, recording ? h(StopGlyph) : h(MicGlyph))))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, dictionaries), 'voice-input-local: dictionaries')
        // `conversation.input.activity` is the single composer seat right
        // after the model selector and before the submit action; this
        // occupant stays compact and never expands the toolbar
        // (`onActiveChange` stays untouched).
        ctx.slots.inject('conversation.input.activity', () => ctx.slots.register({
          name: 'conversation.input.activity',
          locale: NS,
        }, MicButton))
        // The row's configuration page in Plugins, keyed `<package>#<row id>`
        // as this bundle's patch declares the row. The page owner supplies the
        // Host-backed form (values plus revision-fenced writes), so the URL and
        // the auth token are edited as ordinary Config fields.
        // The recognizer token lives in the credential store, reached through
        // the generated credentials Remote namespace (the settings module loads
        // it lazily, so the face is bound later and read through a thunk).
        let credentialFace = null
        ctx.inject(['remote', 'remote.credentials'], (scope) => {
          credentialFace = {
            async describe() {
              const result = await scope.remote.credentials.describe([TOKEN_REF])
              if (result.ok !== true) throw new Error(result.error?.message ?? 'the credential store refused describe')
              const info = result.value?.[TOKEN_REF]
              return info === undefined ? { configured: false } : info
            },
            async set(value) {
              const result = await scope.remote.credentials.set(TOKEN_REF, value)
              if (result.ok !== true) throw new Error(result.error?.message ?? 'the credential store refused the write')
            },
            async unset() {
              const result = await scope.remote.credentials.unset(TOKEN_REF)
              if (result.ok !== true) throw new Error(result.error?.message ?? 'the credential store refused the removal')
            },
          }
          return () => { credentialFace = null }
        })

        try {
          ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: `${PACKAGE_NAME}#voice-input-local`,
            locale: NS,
            inject: () => ({ credentials: () => credentialFace }),
          }, SettingsPage))
        } catch (error) {
          console.error('dsh-voice-input-local: row configuration registration failed', error)
        }
        // The same page as a Settings section: `sidebar.settings` declares that
        // slot at boot, so the page stays reachable even on a page that never
        // opened the Plugins tab. This owner passes no form, so the plugin reads
        // its own from the settings service; the service is resolved lazily, so
        // registration never waits for the lazy settings module to load.
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'voice-input-local',
          order: 25,
          label: () => ctx.locale.bind(NS)('sectionLabel'),
          locale: NS,
          inject: () => ({
            resolveForm: () => {
              const forms = typeof ctx.get === 'function' ? ctx.get('configForms') : undefined
              return typeof forms?.get === 'function' ? forms.get(SETTINGS_NS) : undefined
            },
            credentials: () => credentialFace,
          }),
        }, SettingsPage))
      },
    }
  },
})
