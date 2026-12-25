// Lógica de negocio: clasificación, repetidos y agregaciones.
export const GRUPOS = {
  ING: 'Ingreso mensual', GMF: 'Gasto mensual fijo', GAF: 'Gasto anual fijo', GEX: 'Gasto Extra', OOC: 'Out of Context', SE: 'Sin efecto'
};
/** Grupos que no cuentan en ningún balance. */
export const FUERA_BALANCE = new Set(['OOC', 'SE']);
export const SUB = { SAL: 'Salario neto', EXT: 'Dinero extra ingresado', PRE: 'Preahorro', EFE: 'Gastos varios (efectivo)' };
export const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
export const MESES_C = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const r2 = (x) => Math.round(x * 100) / 100;
const norm = (s) => (s || '').toString().trim().toLowerCase().replace(/\s+/g, ' ');

export function grupoDeSubgrupo(data, sub) {
  for (const [g, l] of Object.entries(data.catalogo)) if (l.includes(sub)) return g;
  return null;
}

/** Aplica reglas (por orden) sobre Concepto o Movimiento. Devuelve la regla o null. */
export function matchRule(data, mov) {
  const c = norm(mov.concepto), m = norm(mov.movimiento);
  for (const r of data.reglas) {
    const p = norm(r.patron); if (!p) continue;
    if (r.tipo === 'contiene' ? (c.includes(p) || m.includes(p)) : (c === p || m === p)) return r;
  }
  return null;
}

/** Mes/año por defecto a partir de la fecha de operación (+1 mes si la regla lo indica). */
export function mesAnioPorDefecto(fecha, mesSiguiente) {
  if (!fecha) return { mes: null, anio: null };
  let [y, m] = fecha.split('-').map(Number);
  if (mesSiguiente) { m++; if (m > 12) { m = 1; y++; } }
  return { mes: m, anio: y };
}

export function clasificar(data, mov, { forzar = false } = {}) {
  const r = matchRule(data, mov);
  if (r && (forzar || !mov.subgrupo)) { mov.grupo = r.grupo; mov.subgrupo = r.subgrupo; }
  if (!mov.mes || !mov.anio || forzar) Object.assign(mov, mesAnioPorDefecto(mov.fecha, r?.mesSiguiente));
  return mov;
}

// ---- Detección de repetidos ----
// Base: misma pareja de fechas (Fecha/F.Valor en cualquier orden) e importe.
// Además Concepto y Movimiento deben ser "compatibles": iguales, o uno empieza por el otro
// (BBVA a veces acorta o cambia el texto, p. ej. "Mpass madrid es" → "Mpass", "13012 / mad getafe madrid es" → "13012 / mad getafe").
const compacto = (s) => norm(s).replace(/[^a-z0-9ñ]/g, '');
const compatibles = (a, b) => { const x = compacto(a), y = compacto(b); return !x || !y || x.startsWith(y) || y.startsWith(x); };
export const claveBase = (m) => { const f = [m.fecha || '', m.fvalor || m.fecha || ''].sort(); return [f[0], f[1], r2(m.importe)].join('|'); };
export const mismoMovimiento = (a, b) => claveBase(a) === claveBase(b) && compatibles(a.concepto, b.concepto) && compatibles(a.movimiento, b.movimiento);
export const claveRepetido = claveBase;

/** Junta las partes de cada movimiento dividido en un único movimiento "virtual" con el importe original del banco. */
export function originales(movs) {
  const porDiv = new Map(), out = [];
  for (const m of movs) {
    if (!m.splitId) { out.push(m); continue; }
    const v = porDiv.get(m.splitId);
    if (v) { v.ids.push(m.id); v.noRepetido ||= m.noRepetido; continue; }
    const nv = { ...m, importe: m.splitTotal, ids: [m.id] }; porDiv.set(m.splitId, nv); out.push(nv);
  }
  return out;
}

/** Set de ids marcados como posibles repetidos (todas las apariciones salvo la primera). */
export function repetidos(movs) {
  movs = originales(movs);
  const grupos = new Map(), rep = new Set();
  for (const m of movs) {
    const k = claveBase(m); const prev = grupos.get(k) || [];
    if (prev.some(p => mismoMovimiento(p, m))) { if (!m.noRepetido) (m.ids || [m.id]).forEach(id => rep.add(id)); }
    else prev.push(m);
    grupos.set(k, prev);
  }
  return rep;
}

