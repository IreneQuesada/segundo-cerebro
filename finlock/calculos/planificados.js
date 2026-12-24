// calculos/planificados.js — asientos planificados: siguiente fecha, lista y avisos.

(function (global) {

const comun = typeof module !== 'undefined' && module.exports ? require('./comun') : global.Calculos
const { consultaOpcional, columna, isoLocal } = comun

// Avanza una fecha 'AAAA-MM-DD' según la periodicidad del plan.
//
// Tres correcciones sobre la versión anterior, las tres responsables de que el
// día del mes se fuera desplazando en los planificados mensuales:
//
// 1) Para mensual/anual NO se puede usar Date.setMonth()/setFullYear() a pelo:
//    si el mes de origen tiene más días que el destino (p.ej. 31 de enero + 1
//    mes), JS no recorta el día, lo desborda al mes siguiente (31 ene → 2 mar,
//    ¡30 días después, no "el mismo día del mes siguiente"!). Por eso aquí se
//    fija el día 1 antes de sumar el mes/año y se recorta el resultado al
//    último día real de ese mes (p.ej. 31 ene + 1 mes = 28/29 feb, no 2 mar).
// 2) Ese recorte, si se repite tomando como referencia el día del último
//    next_date calculado, se queda clavado para siempre en el mes corto (28)
//    aunque vuelva a tocar un mes de 31 días. KMyMoney resuelve esto con un
//    "startDate" fijo, ajeno a next_date, del que siempre toma el día al que
//    hay que intentar volver (ver mymoneyschedule.cpp: fixDate()); aquí se
//    reproduce lo mismo con startDateStr — de ahí que el día objetivo salga
//    de él y no de dateStr. lastDayInMonth (también tomado de KMyMoney) hace
//    que en vez de intentar un día fijo se busque siempre el último del mes,
//    para planes como una nómina que cae el último día haya 28, 30 o 31.
// 3) d.toISOString() convierte a UTC antes de recortar la fecha: en cualquier
//    huso horario por delante de UTC (como España) la medianoche local cae en
//    el día anterior en UTC, así que devolvía sistemáticamente un día antes
//    del que tocaba, en las cuatro periodicidades. Se usa isoLocal() en su
//    lugar, que lee año/mes/día en hora local.
function siguienteFecha(dateStr, frequency, frequency_n, startDateStr, lastDayInMonth) {
  const d = new Date(dateStr + 'T00:00:00')
  const n = frequency_n || 1
  if (frequency === 'daily') {
    d.setDate(d.getDate() + n)
  } else if (frequency === 'weekly') {
    d.setDate(d.getDate() + 7 * n)
  } else if (frequency === 'monthly' || frequency === 'yearly') {
    const diaObjetivo = startDateStr ? new Date(startDateStr + 'T00:00:00').getDate() : d.getDate()
    d.setDate(1)   // evita el desbordamiento de fin de mes al sumar
    if (frequency === 'monthly') d.setMonth(d.getMonth() + n)
    else                         d.setFullYear(d.getFullYear() + n)
    const ultimoDiaMes = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
    d.setDate(lastDayInMonth ? ultimoDiaMes : Math.min(diaObjetivo, ultimoDiaMes))
  }
  return isoLocal(d)
}

// Planificados, por fecha
function getScheduled(db) {
  const col = nombre => columna(db, 'scheduled', nombre, 's')
  const r = db.exec(`
    SELECT s.id, s.name, s.account_id, a.name AS account_name,
           COALESCE(a.institution, inst.name) AS account_institution,
           ${col('category_id')}, c.name AS category_name,
           s.payee_id, p.name AS payee_name, s.amount_cents,
           s.memo, s.next_date, s.frequency, s.frequency_n,
           s.method, s.is_estimate, s.auto_enter, s.end_date, s.active,
           ${col('start_date')}, ${col('last_day_in_month')}
    FROM scheduled s
    LEFT JOIN accounts a ON a.id = s.account_id
    LEFT JOIN institutions inst ON inst.id = ${columna(db, 'accounts', 'institution_id', 'a')}
    LEFT JOIN accounts c ON c.id = ${col('category_id')}
    LEFT JOIN payees p ON p.id = s.payee_id
    ORDER BY s.next_date, s.name
  `)
  if (!r.length) return []
  return r[0].values.map(([id,name,account_id,account_name,account_institution,category_id,category_name,
    payee_id,payee_name,amount_cents,memo,next_date,frequency,frequency_n,method,is_estimate,auto_enter,end_date,active,
    start_date,last_day_in_month]) => {
    const tR = consultaOpcional(db, 'SELECT tag_id FROM scheduled_tags WHERE scheduled_id=?', [id])
    const tag_ids = tR.length ? tR[0].values.map(row => row[0]) : []
    return { id, name, account_id, account_name:account_name||'', account_institution:account_institution||'',
       category_id, category_name:category_name||'',
       payee_id, payee_name:payee_name||'',
       amount_cents, memo:memo||'', next_date:next_date||'', frequency, frequency_n,
       method:method||'', is_estimate:!!is_estimate, auto_enter:!!auto_enter,
       end_date:end_date||'', active:!!active, tag_ids,
       start_date:start_date||next_date||'', last_day_in_month:!!last_day_in_month }
  })
}

// Avisos sobre los asientos planificados activos (para Inicio):
//   'vencido': su fecha pasó hace más de "margen" días y no se ha introducido (ni a
//              mano, ni al importar el extracto, ni automáticamente)
//   'importe': el último movimiento de su beneficiario en su cuenta (últimos 120 días)
//              no coincide con el importe planificado (si el plan es estimado, solo
//              si difiere más de un 10 %)
function getAvisosPlanificados(db, hoy, margen = 0) {
  const avisos = []
  const limite = new Date(hoy + 'T00:00:00')
  limite.setDate(limite.getDate() - margen)
  const p2 = n => String(n).padStart(2, '0')
  const limiteIso = `${limite.getFullYear()}-${p2(limite.getMonth() + 1)}-${p2(limite.getDate())}`
  const desde = new Date(hoy + 'T00:00:00'); desde.setDate(desde.getDate() - 120)
  const desdeIso = `${desde.getFullYear()}-${p2(desde.getMonth() + 1)}-${p2(desde.getDate())}`
  for (const p of getScheduled(db)) {
    if (!p.active) continue
    if (p.next_date && p.next_date <= limiteIso && !p.auto_enter)
      avisos.push({ tipo: 'vencido', plan_id: p.id, nombre: p.name, fecha: p.next_date, amount_cents: p.amount_cents,
        account_name: p.account_name, account_institution: p.account_institution })
    if (p.payee_id && p.account_id && p.amount_cents) {
      const r = db.exec(`SELECT t.postdate, s.amount_cents FROM splits s JOIN transactions t ON t.id = s.transaction_id
                         WHERE s.account_id = ? AND s.payee_id = ? AND t.postdate >= ? AND t.postdate <= ?
                         ORDER BY t.postdate DESC, t.id DESC LIMIT 1`, [p.account_id, p.payee_id, desdeIso, hoy])
      if (r.length && r[0].values.length) {
        const [fecha, ultimo] = r[0].values[0]
        const dif = Math.abs(ultimo - p.amount_cents)
        const cambia = p.is_estimate ? dif > Math.abs(p.amount_cents) * 0.1 : dif !== 0
        if (cambia && Math.sign(ultimo) === Math.sign(p.amount_cents))
          avisos.push({ tipo: 'importe', plan_id: p.id, nombre: p.name, payee: p.payee_name, fecha, ultimo_cents: ultimo, amount_cents: p.amount_cents })
      }
    }
  }
  return avisos
}

const api = { siguienteFecha, getScheduled, getAvisosPlanificados }
if (typeof module !== 'undefined' && module.exports) module.exports = api
else Object.assign(global.Calculos, api)

})(globalThis)
