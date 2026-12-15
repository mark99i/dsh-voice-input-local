/**
 * dsh-voice-input-local — Host half: a same-origin WebSocket proxy that relays
 * browser microphone audio to a local GigaAM-v4 speech-to-text server.
 *
 * The browser never learns the recognizer address or its token. It opens a
 * WebSocket on the GUI's own origin at `/voice-input-local/ws`; this half
 * admits it with the same browser credential and Host/Origin checks the `/api`
 * channel uses (`ctx.connection.admitConnection`), then relays binary PCM
 * frames to the configured upstream and recognition messages back. The
 * unauthenticated LAN recognizer stays reachable only through this Host.
 *
 * Protocol on the browser leg:
 *   binary frame          → forwarded to the upstream verbatim (PCM16 audio)
 *   `{"type":"flush"}`    → forwarded; the client then waits for the final
 *   `{"type":"stop"}`     → forwarded; the client discards and disconnects
 *   recognition messages  → forwarded verbatim (`partial` deltas, `final`)
 *   `{"type":"error",...} → sent by this half on any failure, then closed
 *
 * @module dsh-voice-input-local
 */

import { WebSocket, WebSocketServer } from 'ws'
import Schemastery from '@deepseek-ai/schemastery'

/** Upgrade path this plugin owns on the web server. */
export const UPGRADE_PATH = '/voice-input-local/ws'

/** HTTP path the settings page uses to test the recognizer connection. */
export const CHECK_PATH = '/voice-input-local/check'

/** How long one connection test may take, in milliseconds. */
const PROBE_TIMEOUT_MS = 5000

/** How long an accepted stream may stay silent before it counts as available. */
const PROBE_SETTLE_MS = 350

/**
 * Credential reference the recognizer token lives under. The value is never
 * stored in Config: `ctx.credentials` keeps it in its writable store, with the
 * equally named environment variable as the ambient fallback, so a profile file
 * never carries the secret.
 */
export const TOKEN_REF = 'VOICE_INPUT_LOCAL_TOKEN'


/** Services this plugin requires; without them it stays inactive. */
export const inject = ['webServer', 'connection']

/** Plugin configuration. */
export const Config = Schemastery.object({
  // Volatile: the Plugins page edits these two, and `loader/volatile-update`
  // commits the new values into this running fiber without a remount, so the
  // next recording uses them while the proxy stays up.
  url: Schemastery.string().default('ws://example.com/v1/ws').volatile().description(
    'WebSocket URL of the GigaAM-v4 speech-to-text streaming endpoint (/v1/ws). '
    + 'Never sent to the browser.',
  ),
  futureContextMs: Schemastery.number().default(320).description(
    'Streaming lookahead in milliseconds: 160, 320 or 640 — accuracy vs latency.',
  ),
  sampleRate: Schemastery.number().default(16000).description(
    'PCM sample rate announced to the server; the server resamples.',
  ),
  channels: Schemastery.number().default(1).description(
    'PCM channel count announced to the server.',
  ),
  maxSessions: Schemastery.number().default(2).description(
    'Concurrent browser recording sessions this Host serves.',
  ),
  maxDurationMs: Schemastery.number().default(600000).description(
    'Hard cap on one recording session, in milliseconds.',
  ),
  maxFrameBytes: Schemastery.number().default(65536).description(
    'Largest accepted binary audio frame from the browser, in bytes.',
  ),
})

/**
 * Read one Config value: a volatile field resolves to a ref whose `get()` is
 * the live value, while an ordinary field is the plain value. Reading through
 * this helper keeps both shapes working.
 * @param {unknown} value - the resolved Config field.
 * @returns {unknown} the live value.
 */
export function liveValue(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') return value.get()
  return value
}

/**
 * The options the relay and the probe need, read live from Config so a volatile
 * update reaches the next connection without a remount.
 * @param {object} config - plugin Config.
 * @returns {object} streaming options.
 */
export function liveOptions(config) {
  return {
    url: liveValue(config.url),
    futureContextMs: liveValue(config.futureContextMs),
    sampleRate: liveValue(config.sampleRate),
    channels: liveValue(config.channels),
  }
}

/**
 * The recognizer token for the next connection: an explicit value (the settings
 * page testing an unsaved draft) wins; otherwise the credential store resolves
 * {@link TOKEN_REF}, which also covers the equally named environment variable.
 * Resolution happens per operation, so a rotated token reaches the next
 * recording without a restart.
 * @param {object} ctx - plugin context, read for the optional `credentials` service.
 * @param {string|undefined} explicit - unsaved draft value, when the caller has one.
 * @returns {Promise<string>} the token, or '' when the server needs none.
 */