/** Para una importación: devuelve, por cada fila nueva, el id del movimiento existente con el que coincide
 *  (cada existente solo se empareja una vez), 'lote' si se repite dentro del propio fichero, o null. */
export function emparejarImportacion(existentes, nuevos) {
  const pool = new Map();
  originales(existentes).forEach(m => { const k = claveBase(m); (pool.get(k) || pool.set(k, []).get(k)).push(m); });
  const vistos = [];
  return nuevos.map(n => {
    const lista = pool.get(claveBase(n)) || [];
    const i = lista.findIndex(e => mismoMovimiento(e, n));
    if (i >= 0) { const e = lista.splice(i, 1)[0]; return e.id; }
    if (vistos.some(v => mismoMovimiento(v, n))) return 'lote';
    vistos.push(n); return null;
  });
}

export const valido = (m) => m.subgrupo && m.grupo && m.mes && m.anio;

export function aniosConMovs(data) {
  const s = new Set(); data.movimientos.forEach(m => { if (valido(m) && !FUERA_BALANCE.has(m.grupo)) s.add(m.anio); });
  return [...s].sort((a, b) => a - b);
}

/** Cubo: cube[anio][mes][subgrupo] = suma (excluye Out of Context). */
export function cubo(data) {
  const c = {};
  for (const m of data.movimientos) {
    if (!valido(m) || FUERA_BALANCE.has(m.grupo)) continue;
    const y = (c[m.anio] ||= {}); const mm = (y[m.mes] ||= {});
    mm[m.subgrupo] = (mm[m.subgrupo] || 0) + m.importe;
    mm['§' + m.grupo] = (mm['§' + m.grupo] || 0) + m.importe;
  }
  return c;
}

/** Métricas de un mes (valores con signo, como en el banco). */
export function metricasMes(cube, anio, mes) {
  const d = cube[anio]?.[mes] || {};
  const g = (k) => d[k] || 0;
  const sal = g(SUB.SAL), ext = g(SUB.EXT), pre = g(SUB.PRE), efe = g(SUB.EFE);
  const gmf = g('§GMF'), gaf = g('§GAF'), gex = g('§GEX');
  const ingreso = sal + ext, gastos = gmf + gaf + gex;
  const ahorroCuenta = ingreso + gastos + pre;
  return { sal, ext, ingreso, pre, efe, gmf, gmfSinEfe: gmf - efe, gaf, gex, gastos, totalGasto: gmf + gaf, ahorroCuenta, granTotal: ahorroCuenta - pre, raw: d };
}

export function metricasAnio(cube, anio, meses = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
  const acc = {}; const sub = {};
  for (const m of meses) {
    const x = metricasMes(cube, anio, m);
    for (const [k, v] of Object.entries(x)) if (k !== 'raw') acc[k] = (acc[k] || 0) + v;
    for (const [k, v] of Object.entries(x.raw)) sub[k] = (sub[k] || 0) + v;
  }
  acc.sub = sub; return acc;
}

/** Series anuales para el histórico: totales manuales + años calculados desde movimientos. */
export const CATS_HIST = [
  { k: 'ingreso', n: 'Ingreso total' }, { k: 'preahorro', n: 'Preahorro' }, { k: 'gmf', n: 'Gasto mensual fijo' },
  { k: 'efectivo', n: 'Efectivo (gastos varios)' }, { k: 'gaf', n: 'Gasto anual fijo' }, { k: 'gex', n: 'Gastos Extra' },
  { k: 'ahorro', n: 'Ahorro total (cuenta + preahorro)' }, { k: 'ahorroCuenta', n: 'Ahorro en cuenta' }
];
export function historico(data) {
  const cube = cubo(data); const out = new Map();
  for (const h of data.historico || []) {
    const ahorro = (h.ingreso || 0) + (h.gmf || 0) + (h.efectivo || 0) + (h.gaf || 0) + (h.gex || 0);
    out.set(h.anio, { anio: h.anio, fuente: 'manual', meses: 12, ...h, ahorro, ahorroCuenta: ahorro + (h.preahorro || 0) });
  }
  for (const y of aniosConMovs(data)) {
    const a = metricasAnio(cube, y);
    const mesesConDatos = Object.keys(cube[y] || {}).length || 12;
    out.set(y, { anio: y, fuente: 'movimientos', meses: mesesConDatos, ingreso: a.ingreso, preahorro: a.pre, gmf: a.gmfSinEfe, efectivo: a.efe, gaf: a.gaf, gex: a.gex, ahorro: a.granTotal, ahorroCuenta: a.ahorroCuenta });
  }
  return [...out.values()].sort((a, b) => a.anio - b.anio);
}

