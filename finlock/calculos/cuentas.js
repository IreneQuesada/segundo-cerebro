// calculos/cuentas.js — saldos de las cuentas, patrimonio de hoy y su evolución.

(function (global) {

const comun = typeof module !== 'undefined' && module.exports ? require('./comun') : global.Calculos
const { cambiosGuardados, columna, consultaOpcional } = comun

// Precios de los valores en micro-euros, por fecha: [[fecha, security_id, precio]…].
// Es el guardado en euros si lo hay; si no y el valor cotiza en otra moneda (precios
// importados de KMyMoney), convertido con el cambio de esa fecha; sin cambio conocido,
// el precio en su moneda. Lo usan el saldo del bróker, la evolución y la cartera.
function preciosEnEuros(db) {
  const monedaValor = {}
  const sR = db.exec("SELECT id, COALESCE(trading_currency,'EUR') FROM securities")
  if (sR.length) for (const [id, cur] of sR[0].values) monedaValor[id] = cur
  const cambioEn = cambiosGuardados(db).en
  const r = db.exec(`SELECT price_date, security_id, ${columna(db, 'prices', 'eur_price_micro')}, price_micro FROM prices ORDER BY price_date, id`)
  return r.length ? r[0].values.map(([fecha, sec, eurP, p]) => {
    if (eurP != null) return [fecha, sec, eurP]
    const cur = monedaValor[sec] || 'EUR'
    const fx = cur === 'EUR' ? 1 : cambioEn(cur, fecha)
    return [fecha, sec, fx ? Math.round(p / fx) : p]
  }) : []
}

// Árbol de cuentas con el saldo de cada una, en su moneda
function getAccountTree(db) {
  // Saldos en una sola pasada; el propio agrupado ya nos dice qué cuentas tienen
  // movimientos propios (aunque su saldo neto sea 0), para distinguir un contenedor
  // genérico realmente vacío de una cuenta real que use ese mismo tipo.
  const balances = {}
  const conMovimientos = new Set()
  const br = db.exec('SELECT account_id, SUM(amount_cents) FROM splits GROUP BY account_id')
  if (br.length) for (const [id, bal] of br[0].values) { balances[id] = bal || 0; conMovimientos.add(id) }

  // Última conciliación de cada cuenta (la tabla no existe en los archivos antiguos)
  const conciliada = {}
  const cr = consultaOpcional(db, 'SELECT account_id, MAX(statement_date) FROM reconciliations GROUP BY account_id')
  if (cr.length) for (const [id, fecha] of cr[0].values) conciliada[id] = fecha

  const col = nombre => columna(db, 'accounts', nombre, 'a')
  const ar = db.exec(`
    SELECT a.id, a.name, a.parent_id, a.type_code, a.type_name, a.account_class,
           COALESCE(${col('is_closed')},0) AS is_closed, COALESCE(${col('is_favorite')},0) AS is_favorite, a.number, ${col('iban')},
           COALESCE(a.institution, inst.name) AS institution, COALESCE(a.currency,'EUR') AS currency,
           COALESCE(${col('accepts_checks')},0) AS accepts_checks
    FROM accounts a
    LEFT JOIN institutions inst ON inst.id = ${col('institution_id')}
    ORDER BY
      CASE a.account_class
        WHEN 'activo'  THEN 1 WHEN 'pasivo' THEN 2
        WHEN 'ingreso' THEN 3 WHEN 'gasto'  THEN 4 ELSE 5
      END, a.name
  `)
  if (!ar.length) return []

  const mapa = {}
  for (const [id, name, parent_id, type_code, type_name, account_class,
              is_closed, is_favorite, number, iban, institution, currency, accepts_checks] of ar[0].values) {
    mapa[id] = { id, name, parent_id, type_code, type_name, account_class,
                 balance: balances[id] || 0, children: [], has_movements: conMovimientos.has(id),
                 is_closed: !!is_closed, is_favorite: !!is_favorite, number: number||null, iban: iban||null,
                 institution: institution||null, currency: currency||'EUR', accepts_checks: !!accepts_checks,
                 last_reconciled: conciliada[id] || null }
  }

  const raices = []
  for (const nodo of Object.values(mapa)) {
    if (nodo.parent_id && mapa[nodo.parent_id]) mapa[nodo.parent_id].children.push(nodo)
    else                                         raices.push(nodo)
  }

  // El "saldo" de una cuenta de valores (bróker, type_code 7) no es la suma de sus
  // propios apuntes: el efectivo de las operaciones de inversión siempre pasa por
  // otra cuenta (bancaria o de divisa), nunca por el propio bróker, así que esa
  // suma sería siempre 0. En su lugar se muestra el valor de mercado actual de las
  // posiciones que tiene debajo (suma de títulos × último precio conocido en EUR).
  const sharesPorCuenta = {}, costePorCuenta = {}
  const shR = db.exec("SELECT account_id, SUM(shares_micro), SUM(amount_cents) FROM splits WHERE shares_micro IS NOT NULL GROUP BY account_id")
  if (shR.length) for (const [id, sh, coste] of shR[0].values) { sharesPorCuenta[id] = sh || 0; costePorCuenta[id] = coste || 0 }

  const ultimoPrecioPorValor = {}
  for (const [, sid, precio] of preciosEnEuros(db)) { if (precio) ultimoPrecioPorValor[sid] = precio }

  const secPorCuenta = {}
  const secR = db.exec('SELECT id, security_id FROM accounts WHERE type_code = 15 AND security_id IS NOT NULL')
  if (secR.length) for (const [id, sec] of secR[0].values) secPorCuenta[id] = sec

  // Cada posición lleva además su valor de mercado (su saldo es lo que costó). Si aún
  // tiene títulos y el valor no tiene ningún precio, cuenta por lo que costó y se marca
  // con a_coste, también en su bróker: la misma regla que la evolución del patrimonio.
  const valorMercadoPorBroker = {}
  for (const [accId, secId] of Object.entries(secPorCuenta)) {
    const nodo = mapa[accId]
    if (!nodo) continue
    const shares    = sharesPorCuenta[accId] || 0
    const eurPmicro = ultimoPrecioPorValor[secId] || 0
    nodo.a_coste = !!shares && !eurPmicro && costePorCuenta[accId] > 0
    nodo.valor_mercado = nodo.a_coste ? costePorCuenta[accId]
      : shares && eurPmicro ? Math.round((shares / 1e6) * (eurPmicro / 1e6) * 100) : 0
    if (nodo.a_coste && mapa[nodo.parent_id]) mapa[nodo.parent_id].a_coste = true
    if (nodo.parent_id) valorMercadoPorBroker[nodo.parent_id] = (valorMercadoPorBroker[nodo.parent_id] || 0) + nodo.valor_mercado
  }
  for (const nodo of Object.values(mapa)) {
    if (nodo.type_code === 7) nodo.balance = valorMercadoPorBroker[nodo.id] || 0
  }

  return raices
}

// ── Patrimonio de hoy ─────────────────────────────────────────────────────────

// ¿Cuenta en el patrimonio esta cuenta del árbol (prof: su nivel, 0 = raíz)? Sí las de activo y pasivo,
// también las cerradas que conserven saldo (ocultarlas en pantalla no cambia el total).
// Fuera: los contenedores raíz "Activo"/"Pasivo" (tipos 9/10, solo agrupan), los
// contenedores vacíos y las subcuentas de valores (tipo 15: ya están en su bróker).
function cuentaEnPatrimonio(n, prof) {
  const contenedor = [9, 10].includes(n.type_code) && (prof === 0 || !n.has_movements)
  return ['activo', 'pasivo'].includes(n.account_class) && !contenedor && n.type_code !== 15
}

function cuentasDePatrimonio(arbol) {
  const lista = []
  const recorrer = (nodos, prof) => nodos.forEach(n => {
    if (cuentaEnPatrimonio(n, prof)) lista.push(n)
    recorrer(n.children || [], prof + 1)
  })
  recorrer(arbol, 0)
  return lista
}

// Patrimonio neto a partir del árbol de getAccountTree, en céntimos de euro.
// aEuros(cents, moneda) convierte con el cambio que tenga cada app (null si no lo sabe:
// esa cuenta no suma y su moneda sale en sinTasa).
//   { activo, pasivo, neto, porTipo: { [type_code]: cents }, sinTasa: Set }
function patrimonioDeHoy(arbol, aEuros) {
  const r = { activo: 0, pasivo: 0, neto: 0, porTipo: {}, sinTasa: new Set() }
  for (const c of cuentasDePatrimonio(arbol)) {
    const e = aEuros(c.balance, c.currency)
    if (e === null) { if (c.balance) r.sinTasa.add(c.currency); continue }
    r[c.account_class] += e
    r.porTipo[c.type_code] = (r.porTipo[c.type_code] || 0) + e
  }
  r.neto = r.activo + r.pasivo
  return r
}

// ── Evolución del patrimonio ──────────────────────────────────────────────────

// Patrimonio en cada fecha de "fechas" (AAAA-MM-DD, en orden ascendente), con el
// mismo criterio que el patrimonio neto de Inicio (getAccountTree): cuentas reales
// (activo y pasivo) más el valor de mercado de las inversiones. No cuentan los
// apuntes de las subcuentas de valores (tipo 15, guardan el coste) ni los propios
// del bróker (tipo 7, cuyo saldo es el valor de mercado de lo que tiene debajo).
// Las cuentas en divisa se devuelven en su moneda (la conversión a euros la hace
// quien llama, con el tipo de cambio que tenga). Para cada fecha:
//   { fecha, activo: { EUR: c, USD: c… }, pasivo: { EUR: c… }, inversiones: c }
// donde inversiones = Σ títulos a esa fecha × último precio conocido hasta esa fecha
// (en euros si lo hay, si no el precio en su moneda, igual que getAccountTree).
function getEvolucionPatrimonio(db, fechas) {
  if (!fechas?.length) return []

  // Saldo por (clase, moneda): sumas diarias acumuladas en orden de fecha
  const mov = db.exec(`
    SELECT t.postdate, a.account_class, COALESCE(a.currency,'EUR'), SUM(s.amount_cents)
    FROM splits s
    JOIN transactions t ON t.id = s.transaction_id
    JOIN accounts a ON a.id = s.account_id
    WHERE a.account_class IN ('activo','pasivo') AND a.type_code NOT IN (7, 15)
    GROUP BY t.postdate, a.account_class, a.currency
    ORDER BY t.postdate
  `)
  const filasMov = mov.length ? mov[0].values : []

  // Títulos por valor y su coste (importe de los apuntes de la subcuenta del valor):
  // variaciones diarias en orden de fecha
  const tit = db.exec(`
    SELECT t.postdate, a.security_id, SUM(s.shares_micro), SUM(s.amount_cents)
    FROM splits s
    JOIN transactions t ON t.id = s.transaction_id
    JOIN accounts a ON a.id = s.account_id
    WHERE a.security_id IS NOT NULL AND s.shares_micro IS NOT NULL
    GROUP BY t.postdate, a.security_id
    ORDER BY t.postdate
  `)
  const filasTit = tit.length ? tit[0].values : []

  // Tipos de cambio históricos por moneda (ordenados), para buscar el de cada fecha
  const fxEn = cambiosGuardados(db).en

  const filasPr = preciosEnEuros(db)

  const saldo = { activo: {}, pasivo: {} }
  const titulos = {}   // security_id → shares_micro
  const coste   = {}   // security_id → coste acumulado (céntimos)
  const precio  = {}   // security_id → último precio (micro-euros)
  let iM = 0, iT = 0, iP = 0
  const res = []
  for (const fecha of fechas) {
    for (; iM < filasMov.length && filasMov[iM][0] <= fecha; iM++) {
      const [, clase, moneda, suma] = filasMov[iM]
      saldo[clase][moneda] = (saldo[clase][moneda] || 0) + (suma || 0)
    }
    for (; iT < filasTit.length && filasTit[iT][0] <= fecha; iT++) {
      const [, sec, sh, importe] = filasTit[iT]
      titulos[sec] = (titulos[sec] || 0) + (sh || 0)
      coste[sec]   = (coste[sec] || 0) + (importe || 0)
    }
    for (; iP < filasPr.length && filasPr[iP][0] <= fecha; iP++) {
      const [, sec, p] = filasPr[iP]
      if (p) precio[sec] = p
    }
    let inversiones = 0, aCoste = 0
    for (const [sec, sh] of Object.entries(titulos)) {
      if (!sh) continue
      if (precio[sec]) inversiones += Math.round((sh / 1e6) * (precio[sec] / 1e6) * 100)
      else if (coste[sec] > 0) { inversiones += coste[sec]; aCoste++ }   // sin precio aún: a su coste
    }
    // Tipo de cambio de esa fecha para cada moneda de las cuentas (null si no hay)
    const fx = {}
    for (const cur of new Set([...Object.keys(saldo.activo), ...Object.keys(saldo.pasivo)])) if (cur !== 'EUR') fx[cur] = fxEn(cur, fecha)
    // Lo invertido: aportado neto en valores (compras menos ventas) de todos, también
    // los ya vendidos, cuyo coste queda negativo e igual a su ganancia realizada
    const invertido = Object.values(coste).reduce((s, c) => s + c, 0)
    res.push({ fecha, activo: { ...saldo.activo }, pasivo: { ...saldo.pasivo }, inversiones, valores_a_coste: aCoste, fx, invertido })
  }
  return res
}

// Patrimonio neto de cada fecha a partir de la salida de getEvolucionPatrimonio
// (saldos por moneda): a euros con el tipo de cambio de esa fecha (fx_rates) si
// se conoce; si no, con el de hoy. Devuelve también las monedas sin ningún tipo
// de cambio y cuántas veces se ha tenido que usar el de hoy, para avisar de ello.
function patrimonioPorFecha(datos, aEuros) {
  const sinTasa = new Set()
  let mesesConCambioActual = 0
  const aEur = (porMoneda, fxFecha) => Object.entries(porMoneda).reduce((s, [mon, c]) => {
    const fx = fxFecha?.[mon]
    if (fx) return s + Math.round(c / fx)
    if (mon !== 'EUR' && c) mesesConCambioActual++
    const e = aEuros(c, mon)
    if (e === null) { sinTasa.add(mon); return s }
    return s + e
  }, 0)
  const puntos = datos.map(d => {
    const liquidez = aEur(d.activo, d.fx), deudas = aEur(d.pasivo, d.fx)
    return { date: d.fecha, liquidez, deudas, inversiones: d.inversiones, cents: liquidez + deudas + d.inversiones,
             vacio: !Object.values(d.activo).some(Boolean) && !Object.values(d.pasivo).some(Boolean) && !d.inversiones }
  })
  return { puntos, sinTasa, mesesConCambioActual }
}

const api = { preciosEnEuros, getAccountTree, cuentaEnPatrimonio, patrimonioDeHoy, getEvolucionPatrimonio, patrimonioPorFecha }
if (typeof module !== 'undefined' && module.exports) module.exports = api
else Object.assign(global.Calculos, api)

})(globalThis)
