// 浏览器操作 v1（0.21.0）：接用户自己电脑的 Chrome/Edge。
//
// 模式选择（说清利弊，选稳的）：
// - 默认「独立资料目录」：XYX 用本机已装的 Chrome/Edge 新开一个
//   窗口，资料目录在 XYX 数据目录下（browser-profile/）。登录由
//   用户自己在这个窗口里完成，登录态只存在这个目录里，XYX 不碰
//   密码、不存凭据；不劫持用户日常浏览器，不用他先关浏览器。
//   代价：第一次要在这个窗口里重新登录各网站一次。
// - 可选「连接已有调试端口」：用户自己用 --remote-debugging-port
//   启动日常浏览器后 XYX 附加上去。好处是现成登录态；代价是
//   日常浏览器要带参数重启、且整个浏览器都暴露给本地调试端口，
//   风险面更大，所以不作默认。
// 协议走 CDP（Chrome DevTools Protocol）直连，不引入 Playwright
// 依赖、不下载浏览器内核，包体积不涨。
//
// 安全闸门（代码强制）：
// - 只读动作（打开/读页面/截图/滚动/等待）免确认；
// - 点击先识别元素：发送/提交/付款/删除/发布类按钮、submit 型
//   按钮，一律生成待确认卡，用户在 XYX 界面点「确认执行」才真点；
// - 填表拒绝密码框（登录用户自己登，XYX 不碰密码）；
// - 域名黑名单可配置，命中直接拒开；
// - 每步动作记日志，可回对话框，用户看得见干了什么。

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

// 可调用浏览器工具的岗位（查资料/看后台类）。财务、供应链等
// 不开放，需要时由队长转派。
export const BROWSER_ROLES = [
  'chief', // 队长
  'brand-strategy', // 小策
  'media-ops', // 小媒
  'data', // 小数
  'copywriter', // 小文
  'designer', // 小设
]

const SENSITIVE_RE = /发送|提交|付款|支付|删除|发布|下单|确认订单|确认付款|转账|提现|充值|购买|立即购买|结算|注销|解绑|授权|同意并|保存并发布|send|submit|pay|delete|publish|checkout|place order|confirm/i

export function classifyClick({ text = '', type = '', role = '' } = {}) {
  const t = String(text).trim()
  if (String(type).toLowerCase() === 'submit') {
    return { sensitive: true, reason: '这是提交型按钮（type=submit），点了会把表单发出去' }
  }
  if (t && SENSITIVE_RE.test(t)) {
    return { sensitive: true, reason: `按钮文字「${t.slice(0, 30)}」属于发送/提交/付款/删除类` }
  }
  return { sensitive: false, reason: '' }
}

export function domainBlocked(url, blockedDomains = []) {
  let host
  try { host = new URL(url).hostname.toLowerCase() } catch { return false }
  return (blockedDomains ?? []).some((d) => {
    const dom = String(d).trim().toLowerCase().replace(/^\*\./, '')
    return dom && (host === dom || host.endsWith(`.${dom}`))
  })
}

export function browserCandidates({ platform = process.platform, env = process.env } = {}) {
  if (env.XYX_BROWSER_PATH) return [{ name: '自定义浏览器', path: env.XYX_BROWSER_PATH }]
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files'
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const local = env.LOCALAPPDATA || ''
    return [
      { name: 'Chrome', path: join(pf, 'Google\\Chrome\\Application\\chrome.exe') },
      { name: 'Chrome', path: join(pf86, 'Google\\Chrome\\Application\\chrome.exe') },
      ...(local ? [{ name: 'Chrome', path: join(local, 'Google\\Chrome\\Application\\chrome.exe') }] : []),
      { name: 'Edge', path: join(pf86, 'Microsoft\\Edge\\Application\\msedge.exe') },
      { name: 'Edge', path: join(pf, 'Microsoft\\Edge\\Application\\msedge.exe') },
    ]
  }
  if (platform === 'darwin') {
    return [
      { name: 'Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { name: 'Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
    ]
  }
  return [
    { name: 'Chrome', path: '/usr/bin/google-chrome' },
    { name: 'Chrome', path: '/usr/bin/google-chrome-stable' },
    { name: 'Chromium', path: '/usr/bin/chromium' },
    { name: 'Chromium', path: '/usr/bin/chromium-browser' },
    { name: 'Edge', path: '/usr/bin/microsoft-edge' },
  ]
}