/** Importe más repetido (moda) entre los valores mensuales no nulos; si no hay repetidos, mediana. */
export function modaOMediana(vals) {
  const v = vals.filter(x => Math.abs(x) > 0.004).map(r2);
  if (!v.length) return { valor: null, tipo: null };
  const f = new Map(); v.forEach(x => f.set(x, (f.get(x) || 0) + 1));
  let best = null, bc = 1;
  for (const [x, c] of f) if (c > bc || (c === bc && c > 1 && Math.abs(x) > Math.abs(best))) { best = x; bc = c; }
  if (bc > 1) return { valor: best, tipo: 'moda', veces: bc };
  const s = [...v].sort((a, b) => a - b); const n = s.length;
  return { valor: n % 2 ? s[(n - 1) / 2] : r2((s[n / 2 - 1] + s[n / 2]) / 2), tipo: 'mediana' };
}

/** Préstamo: estado a partir del cuadro y de los movimientos del subgrupo vinculado. */
export function estadoPrestamo(data, p) {
  const desde = p.inicioMovs || '0000-00';
  const pagos = data.movimientos.filter(m => m.subgrupo === p.subgrupo && m.importe < 0 && m.anio && `${m.anio}-${String(m.mes).padStart(2, '0')}` >= desde);
  const pagadoMovs = -pagos.reduce((s, m) => s + m.importe, 0);
  const cuotasPagadas = (p.cuotasPrevias || 0) + new Set(pagos.map(m => m.splitId || m.id)).size;
  const cuadro = p.cuadro || [];
  const restantes = cuadro.slice(Math.min(cuotasPagadas, cuadro.length));
  const pendiente = restantes.reduce((s, c) => s + (c.letra || 0), 0);
  const pagado = (p.pagadoPrevio || 0) + pagadoMovs;
  const ultima = cuadro[cuadro.length - 1];
  const proxima = restantes[0];
  const interesesPendientes = restantes.reduce((s, c) => s + (c.intereses || 0), 0);
  const capitalPendiente = restantes.reduce((s, c) => s + (c.principal || 0), 0);
  return {
    pagos, pagadoMovs, cuotasPagadas, cuotasTotales: cuadro.length, cuotasFaltantes: Math.max(0, cuadro.length - cuotasPagadas),
    pendiente, pagado, total: pagado + pendiente, fin: ultima?.fecha || null, proxima, interesesPendientes, capitalPendiente
  };
}

/** Cuadro de amortización (sistema francés). */
export function cuadroFrances(capital, tinAnual, nCuotas, primeraFecha) {
  const i = tinAnual / 100 / 12; const cuota = i ? capital * i / (1 - Math.pow(1 + i, -nCuotas)) : capital / nCuotas;
  let pend = capital, amort = 0; const out = [];
  let [y, m, d] = primeraFecha.split('-').map(Number);
  for (let n = 1; n <= nCuotas; n++) {
    const int = r2(pend * i); let pr = r2(cuota - int); if (n === nCuotas) pr = r2(pend);
    pend = r2(pend - pr); amort = r2(amort + pr);
    const last = new Date(y, m, 0).getDate();
    out.push({ n, anio: Math.ceil(n / 12), fecha: `${y}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`, intereses: int, principal: pr, amortizado: amort, letra: r2(int + pr) });
    m++; if (m > 12) { m = 1; y++; }
  }
  return out;
}