export async function resolveToken(ctx, explicit) {
  if (typeof explicit === 'string') return explicit.trim()
  const credentials = typeof ctx?.get === 'function' ? ctx.get('credentials') : undefined
  if (credentials === undefined || typeof credentials.resolve !== 'function') return ''
  try {
    const resolved = await credentials.resolve(TOKEN_REF)
    return typeof resolved?.value === 'string' ? resolved.value : ''
  } catch (error) {
    if (typeof ctx?.logger?.warn === 'function') {
      ctx.logger.warn(`voice-input-local: could not resolve credential ${TOKEN_REF}: ${String(error)}`)
    }
    return ''
  }
}

/**
 * Build the upstream URL with the server's streaming query parameters.
 * @param {object} options - url, token, futureContextMs, sampleRate, channels.
 * @returns {URL} the recognizer WebSocket URL.
 */
export function buildUpstreamUrl(options) {
  const url = new URL(options.url)
  url.searchParams.set('future_context_ms', String(options.futureContextMs))
  url.searchParams.set('sample_rate', String(options.sampleRate))
  url.searchParams.set('channels', String(options.channels))
  if (typeof options.token === 'string' && options.token !== '') {
    url.searchParams.set('token', options.token)
  }
  return url
}

/**
 * Parse one browser text frame as a session control message.
 * @param {string} text - raw text frame payload.
 * @returns {{ type: 'flush' | 'stop' } | null} the control, or null when the frame is not one.
 */
export function parseControlMessage(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (value === null || typeof value !== 'object') return null
  if (value.type !== 'flush' && value.type !== 'stop') return null
  return { type: value.type }
}

/**
 * The recognizer's own readiness endpoint: `/ready` sits beside `/v1/ws` on the
 * same origin and answers 200 once the model is loaded, 503 while it boots.
 * @param {string} url - the configured streaming URL.
 * @returns {string} the HTTP readiness URL.
 */
export function readyUrlOf(url) {
  const streaming = new URL(url)
  streaming.protocol = streaming.protocol === 'wss:' ? 'https:' : 'http:'
  // A recognizer behind a reverse proxy keeps the deployment prefix: `/stt/v1/ws`
  // serves its readiness endpoint at `/stt/ready`, not at the origin root. The
  // prefix is everything before the stream path (`/v1/ws`, `/v2/ws`, `/ws`), or
  // the stream's own directory when the path has no such tail.
  const path = streaming.pathname.replace(/\/+$/u, '')
  const streamTail = /\/(?:v\d+\/)?ws$/u.exec(path)
  const prefix = streamTail === null
    ? path.slice(0, Math.max(0, path.lastIndexOf('/')))
    : path.slice(0, streamTail.index)
  streaming.pathname = `${prefix}/ready`
  streaming.search = ''
  streaming.hash = ''
  return streaming.href
}

/**
 * The origin-root readiness URL of the same server, used as the fallback for a
 * deployment that mounts the stream under a prefix while keeping `/ready` at
 * the root.
 * @param {string} url - the configured streaming URL.
 * @returns {string} `<origin>/ready`.
 */
export function rootReadyUrlOf(url) {
  const streaming = new URL(url)
  streaming.protocol = streaming.protocol === 'wss:' ? 'https:' : 'http:'
  streaming.pathname = '/ready'
  streaming.search = ''
  streaming.hash = ''
  return streaming.href
}

/**
 * Fetch a readiness endpoint, preferring the prefixed one and falling back to
 * the origin root when the prefix has no such route. The recognizer may guard
 * its readiness probe with the same token as the stream, so a known token is
 * sent as a Bearer header (an open server simply ignores it).
 * @param {string} url - the configured streaming URL.
 * @param {number} timeoutMs - budget for each attempt.
 * @param {string} token - the recognizer token, or ''.
 * @returns {Promise<{ response?: Response, failure?: { code: string, message: string } }>} the answer.
 */
