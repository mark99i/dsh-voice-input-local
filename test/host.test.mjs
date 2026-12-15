/**
 * Host-half tests: the upstream URL builder, control-frame parsing, and full
 * relay sessions over real `ws` sockets against a fake GigaAM server.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { createServer } from 'node:http'
import { apply, buildUpstreamUrl, Config, CHECK_PATH, liveOptions, liveValue, parseControlMessage, probeUpstream, readyUrlOf, relaySession, resolveToken, rootReadyUrlOf, TOKEN_REF, UPGRADE_PATH } from '../index.js'

/** Resolve once one WebSocket reaches the OPEN state. */
function opened(socket) {
  if (socket.readyState === WebSocket.OPEN) return Promise.resolve()
  return new Promise((resolve, reject) => {
    socket.once('open', resolve)
    socket.once('error', reject)
  })
}

/** Resolve on the next message of one socket. */
function nextMessage(socket) {
  return new Promise(resolve => {
    socket.once('message', (data, isBinary) => resolve({ data, isBinary }))
  })
}

/** Resolve once a socket closes. */
function closed(socket) {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve()
  return new Promise(resolve => socket.once('close', resolve))
}

/** One served leg: a relay bound to every incoming browser connection. */
async function browserLeg(bind) {
  const server = new WebSocketServer({ port: 0 })
  server.on('connection', browser => bind(browser))
  await new Promise(resolve => server.once('listening', resolve))
  return server
}

/** A fake recognizer server plus its server-side socket. */
async function fakeGigaam() {
  const server = new WebSocketServer({ port: 0 })
  const side = new Promise(resolve => {
    server.on('connection', socket => resolve(socket))
  })
  await new Promise(resolve => server.once('listening', resolve))
  return { server, port: server.address().port, side }
}

/**
 * A fake recognizer for the connection probe: an HTTP `/ready` endpoint plus a
 * `/v1/ws` upgrade that answers like the real server does.
 * @param {{ ready?: number, token?: string, busy?: boolean, refuse?: boolean }} options - behaviour switches.
 * @returns {Promise<{ port: number, close: () => Promise<void> }>} the listening server.
 */
