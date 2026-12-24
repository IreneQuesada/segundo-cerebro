// FinLock Mobile dentro del marco del segundo cerebro (vista combinada del ordenador).
// Misma lógica y mismos mensajes que el núcleo (sc-nucleo, contrato 1), en JS clásico
// porque esta app no se compila. Fuera del marco (abierta sola o instalada en el
// móvil) nada de esto se activa y la app se comporta como siempre.
//
// Seguridad: solo se acepta como marco la página de arriba del todo, del mismo
// origen y en la carpeta padre de la app. Cualquier otra página encima bloquea la
// app (clickjacking). Los mensajes se comprueban: origen propio, ventana esperada
// y forma exacta; lo demás se ignora.

// Si algo falla al cargar, que se vea el motivo en vez de una pantalla en blanco
if (typeof window !== 'undefined') {
  const scFallo = txt => {
    let d = document.getElementById('sc-fallo')
    if (!d) {
      d = document.createElement('div')
      d.id = 'sc-fallo'
      d.setAttribute('role', 'alert')
      d.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99999;padding:10px 14px;background:#A23B2E;color:#fff;font:13px/1.4 system-ui,sans-serif;word-break:break-word'
      ;(document.body || document.documentElement).appendChild(d)
    }
    if (d) d.textContent = 'FinLock: ' + txt
  }
  window.addEventListener('error', e => scFallo(String(e.message || 'error') + (e.filename ? ' (' + e.filename.split('/').pop() + ':' + e.lineno + ')' : '')))
  window.addEventListener('unhandledrejection', e => scFallo(String((e.reason && e.reason.message) || e.reason || 'error')))
}

const SC_PARAMETRO = 'marco'
const SC_ID_APP = 'finanzas'
const SC_SECCIONES = [
  { tab: 'cuentas',     ruta: '#cuentas',     titulo: 'Cuentas' },
  { tab: 'presupuesto', ruta: '#presupuesto', titulo: 'Presupuesto' },
  { tab: 'informes',    ruta: '#informes',    titulo: 'Informes' },
  { tab: 'agenda',      ruta: '#agenda',      titulo: 'Agenda' }
]

/** Carpeta del marco: la carpeta padre de la de la app (/segundo-cerebro/ para /segundo-cerebro/finlock/) */
function scRutaDelMarco(hrefApp) {
  return new URL('../', new URL('./', hrefApp)).pathname
}

/** ¿Esta página está dentro del marco del segundo cerebro (y solo de él)? */
function scDentroDelMarco(w) {
  try {
    if (w.top === w.self) return false
    if (!new URLSearchParams(w.location.search).has(SC_PARAMETRO)) return false
    const padre = w.parent
    if (padre !== w.top) return false                              // un solo nivel
    if (padre.location.origin !== w.location.origin) return false
    // sin barra final (marcador antiguo del iPhone) o con index.html: es la misma página
    const ruta = padre.location.pathname.replace(/index\.html$/, '').replace(/\/?$/, '/')
    return ruta === scRutaDelMarco(w.location.href)
  } catch (_) {
    return false                                                    // de otro origen
  }
}

/** ¿Hay otra página encima que no es el marco? Entonces la app no debe arrancar. */
function scEncimaDeOtraPagina(w) {
  try {
    return w.top !== w.self && !scDentroDelMarco(w)
  } catch (_) {
    return true
  }
}

const SC_RUTA = /^#[\w\-/.:]{0,120}$/

/** El archivo de datos en Drive que el llavero recuerda; null si no tiene la forma esperada */
function scArchivoValido(v) {
  const o = v || {}
  return typeof o.id === 'string' && /^[\w-]{10,100}$/.test(o.id) &&
         typeof o.nombre === 'string' && o.nombre.length > 0 && o.nombre.length <= 150
    ? { id: o.id, nombre: o.nombre }
    : null
}

/** Mensaje que recibe una app del marco; null si no es válido */
function scLeerMensajeMarco(d) {
  const o = d || {}
  switch (o.tipo) {
    case 'sc:ir':
      return SC_RUTA.test(String(o.ruta)) ? { tipo: 'sc:ir', ruta: String(o.ruta) } : null
    case 'sc:bloquear':
      return { tipo: 'sc:bloquear' }
    case 'sc:contrasena': {
      if (!(o.contrasena === null || (typeof o.contrasena === 'string' && o.contrasena.length > 0 && o.contrasena.length <= 512))) return null
      return { tipo: 'sc:contrasena', contrasena: o.contrasena, archivo: scArchivoValido(o.archivo) }
    }
    case 'sc:tema':
      return typeof o.tema === 'string' && o.tema.length <= 30 &&
             typeof o.fuente === 'string' && o.fuente.length <= 30 &&
             typeof o.tamano === 'string' && o.tamano.length <= 10
        ? { tipo: 'sc:tema', tema: o.tema, fuente: o.fuente, tamano: o.tamano }
        : null
    default:
      return null
  }
}

