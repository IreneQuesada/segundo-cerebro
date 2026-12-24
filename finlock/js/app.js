// app.js — controlador principal de FinLock Mobile

// ── Estado ────────────────────────────────────────────────────────────────────
let _SQL        = null
let _db         = null
let _archivos   = []
let _archivoId  = null
let _cuentaId   = null
let _cuentaActiva = null
let _periodo      = 'todo'
let _signo        = ''

let _tabActivo    = 'cuentas'
let _presuMes     = (() => {
  const h = new Date()
  return `${h.getFullYear()}-${String(h.getMonth()+1).padStart(2,'0')}`
})()
let _infTab       = 'gastos'
let _infPeriodo   = 'mes'

// ── Formato ───────────────────────────────────────────────────────────────────
const fmtEUR   = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' })
const fmtFecha = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short' })
const MESES_ES = ['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic']
const MESES_LARGO = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre']

function eur(cents) {
  if (cents == null) return '—'
  const abs   = Math.abs(Math.round(cents))
  const euros = Math.floor(abs / 100)
  const centi = abs % 100
  const intS  = euros.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const decS  = centi.toString().padStart(2, '0')
  return (cents < 0 ? '-' : '') + intS + ',' + decS + ' €'
}
function fecha(iso) { return fmtFecha.format(new Date(iso + 'T00:00:00')) }
function esc(str)   { return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;') }

function formatMes(mes) {
  const [yy, mm] = mes.split('-')
  return `${MESES_LARGO[parseInt(mm)-1]} ${yy}`
}

// Calcula desde/hasta (AAAA-MM-DD) a partir de un código de período
function periodoAFechas(periodo) {
  const h  = new Date()
  const yy = h.getFullYear()
  const mm = String(h.getMonth() + 1).padStart(2, '0')
  const dd = String(h.getDate()).padStart(2, '0')
  const hoy = `${yy}-${mm}-${dd}`

  if (periodo === 'mes') {
    return { desde: `${yy}-${mm}-01`, hasta: hoy }
  }
  if (periodo === 'mesant') {
    const d = new Date(yy, h.getMonth() - 1, 1)
    const ultimo = new Date(yy, h.getMonth(), 0)
    const y2 = String(d.getFullYear())
    const m2 = String(d.getMonth() + 1).padStart(2, '0')
    const u2 = String(ultimo.getDate()).padStart(2, '0')
    return { desde: `${y2}-${m2}-01`, hasta: `${y2}-${m2}-${u2}` }
  }
  if (periodo === 'trim') {
    const q = Math.floor(h.getMonth() / 3)
    const desdeM = String(q * 3 + 1).padStart(2, '0')
    return { desde: `${yy}-${desdeM}-01`, hasta: hoy }
  }
  if (periodo === 'anio') {
    return { desde: `${yy}-01-01`, hasta: hoy }
  }
  return { desde: `${yy}-${mm}-01`, hasta: hoy }
}

// ── Navegación ────────────────────────────────────────────────────────────────
function mostrar(id) {
  document.querySelectorAll('.screen').forEach(s => {
    s.classList.toggle('active', s.id === id)
  })
  forzarRepintado()
}

// iOS instalado + iframe: tras cambiar de pantalla a veces no pinta hasta tocar. Se fuerza un repintado.
function forzarRepintado() {
  if (!window.SC_EN_MARCO) return
  const nudge = () => {
    const b = document.body
    b.style.transform = 'translateZ(0)'
    void b.offsetHeight
    requestAnimationFrame(() => { b.style.transform = '' })
  }
  nudge()
  setTimeout(nudge, 150)
  setTimeout(nudge, 600)
}

function cambiarTab(tab) {
  _tabActivo = tab
  document.querySelectorAll('.tab-panel').forEach(p =>
    p.classList.toggle('active', p.id === `tab-${tab}`)
  )
  document.querySelectorAll('.bnav-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.tab === tab)
  )
  if (_db) renderTab(tab)
  forzarRepintado()
  scAvisarRuta()
}

function renderTab(tab) {
  switch (tab) {
    case 'cuentas':     renderCuentas();     break
    case 'presupuesto': renderPresupuesto(); break
    case 'informes':    renderInformes();    break
    case 'agenda':      renderAgenda();      break
  }
}

// ── sql.js (carga diferida en background) ────────────────────────────────────
async function ensureSQL() {
  if (_SQL) return _SQL
  _SQL = await initSqlJs({
    locateFile: f => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/${f}`
  })
  return _SQL
}

// ── Pantalla: Desbloquear ─────────────────────────────────────────────────────
function setStatus(msg, tipo = '') {
  const el = document.getElementById('status-msg')
  el.textContent = msg
  el.className   = 'status-msg' + (tipo ? ` status-${tipo}` : '')
  el.classList.toggle('hidden', !msg)
}

// Lista de archivos .enc disponibles (los que ya abriste con el selector) y el elegido
function mostrarArchivos(elegido) {
  const select = document.getElementById('file-select')
  select.replaceChildren(..._archivos.map(f => {
    const o = document.createElement('option')
    o.value = f.id
    o.textContent = f.name
    return o
  }))
  if (!_archivos.length) return
  if (elegido) select.value = elegido
  _archivoId = select.value
  document.getElementById('file-selector').classList.remove('hidden')
  document.getElementById('password-section').classList.remove('hidden')
}

// Dentro del segundo cerebro: si el llavero ya tiene el archivo y su contraseña, se abre sin elegir nada (una vez por sesión).
// Devuelve 'abierto', 'clave' (el archivo ya está vinculado pero falta su contraseña) o false.
let _llaveroProbado = false
async function intentarConLlavero() {
  if (!window.SC_EN_MARCO || _llaveroProbado) return false
  _llaveroProbado = true
  setStatus('Abriendo con tu llavero…')
  const cred = await scPedirContrasena()
  if (!cred || !cred.archivo) { setStatus(''); return false }
  _archivoId = cred.archivo.id
  _archivos = [{ id: cred.archivo.id, name: cred.archivo.nombre }]
  if (!cred.contrasena) { setStatus(''); return 'clave' }
  return (await abrirArchivo(cred.contrasena)) ? 'abierto' : false
}
document.getElementById('file-select').addEventListener('change', e => { _archivoId = e.target.value })

document.getElementById('btn-google').addEventListener('click', conectarGoogle)

async function conectarGoogle() {
  if (!CONFIG.GOOGLE_CLIENT_ID || CONFIG.GOOGLE_CLIENT_ID.startsWith('TU_')) {
    setStatus('Configura tu Google Client ID en js/config.js', 'error')
    return
  }
  setStatus('Conectando con Google…')
  try {
    const token = await authorize(CONFIG.GOOGLE_CLIENT_ID)
    const previo = await intentarConLlavero()
    if (previo === 'abierto') return
    if (previo === 'clave') { mostrarArchivos(_archivoId); document.getElementById('btn-elegir').classList.remove('hidden'); setStatus(''); return }
    const aviso = document.getElementById('status-msg').textContent
    setStatus('Buscando tus archivos .enc…')
    _archivos = await buscarArchivos(token)
    document.getElementById('btn-elegir').classList.remove('hidden')
    mostrarArchivos()
    setStatus(aviso.includes('llavero') ? aviso : _archivos.length ? '' : 'Elige tu archivo .enc de FinLock en Google Drive (solo se da acceso a ese archivo).', aviso.includes('llavero') ? 'error' : '')
  } catch (e) {
    setStatus('Error al conectar con Google: ' + e.message, 'error')
  }
}

document.getElementById('btn-elegir').addEventListener('click', async () => {
  try {
    const f = await elegirArchivo(getToken(), CONFIG.GOOGLE_API_KEY, CONFIG.GOOGLE_APP_ID)
    if (!f) return
    if (!_archivos.some(a => a.id === f.id)) _archivos.unshift(f)
    mostrarArchivos(f.id)
    setStatus('')
  } catch (e) {
    setStatus('Error al abrir el selector: ' + e.message, 'error')
  }
})

document.getElementById('btn-unlock').addEventListener('click', abrirArchivo)
document.getElementById('input-password').addEventListener('keydown', e => {
  if (e.key === 'Enter') abrirArchivo()
})

// Dentro de la portada: le pasa presupuesto del mes, patrimonio y áreas de gasto. Si falla, la app sigue igual
function contarAlCerebro() {
  if (!window.SC_EN_MARCO) return
  try {
    scEnviarResumen(Calculos.getResumenPortada(_db, cambiosDelArchivo(_db).aEuros, new Date()))
  } catch (e) {
    console.error('No se pudo pasar el resumen a la portada', e)
  }
}

async function abrirArchivo(delLlavero) {
  const pwd = typeof delLlavero === 'string' ? delLlavero : document.getElementById('input-password').value.trim()
  if (!pwd) { setStatus('Introduce la contraseña', 'error'); return }
  if (!_archivoId) { setStatus('Selecciona un archivo', 'error'); return }

  document.getElementById('btn-unlock').disabled = true
  try {
    setStatus('Descargando archivo…')
    const bytes = await descargarArchivo(getToken(), _archivoId)

    setStatus('Derivando clave (puede tardar unos segundos)…')
    const dbBytes = await abrirEnc(bytes, pwd)

    setStatus('Abriendo base de datos…')
    const SQL = await ensureSQL()
    _db = new SQL.Database(dbBytes)

    cambiarTab('cuentas')
    mostrar('screen-app')
    setStatus('')
    const f = _archivos.find(a => a.id === _archivoId)
    if (window.SC_EN_MARCO) scGuardarContrasena(pwd, f ? { id: f.id, nombre: f.name } : undefined) // el llavero recuerda contraseña y archivo
    contarAlCerebro()
    return true
  } catch (e) {
    // AES-GCM con clave equivocada lanza OperationError (el mensaje varía según el navegador)
    const msg = e.name === 'OperationError' || e.message?.toLowerCase().includes('decrypt')
      ? 'Contraseña incorrecta'
      : 'Error al abrir: ' + e.message
    setStatus(typeof delLlavero === 'string' && msg === 'Contraseña incorrecta'
      ? 'La contraseña del llavero ya no vale para este archivo: escribe la actual.'
      : msg, 'error')
  } finally {
    document.getElementById('btn-unlock').disabled = false
  }
}

// ── PESTAÑA: CUENTAS ──────────────────────────────────────────────────────────
function renderCuentas() {
  const { activo, pasivo, neto, cambios } = getCuentasDashboard(_db)

  const lista = document.getElementById('accounts-list')
  lista.innerHTML = ''

  // Patrimonio neto
  lista.insertAdjacentHTML('beforeend', `
    <div class="networth-card">
      <span class="networth-label">Patrimonio neto</span>
      <span class="networth-value ${neto >= 0 ? 'pos' : 'neg'}">${eur(neto)}</span>
      ${cambios.map(c => `<span class="networth-nota">${c.cambio
        ? `Cambio del ${fecha(c.fecha)} de ${c.fecha.slice(0, 4)}: 1 € = ${c.cambio.toLocaleString('es-ES', { maximumFractionDigits: 4 })} ${esc(c.moneda)}`
        : `Sin cambio guardado para ${esc(c.moneda)}: no se suma`}</span>`).join('')}
    </div>
  `)

  const renderSeccion = (titulo, { total, nodos: items }) => {
    if (!items.length) return
    const nombre = nodo => esc(nodo.name) + (nodo.is_closed ? ' · Cerrada' : '')
      + (nodo.a_coste ? '<span class="cuenta-nota">Sin precio: se cuenta lo que costó</span>' : '')

    lista.insertAdjacentHTML('beforeend', `<div class="grupo-titulo">${titulo}</div>`)

    // Renderizado recursivo: grupos colapsables + hojas clicables
    function renderNodo(nodo, container, depth) {
      if (nodo.isGroup) {
        const groupRow = document.createElement('div')
        groupRow.className = 'cuenta-row cuenta-row--broker'
        if (depth > 0) groupRow.style.paddingLeft = (16 + depth * 16) + 'px'
        groupRow.innerHTML = `
          <span class="broker-chevron"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="6 9 12 15 18 9"/></svg></span>
          <span class="cuenta-nombre">${nombre(nodo)}</span>
          <span class="cuenta-saldo ${nodo.balance >= 0 ? 'pos' : 'neg'}">${eur(nodo.balance)}</span>
        `
        const childWrap = document.createElement('div')
        childWrap.className = 'broker-positions'

        nodo.children.forEach(child => renderNodo(child, childWrap, depth + 1))

        // Chevron: expande/colapsa sin abrir la cuenta
        groupRow.querySelector('.broker-chevron').addEventListener('click', e => {
          e.stopPropagation()
          const open = groupRow.classList.toggle('is-open')
          childWrap.classList.toggle('is-open', open)
        })
        // Fila (fuera del chevron): abre transacciones, expande si estaba cerrado
        groupRow.addEventListener('click', () => {
          if (!groupRow.classList.contains('is-open')) {
            groupRow.classList.add('is-open')
            childWrap.classList.add('is-open')
          }
          abrirCuenta(nodo)
        })

        container.appendChild(groupRow)
        container.appendChild(childWrap)
      } else {
        const isPos = nodo.security_id != null
        const row = document.createElement('div')
        row.className = 'cuenta-row' + (isPos ? ' cuenta-row--position' : '')
        if (depth > 0) {
          const base = isPos ? 44 : 36
          row.style.paddingLeft = (base + Math.max(0, depth - 1) * 16) + 'px'
        }
        row.innerHTML = `
          <span class="cuenta-nombre ${isPos ? 'cuenta-nombre--pos' : ''}">${nombre(nodo)}</span>
          <span class="cuenta-saldo ${nodo.balance >= 0 ? 'pos' : 'neg'}">${eur(nodo.balance)}</span>
        `
        row.addEventListener('click', () => abrirCuenta(nodo))
        container.appendChild(row)
      }
    }

    // Separadores de entidad solo para cuentas-hoja en nivel raíz
    let lastInst = Symbol()
    items.forEach(nodo => {
      if (!nodo.isGroup) {
        const inst = nodo.institution || ''
        if (inst !== lastInst) {
          if (inst) lista.insertAdjacentHTML('beforeend', `<div class="inst-sep">${esc(inst)}</div>`)
          lastInst = inst
        }
      }
      renderNodo(nodo, lista, 0)
    })

    lista.insertAdjacentHTML('beforeend', `
      <div class="grupo-total">
        <span>Total ${titulo}</span>
        <span class="cuenta-saldo ${total >= 0 ? 'pos' : 'neg'}">${eur(total)}</span>
      </div>
    `)
  }

  renderSeccion('Activo', activo)
  renderSeccion('Pasivo', pasivo)
}

function abrirCuenta(cuenta) {
  _cuentaId     = cuenta.id
  _cuentaActiva = cuenta
  _periodo      = 'todo'
  _signo        = ''
  renderCuenta(cuenta)
  mostrar('screen-cuenta')
}

// ── PESTAÑA: PRESUPUESTO ──────────────────────────────────────────────────────
function renderPresupuesto() {
  document.getElementById('presu-mes-label').textContent = formatMes(_presuMes)

  const datos = Calculos.getPresupuestoMes(_db, _presuMes)
  const el    = document.getElementById('presu-list')

  // Cada categoría con sus subcategorías debajo. Si tiene importe propio, ese cubre toda
  // la rama; si no, vale la suma de los de sus subcategorías.
  const fila = (n, esGasto, prof) => {
    const disponible = Calculos.totalDisponiblePresu(n, esGasto)
    const pct = disponible > 0 ? Math.round(n.real / disponible * 100) : (n.real > 0 ? 101 : 0)
    const pasado = esGasto && n.presupuesto != null && n.real > disponible
    const fillClass = pasado ? 'over' : (esGasto && pct > 90 ? 'warning' : '')
    return `
      <div class="presu-row"${prof ? ` style="padding-left:${16 + prof * 16}px"` : ''}>
        <div class="presu-row-header">
          <span class="presu-categoria">${esc(n.name)}</span>
          <span class="presu-importes">
            <span class="actual ${pasado ? 'neg' : ''}">${eur(n.real)}</span>
            ${n.presupuesto != null ? ` / ${eur(n.presupuesto)}` : ''}
            ${esGasto && n.arrastre ? ` <span class="presu-arrastre">(${n.arrastre > 0 ? '+' : ''}${eur(n.arrastre)} acumulado)</span>` : ''}
          </span>
        </div>
        ${n.presupuesto_propio != null ? `
          <div class="presu-progress">
            <div class="presu-progress-fill ${fillClass}" style="width:${Math.max(0, Math.min(100, pct))}%"></div>
          </div>` : ''}
      </div>
    ` + n.children.map(h => fila(h, esGasto, prof + 1)).join('')
  }

  const seccion = (titulo, bloque, esGasto) => {
    const nodos = Calculos.filtrarNodosPresu(Calculos.desenvolverContenedorRaiz(bloque.nodos))
    if (!nodos.length) return ''
    return `
      <div class="dash-section-title">${titulo}</div>
      ${nodos.map(n => fila(n, esGasto, 0)).join('')}
      <div class="dash-grupo-total">
        <span>Total</span>
        <span>${eur(bloque.real)}${bloque.presupuesto ? ` / ${eur(bloque.presupuesto)}` : ''}</span>
      </div>
    `
  }

  el.innerHTML = seccion('Gastos', datos.gastos, true) + seccion('Ingresos', datos.ingresos, false)
    || '<p class="tx-vacio">Sin datos de presupuesto para este mes.<br>Configura el presupuesto en la app de escritorio.</p>'
}

// ── PESTAÑA: INFORMES ─────────────────────────────────────────────────────────
function renderInformes() {
  if (!_db) return
  const { desde, hasta } = periodoAFechas(_infPeriodo)

  if (_infTab === 'gastos') {
    renderInformeLista(getInformeCategorias(_db, 'gasto', desde, hasta), true)
  } else if (_infTab === 'ingresos') {
    renderInformeLista(getInformeCategorias(_db, 'ingreso', desde, hasta), false)
  } else if (_infTab === 'pagadores') {
    renderInformeLista(getInformePayees(_db, desde, hasta), true, 'Sin pagadores para este período')
  } else if (_infTab === 'patrimonio') {
    renderInformePatrimonio()
  }
}

// Importes en positivo; lo que resta (una devolución mayor que el gasto) va en negativo
// y sin porcentaje
function renderInformeLista({ total, filas }, esGasto, vacio = 'Sin datos para este período') {
  const el = document.getElementById('inf-content')
  if (!filas.length) {
    el.innerHTML = `<p class="tx-vacio">${vacio}</p>`
    return
  }
  const cls = cents => (cents >= 0) === esGasto ? 'neg' : 'pos'

  el.innerHTML = filas.map(r => `
      <div class="inf-row">
        <div class="inf-row-name">${esc(r.name)}</div>
        <span class="inf-row-num">${r.num}</span>
        <span class="inf-row-pct">${total > 0 && r.total >= 0 ? `${Math.round(r.total / total * 100)}%` : ''}</span>
        <span class="inf-row-amount ${cls(r.total)}">${eur(r.total)}</span>
      </div>
    `).join('') + `
    <div class="dash-grupo-total">
      <span>Total</span>
      <span class="${cls(total)}">${eur(total)}</span>
    </div>
  `
}

function renderInformePatrimonio() {
  const el   = document.getElementById('inf-content')
  const data = getEvolucionPatrimonio(_db)

  if (!data.length) {
    el.innerHTML = '<p class="tx-vacio">Sin datos de evolución patrimonial</p>'
    return
  }

  el.innerHTML = `
    <div class="inf-row" style="font-weight:600;color:var(--text-muted);font-size:12px;letter-spacing:.04em;text-transform:uppercase;padding:8px 16px;background:var(--bg);">
      <span class="inf-row-name">Mes</span>
      <span class="inf-row-pct" style="min-width:80px;text-align:right">Variación</span>
      <span class="inf-row-amount" style="font-family:var(--font-sans)">Patrimonio</span>
    </div>
  ` + data.map(({ mes, saldo, variacion: delta }) => {
    const [yy, mm] = mes.split('-')
    return `
      <div class="patrimonio-row">
        <span class="patrimonio-mes">${MESES_ES[parseInt(mm)-1]} ${yy}</span>
        <span class="patrimonio-delta ${delta > 0 ? 'pos' : delta < 0 ? 'neg' : ''}">${delta === 0 ? '—' : (delta > 0 ? '+' : '') + eur(delta)}</span>
        <span class="patrimonio-saldo ${saldo >= 0 ? 'pos' : 'neg'}">${eur(saldo)}</span>
      </div>
    `
  }).join('')
}

// ── PESTAÑA: AGENDA ───────────────────────────────────────────────────────────
function renderAgenda() {
  const el     = document.getElementById('agenda-list')
  const planes = getPlanificados(_db, 20)

  if (!planes.length) {
    el.innerHTML = '<p class="tx-vacio">Sin pagos planificados activos</p>'
    return
  }

  let lastMes = ''
  el.innerHTML = planes.map(p => {
    const [yy, mm, dd] = p.next_date.split('-')
    const mes = `${MESES_LARGO[parseInt(mm)-1]} ${yy}`
    let header = ''
    if (mes !== lastMes) { lastMes = mes; header = `<div class="agenda-mes-sep">${mes}</div>` }
    const cuenta = [p.account_institution, p.account_name].filter(Boolean).join(' · ')
    return header + `
      <div class="agenda-row">
        <span class="agenda-fecha">${dd}/${mm}</span>
        <div class="agenda-info">
          <div class="agenda-nombre">${esc(p.name)}</div>
          ${cuenta ? `<div class="agenda-cuenta">${esc(cuenta)}</div>` : ''}
        </div>
        <span class="agenda-importe ${p.amount_cents >= 0 ? 'pos' : 'neg'}">${eur(p.amount_cents)}</span>
      </div>
    `
  }).join('')
}

// ── PANTALLA: CUENTA ──────────────────────────────────────────────────────────
function renderCuenta(cuenta) {
  const bal = cuenta.balance
  document.getElementById('screen-cuenta-nombre').textContent = cuenta.name
  document.getElementById('screen-cuenta-saldo').textContent  = eur(cuenta.balance)
  document.getElementById('screen-cuenta-saldo').className    =
    'cuenta-saldo-header ' + (bal >= 0 ? 'pos' : 'neg')

  // Resumen del mes actual (siempre muestra el mes en curso, independiente del filtro)
  const resumen = getResumenMensual(_db, cuenta.id || _cuentaId)
  const r = resumen[0] || {}
  document.getElementById('resumen-ingresos').textContent = r.ingresos ? eur(r.ingresos) : '—'
  document.getElementById('resumen-gastos').textContent   = r.gastos   ? eur(r.gastos)   : '—'
  document.getElementById('resumen-num').textContent      =
    r.num_tx ? `${r.num_tx} mov. este mes` : 'Sin movimientos este mes'

  // Transacciones con filtros
  const txs   = getTransacciones(_db, cuenta.id || _cuentaId, _signo, _periodo)
  const lista = document.getElementById('tx-list')
  lista.innerHTML = ''

  if (!txs.length) {
    lista.innerHTML = '<p class="tx-vacio">Sin movimientos en este período</p>'
    return
  }

  let lastDate = ''
  txs.forEach(tx => {
    if (tx.postdate !== lastDate) {
      lastDate = tx.postdate
      const sep = document.createElement('div')
      sep.className   = 'tx-date-sep'
      sep.textContent = fecha(tx.postdate)
      lista.appendChild(sep)
    }
    const row    = document.createElement('div')
    row.className = 'tx-row'
    const amount  = tx.amount_cents

    const reconcileClass =
      tx.reconcile_flag === 2 ? 'cleared' :
      tx.reconcile_flag === 1 ? 'pending' : ''

    row.innerHTML = `
      <div class="tx-info">
        <span class="tx-concepto">${esc(tx.concepto)}</span>
        ${tx.categoria ? `<span class="tx-categoria">${esc(tx.categoria)}</span>` : ''}
      </div>
      <span class="tx-importe ${amount >= 0 ? 'pos' : 'neg'}">${eur(amount)}</span>
      ${reconcileClass ? `<span class="tx-reconcile ${reconcileClass}" title="${reconcileClass === 'cleared' ? 'Conciliado' : 'Pendiente'}"></span>` : '<span class="tx-reconcile"></span>'}
    `
    lista.appendChild(row)
  })
}

// ── Event listeners ───────────────────────────────────────────────────────────

// Navegación inferior
document.querySelectorAll('.bnav-btn').forEach(btn => {
  btn.addEventListener('click', () => cambiarTab(btn.dataset.tab))
})

// Presupuesto: mes anterior / siguiente
document.getElementById('btn-presu-prev').addEventListener('click', () => {
  _presuMes = Calculos.sumarMes(_presuMes, -1)
  renderPresupuesto()
})
document.getElementById('btn-presu-next').addEventListener('click', () => {
  _presuMes = Calculos.sumarMes(_presuMes, +1)
  renderPresupuesto()
})

// Informes: período
document.querySelectorAll('#inf-periodo-filters .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#inf-periodo-filters .chip').forEach(b => b.classList.remove('is-active'))
    btn.classList.add('is-active')
    _infPeriodo = btn.dataset.infPeriodo
    renderInformes()
  })
})

// Informes: sub-pestaña
document.querySelectorAll('.inf-tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.inf-tab').forEach(b => b.classList.remove('active'))
    btn.classList.add('active')
    _infTab = btn.dataset.infTab
    renderInformes()
  })
})

// Cuenta: filtro de período
document.querySelectorAll('#periodo-filters .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#periodo-filters .chip').forEach(b => b.classList.remove('is-active'))
    btn.classList.add('is-active')
    _periodo = btn.dataset.periodo
    if (_cuentaActiva) renderCuenta(_cuentaActiva)
  })
})

// Cuenta: filtro de signo
document.querySelectorAll('#tx-filters .chip').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#tx-filters .chip').forEach(b => b.classList.remove('is-active'))
    btn.classList.add('is-active')
    _signo = btn.dataset.signo
    if (_cuentaActiva) renderCuenta(_cuentaActiva)
  })
})

// Volver desde cuenta
document.getElementById('btn-back').addEventListener('click', () => {
  mostrar('screen-app')
  _periodo = 'todo'
  _signo   = ''
  document.querySelectorAll('#periodo-filters .chip').forEach(b => b.classList.toggle('is-active', b.dataset.periodo === 'todo'))
  document.querySelectorAll('#tx-filters .chip').forEach((b, i) => b.classList.toggle('is-active', i === 0))
})

// Cerrar sesión
function cerrarSesion() {
  if (_db) { _db.close(); _db = null }
  document.getElementById('input-password').value = ''
  document.getElementById('password-section').classList.add('hidden')
  document.getElementById('file-selector').classList.add('hidden')
  document.getElementById('btn-elegir').classList.add('hidden')
  setStatus('')
  mostrar('screen-unlock')
}
document.getElementById('btn-cerrar').addEventListener('click', cerrarSesion)

// ── PWA: registrar service worker ─────────────────────────────────────────────
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {})
}

// Pantalla inicial
mostrar('screen-unlock')
// Dentro del segundo cerebro, si el marco ya tiene permiso de Google, no hace falta conectar otra vez
if (window.SC_EN_MARCO && scTokenDelMarco(SCOPE)) conectarGoogle()
cambiarTab('inicio')   // activa los estilos del tab inicial sin renderizar

// Dentro del marco del segundo cerebro: el menú lo pone el marco
scIniciarMarco({
  tab: () => _tabActivo,
  ir: tab => { if (_db) { mostrar('screen-app'); cambiarTab(tab) } },
  bloquear: cerrarSesion
})
ensureSQL().catch(() => {})
