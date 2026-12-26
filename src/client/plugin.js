// XYX Bot browser half: opening DSH lands straight on the team panel.
// The client plugin mounts a fullscreen overlay iframe (/xyx-team)
// on apply, so the shell opens on the partner wall; 「回对话」 hides
// it back to the chat, the heart launcher reopens it. Auto-open can
// be turned off (localStorage xyx-auto-open=off) from the overlay.
// lib/client.js is the same logic in wire form; tests lock both.

export const LAUNCHER_ID = 'xyx-team-launcher'
export const OVERLAY_ID = 'xyx-team-overlay'
export const PANEL_PATH = '/xyx-team'
export const AUTO_KEY = 'xyx-auto-open'

export function createClientPlugin(env = {}) {
  const doc = env.document ?? (typeof document !== 'undefined' ? document : null)
  const win = env.window ?? (typeof window !== 'undefined' ? window : null)
  return {
    name: 'xingyunxin-bot-team',
    apply() {
      if (!doc || !win || !doc.body) return () => {}
      if (doc.getElementById?.(LAUNCHER_ID)) return () => {}
      const store = env.localStorage ?? win.localStorage ?? null
      const autoOff = () => { try { return store?.getItem(AUTO_KEY) === 'off' } catch { return false } }

      const overlay = doc.createElement('div')
      overlay.id = OVERLAY_ID
      overlay.setAttribute('style', 'position:fixed;inset:0;z-index:9998;background:#fff;display:none;flex-direction:column;')
      const bar = doc.createElement('div')
      bar.setAttribute('style', 'display:flex;gap:8px;align-items:center;padding:8px 16px;background:#141418;color:#fff;font:600 14px system-ui;')
      const title = doc.createElement('span')
      title.textContent = '♥ 幸运鑫 Bot 团'
      title.setAttribute('style', 'flex:1;')
      const offBtn = doc.createElement('button')
      offBtn.textContent = '下次不自动打开'
      offBtn.setAttribute('style', 'border:1px solid rgba(255,255,255,.24);background:transparent;color:#fff;border-radius:999px;padding:4px 12px;cursor:pointer;')
      const backBtn = doc.createElement('button')
      backBtn.textContent = '回对话'
      backBtn.setAttribute('style', 'border:none;background:#fff;color:#7C6CF0;border-radius:999px;padding:5px 16px;cursor:pointer;font-weight:700;')
      const frame = doc.createElement('iframe')
      frame.setAttribute('src', PANEL_PATH)
      frame.setAttribute('style', 'flex:1;width:100%;border:none;')
      bar.appendChild(title); bar.appendChild(offBtn); bar.appendChild(backBtn)
      overlay.appendChild(bar); overlay.appendChild(frame)

      const show = () => { overlay.style.display = 'flex' }
      const hide = () => { overlay.style.display = 'none' }
      // fake-DOM friendly: style may be plain object
      overlay.style = overlay.style ?? {}
      backBtn.addEventListener('click', hide)
      offBtn.addEventListener('click', () => { try { store?.setItem(AUTO_KEY, 'off') } catch {} hide() })

      const el = doc.createElement('button')
      el.id = LAUNCHER_ID
      el.textContent = '♥ 幸运鑫 Bot 团'
      el.title = '打开幸运鑫 Bot 团的团队面板'
      el.setAttribute('style', 'position:fixed;right:16px;bottom:16px;z-index:9999;padding:12px 24px;border-radius:999px;border:none;cursor:pointer;background:#7C6CF0;color:#fff;font:600 15px system-ui;box-shadow:none;')
      el.addEventListener('click', show)

      doc.body.appendChild(overlay)
      doc.body.appendChild(el)
      if (!autoOff()) show()
      return () => { overlay.remove(); el.remove() }
    },
  }
}

export default createClientPlugin()