/** Filtra un evento `message`: solo del marco (mismo origen, ventana padre) */
function scMensajeDelMarco(w, e) {
  if (e.origin !== w.location.origin || e.source !== w.parent) return null
  return scLeerMensajeMarco(e.data)
}

/** El trato con el marco, separado de window para poder probarlo */
function scCrearEnlace(enviar, acciones) {
  const esperando = []
  let ultimaRuta = ''
  const seccion = () => SC_SECCIONES.find(s => s.tab === acciones.tab()) || SC_SECCIONES[0]
  return {
    hola() {
      const s = seccion()
      ultimaRuta = s.ruta
      enviar({ tipo: 'sc:hola', contrato: 1, app: SC_ID_APP, ruta: s.ruta, titulo: s.titulo })
    },
    ruta() {
      const s = seccion()
      if (s.ruta === ultimaRuta) return
      ultimaRuta = s.ruta
      enviar({ tipo: 'sc:ruta', ruta: s.ruta, titulo: s.titulo })
    },
    /** Contraseña del archivo guardada en el llavero (null si no hay o el marco no contesta) */
    pedirContrasena(espera = 4000) {
      return new Promise(resolver => {
        const t = setTimeout(() => resolver(null), espera)
        esperando.push(c => { clearTimeout(t); resolver(c) })
        enviar({ tipo: 'sc:pide-contrasena' })
      })
    },
    resumen(resumen) {
      enviar({ tipo: 'sc:resumen', resumen })
    },
    salir() {
      enviar({ tipo: 'sc:salir' })
    },
    pedirGoogle(scopes) {
      enviar({ tipo: 'sc:conectar-google', scopes })
    },
    guardarContrasena(contrasena, archivo) {
      enviar(archivo ? { tipo: 'sc:guarda-contrasena', contrasena, archivo } : { tipo: 'sc:guarda-contrasena', contrasena })
    },
    recibir(m) {
      if (m.tipo === 'sc:contrasena') esperando.splice(0).forEach(r => r(m.contrasena || m.archivo ? { contrasena: m.contrasena, archivo: m.archivo } : null))
      else if (m.tipo === 'sc:ir') {
        const s = SC_SECCIONES.find(x => x.ruta === m.ruta)
        if (s) acciones.ir(s.tab)
      } else if (m.tipo === 'sc:bloquear') acciones.bloquear()
    }
  }
}

if (typeof window !== 'undefined') {
  window.SC_EN_MARCO = scDentroDelMarco(window)
  // Otra página encima: no se muestra nada y se corta la carga del resto de scripts
  if (scEncimaDeOtraPagina(window)) {
    document.documentElement.innerHTML = ''
    window.stop()
    throw new Error('FinLock no se abre dentro de otra página')
  }
}

let _scEnlace = null

/** Arranca el trato con el marco (solo si la app está dentro de él) */
function scIniciarMarco(acciones) {
  if (!window.SC_EN_MARCO) return
  _scEnlace = scCrearEnlace(m => window.parent.postMessage(m, window.location.origin), acciones)
  window.addEventListener('message', e => {
    const m = scMensajeDelMarco(window, e)
    if (m) _scEnlace.recibir(m)
  })
  document.body.classList.add('en-marco')
  _scEnlace.hola()
  // En el teléfono la app lleva su barra inferior, con una casa al principio para volver al resumen
  const barra = document.querySelector('.bottom-nav')
  if (barra) {
    const b = document.createElement('button')
    b.className = 'bnav-salir'
    b.setAttribute('aria-label', 'Volver al resumen')
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5"/></svg><span>Resumen</span>'
    b.addEventListener('click', () => _scEnlace.salir())
    barra.prepend(b)
  }
}

function scPedirContrasena() { return _scEnlace ? _scEnlace.pedirContrasena() : Promise.resolve(null) }
/** Permiso de Google que ya tiene el marco (sessionStorage compartida del origen) con el scope pedido; null si no hay o caducó */
function scTokenDelMarco(scope) {
  try {
    const t = JSON.parse(sessionStorage.getItem('sc:google') || 'null')
    return t && typeof t.valor === 'string' && Date.now() < t.caduca && Array.isArray(t.scopes) && t.scopes.includes(scope) ? t.valor : null
  } catch (_) {
    return null
  }
}
/** Pide al marco que conecte con Google con estos permisos (Google no se deja abrir en un iframe) */
function scPedirGoogle(scopes) { if (_scEnlace) _scEnlace.pedirGoogle(scopes) }
function scGuardarContrasena(c, archivo) { if (_scEnlace) _scEnlace.guardarContrasena(c, archivo) }
/** Lo que enseña la portada de esta app; ella lo cifra y lo guarda */
function scEnviarResumen(resumen) { if (_scEnlace) _scEnlace.resumen(resumen) }
function scAvisarRuta() { if (_scEnlace) _scEnlace.ruta() }

if (typeof module !== 'undefined') {
  module.exports = { scDentroDelMarco, scEncimaDeOtraPagina, scLeerMensajeMarco, scMensajeDelMarco, scCrearEnlace, scRutaDelMarco, SC_SECCIONES }
}
