// calculos/comun.js — lo que comparten los cálculos del escritorio y de la web del móvil.
//
// En calculos/ está el ÚNICO sitio donde se calcula cada cifra que enseñan los dos. Son
// funciones que reciben la base abierta (sql.js) y devuelven datos: no escriben en ella,
// no tocan la pantalla ni usan nada de Electron o de Node.
//   · Escritorio: db/*.js las carga con require(); las pantallas, como <script>.
//   · Móvil: web/index.html las carga como <script>.
// Como <script> todas cuelgan de un solo nombre global, Calculos, para no chocar con las
// funciones de los demás scripts. comun.js va siempre el primero.

(function (global) {

// Consulta sobre tablas o columnas que pueden no existir: el móvil abre archivos que el
// escritorio todavía no ha actualizado. Si faltan, no hay filas; cualquier otro error se propaga.
function consultaOpcional(db, sql, params = []) {
  if (!db) return []
  try {
    return db.exec(sql, params)
  } catch (err) {
    if (/no such (table|column)/i.test(err?.message || '')) return []
    throw err
  }
}

// Columna para una consulta («a.iban»), o NULL si el archivo es de una versión que aún no
// la tenía: así una consulta principal no falla entera por un dato que falta. Usarla con
// toda columna añadida a una tabla que ya existía.
function columna(db, tabla, nombre, alias = tabla) {
  const r = db.exec(`SELECT 1 FROM pragma_table_info('${tabla}') WHERE name = '${nombre}'`)
  return r.length ? `${alias}.${nombre}` : 'NULL'
}

// ── Fechas ───────────────────────────────────────────────────────────────────

// Fecha AAAA-MM-DD en hora local. No usar toISOString(): convierte a UTC y en España,
// entre medianoche y la 1:00/2:00, devolvería la fecha de ayer.
function isoLocal(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function hoyLocal() { return isoLocal(new Date()) }

// Mes siguiente / anterior de 'AAAA-MM'
function sumarMes(mes, n) {
  const [a, m] = mes.split('-').map(Number)
  const d = new Date(Date.UTC(a, m - 1 + n, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

// Último día de cada uno de los n-1 meses anteriores al actual, y hoy para el mes en
// curso (fechas de Evolución del patrimonio y de los gráficos de Inicio)
function fechasFinDeMes(n) {
  const hoy = new Date()
  const fechas = []
  for (let i = n - 1; i >= 1; i--) fechas.push(isoLocal(new Date(hoy.getFullYear(), hoy.getMonth() - i + 1, 0)))
  fechas.push(isoLocal(hoy))
  return fechas
}

// ── Divisas ──────────────────────────────────────────────────────────────────
// fx_rates.rate_micro = unidades de la divisa por 1 €, en millonésimas.

// Series de cambios guardados y función que da el de una moneda en una fecha: el último
// conocido hasta ese día (null si no hay ninguno).
function cambiosGuardados(db) {
  const serie = {}
  const r = consultaOpcional(db, 'SELECT currency, fecha, rate_micro FROM fx_rates ORDER BY currency, fecha')
  if (r.length) for (const [cur, f, m] of r[0].values) (serie[cur] ||= []).push([f, m / 1e6])
  const en = (cur, fecha) => {
    const s = serie[cur]
    if (!s || !s.length || s[0][0] > fecha) return null
    let lo = 0, hi = s.length - 1           // último con fecha <= "fecha"
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s[mid][0] <= fecha) lo = mid; else hi = mid - 1 }
    return s[lo][1]
  }
  return { serie, en }
}

// Céntimos de una divisa a céntimos de euro, con su cambio (null si no se conoce)
function aEurosConCambio(cents, currency, cambio) {
  if (!currency || currency === 'EUR') return cents
  return cambio ? Math.round(cents / cambio) : null
}

const api = { consultaOpcional, columna, isoLocal, hoyLocal, sumarMes, fechasFinDeMes, cambiosGuardados, aEurosConCambio }
if (typeof module !== 'undefined' && module.exports) module.exports = api
else global.Calculos = { ...global.Calculos, ...api }

})(globalThis)