export function detectBrowser(opts = {}) {
  const exists = opts.existsImpl ?? existsSync
  for (const c of browserCandidates(opts)) {
    if (exists(c.path)) return c
  }
  return null
}

export function humanizeBrowserError(err) {
  const m = String(err?.message ?? err)
  if (/没找到.*Chrome|没找到.*浏览器|ENOENT/.test(m)) {
    return '没成：这台电脑没找到 Chrome 或 Edge。先装一个 Chrome（google.cn/chrome）或用系统自带 Edge，再点连接。'
  }
  if (/EADDRINUSE|端口.*占|address already in use/i.test(m)) {
    return '没成：浏览器调试端口被占了。多半是上次的 XYX 浏览器窗口还没关：关掉它再点连接，或在浏览器盒里换个端口。'
  }
  if (/超时|timeout/i.test(m)) {
    return '没成：浏览器没在时限内回应。页面可能卡住或网络慢，等几秒重试；还不行就断开重连。'
  }
  if (/未连接|not connected/i.test(m)) {
    return '浏览器还没连接。先在对话页左侧「浏览器」盒点连接，在打开的窗口里自己登录要用的网站，再派活。'
  }
  if (/黑名单/.test(m)) return m
  if (/密码/.test(m)) return m
  return `浏览器动作没成：${m}`
}

export function ensureBrowserState(state) {
  if (!state.browser || typeof state.browser !== 'object') {
    state.browser = { blockedDomains: [], log: [], pending: [] }
  }
  if (!Array.isArray(state.browser.blockedDomains)) state.browser.blockedDomains = []
  if (!Array.isArray(state.browser.log)) state.browser.log = []
  if (!Array.isArray(state.browser.pending)) state.browser.pending = []
  return state.browser
}

const ACTION_TIMEOUT_MS = 30000

