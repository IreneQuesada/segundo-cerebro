// calculos/resumen.js — lo que FinLock enseña en la portada del segundo cerebro
// (contratos/finlock-resumen.schema.json): presupuesto del mes, patrimonio y las áreas de
// gasto que van peor. Nunca lleva cuentas, IBAN ni movimientos. Solo reúne cifras de los
// otros cálculos, así que coincide con las pantallas de Presupuesto y Patrimonio.

(function (global) {
'use strict'
const enNode = typeof module !== 'undefined' && module.exports
const { isoLocal, consultaOpcional } = enNode ? require('./comun') : global.Calculos
const { getAccountTree, patrimonioDeHoy } = enNode ? require('./cuentas') : global.Calculos
const { getPresupuestoMes, desenvolverContenedorRaiz, totalDisponiblePresu } = enNode ? require('./categorias') : global.Calculos

const MAX_AREAS = 5
const DIA_REVISION_POR_DEFECTO = 6 // sábado: el mismo valor que db/core.js (getDiaRevision)

// Día de la semana (1 = lunes … 7 = domingo) en que se revisan los gastos; la web no toca el archivo, así que se lee tal cual
function diaDeRevision(db) {
  const r = consultaOpcional(db, "SELECT valor FROM app_meta WHERE clave = 'dia_revision'")
  const n = parseInt(r[0]?.values[0][0])
  return n >= 1 && n <= 7 ? n : DIA_REVISION_POR_DEFECTO
}

// Categorías principales de gasto con presupuesto, de la que más cerca está de su límite (o
// más lo ha pasado) a la que menos. Sin nada disponible y con gasto, va la primera.
function areasQueVanPeor(gastos) {
  const consumo = a => a.disponibleCent > 0 ? a.realCent / a.disponibleCent : a.realCent > 0 ? Infinity : 0
  return desenvolverContenedorRaiz(gastos.nodos)
    .filter(n => n.presupuesto != null && (n.presupuesto || n.real))
    .map(n => ({ nombre: [...(n.name || '').trim() || 'Sin nombre'].slice(0, 80).join(''), realCent: n.real, disponibleCent: totalDisponiblePresu(n, true) }))
    .sort((a, b) => {
      const [x, y] = [consumo(a), consumo(b)]
      return (x === y ? 0 : y - x) || b.realCent - a.realCent
    })
    .slice(0, MAX_AREAS)
}

// aEuros(cents, moneda): el cambio que use quien llama, como en patrimonioDeHoy
function getResumenPortada(db, aEuros, momento) {
  const p = getPresupuestoMes(db, isoLocal(momento).slice(0, 7))
  const bloque = b => ({ presupuestoCent: b.presupuesto, realCent: b.real })
  return {
    contrato: 1,
    app: 'finanzas',
    generado: momento.toISOString(),
    presupuesto: { mes: p.mes, ingresos: bloque(p.ingresos), gastos: bloque(p.gastos) },
    patrimonioNetoCent: patrimonioDeHoy(getAccountTree(db), aEuros).neto,
    revision: { diaSemana: diaDeRevision(db) },
    areas: areasQueVanPeor(p.gastos),
  }
}

const api = { getResumenPortada }
if (enNode) module.exports = api
else Object.assign(global.Calculos, api)

})(globalThis)
