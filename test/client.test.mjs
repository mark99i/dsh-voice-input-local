/**
 * Browser-half smoke test: the module registers into the expected slot with
 * the expected options and registers its locale dictionaries. Rendering and
 * capture are React's and the browser's concern; the fake `react` below only
 * has to satisfy module initialization and the hook names the components call.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

/** Mini hook runtime: one mounted component at a time, enough for these pages. */
const hooks = { index: 0, effectIndex: 0, states: [] }

/** Minimal React surface: a hand-rolled renderer for one pass over a component. */
const reactStub = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  useState(initial) {
    const index = hooks.index++
    if (hooks.states[index] === undefined) {
      hooks.states[index] = typeof initial === 'function' ? initial() : initial
    }
    return [hooks.states[index], next => {
      hooks.states[index] = typeof next === 'function' ? next(hooks.states[index]) : next
    }]
  },
  useEffect(effect) {
    const key = 'effect:' + hooks.effectIndex++
    if (hooks.states[key] === undefined) {
      hooks.states[key] = true
      effect()
    }
  },
  useCallback: fn => fn,
  useId: () => 'id',
  useRef: value => ({ current: value }),
  cloneElement: (element, props) => ({ ...element, props: { ...element.props, ...props } }),
  Fragment: 'Fragment',
}

/** Let queued promise callbacks (credential describe, save) run. */
async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
}

/** Mount one component: each call renders it again with the mounted hook state. */
function createRenderer(component) {
  const states = []
  return function render(props) {
    hooks.states = states
    hooks.index = 0
    hooks.effectIndex = 0
    return component(props)
  }
}

/** Depth-first search of a rendered tree for one predicate. */
function find(node, predicate) {
  if (node === null || typeof node !== 'object') return undefined
  if (predicate(node)) return node
  for (const child of node.children ?? []) {
    const match = find(child, predicate)
    if (match !== undefined) return match
  }
  return undefined
}

/** Load the browser module once and hand back the plugin object its factory returns. */
let cachedModule
async function loadClient() {
  if (cachedModule === undefined) {
    let definition
    globalThis.window = {
      __ModuleLoader__: { load: value => { definition = value } },
    }
    await import('../client.js')
    assert.ok(definition, 'the module registered itself')
    assert.equal(definition.id, 'dsh-voice-input-local')
    cachedModule = definition.factory(name => {
      if (name === 'react') return reactStub
      throw new Error(`unexpected module request: ${name}`)
    })
  }
  return cachedModule
}

/** Run the module's apply against fake Client services and collect registrations. */
function mount(module) {
  const effects = []
  const slotInjections = []
  const injections = []
  const fakeForm = { getSnapshot: () => ({ status: 'ready', value: {}, revision: 0, writable: true }), subscribe: () => () => {}, mutate: async () => true }
  const credentialCalls = []
  const credentialRemote = {
    describe: async refs => {
      credentialCalls.push({ op: 'describe', refs })
      return { ok: true, value: { VOICE_INPUT_LOCAL_TOKEN: { configured: true, source: 'file', writable: true, masked: 'abc…xyz' } } }
    },
    set: async (ref, value) => { credentialCalls.push({ op: 'set', ref, value }); return { ok: true } },
    unset: async ref => { credentialCalls.push({ op: 'unset', ref }); return { ok: true } },
  }
  const ctx = {
    effect(fn, label) {
      effects.push({ label, disposer: fn() })
    },
    locale: {
      register: (ns, dicts) => {
        effects.push({ label: `locale:${ns}` })
        assert.equal(ns, 'voice-input-local')
        assert.ok(dicts.en && dicts.ru, 'both dictionary languages registered')
        return () => {}
      },
      bind: () => key => key,
    },
    slots: {
      inject: (key, callback) => {
        slotInjections.push({ key, effect: callback() })
      },
      register: (options, component) => ({ options, component }),
    },
    inject: (names, callback) => {
      injections.push(names)
      const scope = {
        configForms: { get: () => fakeForm },
        slots: ctx.slots,
        locale: { bind: () => key => key },
        remote: { credentials: credentialRemote },
      }
      callback(scope)
    },
    get: name => (name === 'configForms' ? { get: () => fakeForm } : undefined),
  }
  module.apply(ctx)
  return { effects, slotInjections, injections, credentialCalls }
}