async function fetchReadiness(url, timeoutMs, token) {
  const primary = readyUrlOf(url)
  const fallback = rootReadyUrlOf(url)
  const candidates = primary === fallback ? [primary] : [primary, fallback]
  const headers = typeof token === 'string' && token !== '' ? { authorization: `Bearer ${token}` } : undefined
  let lastFailure
  for (const candidate of candidates) {
    let response
    try {
      response = await fetch(candidate, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error', ...headers === undefined ? {} : { headers } })
    } catch (error) {
      const name = error instanceof Error ? error.name : ''
      if (name === 'TimeoutError' || name === 'AbortError') {
        lastFailure = { code: 'timeout', message: `no answer from ${candidate} within ${timeoutMs} ms` }
      } else {
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : ''
        lastFailure = { code: 'unreachable', message: `${candidate} is unreachable${cause === '' ? '' : `: ${cause}`}` }
      }
      continue
    }
    // Only a missing route means the other layout may be right: any other
    // status is the server's real answer.
    if (response.status === 404 || response.status === 405) {
      lastFailure = { code: 'http', message: `the server answered HTTP ${response.status} on ${candidate}` }
      continue
    }
    return { response }
  }
  return { failure: lastFailure }
}

/**
 * Test the recognizer the settings page is about to use: first its `/ready`
 * endpoint, then a real WebSocket handshake with the token, so a saved URL and
 * auth are verified end to end before the user records. The probe closes
 * immediately and streams nothing.
 * @param {object} options - url, token, futureContextMs, sampleRate, channels.
 * @param {{ timeoutMs?: number }} [limits] - per-step budget.
 * @returns {Promise<{ ok: true, latencyMs: number } | { ok: false, code: string, message: string }>} the verdict.
 */
export async function probeUpstream(options, limits = {}) {
  const timeoutMs = limits.timeoutMs ?? PROBE_TIMEOUT_MS
  let streamUrl
  try {
    streamUrl = buildUpstreamUrl(options).href
  } catch (error) {
    return { ok: false, code: 'bad-config', message: `this is not a usable URL: ${String(error instanceof Error ? error.message : error)}` }
  }

  const readiness = await fetchReadiness(options.url, timeoutMs, options.token)
  if (readiness.failure !== undefined) return { ok: false, ...readiness.failure }
  const response = readiness.response
  if (response.status === 503) {
    return { ok: false, code: 'not-ready', message: 'the server answered 503: the model is still loading' }
  }
  if (response.status === 401 || response.status === 403) {
    return { ok: false, code: 'auth', message: `the server refused the credentials (HTTP ${response.status})` }
  }
  if (!response.ok) {
    return { ok: false, code: 'http', message: `the server answered HTTP ${response.status} on its readiness endpoint` }
  }

  return await new Promise(resolve => {
    const started = Date.now()
    let settled = false
    let socket
    const settle = (verdict) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearTimeout(settleTimer)
      try {
        socket?.close(1000)
      } catch {
        // A socket that never opened needs no close.
      }
      resolve(verdict)
    }
    const timer = setTimeout(
      () => settle({ ok: false, code: 'timeout', message: `the streaming endpoint did not answer within ${timeoutMs} ms` }),
      timeoutMs,
    )
    let settleTimer
    try {
      socket = new WebSocket(streamUrl, { handshakeTimeout: timeoutMs })
    } catch (error) {
      settle({ ok: false, code: 'unreachable', message: String(error instanceof Error ? error.message : error) })
      return
    }
    socket.on('open', () => {
      // An occupied recognizer accepts and then reports the busy slot, so a
      // silent accepted stream is the success case.
      settleTimer = setTimeout(() => settle({ ok: true, latencyMs: Date.now() - started }), PROBE_SETTLE_MS)
    })
    socket.on('message', data => {
      let message
      try {
        message = JSON.parse(data.toString())
      } catch {
        return
      }
      const detail = typeof message?.detail === 'string' ? message.detail : ''
      settle({ ok: false, code: detail.includes('busy') ? 'busy' : 'rejected', message: detail === '' ? 'the server rejected the stream' : detail })
    })
    socket.on('unexpected-response', (request, response_) => {
      request.destroy()
      const status = response_.statusCode
      settle(status === 401 || status === 403
        ? { ok: false, code: 'auth', message: `the server refused the token (HTTP ${status})` }
        : { ok: false, code: 'http', message: `the streaming endpoint answered HTTP ${status}` })
    })
    socket.on('close', (code, reason) => {
      const text = reason.toString()
      if (code === 1013 || text.includes('busy')) {
        settle({ ok: false, code: 'busy', message: 'the recognizer is already serving another stream' })
        return
      }
      if (code === 4401 || code === 1008) {
        settle({ ok: false, code: 'auth', message: 'the server refused the token' })
        return
      }
      if (code === 4503) {
        settle({ ok: false, code: 'not-ready', message: 'the model is not loaded yet' })
        return
      }
      settle({ ok: false, code: 'closed', message: `the stream closed with code ${code}${text === '' ? '' : ` (${text})`}` })
    })
    socket.on('error', error => {
      settle({ ok: false, code: 'unreachable', message: `the streaming endpoint is unreachable: ${String(error instanceof Error ? error.message : error)}` })
    })
  })
}

