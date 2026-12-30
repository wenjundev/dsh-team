import { createReaderKit } from './reader-shared.js'

// Static, authenticated shell. The document path, title and HTML never become
// part of this response. Only the sandbox sees the HTML supplied by the viewer.
const page = (base) => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DSH · 文档</title>
<style>
*{box-sizing:border-box}
html,body{height:100%;margin:0;overflow:hidden}
body{display:flex;flex-direction:column;background:#101520;color:#e4e9f1;font:13px/1.45 system-ui,sans-serif}
header{display:flex;align-items:center;gap:8px;min-height:48px;padding:8px 12px;background:#181f2d;border-bottom:1px solid #303a4c}
strong{min-width:0;flex:1;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
button,a{font:inherit;color:inherit;border:1px solid #3c495f;border-radius:7px;padding:6px 11px;background:#212b3b;cursor:pointer;text-decoration:none}
button:disabled{opacity:.55;cursor:default}
button:hover:not(:disabled),a:hover{background:#34415a}
#mc-team-doc-return{color:#d8e8ff;border-color:#4c7fe4;background:#1f3866;white-space:nowrap}
#mc-team-doc-return:hover{background:#284882}
#feedback{padding:10px 16px;text-align:center;line-height:2.5}
#status{margin-right:10px}
main{flex:1;min-height:0;overflow:hidden}
iframe{display:block;width:100%;height:100%;border:0;transform-origin:top left;background:white}
@media(max-width:520px){header{padding:6px;gap:5px}button{padding:7px}#reload{display:none}}
</style></head><body>
<header><strong id="title">DSH</strong><button type="button" id="copy">复制链接</button><button type="button" id="reload">重新加载</button><button type="button" id="mc-team-doc-return" disabled>回到团队</button></header>
<div id="feedback" role="status"><span id="status">正在连接团队页面…</span><button id="retry" hidden>重试</button> <a id="team" href="${base}" target="_blank" rel="noopener" hidden>打开团队页面</a></div>
<main id="viewer"></main><script src="${base}team/api/reader.js"></script></body></html>`

function startReader(kit) {
  const id = location.hash.slice(1)
  const direct = location.pathname.endsWith('/html-viewer')
  const base = new URL(direct ? './' : '../../', location.href)
  const el = (key) => document.getElementById(key)
  const back = el('mc-team-doc-return')
  const status = (text = '', retry = false) => {
    el('feedback').hidden = !text
    el('status').textContent = text
    el('retry').hidden = !retry
    el('team').hidden = !retry
  }
  if (!direct && !/^[a-f0-9]{32}$/.test(id)) return status('请从 DSH 团队文档打开此页面。')
  const sessionKey = 'dsh-team:reader-session:' + id
  let data
  let progressKey
  let frame
  let ready = false
  let returning = null
  let deadline
  let alive = true
  const channel = direct ? null : kit.channel(id, 'reader', () => window.opener, receive)
  const emit = (type, extra) => channel?.send(type, { point: data?.point, ...extra })
  const save = (point) => {
    if (!data || !alive) return
    data.point = point
    if (!direct) kit.write(sessionKey, data, true)
    if (point) kit.write(progressKey, { ...point, hash: new URL(data.url, base).hash })
  }
  const geometry = () => {
    if (!data || !alive || outerWidth < 320 || outerHeight < 220) return
    kit.write(progressKey + ':window', { left: screenX, top: screenY, width: outerWidth, height: outerHeight })
  }
  function load(info) {
    let target
    try { target = kit.viewerURL(base, info.url) } catch { return status('文档地址无效，请从团队页重新打开。') }
    clearTimeout(deadline)
    data = { ...info, url: 'html-viewer' + target.search + target.hash }
    progressKey = kit.storageKey(base, info.team, info.doc)
    const labels = data.labels
    el('title').textContent = document.title = data.title
    back.textContent = labels.back
    el('reload').textContent = labels.reload
    el('team').textContent = labels.team
    el('retry').textContent = labels.retry
    status(labels.loading)
    ready = false
    back.disabled = true
    frame?.dispose()
    const node = document.createElement('iframe')
    node.id = 'mc-team-doc-frame'
    node.sandbox = 'allow-scripts'
    node.referrerPolicy = 'no-referrer'
    node.title = data.title
    const zoom = kit.zooms.includes(data.zoom) ? data.zoom : 1
    node.style.width = node.style.height = (100 / zoom) + '%'
    node.style.transform = 'scale(' + zoom + ')'
    el('viewer').replaceChildren(node)
    if (!direct) kit.write(sessionKey, data, true)
    frame = kit.mount(node, {
      base, url: target.href, saved: data.point, standalone: true,
      onPosition(point) {
        if (!returning && ready) { save(point); emit('progress') }
      },
      onReady() {
        ready = true
        back.disabled = false
        status()
        geometry()
        emit('ready')
      },
      onError() {
        status(labels.failed, true)
        emit('failed')
      },
    })
  }
  async function restore() {
    if (!ready || returning || !alive) return
    returning = kit.randomId()
    back.disabled = true
    geometry()
    const point = await frame.capture()
    save(point ?? data.point)
    status(data.labels.returning)
    emit('mc-team:docs-return', { ticket: returning })
    deadline = setTimeout(() => {
      emit('cancel-return', { ticket: returning })
      returning = null
      back.disabled = false
      status(data.labels.reconnect, true)
    }, 10000)
  }
  function receive(event) {
    if (!alive) return
    if (event.type === 'mc-team:docs-popout' && !data) load(event.info)
    if (event.type === 'ping') emit(ready ? 'ready' : 'hello')
    if (event.type === 'focus') window.focus()
    if (event.type === 'restore') void restore()
    if (event.type === 'restored' && returning && event.ticket === returning) {
      alive = false
      clearTimeout(deadline)
      channel.close()
      frame.dispose()
      window.close()
      status(data.labels.returned)
    }
    if (event.type === 'restore-failed' && event.ticket === returning && returning) {
      clearTimeout(deadline)
      returning = null
      back.disabled = false
      status(data.labels.reconnect, true)
    }
  }
  const copy = el('copy')
  copy.textContent = navigator.language?.startsWith('zh') ? '复制链接' : 'Copy link'
  copy.onclick = async () => {
    if (!data) return
    const href = kit.viewerURL(base, data.url).href
    try { await navigator.clipboard.writeText(href) } catch { window.prompt(copy.textContent, href) }
  }
  back.onclick = direct ? () => location.assign(base.href) : restore
  el('reload').onclick = () => { if (data && !returning) load(data) }
  el('retry').onclick = () => ready ? restore() : location.reload()
  window.addEventListener('resize', geometry)
  window.addEventListener('pagehide', () => {
    if (!alive) return
    geometry()
    emit('away')
  })
  window.addEventListener('pageshow', (event) => { if (event.persisted && alive) emit('ready') })
  if (direct) {
    const params = new URL(location.href).searchParams
    const path = params.get('path') ?? ''
    const team = params.get('team')
    const doc = JSON.stringify([params.get('session'), path])
    const saved = kit.read(kit.storageKey(base, team, doc))
    const zh = navigator.language?.startsWith('zh')
    load({
      url: location.href, team, doc, title: path.split('/').pop() || 'DSH',
      point: location.hash && saved?.hash !== location.hash ? null : saved,
      labels: zh
        ? { back: '回到团队', reload: '重新加载', retry: '重试', team: '团队', loading: '正在加载文档…', failed: '无法读取文档，请检查原会话、文件路径及权限。' }
        : { back: 'Team', reload: 'Reload', retry: 'Retry', team: 'Team', loading: 'Loading…', failed: 'Cannot read this document. Check the source session, file path and permissions.' },
    })
    return
  }
  const saved = kit.read(sessionKey, true)
  if (saved) load(saved)
  else deadline = setTimeout(() => { if (!data) status('团队页面暂时不可用，请重新连接。', true) }, 6000)
  emit('hello')
}

const script = `(${startReader})((${createReaderKit})())`

export function serveReader(response, action, method) {
  const js = action === 'reader.js'
  response.writeHead(200, {
    'content-type': js ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8',
    'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
    'content-security-policy': "frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  })
  response.end(method === 'HEAD' ? undefined : js ? script : page(action === 'viewer' ? './' : '../../'))
}
