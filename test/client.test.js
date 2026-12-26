import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { createClientPlugin, LAUNCHER_ID, OVERLAY_ID, PANEL_PATH } from '../src/client/plugin.js'

function fakeDom(store = {}) {
  const byId = new Map()
  function makeElement(tag) {
    return {
      tag, id: '', textContent: '', title: '', attrs: {}, listeners: {},
      removed: false, style: {}, children: [],
      setAttribute(name, value) { this.attrs[name] = value },
      addEventListener(name, fn) { this.listeners[name] = fn },
      appendChild(el) { this.children.push(el); if (el.id) byId.set(el.id, el) },
      click() { this.listeners.click?.() },
      remove() { this.removed = true; if (byId.get(this.id) === this) byId.delete(this.id) },
    }
  }
  const document = {
    body: makeElement('body'),
    createElement: makeElement,
    getElementById: (id) => byId.get(id) ?? null,
  }
  const localStorage = {
    getItem: (k) => store[k] ?? null,
    setItem: (k, v) => { store[k] = v },
  }
  const window = { localStorage }
  return { document, window, localStorage, store }
}

function exercisePlugin(plugin, dom) {
  const dispose = plugin.apply({})
  const launcher = dom.document.getElementById(LAUNCHER_ID)
  const overlay = dom.document.getElementById(OVERLAY_ID)
  assert.ok(launcher && overlay, 'launcher + overlay added')
  assert.equal(overlay.style.display, 'flex', 'panel auto-opens on load')
  const frame = overlay.children[1]
  assert.equal(frame.attrs.src, PANEL_PATH)
  const bar = overlay.children[0]
  bar.children[2].click() // 回对话
  assert.equal(overlay.style.display, 'none')
  launcher.click()
  assert.equal(overlay.style.display, 'flex', 'launcher reopens')
  bar.children[1].click() // 下次不自动打开
  assert.equal(dom.store['xyx-auto-open'], 'off')
  assert.equal(overlay.style.display, 'none')
  dispose()
  assert.equal(launcher.removed, true)
}

test('client: source auto-opens panel, back/launcher/off work', () => {
  const dom = fakeDom()
  exercisePlugin(createClientPlugin({ document: dom.document, window: dom.window, localStorage: dom.localStorage }), dom)
})

test('client: auto-open off stays on chat', () => {
  const dom = fakeDom({ 'xyx-auto-open': 'off' })
  const dispose = createClientPlugin({ document: dom.document, window: dom.window, localStorage: dom.localStorage }).apply({})
  assert.notEqual(dom.document.getElementById(OVERLAY_ID).style.display, 'flex')
  dispose()
})

test('client: shipped bundle same behaviour in wire form', () => {
  const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const registrations = []
  const dom = fakeDom()
  runInNewContext(source, {
    window: { ...dom.window, __ModuleLoader__: { load: (r) => registrations.push(r) } },
    document: dom.document,
  })
  assert.equal(registrations.length, 1)
  const plugin = registrations[0].factory(() => { throw new Error('no externals') })
  exercisePlugin(plugin, dom)
})

test('client: apply is a no-op without a DOM', () => {
  const dispose = createClientPlugin({ document: null, window: null }).apply({})
  dispose()
})
