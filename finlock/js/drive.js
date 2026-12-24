// Google Drive: autorización OAuth2 + selector de archivos + descarga del .enc
//
// Permiso: drive.file, el más limitado de Drive. La web solo ve los archivos que tú le
// abres con el selector de Google (y solo para leerlos); no puede ver el resto de tu Drive.

const SCOPE = 'https://www.googleapis.com/auth/drive.file'
let _token = null

function getToken() { return _token }

function authorize(clientId) {
  // Dentro del segundo cerebro: se usa el permiso de Google del marco (una sola conexión para todas las apps)
  if (window.SC_EN_MARCO) {
    const t = scTokenDelMarco(SCOPE)
    if (t) { _token = t; return Promise.resolve(t) }
    scPedirGoogle([SCOPE])             // el marco va a Google y vuelve aquí
    return new Promise(() => {})
  }
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: resp => {
        if (resp.error) { reject(new Error(resp.error_description || resp.error)); return }
        // Si Google devuelve permisos concedidos y falta el de Drive, no sirve
        if (resp.scope && !resp.scope.split(' ').includes(SCOPE)) {
          reject(new Error('Falta el permiso de Drive: marca la casilla al conectar')); return
        }
        _token = resp.access_token
        resolve(resp.access_token)
      },
      error_callback: err => reject(new Error(String(err && err.type || err)))
    })
    client.requestAccessToken()
  })
}

// Archivos .enc que la web ya puede ver (los que abriste antes con el selector)
async function buscarArchivos(token) {
  const q = encodeURIComponent("name contains '.enc' and trashed = false and mimeType != 'application/vnd.google-apps.folder'")
  const r = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,size)&orderBy=modifiedTime+desc&pageSize=20`,
    { headers: { Authorization: `Bearer ${token}` } }
  )
  if (!r.ok) throw new Error(`Drive API error: ${r.status}`)
  const data = await r.json()
  return data.files || []
}

function cargarScript(src) {
  if (document.querySelector(`script[src="${src}"]`)) return Promise.resolve()
  return new Promise((ok, mal) => {
    const s = document.createElement('script')
    s.src = src
    s.onload = () => ok()
    s.onerror = () => mal(new Error('No se pudo cargar el selector de Google'))
    document.head.appendChild(s)
  })
}

// Selector de archivos de Google Drive: elegir uno le da acceso a la web (solo a ese)
async function elegirArchivo(token, apiKey, appId) {
  if (!apiKey || !appId) throw new Error('Falta configurar el selector de Google (clave de API y número de proyecto)')
  await cargarScript('https://apis.google.com/js/api.js')
  await new Promise(ok => gapi.load('picker', ok))
  const gp = google.picker
  return new Promise(ok => {
    const vista = new gp.DocsView(gp.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false).setMode(gp.DocsViewMode.LIST)
    new gp.PickerBuilder()
      .addView(vista)
      .setOAuthToken(token)
      .setDeveloperKey(apiKey)
      .setAppId(appId)
      .setOrigin(location.protocol + '//' + location.host) // dentro del marco, Google comprueba la clave contra este origen
      .setTitle('Elige tu archivo .enc de FinLock')
      .setCallback(d => {
        if (d.action === gp.Action.PICKED && d.docs && d.docs[0]) ok({ id: d.docs[0].id, name: d.docs[0].name })
        else if (d.action === gp.Action.CANCEL) ok(null)
      })
      .build()
      .setVisible(true)
  })
}

async function descargarArchivo(token, fileId) {
  const r = await fetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  )
  if (!r.ok) throw new Error(`Error descargando archivo: ${r.status}`)
  return new Uint8Array(await r.arrayBuffer())
}