/**
 * Read a small JSON body without buffering more than the caller allows.
 * @param {import('node:http').IncomingMessage} req - the request.
 * @param {number} limit - largest accepted body, in bytes.
 * @returns {Promise<unknown>} the parsed body, or undefined when it is empty.
 */
function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) {
        reject(new Error(`request body exceeds ${limit} bytes`))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined)
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

/** One JSON error frame for the browser leg. */
function errorFrame(code, message) {
  return JSON.stringify({ type: 'error', code, message })
}

/** Status text paired with an admission rejection code. */
const STATUS_TEXT = { 401: 'Unauthorized', 403: 'Forbidden' }

/**
 * Wire one admitted browser socket to one upstream recognizer socket: binary
 * frames flow up (queued until the upstream opens), recognition messages flow
 * down, and any failure or the duration cap closes both legs and settles.
 * @param {object} p - sockets, limits, and the completion callback.
 * @returns {() => void} disposer that ends the session from either side.
 */
export function relaySession({ browser, upstream, limits, onDone }) {
  let finished = false
  // The recognizer answers the final transcript and then closes its leg; that
  // close is the normal end of a session, not a failure.
  let sawFinal = false
  const queue = []
  let queuedBytes = 0
  const upstreamReady = () => upstream.readyState === WebSocket.OPEN

  const finish = () => {
    if (finished) return
    finished = true
    clearTimeout(durationTimer)
    for (const socket of [browser, upstream]) {
      try {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
          socket.close(1000)
        }
      } catch {
        // A socket that already died needs no close.
      }
    }
    onDone?.()
  }

  const failBrowser = (code, message) => {
    try {
      if (browser.readyState === WebSocket.OPEN) browser.send(errorFrame(code, message))
    } catch {
      // The browser leg is gone; the close below still settles the session.
    }
    finish()
  }

  browser.on('message', (data, isBinary) => {
    if (finished) return
    if (!isBinary) {
      const control = parseControlMessage(data.toString())
      if (control === null) {
        failBrowser('bad-control', 'unrecognized text frame')
        return
      }
      const frame = JSON.stringify({ type: control.type })
      if (upstreamReady()) upstream.send(frame)
      else queue.push(frame)
      return
    }
    if (data.byteLength > limits.maxFrameBytes) {
      failBrowser('frame-too-large', `frame of ${data.byteLength} bytes exceeds ${limits.maxFrameBytes}`)
      return
    }
    if (!upstreamReady()) {
      if (queuedBytes + data.byteLength > limits.maxFrameBytes * 8) {
        failBrowser('upstream-slow', 'the recognizer did not connect in time')
        return
      }
      queue.push(data)
      queuedBytes += data.byteLength
      return
    }
    upstream.send(data, { binary: true })
  })

  upstream.on('open', () => {
    if (finished) return
    for (const item of queue) {
      if (typeof item === 'string') upstream.send(item)
      else upstream.send(item, { binary: true })
    }
    queue.length = 0
    queuedBytes = 0
  })

  upstream.on('message', data => {
    if (finished) return
    const text = data.toString()
    if (text.includes('"final"')) sawFinal = true
    try {
      if (browser.readyState === WebSocket.OPEN) browser.send(text)
    } catch {
      // The browser leg is gone; its close handler settles the session.
    }
  })

  upstream.on('close', () => {
    if (finished) return
    if (sawFinal) {
      finish()
      return
    }
    failBrowser('upstream-closed', 'the recognizer closed the connection')
  })

  upstream.on('error', error => {
    failBrowser('upstream-error', String(error instanceof Error ? error.message : error))
  })

  browser.on('close', finish)
  browser.on('error', finish)

  const durationTimer = setTimeout(
    () => failBrowser('max-duration', `recording exceeded ${limits.maxDurationMs} ms`),
    limits.maxDurationMs,
  )

  return finish
}

/**
 * Register the `/voice-input-local/ws` upgrade route.
 * @param {object} ctx - plugin context (`webServer` and `connection` injected).
 * @param {object} config - validated plugin config.
 * @returns {void}
 */
