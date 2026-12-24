// Elegir de una vez los archivos de todas las apps (selector de Google). Vive en su propia página para que la
// portada conserve su política de seguridad estricta. Solo habla con la portada que la abre (mismo origen) y
// solo le devuelve identificador y nombre de los archivos: el permiso de Google no sale de esta página.
(function () {
  const SCOPE = 'https://www.googleapis.com/auth/drive.file'
  const el = (id) => document.getElementById(id)
  const estado = (t, error) => { el('estado').textContent = t; el('estado').className = 'estado' + (error ? ' error' : '') }

  // Solo dentro de la portada (la página de arriba, del mismo origen y en la carpeta padre)
  function dentroDeLaPortada() {
    try {
      if (window.top === window.self || window.parent !== window.top) return false
      if (window.parent.location.origin !== location.origin) return false
      const ruta = window.parent.location.pathname.replace(/index\.html$/, '').replace(/\/?$/, '/')
      return ruta === new URL('../', location.href).pathname
    } catch (_) { return false }
  }
  if (!dentroDeLaPortada()) { document.body.textContent = 'Esta página solo se abre desde el segundo cerebro.'; return }

  const exts = (new URLSearchParams(location.search).get('ext') || '').split(',').filter((e) => /^\.[a-z0-9]{1,8}$/i.test(e)).slice(0, 8)
  if (exts.length) el('que').textContent = 'Busca archivos ' + exts.join(', ') + '. Puedes marcarlos juntos (mantén pulsado para elegir varios).'

  const enviar = (m) => window.parent.postMessage(m, location.origin)
  el('cancelar').addEventListener('click', () => enviar({ tipo: 'sc:salir' }))

  function token() {
    try {
      const t = JSON.parse(sessionStorage.getItem('sc:google') || 'null')
      return t && Date.now() < t.caduca && Array.isArray(t.scopes) && t.scopes.includes(SCOPE) ? t.valor : null
    } catch (_) { return null }
  }
  function cargar(src) {
    return new Promise((ok, mal) => {
      if (document.querySelector('script[src="' + src + '"]')) return ok()
      const s = document.createElement('script')
      s.src = src; s.onload = () => ok(); s.onerror = () => mal(new Error('No se pudo cargar el selector de Google'))
      document.head.appendChild(s)
    })
  }

  el('elegir').addEventListener('click', async () => {
    const t = token()
    if (!t) { estado('Falta el permiso de Google para archivos: desconecta y vuelve a conectar desde el resumen.', true); return }
    if (!CONFIG.GOOGLE_API_KEY || CONFIG.GOOGLE_API_KEY.startsWith('TU_')) { estado('Falta configurar el selector de Google.', true); return }
    el('elegir').disabled = true
    estado('Abriendo el selector…')
    try {
      await cargar('https://apis.google.com/js/api.js')
      await new Promise((ok) => gapi.load('picker', ok))
      const gp = google.picker
      const vista = new gp.DocsView(gp.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false).setMode(gp.DocsViewMode.LIST)
      new gp.PickerBuilder()
        .addView(vista)
        .enableFeature(gp.Feature.MULTISELECT_ENABLED)
        .setOAuthToken(t)
        .setDeveloperKey(CONFIG.GOOGLE_API_KEY)
        .setAppId(CONFIG.GOOGLE_APP_ID)
        .setOrigin(location.protocol + '//' + location.host)
        .setTitle('Elige tus archivos (yogamom, FinLock…)')
        .setCallback((d) => {
          if (d.action === gp.Action.CANCEL) { el('elegir').disabled = false; estado(''); return }
          if (d.action !== gp.Action.PICKED) return
          const archivos = (d.docs || [])
            .filter((x) => exts.length === 0 || exts.some((e) => String(x.name).toLowerCase().endsWith(e.toLowerCase())))
            .map((x) => ({ id: x.id, nombre: String(x.name).slice(0, 150) }))
          if (archivos.length === 0) { el('elegir').disabled = false; estado('Ninguno de los archivos elegidos es de una app (' + exts.join(', ') + ').', true); return }
          enviar({ tipo: 'sc:archivos', archivos })
        })
        .build()
        .setVisible(true)
      estado('')
    } catch (e) {
      el('elegir').disabled = false
      estado(e.message, true)
    }
  })
})()