export function createBrowserService({ state, store, dataDir, outputsDir, config = {}, onLog } = {}) {
  const bs = ensureBrowserState(state)
  const profileDir = join(dataDir, 'browser-profile')
  let conn = null // { child, port, ws, seq, waiters, browserName, mode }
  let page = { url: '', title: '' }

  function log(entry) {
    const item = { id: `blog-${randomUUID().slice(0, 8)}`, at: new Date().toISOString(), ...entry }
    bs.log.push(item)
    if (bs.log.length > 200) bs.log = bs.log.slice(-200)
    store.save()
    if (onLog) { try { onLog(item) } catch {} }
    return item
  }

  function snapshot() {
    const detected = detectBrowser({ env: { ...process.env, ...(config.executablePath ? { XYX_BROWSER_PATH: config.executablePath } : {}) } })
    return {
      connected: Boolean(conn),
      browserName: conn?.browserName ?? detected?.name ?? null,
      detected: detected ? { name: detected.name } : null,
      mode: conn?.mode ?? null,
      page: conn ? { ...page } : null,
      pending: bs.pending.map((p) => ({ ...p })),
      blockedDomains: [...bs.blockedDomains],
      log: [...bs.log].slice(-30).reverse(),
      roles: [...BROWSER_ROLES],
    }
  }

  function setBlockedDomains(list) {
    const clean = [...new Set((Array.isArray(list) ? list : String(list ?? '').split(/[,，\s]+/))
      .map((s) => String(s).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
      .filter(Boolean))].slice(0, 100)
    bs.blockedDomains = clean
    store.save()
    return snapshot()
  }

  async function fetchJson(url, opts = {}) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 8000)
    try {
      const res = await fetch(url, { ...opts, signal: ctrl.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return await res.json()
    } finally { clearTimeout(timer) }
  }

  function cdpSend(method, params = {}, timeoutMs = ACTION_TIMEOUT_MS) {
    if (!conn?.ws || conn.ws.readyState !== 1) {
      return Promise.reject(new Error('浏览器未连接'))
    }
    const id = ++conn.seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.waiters.delete(id)
        reject(new Error(`浏览器动作超时（${Math.round(timeoutMs / 1000)}s）：${method}`))
      }, timeoutMs)
      conn.waiters.set(id, { resolve, reject, timer })
      conn.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async function evaluate(expression, timeoutMs = ACTION_TIMEOUT_MS) {
    const r = await cdpSend('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true,
    }, timeoutMs)
    if (r.exceptionDetails) {
      const msg = r.exceptionDetails.exception?.description || r.exceptionDetails.text || '页面脚本出错'
      throw new Error(String(msg).split('\n')[0])
    }
    return r.result?.value
  }

  async function refreshPage() {
    try {
      const v = await evaluate('({url: location.href, title: document.title})', 8000)
      if (v) page = { url: v.url ?? '', title: v.title ?? '' }
    } catch {}
    return page
  }

  async function attachWs(port, browserName, mode, child) {
    const targets = await fetchJson(`http://127.0.0.1:${port}/json/list`)
    let target = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
    if (!target) {
      target = await fetchJson(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })
    }
    if (!target?.webSocketDebuggerUrl) throw new Error('浏览器开了但没拿到可控制的页面，请关掉重试')
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    conn = { child: child ?? null, port, ws, seq: 0, waiters: new Map(), browserName, mode }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接浏览器超时')), 10000)
      ws.onopen = () => { clearTimeout(timer); resolve() }
      ws.onerror = () => { clearTimeout(timer); reject(new Error('连接浏览器失败（调试通道没通）')) }
    })
    ws.onmessage = (ev) => {
      let msg
      try { msg = JSON.parse(String(ev.data)) } catch { return }
      const w = conn?.waiters.get(msg.id)
      if (!w) return
      conn.waiters.delete(msg.id)
      clearTimeout(w.timer)
      if (msg.error) w.reject(new Error(msg.error.message || '浏览器返回错误'))
      else w.resolve(msg.result ?? {})
    }
    ws.onclose = () => {
      if (conn?.ws === ws) {
        for (const w of conn.waiters.values()) { clearTimeout(w.timer); w.reject(new Error('浏览器窗口已关闭，连接断开')) }
        conn = null
        page = { url: '', title: '' }
      }
    }
    await cdpSend('Page.enable')
    await cdpSend('Runtime.enable')
    await refreshPage()
  }

  async function connect(opts = {}) {
    if (conn) return snapshot()
    const mode = opts.mode === 'attach' ? 'attach' : 'launch'
    const port = Number(opts.port) || Number(config.port) || 19222
    if (mode === 'attach') {
      try {
        await fetchJson(`http://127.0.0.1:${port}/json/version`)
      } catch {
        throw new Error(`连不上已有浏览器（127.0.0.1:${port} 没回应）。先用 --remote-debugging-port=${port} 启动 Chrome/Edge，或改用默认连接（XYX 自己开窗口）。`)
      }
      await attachWs(port, '已连接的浏览器', mode, null)
      log({ action: 'connect', ok: true, detail: `已连接已有浏览器（端口 ${port}）`, botId: opts.botId ?? null, dialogId: opts.dialogId ?? null })
      return snapshot()
    }
    const detected = detectBrowser({ env: { ...process.env, ...(config.executablePath ? { XYX_BROWSER_PATH: config.executablePath } : {}) } })
    if (!detected) {
      throw new Error('这台电脑没找到 Chrome 或 Edge。先装 Chrome 或确认 Edge 在位，再点连接；装在非默认位置可设环境变量 XYX_BROWSER_PATH 指向浏览器 exe。')
    }
    mkdirSync(profileDir, { recursive: true })
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      '--no-first-run', '--no-default-browser-check',
      ...(config.headless ? ['--headless=new', '--disable-gpu', '--no-sandbox'] : []),
      'about:blank',
    ]
    const child = spawn(detected.path, args, { shell: false, windowsHide: false, stdio: 'ignore' })
    let spawnErr = null
    child.on('error', (e) => { spawnErr = e })
    const deadline = Date.now() + 20000
    for (;;) {
      if (spawnErr) throw new Error(`浏览器启动失败：${spawnErr.message}`)
      try {
        await fetchJson(`http://127.0.0.1:${port}/json/version`)
        break
      } catch {
        if (Date.now() > deadline) {
          try { child.kill() } catch {}
          throw new Error('浏览器启动超时：窗口没在 20 秒内就绪。关掉残留的 XYX 浏览器窗口后重试；端口被占时在浏览器盒里换端口。')
        }
        await new Promise((r) => setTimeout(r, 400))
      }
    }
    await attachWs(port, detected.name, mode, child)
    log({ action: 'connect', ok: true, detail: `已打开 ${detected.name}（独立资料目录，登录自己登）`, botId: opts.botId ?? null, dialogId: opts.dialogId ?? null })
    return snapshot()
  }

  async function disconnect() {
    if (!conn) return snapshot()
    const { ws, child, mode } = conn
    conn = null
    page = { url: '', title: '' }
    try { ws.close() } catch {}
    if (mode === 'launch' && child) { try { child.kill() } catch {} }
    log({ action: 'disconnect', ok: true, detail: '已断开浏览器连接' })
    return snapshot()
  }

  function requireConn() {
    if (!conn) throw new Error('浏览器未连接：先在对话页左侧「浏览器」盒点连接，在打开的窗口里自己登录要用的网站，再派活。')
  }

  async function act(kind, fn, meta = {}) {
    try {
      const result = await fn()
      log({
        action: kind, ok: true, detail: result?.detail ?? '', url: page.url,
        botId: meta.botId ?? null, dialogId: meta.dialogId ?? null,
        attachment: result?.downloadPath
          ? { kind: 'image', name: result.name, size: result.size, downloadPath: result.downloadPath }
          : null,
      })
      return result
    } catch (err) {
      log({ action: kind, ok: false, detail: humanizeBrowserError(err), url: page.url, botId: meta.botId ?? null, dialogId: meta.dialogId ?? null })
      throw new Error(humanizeBrowserError(err))
    }
  }

  async function open(url, meta = {}) {
    requireConn()
    const raw = String(url ?? '').trim()
    const target = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
    let parsed
    try { parsed = new URL(target) } catch { throw new Error(`网址看不懂：${raw}。给完整网址，如 https://example.com`) }
    if (domainBlocked(target, bs.blockedDomains)) {
      throw new Error(`域名 ${parsed.hostname} 在黑名单里，已拒绝打开。要打开先在浏览器盒里把它移出黑名单。`)
    }
    return act('open', async () => {
      await cdpSend('Page.navigate', { url: target })
      // 等加载完成或超时后仍读当前状态（慢站不假装失败）
      await evaluate(`new Promise(r=>{if(document.readyState==='complete')r(1);else{addEventListener('load',()=>r(1),{once:true});setTimeout(()=>r(0),12000)}})`, 15000).catch(() => {})
      await refreshPage()
      return { url: page.url, title: page.title, detail: `打开 ${page.title || target}（${page.url}）` }
    }, meta)
  }

  async function read(meta = {}) {
    requireConn()
    return act('read', async () => {
      const v = await evaluate(`({url:location.href,title:document.title,text:(document.body?.innerText||'').slice(0,12000)})`)
      page = { url: v.url, title: v.title }
      return { ...v, detail: `读页面《${v.title}》${v.text.length} 字` }
    }, meta)
  }

  async function screenshot(meta = {}) {
    requireConn()
    return act('screenshot', async () => {
      const r = await cdpSend('Page.captureScreenshot', { format: 'png' })
      if (!r.data) throw new Error('截图没拿到数据，页面可能还没渲染完，等一下重试')
      mkdirSync(outputsDir, { recursive: true })
      const name = `browser-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`
      const buf = Buffer.from(r.data, 'base64')
      writeFileSync(join(outputsDir, name), buf)
      await refreshPage()
      return {
        name, kind: 'outputs', size: buf.length,
        downloadPath: `/api/xyx-team/files/download?kind=outputs&name=${encodeURIComponent(name)}`,
        url: page.url, title: page.title,
        detail: `截图《${page.title}》→ ${name}`,
      }
    }, meta)
  }

  // 元素定位表达式：优先 CSS 选择器，其次按可见文字找按钮/链接。
  function findExpr({ selector, text }) {
    if (selector) return `document.querySelector(${JSON.stringify(String(selector))})`
    return `(()=>{const t=${JSON.stringify(String(text ?? '').trim())};
      const els=[...document.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')];
      return els.find(e=>((e.innerText||e.value||'').trim()===t))||els.find(e=>((e.innerText||e.value||'').trim().includes(t)))||null})()`
  }

  async function inspectElement(target) {
    return evaluate(`(()=>{const el=${findExpr(target)};
      if(!el)return null;
      return {tag:el.tagName.toLowerCase(),type:(el.getAttribute('type')||'').toLowerCase(),
        role:el.getAttribute('role')||'',
        text:((el.innerText||el.value||el.getAttribute('aria-label')||'').trim()).slice(0,80),
        href:el.href||''}})()`)
  }

  async function doClick(target) {
    const ok = await evaluate(`(()=>{const el=${findExpr(target)};if(!el)return false;
      el.scrollIntoView({block:'center'});el.click();return true})()`)
    if (!ok) throw new Error('要点的元素找不到了，页面可能已变化。重新读一遍页面再决定点哪。')
    await new Promise((r) => setTimeout(r, 800))
    await refreshPage()
  }

  async function click(target = {}, meta = {}) {
    requireConn()
    if (!target.selector && !target.text) throw new Error('点击要说清点什么：给按钮文字（text）或 CSS 选择器（selector）')
    const info = await inspectElement(target).catch((e) => { throw new Error(humanizeBrowserError(e)) })
    if (!info) throw new Error(`页面上没找到「${target.text || target.selector}」。先读一遍页面确认按钮文字，或截图看页面长什么样。`)
    await refreshPage()
    const gate = classifyClick(info)
    if (gate.sensitive && !meta.confirmed) {
      const pending = {
        id: `bconfirm-${randomUUID().slice(0, 8)}`,
        action: 'click',
        target: { selector: target.selector ?? null, text: target.text ?? null },
        elementText: info.text || target.text || target.selector,
        reason: gate.reason,
        url: page.url, title: page.title,
        botId: meta.botId ?? null, dialogId: meta.dialogId ?? null,
        createdAt: new Date().toISOString(),
      }
      bs.pending.push(pending)
      store.save()
      log({ action: 'click-pending', ok: true, detail: `待确认：点「${pending.elementText}」（${gate.reason}）`, url: page.url, botId: meta.botId ?? null, dialogId: meta.dialogId ?? null })
      return { needsConfirmation: true, pending, detail: `已生成确认卡：点「${pending.elementText}」前等用户确认` }
    }
    return act('click', async () => {
      await doClick(target)
      return { url: page.url, title: page.title, detail: `点了「${info.text || target.text || target.selector}」→ 《${page.title}》` }
    }, meta)
  }

  async function approvePending(id) {
    const i = bs.pending.findIndex((p) => p.id === id)
    if (i < 0) throw new Error('这张确认卡不存在或已处理，刷新页面看最新状态。')
    const [pending] = bs.pending.splice(i, 1)
    store.save()
    requireConn()
    return act('click', async () => {
      await doClick(pending.target)
      return {
        url: page.url, title: page.title, pending,
        detail: `用户已确认，点了「${pending.elementText}」→ 《${page.title}》`,
      }
    }, { botId: pending.botId, dialogId: pending.dialogId })
  }

  function rejectPending(id) {
    const i = bs.pending.findIndex((p) => p.id === id)
    if (i < 0) throw new Error('这张确认卡不存在或已处理，刷新页面看最新状态。')
    const [pending] = bs.pending.splice(i, 1)
    store.save()
    log({ action: 'click-rejected', ok: true, detail: `用户取消了点击「${pending.elementText}」`, url: pending.url, botId: pending.botId, dialogId: pending.dialogId })
    return { rejected: pending }
  }

  async function fill(target = {}, value, meta = {}) {
    requireConn()
    const val = String(value ?? '')
    return act('fill', async () => {
      const r = await evaluate(`(()=>{const sel=${JSON.stringify(target.selector ?? null)};
        const hint=${JSON.stringify(String(target.label ?? target.placeholder ?? '').trim())};
        let el=sel?document.querySelector(sel):null;
        if(!el&&hint){el=[...document.querySelectorAll('input,textarea')].find(e=>
          (e.placeholder||'').includes(hint)||(e.getAttribute('aria-label')||'').includes(hint)
          ||(e.labels&&[...e.labels].some(l=>l.innerText.includes(hint))))}
        if(!el)return {ok:false,why:'not-found'};
        if((el.getAttribute('type')||'').toLowerCase()==='password')return {ok:false,why:'password'};
        el.focus();
        const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(val)});
        el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));
        return {ok:true}})()`)
      if (!r?.ok && r?.why === 'password') {
        throw new Error('这是密码框，XYX 不碰密码。登录请用户自己在浏览器窗口里输，登好再派活。')
      }
      if (!r?.ok) throw new Error(`没找到要填的输入框（${target.selector || target.label || target.placeholder || '未指定'}）。先读页面确认输入框的提示文字。`)
      return { detail: `填表 ${val.length} 字（内容不记日志）` }
    }, meta)
  }

  async function scroll(opts = {}, meta = {}) {
    requireConn()
    const px = Math.max(-5000, Math.min(5000, Number(opts.px) || 600))
    return act('scroll', async () => {
      await evaluate(`window.scrollBy(0, ${px})`)
      return { detail: `滚动 ${px}px` }
    }, meta)
  }

  async function wait(opts = {}, meta = {}) {
    requireConn()
    if (opts.selector) {
      return act('wait', async () => {
        const found = await evaluate(`new Promise(r=>{const t0=Date.now();
          const tick=()=>{if(document.querySelector(${JSON.stringify(String(opts.selector))}))r(true);
            else if(Date.now()-t0>10000)r(false);else setTimeout(tick,300)};tick()})`, 15000)
        if (!found) throw new Error(`等了 10 秒没等到元素 ${opts.selector}，页面可能没加载出来或要先登录。`)
        return { detail: `等到元素 ${opts.selector}` }
      }, meta)
    }
    const ms = Math.max(0, Math.min(15000, Number(opts.ms) || 1000))
    return act('wait', async () => {
      await new Promise((r) => setTimeout(r, ms))
      await refreshPage()
      return { url: page.url, title: page.title, detail: `等待 ${ms}ms` }
    }, meta)
  }

  return {
    snapshot, connect, disconnect, setBlockedDomains,
    open, read, screenshot, click, fill, scroll, wait,
    approvePending, rejectPending,
    isConnected: () => Boolean(conn),
  }
}
