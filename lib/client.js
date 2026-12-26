// XYX Bot browser bundle (wire form). Same logic as
// src/client/plugin.js: opening DSH lands on the team panel
// (fullscreen overlay iframe), back button returns to chat,
// heart launcher reopens, auto-open can be turned off.
window.__ModuleLoader__.load({
  id: 'xingyunxin-bot-team',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    var LAUNCHER_ID = 'xyx-team-launcher'
    var OVERLAY_ID = 'xyx-team-overlay'
    var PANEL_PATH = '/xyx-team'
    var AUTO_KEY = 'xyx-auto-open'
    function apply() {
      if (typeof document === 'undefined' || typeof window === 'undefined' || !document.body) return function () {}
      if (document.getElementById && document.getElementById(LAUNCHER_ID)) return function () {}
      var store = null
      try { store = window.localStorage } catch (e) {}
      function autoOff() { try { return store && store.getItem(AUTO_KEY) === 'off' } catch (e) { return false } }
      var overlay = document.createElement('div')
      overlay.id = OVERLAY_ID
      overlay.setAttribute('style', 'position:fixed;inset:0;z-index:9998;background:#fff;display:none;flex-direction:column;')
      if (!overlay.style) overlay.style = {}
      var bar = document.createElement('div')
      bar.setAttribute('style', 'display:flex;gap:8px;align-items:center;padding:8px 16px;background:#141418;color:#fff;font:600 14px system-ui;')
      var title = document.createElement('span')
      title.textContent = '♥ 幸运鑫 Bot 团'
      title.setAttribute('style', 'flex:1;')
      var offBtn = document.createElement('button')
      offBtn.textContent = '下次不自动打开'
      offBtn.setAttribute('style', 'border:1px solid rgba(255,255,255,.24);background:transparent;color:#fff;border-radius:999px;padding:4px 12px;cursor:pointer;')
      var backBtn = document.createElement('button')
      backBtn.textContent = '回对话'
      backBtn.setAttribute('style', 'border:none;background:#fff;color:#7C6CF0;border-radius:999px;padding:5px 16px;cursor:pointer;font-weight:700;')
      var frame = document.createElement('iframe')
      frame.setAttribute('src', PANEL_PATH)
      frame.setAttribute('style', 'flex:1;width:100%;border:none;')
      bar.appendChild(title); bar.appendChild(offBtn); bar.appendChild(backBtn)
      overlay.appendChild(bar); overlay.appendChild(frame)
      function show() { overlay.style.display = 'flex' }
      function hide() { overlay.style.display = 'none' }
      backBtn.addEventListener('click', hide)
      offBtn.addEventListener('click', function () { try { store && store.setItem(AUTO_KEY, 'off') } catch (e) {} hide() })
      var el = document.createElement('button')
      el.id = LAUNCHER_ID
      el.textContent = '♥ 幸运鑫 Bot 团'
      el.title = '打开幸运鑫 Bot 团的团队面板'
      el.setAttribute('style', 'position:fixed;right:16px;bottom:16px;z-index:9999;padding:12px 24px;border-radius:999px;border:none;cursor:pointer;background:#7C6CF0;color:#fff;font:600 15px system-ui;box-shadow:none;')
      el.addEventListener('click', show)
      document.body.appendChild(overlay)
      document.body.appendChild(el)
      if (!autoOff()) show()
      return function () { overlay.remove(); el.remove() }
    }
    exports.name = 'xingyunxin-bot-team'
    exports.apply = apply
    return module.exports
  },
})