async function fakeRecognizer(options = {}) {
  const ready = options.ready ?? 200
  const acceptor = new WebSocketServer({ noServer: true })
  const server = createServer((req, res) => {
    if (req.url === '/ready') {
      res.writeHead(ready, { 'content-type': 'application/json' })
      res.end(ready === 200 ? '{"reason":"ok"}' : '{"reason":"loading"}')
      return
    }
    res.writeHead(404).end()
  })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://fake.invalid')
    if (options.refuse === true) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    if (options.token !== undefined && url.searchParams.get('token') !== options.token) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    acceptor.handleUpgrade(req, socket, head, peer => {
      if (options.busy === true) {
        peer.send(JSON.stringify({ type: 'error', detail: 'stream slot busy' }))
        peer.close(1013, 'busy')
        return
      }
      peer.on('error', () => {})
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return {
    port: server.address().port,
    close: () => new Promise(resolve => {
      acceptor.close()
      server.closeAllConnections?.()
      server.close(resolve)
    }),
  }
}

/** The probe options for one fake recognizer. */
function probeOptions(port, token = '') {
  return {
    url: `ws://127.0.0.1:${port}/v1/ws`,
    token,
    futureContextMs: 320,
    sampleRate: 16000,
    channels: 1,
  }
}

/**
 * Mirror of `volatileForm` from dsh-settings: a Config entry appears in the
 * Plugins settings namespace only when it declares at least one volatile field,
 * and only those fields become editable there.
 * @param {object} schema - one Schemastery node.
 * @returns {object|undefined} the form schema, or undefined when nothing is live.
 */
function volatileForm(schema) {
  if (schema.meta?.volatile === true) return { volatile: true }
  if (schema.type !== 'object') return undefined
  const dict = Object.fromEntries(Object.entries(schema.dict ?? {}).flatMap(([key, child]) => {
    const field = volatileForm(child)
    return field === undefined ? [] : [[key, field]]
  }))
  return Object.keys(dict).length === 0 ? undefined : { dict }
}

test('the settings page names exactly the one editable config field', () => {
  const form = volatileForm(Config)
  assert.ok(form, 'a Config without volatile fields never reaches the settings namespace')
  assert.deepEqual(Object.keys(form.dict).sort(), ['url'],
    'the token is a credential, not a config field')
})

test('liveOptions unwraps the volatile Config refs and carries no secret', () => {
  const resolved = Config['~standard'].validate({}).value
  assert.equal(liveValue(resolved.url), 'ws://example.com/v1/ws')
  const options = liveOptions(resolved)
  assert.equal(options.url, 'ws://example.com/v1/ws')
  assert.equal('token' in options, false, 'the config never holds the recognizer token')
  assert.equal(options.futureContextMs, 320)
  assert.equal(options.sampleRate, 16000)
  assert.equal(options.channels, 1)
  assert.equal(buildUpstreamUrl(options).href, 'ws://example.com/v1/ws?future_context_ms=320&sample_rate=16000&channels=1')
  assert.equal(liveValue('plain'), 'plain')
  assert.equal(liveValue(7), 7)
})

test('resolveToken prefers an explicit draft, then the credential store', async () => {
  const stored = {
    get: () => ({
      resolve: async ref => (ref === TOKEN_REF ? { value: 'from-store', source: 'file' } : undefined),
      describe: async () => ({ configured: true, source: 'file', writable: true, masked: 'f…e' }),
    }),
  }
  assert.equal(await resolveToken({ get: name => (name === 'credentials' ? stored.get() : undefined) }), 'from-store')
  assert.equal(await resolveToken({ get: () => undefined }), '', 'no service means no token')
  assert.equal(
    await resolveToken({ get: name => (name === 'credentials' ? { resolve: async () => undefined } : undefined) }),
    '',
    'an unconfigured reference resolves to nothing',
  )
  assert.equal(
    await resolveToken({ get: () => ({ resolve: async () => ({ value: 'stored' }) }) }, '  draft  '),
    'draft',
    'an explicit draft wins and is trimmed',
  )
  assert.equal(
    await resolveToken({ get: () => ({ resolve: async () => ({ value: 'stored' }) }) }, ''),
    '',
    'an explicit empty draft means "no auth" rather than falling back to the store',
  )
  const failing = {
    get: () => ({ resolve: async () => { throw new Error('store is down') } }),
    logger: { warn: () => {} },
  }
  assert.equal(await resolveToken(failing), '', 'a failing store degrades to no token instead of failing the recording')
})

test('readyUrlOf keeps the deployment prefix of the stream path', () => {
  assert.equal(readyUrlOf('ws://example.com/v1/ws?x=1'), 'http://example.com/ready')
  assert.equal(readyUrlOf('wss://stt.example/v1/ws'), 'https://stt.example/ready')
  assert.equal(readyUrlOf('ws://192.168.10.5:8000/stt/v1/ws'), 'http://192.168.10.5:8000/stt/ready')
  assert.equal(readyUrlOf('wss://gw.example.org/voice/stt/v1/ws'), 'https://gw.example.org/voice/stt/ready')
  assert.equal(readyUrlOf('ws://h/stt/ws'), 'http://h/stt/ready')
  assert.equal(readyUrlOf('ws://h/stt/v2/ws'), 'http://h/stt/ready')
  assert.equal(readyUrlOf('ws://h/stt/stream'), 'http://h/stt/ready')
  assert.equal(readyUrlOf('ws://h/'), 'http://h/ready')
  assert.equal(rootReadyUrlOf('ws://h/stt/v1/ws'), 'http://h/ready')
})

test('the probe sends the token to a guarded readiness endpoint', async () => {
  const acceptor = new WebSocketServer({ noServer: true })
  const server = createServer((req, res) => {
    if (req.url === '/ready') {
      if (req.headers.authorization !== 'Bearer secret') {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end('{"reason":"forbidden","auth":false,"auth_enabled":true}')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"reason":"ok"}')
      return
    }
    res.writeHead(404).end()
  })
  server.on('upgrade', (req, socket, head) => {
    acceptor.handleUpgrade(req, socket, head, peer => { peer.on('error', () => {}) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const good = await probeUpstream(probeOptions(port, 'secret'), { timeoutMs: 2000 })
    assert.equal(good.ok, true, JSON.stringify(good))
    const bad = await probeUpstream(probeOptions(port, 'wrong'), { timeoutMs: 2000 })
    assert.equal(bad.ok, false)
    assert.equal(bad.code, 'auth')
  } finally {
    acceptor.close()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('the probe accepts a recognizer mounted under a path prefix', async () => {
  const acceptor = new WebSocketServer({ noServer: true })
  const prefix = '/stt'
  const server = createServer((req, res) => {
    if (req.url === `${prefix}/ready`) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"reason":"ok"}')
      return
    }
    res.writeHead(404).end()
  })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://fake.invalid')
    if (url.pathname !== `${prefix}/v1/ws`) {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return
    }
    acceptor.handleUpgrade(req, socket, head, peer => { peer.on('error', () => {}) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const verdict = await probeUpstream({
      url: `ws://127.0.0.1:${port}${prefix}/v1/ws`,
      token: '',
      futureContextMs: 320,
      sampleRate: 16000,
      channels: 1,
    }, { timeoutMs: 2000 })
    assert.equal(verdict.ok, true, JSON.stringify(verdict))
  } finally {
    acceptor.close()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('the probe falls back to the origin root when the prefix has no /ready', async () => {
  const acceptor = new WebSocketServer({ noServer: true })
  const server = createServer((req, res) => {
    if (req.url === '/ready') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"reason":"ok"}')
      return
    }
    res.writeHead(404).end()
  })
  server.on('upgrade', (req, socket, head) => {
    acceptor.handleUpgrade(req, socket, head, peer => { peer.on('error', () => {}) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try {
    const verdict = await probeUpstream({
      url: `ws://127.0.0.1:${port}/stt/v1/ws`,
      token: '',
      futureContextMs: 320,
      sampleRate: 16000,
      channels: 1,
    }, { timeoutMs: 2000 })
    assert.equal(verdict.ok, true, JSON.stringify(verdict))
  } finally {
    acceptor.close()
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
})

test('the connection probe reports a healthy recognizer', async () => {
  const recognizer = await fakeRecognizer()
  try {
    const verdict = await probeUpstream(probeOptions(recognizer.port), { timeoutMs: 2000 })
    assert.equal(verdict.ok, true)
    assert.ok(verdict.latencyMs >= 0)
  } finally {
    await recognizer.close()
  }
})

test('the connection probe reports a token the server refuses', async () => {
  const recognizer = await fakeRecognizer({ token: 'right' })
  try {
    const verdict = await probeUpstream(probeOptions(recognizer.port, 'wrong'), { timeoutMs: 2000 })
    assert.equal(verdict.ok, false)
    assert.equal(verdict.code, 'auth')
  } finally {
    await recognizer.close()
  }
})

test('the connection probe reports a model that is still loading', async () => {
  const recognizer = await fakeRecognizer({ ready: 503 })
  try {
    const verdict = await probeUpstream(probeOptions(recognizer.port), { timeoutMs: 2000 })
    assert.equal(verdict.ok, false)
    assert.equal(verdict.code, 'not-ready')
  } finally {
    await recognizer.close()
  }
})

test('the connection probe reports an occupied stream slot', async () => {
  const recognizer = await fakeRecognizer({ busy: true })
  try {
    const verdict = await probeUpstream(probeOptions(recognizer.port), { timeoutMs: 2000 })
    assert.equal(verdict.ok, false)
    assert.equal(verdict.code, 'busy')
  } finally {
    await recognizer.close()
  }
})

test('the connection probe reports an unreachable server', async () => {
  const recognizer = await fakeRecognizer()
  const port = recognizer.port
  await recognizer.close()
  const verdict = await probeUpstream(probeOptions(port), { timeoutMs: 1500 })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.code, 'unreachable')
})

test('buildUpstreamUrl sets the streaming parameters and keeps the token host-side', () => {
  const url = buildUpstreamUrl({
    url: 'ws://example.com/v1/ws',
    futureContextMs: 320,
    sampleRate: 16000,
    channels: 1,
    token: 'secret',
  })
  assert.equal(
    url.href,
    'ws://example.com/v1/ws?future_context_ms=320&sample_rate=16000&channels=1&token=secret',
  )

  const bare = buildUpstreamUrl({
    url: 'ws://h:1/v1/ws',
    futureContextMs: 640,
    sampleRate: 8000,
    channels: 2,
    token: '',
  })
  assert.equal(bare.searchParams.get('token'), null)
  assert.equal(bare.searchParams.get('future_context_ms'), '640')
  assert.equal(bare.searchParams.get('sample_rate'), '8000')
  assert.equal(bare.searchParams.get('channels'), '2')
})

test('parseControlMessage accepts only flush and stop', () => {
  assert.deepEqual(parseControlMessage('{"type":"flush"}'), { type: 'flush' })
  assert.deepEqual(parseControlMessage('{"type":"stop"}'), { type: 'stop' })
  assert.equal(parseControlMessage('{"type":"other"}'), null)
  assert.equal(parseControlMessage('not json'), null)
  assert.equal(parseControlMessage('42'), null)
  assert.equal(parseControlMessage('null'), null)
})

test('relay streams audio up, recognition down, and passes flush through', async () => {
  const gigaam = await fakeGigaam()
  const upstream = new WebSocket(`ws://127.0.0.1:${gigaam.port}`)
  let settle
  const done = new Promise(resolve => { settle = resolve })
  const browserServer = await browserLeg(browser => {
    relaySession({
      browser,
      upstream,
      limits: { maxFrameBytes: 65536, maxDurationMs: 600000 },
      onDone: settle,
    })
  })
  const client = new WebSocket(`ws://127.0.0.1:${browserServer.address().port}`)
  await opened(client)
  await opened(upstream)
  const gigaamSide = await gigaam.side

  const audio = Buffer.from([1, 2, 3, 4])
  client.send(audio)
  const upFrame = await nextMessage(gigaamSide)
  assert.equal(upFrame.isBinary, true)
  assert.deepEqual(Buffer.from(upFrame.data), audio)

  client.send('{"type":"flush"}')
  const control = await nextMessage(gigaamSide)
  assert.equal(control.isBinary, false)
  assert.deepEqual(JSON.parse(control.data.toString()), { type: 'flush' })

  gigaamSide.send(JSON.stringify({ type: 'partial', text: 'При' }))
  const partial = await nextMessage(client)
  assert.deepEqual(JSON.parse(partial.data.toString()), { type: 'partial', text: 'При' })

  gigaamSide.send(JSON.stringify({ type: 'final', text: 'Привет' }))
  const final = await nextMessage(client)
  assert.deepEqual(JSON.parse(final.data.toString()), { type: 'final', text: 'Привет' })

  client.close()
  await done
  await closed(upstream)
  await new Promise(resolve => browserServer.close(resolve))
  await new Promise(resolve => gigaam.server.close(resolve))
})

test('relay queues audio sent before the upstream opens', async () => {
  let settle
  const done = new Promise(resolve => { settle = resolve })
  const sent = []
  const listeners = new Map()
  const upstream = {
    readyState: WebSocket.CONNECTING,
    on(event, listener) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(listener)
    },
    send(data, options) { sent.push({ data, options }) },
    close() {
      this.readyState = WebSocket.CLOSED
      for (const listener of listeners.get('close') ?? []) listener()
    },
  }
  const browserServer = await browserLeg(browser => {
    relaySession({
      browser,
      upstream,
      limits: { maxFrameBytes: 65536, maxDurationMs: 600000 },
      onDone: settle,
    })
  })
  const client = new WebSocket(`ws://127.0.0.1:${browserServer.address().port}`)
  await opened(client)
  client.send(Buffer.from([9, 8, 7]))
  client.send('{"type":"flush"}')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sent, [], 'nothing flows while the upstream connects')

  upstream.readyState = WebSocket.OPEN
  for (const listener of listeners.get('open') ?? []) listener()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sent.map(entry => Buffer.from(entry.data)), [Buffer.from([9, 8, 7]), Buffer.from('{"type":"flush"}')])
  assert.equal(sent[0].options?.binary, true)
  assert.equal(sent[1].options, undefined)

  client.close()
  await done
  await new Promise(resolve => browserServer.close(resolve))
})

test('relay refuses an oversized frame and closes both legs', async () => {
  const gigaam = await fakeGigaam()
  const upstream = new WebSocket(`ws://127.0.0.1:${gigaam.port}`)
  await opened(upstream)
  await gigaam.side
  let settle
  const done = new Promise(resolve => { settle = resolve })
  const browserServer = await browserLeg(browser => {
    relaySession({
      browser,
      upstream,
      limits: { maxFrameBytes: 4, maxDurationMs: 600000 },
      onDone: settle,
    })
  })
  const client = new WebSocket(`ws://127.0.0.1:${browserServer.address().port}`)
  await opened(client)
  client.send(Buffer.from([1, 2, 3, 4, 5]))
  const error = await nextMessage(client)
  const parsed = JSON.parse(error.data.toString())
  assert.equal(parsed.type, 'error')
  assert.equal(parsed.code, 'frame-too-large')

  await done
  await closed(upstream)
  await new Promise(resolve => browserServer.close(resolve))
  await new Promise(resolve => gigaam.server.close(resolve))
})

test('relay enforces the duration cap', async () => {
  const gigaam = await fakeGigaam()
  const upstream = new WebSocket(`ws://127.0.0.1:${gigaam.port}`)
  await opened(upstream)
  await gigaam.side
  let settle
  const done = new Promise(resolve => { settle = resolve })
  const browserServer = await browserLeg(browser => {
    relaySession({
      browser,
      upstream,
      limits: { maxFrameBytes: 65536, maxDurationMs: 60 },
      onDone: settle,
    })
  })
  const client = new WebSocket(`ws://127.0.0.1:${browserServer.address().port}`)
  await opened(client)
  const error = await nextMessage(client)
  const parsed = JSON.parse(error.data.toString())
  assert.equal(parsed.type, 'error')
  assert.equal(parsed.code, 'max-duration')

  await done
  await closed(upstream)
  await new Promise(resolve => browserServer.close(resolve))
  await new Promise(resolve => gigaam.server.close(resolve))
})

test('a final transcript followed by the recognizer close ends the session without an error', async () => {
  const gigaam = await fakeGigaam()
  const upstream = new WebSocket(`ws://127.0.0.1:${gigaam.port}`)
  let settle
  const done = new Promise(resolve => { settle = resolve })
  const browserServer = await browserLeg(browser => {
    relaySession({
      browser,
      upstream,
      limits: { maxFrameBytes: 65536, maxDurationMs: 600000 },
      onDone: settle,
    })
  })
  const client = new WebSocket(`ws://127.0.0.1:${browserServer.address().port}`)
  await opened(client)
  await opened(upstream)
  const gigaamSide = await gigaam.side

  const frames = []
  client.on('message', data => frames.push(JSON.parse(data.toString())))
  client.send('{"type":"flush"}')
  await nextMessage(gigaamSide)
  gigaamSide.send(JSON.stringify({ type: 'final', text: 'Готово' }))
  await new Promise(resolve => setTimeout(resolve, 20))
  gigaamSide.close()

  await done
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.deepEqual(frames, [{ type: 'final', text: 'Готово' }], 'no error frame after the final')

  await closed(client)
  await new Promise(resolve => browserServer.close(resolve))
  await new Promise(resolve => gigaam.server.close(resolve))
})

/** Fake response object capturing status and body for route tests. */
function fakeResponse() {
  const record = { status: undefined, headers: undefined, body: undefined }
  return {
    record,
    writeHead(status, headers) { record.status = status; record.headers = headers; return this },
    end(body) { record.body = body; return this },
  }
}

/** Fake plugin context exposing the route registry and a connection stub. */
function fakeCtx(connection) {
  const routes = []
  const upgrades = []
  const ctx = {
    connection,
    webServer: {
      register: route => { routes.push(route); return () => {} },
      registerUpgrade: route => { upgrades.push(route); return () => {} },
    },
    effect: fn => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    logger: { info: () => {}, warn: () => {}, debug: () => {} },
    get: () => undefined,
  }
  return { ctx, routes, upgrades }
}

test('routes rely on the web server admission on DSH 0.3.0 and keep the owner check', async () => {
  // 0.3.0: connection has neither admitConnection nor requestRejection.
  const { ctx, routes, upgrades } = fakeCtx({ admit: () => ({ peer: {} }), browserPeer: {} })
  apply(ctx, Config['~standard'].validate({}).value)
  const upgrade = upgrades.find(route => route.path === UPGRADE_PATH)
  const check = routes.find(route => route.path === CHECK_PATH)
  assert.equal(upgrade.auth, 'required')
  assert.equal(check.auth, 'required')

  const ended = []
  const socket = { ended: false, on: () => {}, once: () => {}, end: data => { ended.push(data) }, destroy: () => {} }
  await upgrade.handler({ method: 'GET', headers: {}, url: UPGRADE_PATH }, socket, Buffer.alloc(0), { principal: { kind: 'anonymous' } })
  assert.match(ended[0], /^HTTP\/1\.1 403 Forbidden/u, 'a non-owner Peer is refused without touching the recognizer')

  const response = fakeResponse()
  await check.handler({ method: 'POST', headers: {}, on: () => {} }, response, { principal: { kind: 'anonymous' } })
  assert.equal(response.record.status, 403, 'the check route also refuses a non-owner Peer')
})

test('routes keep the manual admission gate on DSH 0.2.x', async () => {
  const { ctx, routes, upgrades } = fakeCtx({
    admitConnection: () => ({ rejection: 401 }),
    requestRejection: () => 401,
  })
  apply(ctx, Config['~standard'].validate({}).value)
  const upgrade = upgrades.find(route => route.path === UPGRADE_PATH)
  const check = routes.find(route => route.path === CHECK_PATH)

  const ended = []
  const socket = { on: () => {}, once: () => {}, end: data => { ended.push(data) }, destroy: () => {} }
  await upgrade.handler({ method: 'GET', headers: {}, url: UPGRADE_PATH }, socket, Buffer.alloc(0))
  assert.match(ended[0], /^HTTP\/1\.1 401 Unauthorized/u)

  const response = fakeResponse()
  await check.handler({ method: 'POST', headers: {}, on: () => {} }, response)
  assert.equal(response.record.status, 401)
  assert.equal(response.record.body, 'unauthorized')
})