/* ======================= REGLA 50/30/20 ======================= */
export const BLOQUES = { N: 'Necesidades', D: 'Deseos', A: 'Ahorro e inversión', X: 'No contar' };
const sinTildes = (s) => norm(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Asignación acordada por subgrupo (se puede cambiar en Ajustes → Regla 50/30/20)
const ASIG_DEF = Object.fromEntries([
  ['N', ['Hipoteca', 'Comunidad + Agua', 'Internet+Teléfono', 'Luz', 'Gas', 'Compra', 'Garaje', 'Gasolina', 'Declaración de la renta', 'IBI casa', 'ITV moto', 'IVTM moto', 'Revisión moto', 'Seguro casa', 'Seguro Moto']],
  ['D', ['Gastos varios (efectivo)', 'Amazon Premium/Netflix/Spotify', 'Caza', 'Cuero', 'Entrenamiento', 'Piscina Tiedra', 'SWING/Armo/Balboa', 'Wikiloc', 'Gasto Extra', 'Gastos Extra']],
  ['A', ['Preahorro']]
].flatMap(([b, l]) => l.map(s => [sinTildes(s), b])));
const EXC_DEF = ['Bicimad', 'Metrobus'].map(texto => ({ sub: SUB.EFE, texto, bloque: 'N' }));

/** Configuración vigente: lo guardado por el usuario sobre los valores por defecto. No modifica los datos. */
export function cfgRegla(data) {
  const r = data.regla503020 || {};
  return { obj: { N: 50, D: 30, A: 20, ...(r.obj || {}) }, aviso: r.aviso ?? 90, asig: r.asig || {}, exc: r.exc || EXC_DEF };
}
export const bloqueSub = (cfg, sub) => cfg.asig[sub] || ASIG_DEF[sinTildes(sub)] || null;
/** Subgrupos que entran en la regla: todos los gastos y el preahorro (el salario y el dinero extra son la base). */
export const subsRegla = (data) => [...['GMF', 'GAF', 'GEX'].flatMap(g => data.catalogo[g] || []), SUB.PRE];
/** Bloque automático: 1º excepción por texto del Concepto 2, 2º asignación del subgrupo. */
export function bloqueAuto(cfg, m) {
  const c2 = sinTildes(m.concepto2);
  const e = cfg.exc.find(x => x.sub === m.subgrupo && x.texto && c2.includes(sinTildes(x.texto)));
  return e ? e.bloque : bloqueSub(cfg, m.subgrupo);
}
/** Bloque de un movimiento: manda el elegido a mano en el propio movimiento. '?' = subgrupo sin asignar. */
export const bloqueDe = (cfg, m) => m.bloque || bloqueAuto(cfg, m) || '?';
const enRegla = (m) => valido(m) && !FUERA_BALANCE.has(m.grupo) && (m.grupo !== 'ING' || m.subgrupo === SUB.PRE);

/** Real frente a teórico de un periodo. Gastos en positivo; los abonos de un subgrupo restan dentro de su bloque. */
export function regla(data, anio, meses) {
  const cfg = cfgRegla(data), set = new Set(meses);
  const t = { N: 0, D: 0, A: 0, X: 0, '?': 0 }, det = { N: {}, D: {}, A: {}, X: {}, '?': {} };
  let ingreso = 0, hay = false;
  for (const m of data.movimientos) {
    if (m.anio !== anio || !set.has(m.mes) || !valido(m)) continue;
    if (m.subgrupo === SUB.SAL || m.subgrupo === SUB.EXT) { if (m.grupo === 'ING') { ingreso += m.importe; hay = true; } continue; }
    if (!enRegla(m)) continue;
    hay = true;
    const b = bloqueDe(cfg, m); t[b] -= m.importe;
    const d = (det[b][m.subgrupo] ||= { sub: m.subgrupo, v: 0, movs: [] }); d.v -= m.importe; d.movs.push(m);
  }
  ingreso = r2(ingreso);
  const inversion = r2(t.A), sobrante = r2(ingreso - t.N - t.D - t.A - t.X - t['?']);
  const base = ingreso > 0 ? ingreso : 0;
  const fila = (k, real) => {
    const lim = base * cfg.obj[k] / 100, p = base ? real / base : null; let estado = 'nd';
    const c = (x) => Math.round(x * 100);
    if (base) estado = k === 'A'
      ? (c(real) < c(lim) ? 'mal' : c(real) < c(lim * (2 - cfg.aviso / 100)) ? 'ojo' : 'ok')   // al revés: avisa si no llegas
      : (c(real) > c(lim) ? 'mal' : c(real) >= c(lim * cfg.aviso / 100) && c(real) > 0 ? 'ojo' : 'ok');
    return { k, real: r2(real), lim: r2(lim), obj: cfg.obj[k], p, estado };
  };
  const lista = (b) => Object.values(det[b]).sort((x, y) => y.v - x.v);
  return { cfg, hay, ingreso, inversion, sobrante, N: fila('N', t.N), D: fila('D', t.D), A: fila('A', inversion + sobrante), noContar: r2(t.X), sinAsignar: r2(t['?']), det: { N: lista('N'), D: lista('D'), A: lista('A'), X: lista('X'), '?': lista('?') } };
}