test('the client module registers its dictionaries and the composer seat', async () => {
  const module = await loadClient()
  assert.deepEqual(module.inject, ['slots', 'locale'])

  const { effects, slotInjections } = mount(module)
  assert.ok(effects.some(effect => effect.label === 'voice-input-local: dictionaries'))

  const composer = slotInjections.find(injection => injection.key === 'conversation.input.activity')
  assert.ok(composer, 'the composer seat is registered')
  assert.equal(composer.effect.options.name, 'conversation.input.activity')
  assert.equal(composer.effect.options.locale, 'voice-input-local')
  assert.equal(typeof composer.effect.component, 'function')
})

test('the client module registers the Plugins configuration page for its row', async () => {
  const module = await loadClient()
  const { slotInjections } = mount(module)

  const page = slotInjections.find(injection => injection.key === 'plugins.row.config')
  assert.ok(page, 'the row configuration page is registered')
  assert.equal(page.effect.options.name, 'plugins.row.config')
  assert.equal(page.effect.options.key, 'dsh-voice-input-local#voice-input-local')
  assert.equal(page.effect.options.locale, 'voice-input-local')
  assert.equal(typeof page.effect.component, 'function')
})

test('the same page is a Settings section with a plugin-owned form', async () => {
  const module = await loadClient()
  const { slotInjections, injections } = mount(module)

  const section = slotInjections.find(injection => injection.key === 'settings.section')
  assert.ok(section, 'the Settings section is registered')
  assert.equal(section.effect.options.name, 'settings.section')
  assert.equal(section.effect.options.id, 'voice-input-local')
  assert.equal(typeof section.effect.component, 'function')
  const injected = section.effect.options.inject()
  const form = injected.resolveForm()
  assert.ok(form, 'the section resolves its own config form lazily')
  assert.equal(typeof form.getSnapshot, 'function')
  assert.deepEqual(injections, [['remote', 'remote.credentials']],
    'the credentials Remote needs `remote` injected as well as its namespace')
})

test('the dictionaries carry the UI strings both languages need', async () => {
  const module = await loadClient()
  const seen = {}
  const ctx = {
    effect: fn => fn(),
    locale: { register: (ns, dicts) => { seen.dicts = dicts; return () => {} }, bind: () => key => key },
    slots: { inject: () => {}, register: () => ({}) },
    inject: () => {},
    get: () => undefined,
  }
  module.apply(ctx)
  const keys = ['dictate', 'dictateHint', 'stop', 'stopHint', 'failedMic', 'failedMicPermission',
    'failedConnection', 'failedFinalTimeout', 'failedBusy', 'failedMaxDuration', 'failedUpstream',
    'urlLabel', 'urlHint', 'authLabel', 'authHint', 'save', 'saving', 'saved', 'saveFailed',
    'readOnly', 'settingsUnavailable', 'show', 'hide', 'summary', 'sectionLabel',
    'check', 'checking', 'checkOk', 'checkAuth', 'checkNotReady', 'checkBusy', 'checkUnreachable',
    'checkFailed']
  for (const language of ['en', 'ru']) {
    for (const key of keys) {
      assert.equal(typeof seen.dicts[language][key], 'string', `${language}.${key}`)
    }
  }
})

test('the settings page stages the URL and keeps the token out of the config', async () => {
  const module = await loadClient()
  const { slotInjections } = mount(module)
  const SettingsPage = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.component
  const pageInject = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.options.inject()
  const render = createRenderer(SettingsPage)

  const calls = []
  const snapshot = { status: 'ready', value: { url: 'ws://example.com/v1/ws' }, base: {}, user: {}, revision: 7, writable: true }
  const form = { state: snapshot, mutate: async ops => { calls.push({ ops }); return true } }
  const translate = key => key
  const props = { form, t: translate, credentials: pageInject.credentials }

  assert.equal(render({ view: 'summary', form, t: translate }), 'summary')

  const tree = render({ ...props, view: 'page' })
  const urlInput = find(tree, node => node.props?.id === 'dsh-voice-input-local-url')
  const save = find(tree, node => node.props?.className === 'dsh-voice-input-local-save')
  assert.ok(urlInput, 'the URL field renders')
  assert.equal(urlInput.props.value, 'ws://example.com/v1/ws')
  assert.equal(save.props.disabled, true, 'nothing to save before an edit')

  urlInput.props.onChange({ target: { value: 'ws://10.0.0.5:9000/v1/ws' } })
  const edited = render({ ...props, view: 'page' })
  const editedSave = find(edited, node => node.props?.className === 'dsh-voice-input-local-save')
  await editedSave.props.onClick()
  assert.deepEqual(calls[0].ops, [{ op: 'set', path: ['url'], value: 'ws://10.0.0.5:9000/v1/ws' }],
    'only the URL is a Config write; the token never lands in the config document')
})