export function apply(ctx, config) {
  const acceptor = new WebSocketServer({ noServer: true, maxPayload: config.maxFrameBytes })
  const limits = { maxFrameBytes: config.maxFrameBytes, maxDurationMs: config.maxDurationMs }
  const sessions = new Set()
  // DSH 0.3.0 moved route authentication into the web server (`auth: 'required'`
  // by default) and dropped the connection's manual `admitConnection` /
  // `requestRejection` admission API. Older releases (0.2.x) authenticate no
  // route by themselves, so this plugin keeps its own gate for them. Both the
  // recognizer and its proxy have no authentication of their own: this is the
  // only door to them.
  const legacyUpgradeAdmission = typeof ctx.connection?.admitConnection === 'function'
  const legacyHttpAdmission = typeof ctx.connection?.requestRejection === 'function'
  /** Whether a request's admitted Peer belongs to the owner, matching the shipped route checks. */
  const isOwnerPeer = peer => peer?.principal?.kind === 'owner'

  const route = {
    path: UPGRADE_PATH,
    auth: 'required',
    handler: async (req, socket, head, peer) => {
      let released = false
      const release = () => {
        if (released) return
        released = true
        admission?.release().catch(error => {
          ctx.logger.warn(`voice-input-local: peer release failed: ${String(error)}`)
        })
      }
      let admission
      if (legacyUpgradeAdmission) {
        admission = ctx.connection.admitConnection(req)
        if ('rejection' in admission) {
          const status = STATUS_TEXT[admission.rejection] ?? 'Forbidden'
          socket.end(`HTTP/1.1 ${admission.rejection} ${status}\r\nConnection: close\r\n\r\n`)
          return
        }
        socket.on('error', release)
        socket.once('close', release)
      } else if (!isOwnerPeer(peer)) {
        // The web server already admitted the upgrade under its `required`
        // policy; an absent or non-owner Peer still gets no access.
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n')
        return
      }
      // Resolved per recording: a token rotated in the credential store reaches
      // the next session without a restart.
      let token
      try {
        token = await resolveToken(ctx)
      } catch {
        token = ''
      }
      if (socket.destroyed) {
        release()
        return
      }
      try {
        acceptor.handleUpgrade(req, socket, head, browser => {
          if (sessions.size >= config.maxSessions) {
            browser.send(errorFrame('busy', `already serving ${sessions.size} recording session(s)`))
            browser.close(1013)
            release()
            return
          }
          let upstream
          try {
            upstream = new WebSocket(buildUpstreamUrl({ ...liveOptions(config), token }))
          } catch (error) {
            browser.send(errorFrame('bad-config', String(error instanceof Error ? error.message : error)))
            browser.close(1011)
            release()
            return
          }
          let disposeSession
          const done = () => {
            sessions.delete(disposeSession)
            release()
          }
          disposeSession = relaySession({ browser, upstream, limits, onDone: done })
          sessions.add(disposeSession)
        })
      } catch (error) {
        release()
        socket.end()
        ctx.logger.warn(`voice-input-local: upgrade failed: ${String(error)}`)
      }
    },
  }

  ctx.effect(() => ctx.webServer.registerUpgrade(route), 'voice-input-local: upgrade route')

  // The settings page tests a candidate URL and token before saving them: the
  // browser asks this Host to probe the recognizer, so the address and the
  // token still never reach the page. Admission matches the proxy route; the
  // body may override the saved values with the page's unsaved draft.
  const checkRoute = {
    kind: 'exact',
    auth: 'required',
    path: CHECK_PATH,
    handler: async (req, res, peer) => {
      if (legacyHttpAdmission) {
        const rejection = ctx.connection.requestRejection(req)
        if (rejection !== undefined) {
          res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
          return
        }
      } else if (!isOwnerPeer(peer)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('forbidden')
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' })
        res.end('method not allowed')
        return
      }
      let draft = {}
      try {
        const body = await readJsonBody(req, 4096)
        if (body !== undefined && typeof body === 'object') draft = body
      } catch (error) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, code: 'bad-request', message: String(error instanceof Error ? error.message : error) }))
        return
      }
      const saved = liveOptions(config)
      const savedUrl = typeof saved.url === 'string' ? saved.url : ''
      // A draft token means the page is testing an unsaved value; otherwise the
      // check uses exactly what the next recording would use.
      const token = typeof draft.token === 'string' ? draft.token.trim() : await resolveToken(ctx)
      const candidate = {
        ...saved,
        url: typeof draft.url === 'string' && draft.url.trim() !== '' ? draft.url.trim() : savedUrl,
        token,
      }
      let verdict
      try {
        verdict = await probeUpstream(candidate)
      } catch (error) {
        verdict = { ok: false, code: 'probe-failed', message: String(error instanceof Error ? error.message : error) }
      }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(verdict))
    },
  }

  ctx.effect(() => ctx.webServer.register(checkRoute), 'voice-input-local: connection check route')

  ctx.effect(() => () => {
    for (const dispose of [...sessions]) dispose()
    acceptor.close()
  }, 'voice-input-local: relay teardown')
}
