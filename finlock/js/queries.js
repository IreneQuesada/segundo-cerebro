// Datos que pinta la web del móvil. Los cálculos (saldos, patrimonio, presupuesto, informes,
// planificados) son los del escritorio y están en calculos/: aquí solo se piden y
// se preparan para estas pantallas. No repetir aquí ninguno (test/web/iguales.test.js).

function rows(db, sql, params = []) {
  const result = db.exec(sql, params)
  if (!result.length) return []
  const { columns, values } = result[0]
  return values.map(row => Object.fromEntries(columns.map((c, i) => [c, row[i]])))
}

// ── Divisas ──────────────────────────────────────────────────────────────────

// El móvil no consulta el cambio del día: usa el último guardado en el archivo.
// Devuelve aEuros(cents, moneda), null si de esa moneda no hay ninguno, y
// cambioDe(moneda) → { fecha, cambio } para enseñar cuál se ha usado.
function cambiosDelArchivo(db) {
  const { serie } = Calculos.cambiosGuardados(db)
  const hoy = Calculos.hoyLocal()
  const cambioDe = moneda => {
    const u = (serie[moneda] || []).filter(([f]) => f <= hoy).pop()
    return u ? { fecha: u[0], cambio: u[1] } : null
  }
  return { cambioDe, aEuros: (cents, moneda) => Calculos.aEurosConCambio(cents, moneda, cambioDe(moneda)?.cambio) }
}

// ── Cuentas ──────────────────────────────────────────────────────────────────

// Patrimonio y árbol de cuentas de la pestaña Cuentas, todo en euros:
//   { activo, pasivo: { total, nodos }, neto, cambios: [{ moneda, fecha, cambio }] }
// (en cambios, cambio null si el archivo no tiene ninguno: esa cuenta no suma).
// Los grupos llevan la suma de lo que hay debajo. No se enseñan las posiciones de menos
// de 1 €, los contenedores vacíos ni las cuentas cerradas ya a cero; los totales son
// siempre los del patrimonio, se vean o no todas las filas.
function getCuentasDashboard(db) {
  const arbol = Calculos.getAccountTree(db)
  const { aEuros, cambioDe } = cambiosDelArchivo(db)
  const p = Calculos.patrimonioDeHoy(arbol, aEuros)
  const monedas = new Set()

  function preparar(n, prof) {
    const esPosicion = n.type_code === 15
    const cuenta = Calculos.cuentaEnPatrimonio(n, prof)
    if (cuenta && n.balance && n.currency !== 'EUR') monedas.add(n.currency)
    const children = n.children.filter(h => ['activo', 'pasivo'].includes(h.account_class)).map(h => preparar(h, prof + 1))
    const propio = cuenta ? aEuros(n.balance, n.currency) || 0 : 0
    // Las posiciones no se suman: ya están en el saldo de su bróker
    const total = propio + children.reduce((s, h) => s + h.total, 0)
    const visibles = children.filter(h => h.visible)
    return {
      id: n.id, name: n.name, account_class: n.account_class, institution: n.institution,
      security_id: esPosicion ? n.id : null, is_closed: n.is_closed, a_coste: esPosicion && n.a_coste,
      total, balance: esPosicion ? n.valor_mercado : total,
      children: visibles, isGroup: visibles.length > 0,
      visible: visibles.length > 0 || (esPosicion ? Math.abs(n.valor_mercado) >= 100 : cuenta && !(n.is_closed && !n.balance)),
    }
  }
  const nodos = arbol.filter(n => ['activo', 'pasivo'].includes(n.account_class)).map(n => preparar(n, 0)).filter(n => n.visible)
  const porEntidad = (a, b) => (!a.institution - !b.institution) || (a.institution || '').localeCompare(b.institution || '', 'es')
  const seccion = clase => ({ total: p[clase], nodos: nodos.filter(n => n.account_class === clase).sort(porEntidad) })
  return {
    activo: seccion('activo'), pasivo: seccion('pasivo'), neto: p.neto,
    cambios: [...monedas].sort().map(moneda => ({ moneda, fecha: null, cambio: null, ...cambioDe(moneda) })),
  }
}

// ── Agenda ───────────────────────────────────────────────────────────────────

// Próximos planificados activos
function getPlanificados(db, limite = 10) {
  return Calculos.getScheduled(db).filter(p => p.active && p.next_date).slice(0, limite)
}

// ── Informes ─────────────────────────────────────────────────────────────────