test('the token field is write-only and saves into the credential store', async () => {
  const module = await loadClient()
  const { slotInjections, credentialCalls } = mount(module)
  const SettingsPage = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.component
  const pageInject = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.options.inject()
  const render = createRenderer(SettingsPage)

  const form = { state: { status: 'ready', value: { url: 'ws://h/v1/ws' }, base: {}, user: {}, revision: 1, writable: true }, mutate: async () => true }
  const props = { form, t: (key, values) => (values === undefined ? key : `${key}:${JSON.stringify(values)}`), credentials: pageInject.credentials }

  render({ ...props, view: 'page' })
  await settle()
  const tree = render({ ...props, view: 'page' })
  const authInput = find(tree, node => node.props?.id === 'dsh-voice-input-local-auth')
  assert.ok(authInput, 'the auth field renders')
  assert.equal(authInput.props.value, '', 'the stored value is never put into the field')
  assert.equal(authInput.props.placeholder, '••••••••', 'presence is shown as a placeholder')
  const status = find(tree, node => node.children?.includes?.('tokenStoredMasked:{"source":"file","masked":"abc…xyz"}'))
  assert.ok(status, 'the status line reports source and masked preview')

  const removal = find(tree, node => node.props?.className === 'dsh-voice-input-local-token-action' && node.children?.[0] === 'tokenRemove')
  assert.ok(removal, 'the remove control renders because a token is stored')
  assert.equal(removal.props.disabled, false)

  // Saving the typed value goes to the credentials Remote, not to Config.
  authInput.props.onChange({ target: { value: '  secret-token  ' } })
  const edited = render({ ...props, view: 'page' })
  const saveToken = find(edited, node => node.props?.className === 'dsh-voice-input-local-token-action' && node.children?.[0] === 'tokenSave')
  assert.equal(saveToken.props.disabled, false)
  await saveToken.props.onClick()
  assert.deepEqual(credentialCalls.filter(call => call.op === 'set'), [
    { op: 'set', ref: 'VOICE_INPUT_LOCAL_TOKEN', value: 'secret-token' },
  ])
})

test('removing the stored token clears the credential', async () => {
  const module = await loadClient()
  const { slotInjections, credentialCalls } = mount(module)
  const SettingsPage = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.component
  const pageInject = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.options.inject()
  const render = createRenderer(SettingsPage)

  const form = { state: { status: 'ready', value: { url: 'ws://h/v1/ws' }, base: {}, user: {}, revision: 1, writable: true }, mutate: async () => true }
  const tree = render({ form, t: key => key, credentials: pageInject.credentials, view: 'page' })
  const remove = find(tree, node => node.props?.className === 'dsh-voice-input-local-token-action' && node.children?.[0] === 'tokenRemove')
  await remove.props.onClick()
  assert.deepEqual(credentialCalls.filter(call => call.op === 'unset'), [
    { op: 'unset', ref: 'VOICE_INPUT_LOCAL_TOKEN' },
  ])
})

test('the settings page reports a read-only deployment', async () => {
  const module = await loadClient()
  const { slotInjections } = mount(module)
  const SettingsPage = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.component
  const render = createRenderer(SettingsPage)
  const form = {
    state: { status: 'ready', value: { url: 'ws://h/v1/ws' }, base: {}, user: {}, revision: 1, writable: false },
    mutate: async () => true,
  }
  const tree = render({ view: 'page', form, t: key => key })
  const urlInput = find(tree, node => node.props?.id === 'dsh-voice-input-local-url')
  assert.equal(urlInput.props.disabled, true)
  assert.ok(find(tree, node => node.children?.includes('readOnly')), 'the read-only hint renders')
})

