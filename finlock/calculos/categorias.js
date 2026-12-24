// calculos/categorias.js — ingresos y gastos por categoría y por beneficiario, y presupuesto.

(function (global) {

const comun = typeof module !== 'undefined' && module.exports ? require('./comun') : global.Calculos
const { consultaOpcional, columna, sumarMes } = comun

// Suma de apuntes por categoría entre dos fechas (incluidas), con el signo ya
// normalizado: gastos y ingresos en positivo (los ingresos se anotan en negativo).
function _sumasPorCategoria(db, desde, hasta) {
  const res = {}
  const r = db.exec(`
    SELECT s.account_id, a.account_class, SUM(s.amount_cents)
    FROM splits s
    JOIN transactions t ON t.id = s.transaction_id
    JOIN accounts a ON a.id = s.account_id
    WHERE a.account_class IN ('ingreso','gasto') AND t.postdate >= ? AND t.postdate <= ?
    GROUP BY s.account_id
  `, [desde, hasta])
  if (r.length) for (const [id, clase, suma] of r[0].values) res[id] = (clase === 'ingreso' ? -1 : 1) * (suma || 0)
  return res
}

// Árbol de ingresos y gastos por categoría para un periodo, comparado con otro
// (normalmente el mismo del año anterior) y con la serie mensual de "meses"
// (lista de 'AAAA-MM', para la gráfica de tendencia). Cada nodo lleva:
//   actual, anterior: importe de la rama (categoría + subcategorías) en cada periodo
//   serie:            importe de la rama en cada mes de "meses"
//   *_propio:         lo mismo pero solo de la propia categoría
// En positivo tanto gastos como ingresos. Totales por bloque y ahorro.
function getInformeCategorias(db, { desde, hasta, compDesde, compHasta, meses = [] }) {
  const fecha = /^\d{4}-\d{2}-\d{2}$/
  if (![desde, hasta, compDesde, compHasta].every(f => fecha.test(f || ''))) throw new Error('Fechas no válidas')

  const actual   = _sumasPorCategoria(db, desde, hasta)
  const anterior = _sumasPorCategoria(db, compDesde, compHasta)

  // Serie mensual: una sola consulta agrupada por categoría y mes
  const iMes = Object.fromEntries(meses.map((m, i) => [m, i]))
  const serie = {}
  if (meses.length) {
    const r = db.exec(`
      SELECT s.account_id, a.account_class, substr(t.postdate, 1, 7) AS mes, SUM(s.amount_cents)
      FROM splits s
      JOIN transactions t ON t.id = s.transaction_id
      JOIN accounts a ON a.id = s.account_id
      WHERE a.account_class IN ('ingreso','gasto') AND t.postdate >= ? AND t.postdate <= ?
      GROUP BY s.account_id, mes
    `, [meses[0] + '-01', meses[meses.length - 1] + '-31'])
    if (r.length) for (const [id, clase, mes, suma] of r[0].values) {
      if (iMes[mes] == null) continue
      ;(serie[id] ||= new Array(meses.length).fill(0))[iMes[mes]] = (clase === 'ingreso' ? -1 : 1) * (suma || 0)
    }
  }

  const cR = db.exec(`SELECT id, name, parent_id, account_class FROM accounts WHERE account_class IN ('ingreso','gasto') ORDER BY name`)
  const mapa = {}
  if (cR.length) for (const [id, name, parent_id, account_class] of cR[0].values) {
    mapa[id] = {
      id, name, parent_id, account_class,
      actual_propio:   actual[id]   || 0,
      anterior_propio: anterior[id] || 0,
      serie_propia:    serie[id] || new Array(meses.length).fill(0),
      children: [],
    }
  }
  const raices = { ingreso: [], gasto: [] }
  for (const n of Object.values(mapa)) {
    const padre = n.parent_id && mapa[n.parent_id]
    if (padre && padre.account_class === n.account_class) padre.children.push(n)
    else raices[n.account_class].push(n)
  }
  const acumular = n => {
    n.actual   = n.actual_propio
    n.anterior = n.anterior_propio
    n.serie    = [...n.serie_propia]
    for (const h of n.children) {
      acumular(h)
      n.actual   += h.actual
      n.anterior += h.anterior
      h.serie.forEach((v, i) => { n.serie[i] += v })
    }
  }
  const bloque = nodos => {
    nodos.forEach(acumular)
    return {
      nodos,
      actual:   nodos.reduce((s, n) => s + n.actual, 0),
      anterior: nodos.reduce((s, n) => s + n.anterior, 0),
      serie:    meses.map((_, i) => nodos.reduce((s, n) => s + n.serie[i], 0)),
    }
  }
  const ingresos = bloque(raices.ingreso)
  const gastos   = bloque(raices.gasto)
  return {
    desde, hasta, compDesde, compHasta, meses, ingresos, gastos,
    ahorro: { actual: ingresos.actual - gastos.actual, anterior: ingresos.anterior - gastos.anterior },
  }
}

// Informe de gasto por beneficiario (payee). Devuelve para cada payee: total del periodo,
// total del periodo anterior de la misma duración, serie mensual, desglose de categorías.
// Importes en positivo (gasto absoluto) para facilitar la ordenación y el comparativo.
// Solo cuenta como gasto lo imputado a categorías de gasto: los traspasos entre cuentas,
// las compras de valores o las amortizaciones de préstamos no tienen partida de gasto y
// quedan fuera. Las devoluciones (partida de gasto en negativo) restan, igual que en el
// informe por categorías.
function _gastoPorPayee(db, desde, hasta) {
  // Destinatario de cada transacción: el de la partida de cuenta (activo/pasivo) si lo hay;
  // si no, el de cualquier otra partida.
  return db.exec(`
    WITH txp AS (
      SELECT s.transaction_id AS tx,
             COALESCE(MAX(CASE WHEN a.account_class IN ('activo','pasivo') THEN s.payee_id END),
                      MAX(s.payee_id)) AS pid
      FROM splits s
      JOIN transactions t ON t.id = s.transaction_id
      JOIN accounts a ON a.id = s.account_id
      WHERE t.postdate >= ? AND t.postdate <= ?
        AND COALESCE(t.source,'') != 'planificado'
        AND s.payee_id IS NOT NULL
      GROUP BY s.transaction_id
    )
    SELECT txp.pid, py.name, txp.tx, t.postdate, t.memo, a.name, s.amount_cents,
           (SELECT ac.name FROM splits sc JOIN accounts ac ON ac.id = sc.account_id
            WHERE sc.transaction_id = txp.tx AND ac.account_class IN ('activo','pasivo') LIMIT 1)
    FROM txp
    JOIN payees py ON py.id = txp.pid
    JOIN transactions t ON t.id = txp.tx
    JOIN splits s ON s.transaction_id = txp.tx
    JOIN accounts a ON a.id = s.account_id
    WHERE a.account_class = 'gasto'
    ORDER BY t.postdate DESC
  `, [desde, hasta])
}

function getInformePayees(db, { desde, hasta, meses = [] }) {

  const map = new Map()
  const r1 = _gastoPorPayee(db, desde, hasta)
  if (r1.length) for (const [pid, nombre, tx, postdate, memo, cat, cents, cuenta] of r1[0].values) {
    if (!map.has(pid)) map.set(pid, { id: pid, nombre, mesesData: {}, cats: {}, txs: new Map() })
    const p   = map.get(pid)
    const mes = postdate.slice(0, 7)
    p.mesesData[mes] = (p.mesesData[mes] || 0) + cents
    p.cats[cat]      = (p.cats[cat] || 0) + cents
    if (!p.txs.has(tx)) p.txs.set(tx, { postdate, description: memo, amount: 0, account_name: cuenta || '—' })
    p.txs.get(tx).amount += cents
  }
  if (!map.size) return { meses, payees: [] }

  // Periodo anterior (misma duración justo antes)
  const dDesde = new Date(desde + 'T12:00:00'), dHasta = new Date(hasta + 'T12:00:00')
  const durMs   = dHasta - dDesde + 86400000
  const pHasta  = new Date(dDesde - 86400000)
  const pDesde  = new Date(pHasta.getTime() - durMs + 86400000)
  const prevDesde = pDesde.toISOString().slice(0, 10)
  const prevHasta = pHasta.toISOString().slice(0, 10)

  const prevMap = {}
  const r3 = _gastoPorPayee(db, prevDesde, prevHasta)
  if (r3.length) for (const fila of r3[0].values) prevMap[fila[0]] = (prevMap[fila[0]] || 0) + fila[6]

  const payees = []
  for (const p of map.values()) {
    const total = Object.values(p.mesesData).reduce((s, v) => s + v, 0)
    if (total <= 0) continue
    const totalPrev = prevMap[p.id] || 0
    const serie = meses.map(m => p.mesesData[m] || 0)
    const varPct = totalPrev > 0 ? Math.round((total - totalPrev) / totalPrev * 1000) / 10 : null
    const mediaMensual = meses.length > 0 ? Math.round(total / meses.length) : total
    const categorias = Object.entries(p.cats)
      .map(([nombre, tot]) => ({ nombre, total: tot }))
      .filter(c => c.total > 0)
      .sort((a, b) => b.total - a.total).slice(0, 6)

    // Transacciones individuales de este destinatario (importe = su parte de gasto)
    const txs = [...p.txs.values()]

    payees.push({ id: p.id, nombre: p.nombre, total, totalPrev, serie, varPct, mediaMensual,
                  categorias, txs })
  }
  payees.sort((a, b) => b.total - a.total)
  return { meses, payees }
}

// Importe presupuestado de cada categoría en el mes "mes" (AAAA-MM), según la tabla
// budget: manda la fila 'solo' de ese mes; si no hay, la fila 'desde' más reciente
// anterior o igual a ese mes. Devuelve { [category_id]: { amount_cents, modo, desde } }
// (amount_cents puede ser null si una fila 'desde' retiró el presupuesto).
function _presupuestoPorCategoria(db, mes) {
  const r = consultaOpcional(db, `
    SELECT category_id, mes, modo, amount_cents FROM budget
    WHERE (modo = 'solo' AND mes = ?) OR (modo = 'desde' AND mes <= ?)
    ORDER BY category_id, modo DESC, mes DESC
  `, [mes, mes])
  const res = {}
  if (!r.length) return res
  // Orden: por categoría, primero 'solo' (DESC: 'solo' > 'desde') y luego el 'desde'
  // más reciente; la primera fila de cada categoría es la que manda.
  for (const [category_id, m, modo, amount_cents] of r[0].values) {
    if (res[category_id]) continue
    res[category_id] = { amount_cents, modo, desde: m }
  }
  return res
}

// Arrastre de las categorías de gasto que acumulan (budget_opciones.acumular_desde):
// suma, desde el mes de activación hasta el mes anterior a "mes", de lo presupuestado
// (importe propio) menos lo gastado en la rama (categoría + subcategorías). Positivo si
// sobró, negativo si se gastó de más. Rellena en cada nodo de "mapa": arrastre (0 si no
// acumula o no tiene presupuesto propio este mes) y acumular_desde.
function _calcularArrastres(db, mapa, mes) {
  for (const n of Object.values(mapa)) { n.arrastre = 0; n.acumular_desde = null }
  const oR = consultaOpcional(db, 'SELECT category_id, acumular_desde FROM budget_opciones WHERE acumular_desde IS NOT NULL')
  if (!oR.length) return
  const opciones = oR[0].values.filter(([id]) => mapa[id]?.account_class === 'gasto')
  for (const [id, desde] of opciones) mapa[id].acumular_desde = desde
  const activas = opciones.filter(([id, desde]) => desde < mes && mapa[id].presupuesto_propio != null)
  if (!activas.length) return

  // Gasto mensual por categoría desde el primer mes de activación hasta el mes anterior
  const inicio = activas.reduce((min, [, d]) => d < min ? d : min, activas[0][1])
  const fin = sumarMes(mes, -1)
  const gastoMes = {}   // id → { 'AAAA-MM': cents }
  const gR = db.exec(`
    SELECT s.account_id, substr(t.postdate, 1, 7), SUM(s.amount_cents)
    FROM splits s
    JOIN transactions t ON t.id = s.transaction_id
    JOIN accounts a ON a.id = s.account_id
    WHERE a.account_class = 'gasto' AND t.postdate >= ? AND t.postdate <= ?
    GROUP BY s.account_id, substr(t.postdate, 1, 7)
  `, [inicio + '-01', fin + '-31'])
  if (gR.length) for (const [acc, m, suma] of gR[0].values) (gastoMes[acc] ||= {})[m] = suma || 0

  // Filas de presupuesto de esas categorías, para resolver el importe de cada mes
  const ids = activas.map(([id]) => id)
  const bR = db.exec(`SELECT category_id, mes, modo, amount_cents FROM budget WHERE category_id IN (${ids.map(() => '?').join(',')})`, ids)
  const filas = {}
  if (bR.length) for (const [cat, m, modo, cents] of bR[0].values) (filas[cat] ||= []).push({ m, modo, cents })
  const presupuestoDe = (cat, m) => {
    const fs = filas[cat] || []
    const solo = fs.find(f => f.modo === 'solo' && f.m === m)
    if (solo) return solo.cents ?? 0
    const desde = fs.filter(f => f.modo === 'desde' && f.m <= m).sort((a, b) => b.m.localeCompare(a.m))[0]
    return desde?.cents ?? 0
  }
  const rama = n => [n.id, ...n.children.flatMap(rama)]

  for (const [id, desde] of activas) {
    const cuentas = rama(mapa[id])
    let arrastre = 0
    for (let m = desde; m < mes; m = sumarMes(m, 1)) {
      const gastado = cuentas.reduce((s, acc) => s + (gastoMes[acc]?.[m] || 0), 0)
      arrastre += presupuestoDe(id, m) - gastado
    }
    mapa[id].arrastre = arrastre
  }
}

// Presupuesto frente a real del mes "mes" (AAAA-MM), en dos árboles de categorías:
// ingresos y gastos. Para cada categoría:
//   presupuesto_propio: lo presupuestado a esa categoría (null si nada)
//   presupuesto_hijos:  suma de lo presupuestado en sus subcategorías (null si nada)
//   presupuesto:        el que cuenta para el padre y los totales: el propio si lo hay
//                       (cubre toda la rama), si no el de los hijos
//   real:               lo gastado (gastos) o ingresado (ingresos) en el mes, en
//                       positivo, incluidas sus subcategorías
// Totales por bloque y ahorro previsto/real (ingresos − gastos).
function getPresupuestoMes(db, mes) {
  if (!/^\d{4}-\d{2}$/.test(mes || '')) throw new Error('Mes no válido: ' + mes)

  const cR = db.exec(`
    SELECT id, name, parent_id, account_class, COALESCE(${columna(db, 'accounts', 'is_closed')},0)
    FROM accounts WHERE account_class IN ('ingreso','gasto')
    ORDER BY name
  `)
  const cats = cR.length ? cR[0].values : []

  // Suma de apuntes del mes por categoría. Los gastos se anotan en positivo y los
  // ingresos en negativo (ver saveInvestmentOperation): se invierte el signo de los
  // ingresos para que en ambos bloques "real" sea positivo.
  const realPropio = {}
  const rR = db.exec(`
    SELECT s.account_id, SUM(s.amount_cents)
    FROM splits s
    JOIN transactions t ON t.id = s.transaction_id
    JOIN accounts a ON a.id = s.account_id
    WHERE a.account_class IN ('ingreso','gasto') AND t.postdate >= ? AND t.postdate <= ?
    GROUP BY s.account_id
  `, [mes + '-01', mes + '-31'])
  if (rR.length) for (const [id, suma] of rR[0].values) realPropio[id] = suma || 0

  const presu = _presupuestoPorCategoria(db, mes)

  const mapa = {}
  for (const [id, name, parent_id, account_class, is_closed] of cats) {
    const signo = account_class === 'ingreso' ? -1 : 1
    const p = presu[id]
    mapa[id] = {
      id, name, parent_id, account_class, is_closed: !!is_closed,
      presupuesto_propio: p ? p.amount_cents : null,
      modo:  p && p.amount_cents != null ? p.modo  : null,
      desde: p && p.amount_cents != null ? p.desde : null,
      real_propio: signo * (realPropio[id] || 0),
      children: [],
    }
  }
  const raices = { ingreso: [], gasto: [] }
  for (const n of Object.values(mapa)) {
    const padre = n.parent_id && mapa[n.parent_id]
    if (padre && padre.account_class === n.account_class) padre.children.push(n)
    else raices[n.account_class].push(n)
  }

  _calcularArrastres(db, mapa, mes)

  // Tipo de gasto (presupuesto flexible); por defecto 'variable'
  for (const n of Object.values(mapa)) n.tipo_gasto = 'variable'
  const tR = consultaOpcional(db, 'SELECT category_id, tipo FROM budget_tipos')
  if (tR.length) for (const [id, tipo] of tR[0].values) if (mapa[id]) mapa[id].tipo_gasto = tipo

  // Acumula de hojas a raíz: real de la rama, presupuesto de los hijos y arrastre de la
  // rama (el propio si la categoría tiene presupuesto propio, si no el de sus hijos)
  const acumular = n => {
    let real = n.real_propio
    let hijos = null
    let arrastreHijos = 0
    for (const h of n.children) {
      acumular(h)
      real += h.real
      if (h.presupuesto != null) hijos = (hijos || 0) + h.presupuesto
      arrastreHijos += h.arrastre_rama
    }
    n.real = real
    n.presupuesto_hijos = hijos
    n.presupuesto = n.presupuesto_propio ?? hijos
    n.arrastre_rama = n.presupuesto_propio != null ? n.arrastre : arrastreHijos
  }

  const bloque = nodos => {
    nodos.forEach(acumular)
    return {
      nodos,
      presupuesto: nodos.reduce((s, n) => s + (n.presupuesto || 0), 0),
      real:        nodos.reduce((s, n) => s + n.real, 0),
      arrastre:    nodos.reduce((s, n) => s + n.arrastre_rama, 0),
    }
  }
  const ingresos = bloque(raices.ingreso)
  const gastos   = bloque(raices.gasto)

  return {
    mes, ingresos, gastos,
    ahorro: {
      presupuesto: ingresos.presupuesto - gastos.presupuesto,
      real:        ingresos.real - gastos.real,
    },
  }
}

// Ingresos y gastos reales de cada mes pedido (para la tendencia de 6 meses de
// Inicio). Un elemento por mes de "meses", en el mismo orden.
function getIngresosGastosMensuales(db, meses) {
  return (meses || []).map(mes => {
    const d = getPresupuestoMes(db, mes)
    return { mes, ingresos: d.ingresos.real, gastos: d.gastos.real }
  })
}

// ── Qué se enseña del presupuesto ─────────────────────────────────────────────

// Si una rama tiene un único contenedor raíz sin movimientos ni presupuesto propios
// (las categorías raíz genéricas "Gasto"/"Ingreso" que traía KMyMoney), se muestran
// directamente sus subcategorías: esa fila solo repetiría el total del bloque.
function desenvolverContenedorRaiz(nodos) {
  while (nodos.length === 1 && nodos[0].children.length &&
         nodos[0].real_propio === 0 && nodos[0].presupuesto_propio == null) {
    nodos = nodos[0].children
  }
  return nodos
}

// Visible si se piden todas, o si la rama tiene presupuesto o movimientos este mes.
// Las categorías cerradas solo se ven si tienen algo que mostrar.
function filtrarNodosPresu(nodos, mostrarTodas = false) {
  const res = []
  for (const n of nodos) {
    const hijos = filtrarNodosPresu(n.children, mostrarTodas)
    const conDatos = n.presupuesto != null || n.real !== 0
    if ((mostrarTodas && !n.is_closed) || conDatos || hijos.length) res.push({ ...n, children: hijos })
  }
  return res
}

// Diferencia "a favor": en gastos, lo que queda por gastar; en ingresos, lo ingresado
// por encima de lo previsto. Positiva = bien, negativa = mal, en los dos bloques.
// En gastos, lo disponible del mes incluye lo acumulado de meses anteriores
// (arrastre_rama: positivo si sobró, negativo si se gastó de más)
function totalDisponiblePresu(n, esGasto) {
  return n.presupuesto + (esGasto ? (n.arrastre_rama || 0) : 0)
}

function diferenciaPresu(n, esGasto) {
  if (n.presupuesto == null) return null
  return esGasto ? totalDisponiblePresu(n, true) - n.real : n.real - n.presupuesto
}

const api = { getInformeCategorias, getInformePayees, getPresupuestoMes, getIngresosGastosMensuales, desenvolverContenedorRaiz, filtrarNodosPresu, totalDisponiblePresu, diferenciaPresu }
if (typeof module !== 'undefined' && module.exports) module.exports = api
else Object.assign(global.Calculos, api)

})(globalThis)