// Ingresos o gastos de cada categoría entre dos fechas (lo suyo propio, sin sus
// subcategorías, que van en su fila), de mayor a menor: { total, filas: [{ name, total, num }] }.
// En positivo; una devolución que supere al gasto sale en negativo.
function getInformeCategorias(db, clase, desde, hasta) {
  const inf = Calculos.getInformeCategorias(db, { desde, hasta, compDesde: desde, compHasta: hasta })
  const bloque = clase === 'ingreso' ? inf.ingresos : inf.gastos
  const num = Object.fromEntries(rows(db, `
    SELECT s.account_id AS id, COUNT(DISTINCT s.transaction_id) AS num
    FROM splits s JOIN transactions t ON t.id = s.transaction_id
    WHERE t.postdate >= ? AND t.postdate <= ? GROUP BY s.account_id`, [desde, hasta]).map(r => [r.id, r.num]))
  const plano = nodos => nodos.flatMap(n => [n, ...plano(n.children)])
  return {
    total: bloque.actual,
    filas: plano(bloque.nodos).filter(n => num[n.id]).map(n => ({ name: n.name, total: n.actual_propio, num: num[n.id] }))
      .sort((a, b) => b.total - a.total),
  }
}

// Gasto por beneficiario entre dos fechas: { total, filas: [{ name, total, num }] }
function getInformePayees(db, desde, hasta) {
  const { payees } = Calculos.getInformePayees(db, { desde, hasta })
  return {
    total: payees.reduce((s, p) => s + p.total, 0),
    filas: payees.map(p => ({ name: p.nombre, total: p.total, num: p.txs.length })),
  }
}

// Patrimonio a fin de cada uno de los últimos meses (y hoy en el mes en curso), del más
// reciente al más antiguo: [{ mes, saldo, variacion }]
function getEvolucionPatrimonio(db, meses = 36) {
  // Uno más, para saber cuánto varió el más antiguo
  const datos = Calculos.getEvolucionPatrimonio(db, Calculos.fechasFinDeMes(meses + 1))
  const { puntos } = Calculos.patrimonioPorFecha(datos, cambiosDelArchivo(db).aEuros)
  const primero = puntos.findIndex(p => !p.vacio)
  if (primero < 0) return []
  return puntos.map((p, i) => ({ mes: p.date.slice(0, 7), saldo: p.cents, variacion: p.cents - (puntos[i - 1]?.cents || 0) }))
    .slice(Math.max(primero, 1)).reverse()
}

// ── Una cuenta ───────────────────────────────────────────────────────────────

// Resumen del mes actual para una cuenta
function getResumenMensual(db, accountId) {
  const hoy   = new Date()
  const desde = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-01`
  return rows(db, `
    SELECT
      SUM(CASE WHEN s.amount_cents > 0 THEN s.amount_cents ELSE 0 END) AS ingresos,
      SUM(CASE WHEN s.amount_cents < 0 THEN s.amount_cents ELSE 0 END) AS gastos,
      COUNT(*) AS num_tx
    FROM splits s
    JOIN transactions t ON t.id = s.transaction_id
    WHERE s.account_id = ? AND t.postdate >= ?
  `, [accountId, desde])
}

// Transacciones de una cuenta con filtros de período y signo (incluye categoría)
function getTransacciones(db, accountId, signo = '', periodo = 'mes') {
  let condSigno = ''
  if (signo === 'gasto')   condSigno = 'AND s.amount_cents < 0'
  if (signo === 'ingreso') condSigno = 'AND s.amount_cents > 0'

  let condFecha = ''
  const hoy = new Date()
  const yy  = hoy.getFullYear()
  const mm  = String(hoy.getMonth() + 1).padStart(2, '0')
  if (periodo === 'mes')       condFecha = `AND t.postdate >= '${yy}-${mm}-01'`
  else if (periodo === 'trim') condFecha = `AND t.postdate >= '${yy}-${String(Math.floor(hoy.getMonth()/3)*3+1).padStart(2,'0')}-01'`
  else if (periodo === 'anio') condFecha = `AND t.postdate >= '${yy}-01-01'`

  return rows(db, `
    SELECT t.postdate,
           COALESCE(p.name, ${Calculos.columna(db, 'splits', 'payee_hint', 's')}, t.memo, s.memo, '—') AS concepto,
           s.amount_cents, s.reconcile_flag,
           (SELECT cat.name FROM splits s2
            JOIN accounts cat ON cat.id = s2.account_id
            WHERE s2.transaction_id = s.transaction_id
              AND cat.account_class IN ('ingreso','gasto')
            LIMIT 1) AS categoria
    FROM splits s
    JOIN transactions t ON t.id = s.transaction_id
    LEFT JOIN payees p ON p.id = s.payee_id
    WHERE s.account_id = ? ${condSigno} ${condFecha}
    ORDER BY t.postdate DESC, t.id DESC
    LIMIT 500
  `, [accountId])
}