test('the check button asks the Host to probe the drafted URL and token', async () => {
  const module = await loadClient()
  const { slotInjections } = mount(module)
  const SettingsPage = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.component
  const render = createRenderer(SettingsPage)

  const requests = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (path, init) => {
    requests.push({ path, init })
    return {
      status: 200,
      json: async () => ({ ok: true, latencyMs: 42 }),
    }
  }
  try {
    const form = {
      state: { status: 'ready', value: { url: 'ws://h/v1/ws' }, base: {}, user: {}, revision: 2, writable: true },
      mutate: async () => true,
    }
    const translate = (key, values) => (values === undefined ? key : `${key}:${JSON.stringify(values)}`)

    const tree = render({ view: 'page', form, t: translate })
    const authInput = find(tree, node => node.props?.id === 'dsh-voice-input-local-auth')
    authInput.props.onChange({ target: { value: 'draft-token' } })
    const checked = render({ view: 'page', form, t: translate })
    const button = find(checked, node => node.props?.className === 'dsh-voice-input-local-check')
    assert.ok(button, 'the check button renders')
    assert.equal(button.props.disabled, false)

    await button.props.onClick()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].path, '/voice-input-local/check')
    assert.equal(requests[0].init.method, 'POST')
    assert.equal(requests[0].init.credentials, 'same-origin')
    assert.deepEqual(JSON.parse(requests[0].init.body), { url: 'ws://h/v1/ws', token: 'draft-token' })

    const after = render({ view: 'page', form, t: translate })
    assert.ok(find(after, node => node.children?.some?.(child => String(child).startsWith('checkOk:'))),
      'the success line reports the latency')
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('the check button reports a refused token', async () => {
  const module = await loadClient()
  const { slotInjections } = mount(module)
  const SettingsPage = slotInjections.find(injection => injection.key === 'plugins.row.config').effect.component
  const render = createRenderer(SettingsPage)

  const previousFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    status: 200,
    json: async () => ({ ok: false, code: 'auth', message: 'the server refused the token' }),
  })
  try {
    const form = {
      state: { status: 'ready', value: { url: 'ws://h/v1/ws' }, base: {}, user: {}, revision: 1, writable: true },
      mutate: async () => true,
    }
    const tree = render({ view: 'page', form, t: key => key })
    const button = find(tree, node => node.props?.className === 'dsh-voice-input-local-check')
    await button.props.onClick()
    const after = render({ view: 'page', form, t: key => key })
    const line = find(after, node => node.children?.includes?.('checkAuth'))
    assert.ok(line, 'the refusal maps to the auth hint')
    assert.equal(line.props['data-error'], true)
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('the Settings section renders the same page from the plugin-owned form', async () => {
  const module = await loadClient()
  const { slotInjections } = mount(module)
  const SettingsPage = slotInjections.find(injection => injection.key === 'settings.section').effect.component
  const render = createRenderer(SettingsPage)

  const calls = []
  const fallbackForm = {
    getSnapshot: () => ({ status: 'ready', value: { url: 'ws://h/v1/ws', token: 'from-section' }, base: {}, user: {}, revision: 9, writable: true }),
    subscribe: () => () => {},
    mutate: async (ops, revision) => { calls.push({ ops, revision }); return true },
  }
  const translate = key => key

  // The Settings shell passes only `close`; this plugin supplies the form.
  const tree = render({ close: () => {}, fallbackForm, t: translate })
  const urlInput = find(tree, node => node.props?.id === 'dsh-voice-input-local-url')
  const authInput = find(tree, node => node.props?.id === 'dsh-voice-input-local-auth')
  assert.ok(tree, 'the section renders without a row `view` prop')
  assert.equal(urlInput.props.value, 'ws://h/v1/ws')
  assert.equal(authInput.props.value, '', 'the token field never receives the stored value')

  urlInput.props.onChange({ target: { value: 'ws://2/v1/ws' } })
  const edited = render({ close: () => {}, fallbackForm, t: translate })
  const save = find(edited, node => node.props?.className === 'dsh-voice-input-local-save')
  await save.props.onClick()
  assert.deepEqual(calls, [{
    ops: [{ op: 'set', path: ['url'], value: 'ws://2/v1/ws' }],
    revision: 9,
  }], 'the section fences the URL write with the revision it read; the token is a credential')
})
