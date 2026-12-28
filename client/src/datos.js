// Capa de datos: resuelve en el navegador, contra Supabase, las mismas "rutas" que usaba la versión con servidor.
// Lecturas: tablas con RLS. Escrituras: funciones RPC que validan reglas y permisos en la base.
// Cálculos: motor único compartido (shared/calc.js) — el mismo que usan PDF y Excel.
import { supabase } from './supabase.js';
import { calcularObra } from '../../shared/calc.js';
import { parametrosVista } from '../../shared/vista.js';

export class ApiError extends Error { constructor(status, msg, data) { super(msg); this.status = status; this.data = data; } }

const traducir = (msg = '') => {
  if (/Invalid login credentials/i.test(msg)) return 'Email o contraseña incorrectos';
  if (/Email not confirmed/i.test(msg)) return 'Todavía no confirmaste tu email: revisá tu casilla.';
  if (/JWT expired|invalid JWT/i.test(msg)) return 'La sesión venció. Volvé a ingresar.';
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return 'Sin conexión con el servidor. Revisá internet y reintentá (si ya se había guardado, no se duplica).';
  if (/PKCE|code verifier|code_verifier|auth code/i.test(msg)) return 'El enlace del email se abrió en otro navegador. Abrilo en el mismo navegador donde lo pediste, o pedí uno nuevo.';
  if (/rate limit/i.test(msg)) return 'Demasiados intentos. Esperá unos minutos.';
  if (/Password should be at least/i.test(msg)) return 'La contraseña debe tener al menos 8 caracteres.';
  if (/User already registered/i.test(msg)) return 'Ya existe una cuenta con ese email.';
  return msg;
};
const chk = ({ data, error }) => {
  if (error) {
    if (/JWT/.test(error.message)) window.dispatchEvent(new Event('sesion-vencida'));
    const e = new ApiError(400, traducir(error.message));
    e.red = /Failed to fetch|NetworkError|Load failed|network/i.test(error.message || '');
    throw e;
  }
  return data;
};
const rpc = async (fn, args) => chk(await supabase.rpc(fn, args));

/** Trae todas las filas (PostgREST devuelve hasta 1000 por pedido). */
async function todo(build) {
  const out = [];
  for (let desde = 0; ; desde += 1000) {
    const data = chk(await build().range(desde, desde + 999));
    out.push(...data);
    if (data.length < 1000) return out;
  }
}
const tabla = (t) => supabase.from(t);

// ── Sesión ────────────────────────────────────────────────────────────────
export async function perfilActual() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return null;
  const { data, error } = await tabla('perfiles').select('id, email, nombre, rol, activo').eq('id', session.user.id).maybeSingle();
  if (error) throw new ApiError(400, traducir(error.message));
  return data ? { ...data, email: data.email || session.user.email } : { id: session.user.id, email: session.user.email, nombre: '', rol: 'pendiente', activo: true };
}
export async function ingresar(email, password) {
  chk(await supabase.auth.signInWithPassword({ email: email.trim(), password }));
  return perfilActual();
}
export async function registrarse({ email, password, nombre }) {
  const base = window.location.href.split('#')[0];
  const r = chk(await supabase.auth.signUp({ email: email.trim(), password, options: { data: { nombre }, emailRedirectTo: base } }));
  return { requiereConfirmacion: !r.session };
}
export async function recuperarPassword(email) {
  const base = window.location.href.split('#')[0];
  chk(await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: base }));
}
export async function nuevaPassword(password) { chk(await supabase.auth.updateUser({ password })); }
export async function salir() { await supabase.auth.signOut(); }

let _dir = null;
async function directorio() {
  if (!_dir) _dir = Object.fromEntries((chk(await supabase.rpc('directorio')) || []).map((u) => [u.id, u.nombre]));
  return _dir;
}

// ── Datos de obra para el motor de cálculo ────────────────────────────────
export async function cargarDatosObra(obraId) {
  const obra = chk(await tabla('obras').select('*').eq('id', obraId).maybeSingle());
  if (!obra) throw new ApiError(403, 'No tenés acceso a esta obra o no existe');
  const [rubros, tipos, presupuestos, compromisos, pagos, avances] = await Promise.all([
    todo(() => tabla('rubros').select('*').eq('obra_id', obraId).order('orden').order('id')),
    todo(() => tabla('tipos_gasto').select('*').order('orden').order('nombre')),
    todo(() => tabla('presupuestos').select('*').eq('obra_id', obraId).order('id')),
    todo(() => tabla('compromisos').select('*').eq('obra_id', obraId).order('fecha').order('id')),
    todo(() => tabla('pagos').select('*').eq('obra_id', obraId).order('fecha').order('id')),
    todo(() => tabla('avances').select('*').eq('obra_id', obraId).order('fecha').order('id')),
  ]);
  const provIds = [...new Set(compromisos.map((c) => c.proveedor_id).filter(Boolean))];
  const proveedores = provIds.length ? chk(await tabla('proveedores').select('*').in('id', provIds)) : [];
  return { obra, rubros, tipos, proveedores, presupuestos, compromisos, pagos, avances };
}

export async function informe(obraId, q = {}) {
  const datos = await cargarDatosObra(obraId);
  return calcularObra(datos, parametrosVista(q, datos.obra));
}

// ── Adjuntos (Supabase Storage, bucket privado) ───────────────────────────
const FIRMAS = {
  'application/pdf': (b) => b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46,
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/webp': (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
  'image/heic': (b) => String.fromCharCode(...b.slice(4, 8)) === 'ftyp',
  'image/heif': (b) => String.fromCharCode(...b.slice(4, 8)) === 'ftyp',
};
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif' };

export async function subirAdjunto(obraId, file) {
  const mime = file.type || (/\.heic$/i.test(file.name) ? 'image/heic' : '');
  if (!FIRMAS[mime]) throw new ApiError(400, 'Formato no admitido: subí una foto (JPG, PNG, WEBP, HEIC) o un PDF');
  if (file.size > 15 * 1024 * 1024) throw new ApiError(400, 'El archivo supera 15 MB');
  const cab = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (!FIRMAS[mime](cab)) throw new ApiError(400, 'El archivo no es una imagen o PDF válido');
  const ruta = `obra-${obraId}/${crypto.randomUUID()}.${EXT[mime]}`;
  chk(await supabase.storage.from('adjuntos').upload(ruta, file, { contentType: mime, upsert: false }));
  const id = await rpc('registrar_adjunto', { p_obra: obraId, p_ruta: ruta, p_nombre: file.name, p_mime: mime, p_tamano: file.size });
  return { id, nombre: file.name, mime };
}

/** Abre un comprobante con un enlace temporal (60 s) firmado por Supabase, sólo si hay permiso. */
export async function verAdjunto(adjuntoId) {
  const w = window.open('', '_blank');
  if (w) w.opener = null; // la pestaña nueva no puede manipular la app
  try {
    const a = chk(await tabla('adjuntos').select('ruta').eq('id', adjuntoId).maybeSingle());
    if (!a) throw new ApiError(403, 'Sin acceso al comprobante');
    const { signedUrl } = chk(await supabase.storage.from('adjuntos').createSignedUrl(a.ruta, 60));
    if (w) w.location.href = signedUrl; else window.location.href = signedUrl;
  } catch (e) { w?.close(); throw e; }
}

// ── Informes descargables (generados en el navegador con el mismo cálculo) ─
export async function generarArchivo(obraId, q, tipo) {
  const inf = await informe(obraId, q);
  const nombreBase = `${inf.obra.nombre.replace(/[^\p{L}\p{N}]+/gu, '_')}_corte_${inf.parametros.corte.split('-').reverse().join('-')}_${inf.parametros.moneda}`;
  if (tipo === 'pdf') {
    const { generarPdf } = await import('../../shared/exports/pdf.js');
    return new File([await generarPdf(inf, { logo: await logoPdf(), gremios: await gremiosInforme(obraId, inf.parametros.corte) })], `${nombreBase}.pdf`, { type: 'application/pdf' });
  }
  const { generarExcel } = await import('../../shared/exports/excel.js');
  return new File([await generarExcel(inf, await gremiosInforme(obraId, inf.parametros.corte))], `${nombreBase}.xlsx`, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
let _logoPdf = null;
/** Logo real (versión blanca) como data URL para el encabezado del PDF. */
async function logoPdf() {
  if (_logoPdf) return _logoPdf;
  const leer = async (n) => {
    const b = await fetch(`${import.meta.env.BASE_URL}marca/${n}.png`).then((r) => { if (!r.ok) throw new Error('logo'); return r.blob(); });
    return new Promise((ok, mal) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.onerror = mal; fr.readAsDataURL(b); });
  };
  try { _logoPdf = { isologo: await leer('isologo-blanco'), texto: await leer('texto-blanco') }; } catch { _logoPdf = null; }
  return _logoPdf;
}

export function descargar(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

export async function descargarRespaldo() {
  const data = await rpc('exportar_respaldo');
  const f = new File([JSON.stringify(data, null, 1)], `controlar-respaldo-${new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`, { type: 'application/json' });
  descargar(f);
}

// ── Cotizaciones ──────────────────────────────────────────────────────────
export const listarCotizaciones = () => todo(() => tabla('cotizaciones').select('*').order('fecha', { ascending: false }).order('id', { ascending: false }));
export const cargarCotizacion = (fecha, venta, motivo, reaplicar = true) => rpc('cargar_cotizacion', { p_fecha: fecha, p_venta: venta, p_motivo: motivo || null, p_reaplicar: reaplicar });

// ── Rutas compatibles con la versión anterior ─────────────────────────────
const n = Number;
async function ultimoAvancePorRubro(obraId) {
  const avs = await todo(() => tabla('avances').select('*').eq('obra_id', obraId).eq('anulado', false).order('fecha', { ascending: false }).order('id', { ascending: false }));
  const m = {};
  for (const a of avs) if (!m[a.rubro_id]) m[a.rubro_id] = a;
  return m;
}

const RUTAS = [
  ['GET', /^\/api\/me$/, async () => { const p = await perfilActual(); if (!p) throw new ApiError(401, 'Sesión no iniciada'); return p; }],
  ['POST', /^\/api\/logout$/, async () => { await salir(); return { ok: true }; }],

  ['GET', /^\/api\/usuarios$/, async () => {
    const [us, asig] = await Promise.all([todo(() => tabla('perfiles').select('*').order('nombre').order('id')), todo(() => tabla('obra_usuarios').select('*'))]);
    return us.map((u) => ({ ...u, obras: asig.filter((a) => a.usuario_id === u.id).map((a) => a.obra_id) }));
  }],
  ['PATCH', /^\/api\/usuarios\/([\w-]+)$/, async ([id], b) => { await rpc('actualizar_usuario', { p_id: id, p: b }); _dir = null; return { ok: true }; }],

  ['GET', /^\/api\/catalogo$/, async () => {
    const [rubros, tipos, proveedores] = await Promise.all([
      todo(() => tabla('rubros_catalogo').select('nombre, orden').order('orden').order('nombre')),
      todo(() => tabla('tipos_gasto').select('id, nombre, sistema').order('orden').order('nombre')),
      todo(() => tabla('proveedores').select('id, nombre').order('nombre')),
    ]);
    return { rubros: rubros.map((r) => r.nombre), tipos, proveedores };
  }],
  ['POST', /^\/api\/tipos$/, async (_, b) => ({ id: await rpc('crear_tipo', { p_nombre: b.nombre }) })],
  ['GET', /^\/api\/cotizacion$/, async (_, __, q) => {
    const c = await rpc('cotizacion_para', { p_fecha: q.get('fecha') });
    return c.cot_estado === 'ok' ? { estado: 'ok', valor: c.cot_valor, fecha: c.cot_fecha, fuente: c.cot_fuente }
      : { estado: 'pendiente', error: 'todavía no está cargada la cotización BNA de esa fecha' };
  }],

  ['GET', /^\/api\/obras$/, async () => {
    const obras = await todo(() => tabla('obras').select('*').order('nombre').order('id'));
    obras.sort((a, b) => (a.estado === 'finalizada') - (b.estado === 'finalizada') || a.nombre.localeCompare(b.nombre));
    return Promise.all(obras.map(async (o) => {
      const inf = await informe(o.id, { moneda: 'ARS', criterio: 'historico' });
      return { ...o, avance: inf.avance, completo: inf.completo, desvios: inf.desvios.length, rubros: inf.rubros.length,
        totales: { comprometido: inf.totales.comprometido.valor, pagado: inf.totales.pagado.valor, pendiente: inf.totales.pendiente.valor, presupuesto: inf.totales.presupuesto.valor } };
    }));
  }],
  ['POST', /^\/api\/obras$/, async (_, b) => ({ id: await rpc('crear_obra', { p: b }) })],
  ['GET', /^\/api\/obras\/(\d+)$/, async ([id]) => {
    const obra = chk(await tabla('obras').select('*').eq('id', id).maybeSingle());
    if (!obra) throw new ApiError(403, 'No tenés acceso a esta obra o no existe');
    const [rubros, pres, ult, enc] = await Promise.all([
      todo(() => tabla('rubros').select('*').eq('obra_id', id).order('orden').order('id')),
      todo(() => tabla('presupuestos').select('*').eq('obra_id', id).order('version', { ascending: false })),
      ultimoAvancePorRubro(id),
      todo(() => tabla('obra_usuarios').select('usuario_id').eq('obra_id', id)),
    ]);
    const dir = await directorio();
    return { ...obra, rubros: rubros.map((r) => ({ ...r, ultimoAvance: ult[r.id] || null, presupuestoActual: pres.find((p) => p.rubro_id === r.id) || null })),
      encargados: enc.map((e) => ({ id: e.usuario_id, nombre: dir[e.usuario_id] || '' })) };
  }],
  ['PATCH', /^\/api\/obras\/(\d+)$/, async ([id], b) => { await rpc('actualizar_obra', { p_id: n(id), p: b }); return { ok: true }; }],
  ['PUT', /^\/api\/obras\/(\d+)\/cotizacion-manual$/, async ([id], b) => { await rpc('definir_cotizacion_manual', { p_obra: n(id), p_valor: b.valor }); return { valor: b.valor }; }],
  ['POST', /^\/api\/obras\/(\d+)\/rubros$/, async ([id], b) => ({ id: await rpc('crear_rubro', { p_obra: n(id), p_nombre: b.nombre }) })],
  ['PATCH', /^\/api\/rubros\/(\d+)$/, async ([id], b) => { await rpc('actualizar_rubro', { p_id: n(id), p: b }); return { ok: true }; }],
  ['PUT', /^\/api\/obras\/(\d+)\/pesos$/, async ([id], b) => ({ faltaAsignar: await rpc('definir_pesos', { p_obra: n(id), p_pesos: b.pesos }) })],
  ['GET', /^\/api\/rubros\/(\d+)\/presupuestos$/, async ([id]) => {
    const [ps, dir] = await Promise.all([todo(() => tabla('presupuestos').select('*').eq('rubro_id', id).order('version', { ascending: false })), directorio()]);
    return ps.map((p) => ({ ...p, usuario: dir[p.creado_por] || '' }));
  }],
  ['POST', /^\/api\/rubros\/(\d+)\/presupuestos$/, async ([id], b) => rpc('definir_presupuesto', { p_rubro: n(id), p: b })],

  ['POST', /^\/api\/obras\/(\d+)\/gastos$/, async ([id], b) => rpc('crear_gasto', { p_obra: n(id), p: b })],
  ['GET', /^\/api\/obras\/(\d+)\/compromisos-abiertos$/, async ([id]) => {
    const d = await cargarDatosObra(id);
    const nom = (arr, k) => Object.fromEntries(arr.map((x) => [x.id, x.nombre]))[k];
    return d.compromisos.filter((c) => !c.anulado).map((c) => {
      const canc = d.pagos.filter((p) => p.compromiso_id === c.id && !p.anulado).reduce((s, p) => s + p.importe_cancelado, 0);
      return { ...c, saldo: c.importe - canc, rubro: nom(d.rubros, c.rubro_id), tipo: nom(d.tipos, c.tipo_id), proveedor: nom(d.proveedores, c.proveedor_id) || null };
    }).filter((c) => c.saldo > 0).sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id - a.id);
  }],
  ['GET', /^\/api\/compromisos\/(\d+)$/, async ([id]) => {
    const c = chk(await tabla('compromisos').select('*').eq('id', id).maybeSingle());
    if (!c) throw new ApiError(404, 'Movimiento inexistente');
    const [pagos, rub, tip, prov, dir] = await Promise.all([
      todo(() => tabla('pagos').select('*').eq('compromiso_id', id).order('fecha').order('id')),
      tabla('rubros').select('nombre').eq('id', c.rubro_id).maybeSingle().then(chk),
      tabla('tipos_gasto').select('nombre').eq('id', c.tipo_id).maybeSingle().then(chk),
      c.proveedor_id ? tabla('proveedores').select('nombre').eq('id', c.proveedor_id).maybeSingle().then(chk) : null,
      directorio(),
    ]);
    const pagoIds = pagos.map((p) => p.id);
    const audit = chk(await tabla('auditoria').select('*')
      .or(`and(entidad.eq.compromiso,entidad_id.eq.${c.id})${pagoIds.length ? `,and(entidad.eq.pago,entidad_id.in.(${pagoIds.join(',')}))` : ''}`).order('id'));
    const cancelado = pagos.filter((p) => !p.anulado).reduce((s, p) => s + p.importe_cancelado, 0);
    return { ...c, rubro: rub?.nombre, tipo: tip?.nombre, proveedor: prov?.nombre || null, usuario: dir[c.creado_por] || '',
      saldo: c.importe - cancelado, cancelado, pagos: pagos.map((p) => ({ ...p, usuario: dir[p.creado_por] || '' })),
      auditoria: audit.map((a) => ({ ...a, usuario: dir[a.usuario_id] || '', antes: a.antes && JSON.stringify(a.antes), despues: a.despues && JSON.stringify(a.despues) })) };
  }],
  ['PATCH', /^\/api\/compromisos\/(\d+)$/, async ([id], b) => { await rpc('corregir_compromiso', { p_id: n(id), p: b }); return { ok: true }; }],
  ['POST', /^\/api\/compromisos\/(\d+)\/anular$/, async ([id], b) => { await rpc('anular_compromiso', { p_id: n(id), p_motivo: b.motivo }); return { ok: true }; }],
  ['POST', /^\/api\/compromisos\/(\d+)\/pagos\/preview$/, async ([id], b) => rpc('preparar_pago', { p_comp: n(id), p: b })],
  ['POST', /^\/api\/compromisos\/(\d+)\/pagos$/, async ([id], b) => rpc('registrar_pago', { p_comp: n(id), p: b })],
  ['POST', /^\/api\/pagos\/(\d+)\/anular$/, async ([id], b) => { await rpc('anular_pago', { p_id: n(id), p_motivo: b.motivo }); return { ok: true }; }],

  ['POST', /^\/api\/rubros\/(\d+)\/avances$/, async ([id], b) => rpc('cargar_avance', { p_rubro: n(id), p: b })],
  ['GET', /^\/api\/obras\/(\d+)\/avances$/, async ([id]) => {
    const [avs, rubros, dir] = await Promise.all([
      todo(() => tabla('avances').select('*').eq('obra_id', id).order('fecha', { ascending: false }).order('id', { ascending: false })),
      todo(() => tabla('rubros').select('id, nombre').eq('obra_id', id)), directorio()]);
    const nr = Object.fromEntries(rubros.map((r) => [r.id, r.nombre]));
    return avs.map((a) => ({ ...a, rubro: nr[a.rubro_id], usuario: dir[a.creado_por] || '' }));
  }],
  ['POST', /^\/api\/avances\/(\d+)\/anular$/, async ([id], b) => { await rpc('anular_avance', { p_id: n(id), p_motivo: b.motivo }); return { ok: true }; }],

  ['GET', /^\/api\/obras\/(\d+)\/informe$/, async ([id], _, q) => informe(n(id), Object.fromEntries(q))],
];

/** Mismo contrato que el api() anterior: api(url, { method, body }). */
export async function api(url, { method = 'GET', body } = {}) {
  const [ruta, qs = ''] = url.split('?');
  for (const [m, re, fn] of RUTAS) {
    const k = re.exec(ruta);
    if (k && m === method) return fn(k.slice(1), body || {}, new URLSearchParams(qs));
  }
  throw new ApiError(404, `Operación no disponible: ${method} ${ruta}`);
}

/** Elimina DEFINITIVAMENTE una obra (sólo administrador) y sus comprobantes del almacenamiento. */
export async function eliminarObra(obraId, confirmacion) {
  const r = await rpc('eliminar_obra', { p_obra: Number(obraId), p_confirmacion: confirmacion });
  const rutas = r.rutas || [];
  for (let i = 0; i < rutas.length; i += 100) {
    // Si falla el borrado de algún archivo, los datos igual ya se eliminaron; sólo queda el archivo huérfano.
    await supabase.storage.from('adjuntos').remove(rutas.slice(i, i + 100)).catch(() => {});
  }
  return r;
}

// ── Gremios: fotos, partes de avance y reclamos ─────────────────────────────
export const ESTADO_RECLAMO = { abierto: 'Abierto', en_curso: 'En curso', resuelto: 'Resuelto' };
export const ESTADO_PARTE = { pendiente: 'Pendiente de aprobación', aprobado: 'Aprobado', rechazado: 'Rechazado' };

/** Sube varias fotos (sólo imágenes) y devuelve los ids de adjunto. */
export async function subirFotos(obraId, archivos) {
  const ids = [];
  for (const f of archivos) {
    if (!/^image\//.test(f.type) && !/\.heic$/i.test(f.name)) throw new ApiError(400, `"${f.name}" no es una foto`);
    ids.push((await subirAdjunto(obraId, f)).id);
  }
  return ids;
}

/** URLs firmadas (1 h) para mostrar fotos; sólo devuelve las que el usuario puede ver. */
async function conUrls(fotos) {
  if (!fotos.length) return fotos;
  const adj = await todo(() => tabla('adjuntos').select('id, ruta, nombre').in('id', [...new Set(fotos.map((f) => f.adjunto_id))]));
  const porId = Object.fromEntries(adj.map((a) => [a.id, a]));
  const rutas = adj.map((a) => a.ruta);
  const firmadas = rutas.length ? chk(await supabase.storage.from('adjuntos').createSignedUrls(rutas, 3600)) : [];
  const url = Object.fromEntries(firmadas.filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
  return fotos.map((f) => ({ ...f, nombreArchivo: porId[f.adjunto_id]?.nombre, url: url[porId[f.adjunto_id]?.ruta] || null }));
}

export async function listarFotos(obraId, filtro = {}) {
  const [fotos, rubros, dir] = await Promise.all([
    todo(() => {
      let q = tabla('fotos').select('*').eq('obra_id', obraId);
      if (filtro.parteId) q = q.eq('parte_id', filtro.parteId);
      if (filtro.reclamoId) q = q.eq('reclamo_id', filtro.reclamoId);
      return q.order('fecha', { ascending: false }).order('id', { ascending: false });
    }),
    todo(() => tabla('rubros').select('id, nombre').eq('obra_id', obraId)), directorio(),
  ]);
  const nr = Object.fromEntries(rubros.map((r) => [r.id, r.nombre]));
  return conUrls(fotos.map((f) => ({ ...f, rubro: nr[f.rubro_id] || null, usuario: dir[f.creado_por] || '',
    origen: f.parte_id ? 'Parte de avance' : f.reclamo_id ? 'Reclamo' : f.novedad_id ? 'Novedad' : 'Galería' })));
}
export const agregarFotos = (obraId, p) => rpc('agregar_fotos', { p_obra: Number(obraId), p });

export async function listarPartes(obraId, { estado } = {}) {
  const [partes, rubros, dir] = await Promise.all([
    todo(() => { let q = tabla('partes_avance').select('*').eq('obra_id', obraId); if (estado) q = q.eq('estado', estado); return q.order('creado_en', { ascending: false }).order('id', { ascending: false }); }),
    todo(() => tabla('rubros').select('id, nombre').eq('obra_id', obraId)), directorio(),
  ]);
  const nr = Object.fromEntries(rubros.map((r) => [r.id, r.nombre]));
  const fotos = partes.length ? await listarFotos(obraId) : [];
  return partes.map((p) => ({ ...p, rubro: nr[p.rubro_id], usuario: dir[p.creado_por] || '', revisor: dir[p.revisado_por] || '',
    fotos: fotos.filter((f) => f.parte_id === p.id) }));
}
export const crearParte = (rubroId, p) => rpc('crear_parte_avance', { p_rubro: Number(rubroId), p });
export const revisarParte = (id, aprobar, motivo) => rpc('revisar_parte', { p_parte: id, p_aprobar: aprobar, p_motivo: motivo || null });

export async function listarReclamos(obraId) {
  const [rec, rubros, dir] = await Promise.all([
    todo(() => tabla('reclamos').select('*').eq('obra_id', obraId).order('actualizado_en', { ascending: false })),
    todo(() => tabla('rubros').select('id, nombre').eq('obra_id', obraId)), directorio(),
  ]);
  const nr = Object.fromEntries(rubros.map((r) => [r.id, r.nombre]));
  return rec.map((r) => ({ ...r, rubro: nr[r.rubro_id] || null, gremio: dir[r.gremio_id] || '', cliente: dir[r.cliente_id] || '', autor: dir[r.creado_por] || '' }));
}
export async function detalleReclamo(obraId, id) {
  const [[r], mensajes, fotos, dir] = await Promise.all([
    listarReclamos(obraId).then((l) => l.filter((x) => x.id === id)),
    todo(() => tabla('reclamo_mensajes').select('*').eq('reclamo_id', id).order('id')),
    listarFotos(obraId, { reclamoId: id }), directorio(),
  ]);
  if (!r) throw new ApiError(404, 'Reclamo inexistente o sin acceso');
  return { ...r, fotos: fotos.filter((f) => !f.mensaje_id),
    mensajes: mensajes.map((m) => ({ ...m, usuario: dir[m.creado_por] || '', fotos: fotos.filter((f) => f.mensaje_id === m.id) })) };
}
export const crearReclamo = (obraId, p) => rpc('crear_reclamo', { p_obra: Number(obraId), p });
export const responderReclamo = (id, p) => rpc('responder_reclamo', { p_reclamo: id, p });

/** Gremios asignados a una obra (para que la empresa les dirija un reclamo). */
export async function gremiosDeObra(obraId) {
  const [asig, dir] = await Promise.all([todo(() => tabla('gremio_rubros').select('*').eq('obra_id', obraId)), directorio()]);
  const m = {};
  for (const a of asig) (m[a.usuario_id] ||= { id: a.usuario_id, nombre: dir[a.usuario_id] || 'Gremio', rubros: [] }).rubros.push(a.rubro_id);
  return Object.values(m);
}

/** Vista del gremio: sus obras con sus rubros asignados. */
export async function misObrasGremio() {
  const { data: { session } } = await supabase.auth.getSession();
  const [asig, obras, rubros] = await Promise.all([
    todo(() => tabla('gremio_rubros').select('*').eq('usuario_id', session.user.id)),
    todo(() => tabla('obras').select('*').order('nombre').order('id')),
    todo(() => tabla('rubros').select('id, nombre, obra_id, activo')),
  ]);
  return obras.map((o) => ({ ...o, rubros: rubros.filter((r) => r.obra_id === o.id && asig.some((a) => a.rubro_id === r.id)) }))
    .filter((o) => o.rubros.length);
}

/** Administración: obras con rubros y asignaciones de gremios. */
export async function asignacionesGremios() {
  const [obras, rubros, asig] = await Promise.all([
    todo(() => tabla('obras').select('id, nombre, estado').order('nombre').order('id')),
    todo(() => tabla('rubros').select('id, nombre, obra_id, activo').order('orden')),
    todo(() => tabla('gremio_rubros').select('*')),
  ]);
  return { obras: obras.map((o) => ({ ...o, rubros: rubros.filter((r) => r.obra_id === o.id && r.activo) })), asig };
}
export const asignarRubrosGremio = (usuarioId, rubros) => rpc('asignar_rubros_gremio', { p_usuario: usuarioId, p_rubros: rubros });

/** Contadores para las pestañas de la obra. */
export async function pendientesObra(obraId) {
  const [p, r] = await Promise.all([
    supabase.from('partes_avance').select('id', { count: 'exact', head: true }).eq('obra_id', obraId).eq('estado', 'pendiente'),
    supabase.from('reclamos').select('id', { count: 'exact', head: true }).eq('obra_id', obraId).neq('estado', 'resuelto'),
  ]);
  return { partes: p.count || 0, reclamos: r.count || 0 };
}

/** Partes, reclamos y fotos para los informes (sin URLs firmadas), filtrados a la fecha de corte. */
async function gremiosInforme(obraId, corte) {
  try {
    const { filtrarGremios } = await import('../../shared/exports/excel.js');
    const [partesRaw, reclamos, fotosRaw, mensajes, rubros, dir] = await Promise.all([
      todo(() => tabla('partes_avance').select('*').eq('obra_id', obraId).order('fecha').order('id')),
      listarReclamos(obraId),
      todo(() => tabla('fotos').select('*').eq('obra_id', obraId).order('fecha').order('id')),
      todo(() => tabla('reclamo_mensajes').select('id, reclamo_id')),
      todo(() => tabla('rubros').select('id, nombre').eq('obra_id', obraId)),
      directorio(),
    ]);
    const nr = Object.fromEntries(rubros.map((r) => [r.id, r.nombre]));
    const adj = fotosRaw.length ? await todo(() => tabla('adjuntos').select('id, nombre').in('id', [...new Set(fotosRaw.map((f) => f.adjunto_id))])) : [];
    const nombreAdj = Object.fromEntries(adj.map((a) => [a.id, a.nombre]));
    const partes = partesRaw.map((p) => ({ ...p, rubro: nr[p.rubro_id], usuario: dir[p.creado_por] || '', revisor: dir[p.revisado_por] || '',
      cantFotos: fotosRaw.filter((f) => f.parte_id === p.id).length }));
    const rec = reclamos.map((r) => ({ ...r, cantMensajes: mensajes.filter((m) => m.reclamo_id === r.id).length,
      cantFotos: fotosRaw.filter((f) => f.reclamo_id === r.id).length })).sort((a, b) => a.creado_en.localeCompare(b.creado_en));
    const fotos = fotosRaw.map((f) => ({ ...f, rubro: nr[f.rubro_id] || null, usuario: dir[f.creado_por] || '', nombreArchivo: nombreAdj[f.adjunto_id] || '',
      origen: f.parte_id ? 'Parte de avance' : f.reclamo_id ? 'Reclamo' : 'Galería' }));
    return filtrarGremios({ partes, reclamos: rec, fotos }, corte);
  } catch { return null; } // el informe financiero sale igual aunque falle esta parte
}

// ── Portal de clientes ──────────────────────────────────────────────────────
export const CLIMA = { sol: 'Soleado', nublado: 'Nublado', lluvia: 'Lluvia', tormenta: 'Tormenta' };
export const ICONO_CLIMA = { sol: '☀️', nublado: '⛅', lluvia: '🌧️', tormenta: '⛈️' };
export const TRABAJO = { normal: 'Se trabajó', parcial: 'Se trabajó a medias', no: 'No se trabajó' };

/** Lo que ve el cliente de su obra (también "Ver como cliente" para la empresa), con las fotos listas para mostrar. */
export async function portalObra(obraId) {
  const p = await rpc('portal_obra', { p_obra: Number(obraId) });
  const rutas = p.fotos.map((f) => f.ruta);
  const firmadas = rutas.length ? chk(await supabase.storage.from('adjuntos').createSignedUrls(rutas, 3600)) : [];
  const url = Object.fromEntries(firmadas.filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
  return { ...p, fotos: p.fotos.map((f) => ({ ...f, url: url[f.ruta] || null })) };
}

/** Obras del cliente (las que el administrador le asignó). */
export const misObrasCliente = () => todo(() => tabla('obras').select('id, nombre, ubicacion, estado, fecha_inicio').order('nombre').order('id'));

/**
 * Lluvia diaria (mm) de la zona de la obra según NASA POWER (gratuito, datos de satélite y modelos; llega con ~2 días de demora).
 * Devuelve { 'AAAA-MM-DD': mm }. Se guarda un rato en la sesión para no repetir la consulta.
 */
export async function lluviaZona(lat, lon, desde, hasta) {
  if (lat == null || lon == null) return {};
  const clave = `lluvia-${lat}-${lon}-${desde}-${hasta}`;
  try { const c = JSON.parse(sessionStorage.getItem(clave)); if (c && Date.now() - c.t < 6 * 3600e3) return c.d; } catch { /* sin almacenamiento */ }
  const f = (s) => s.replaceAll('-', '');
  const url = `https://power.larc.nasa.gov/api/temporal/daily/point?parameters=PRECTOTCORR&community=AG&longitude=${lon}&latitude=${lat}&start=${f(desde)}&end=${f(hasta)}&format=JSON`;
  const r = await fetch(url);
  if (!r.ok) throw new ApiError(502, 'No se pudo consultar la lluvia de la zona');
  const datos = (await r.json())?.properties?.parameter?.PRECTOTCORR || {};
  const d = {};
  for (const [k, v] of Object.entries(datos)) if (v >= 0) d[`${k.slice(0, 4)}-${k.slice(4, 6)}-${k.slice(6, 8)}`] = Math.round(v * 10) / 10;
  try { sessionStorage.setItem(clave, JSON.stringify({ t: Date.now(), d })); } catch { /* sin almacenamiento */ }
  return d;
}

export async function listarPartesDiarios(obraId) {
  const [pd, dir] = await Promise.all([todo(() => tabla('partes_diarios').select('*').eq('obra_id', obraId).order('fecha', { ascending: false })), directorio()]);
  return pd.map((p) => ({ ...p, usuario: dir[p.creado_por] || '' }));
}
export const guardarParteDiario = (obraId, p) => rpc('guardar_parte_diario', { p_obra: Number(obraId), p });

export async function listarNovedades(obraId) {
  const [nov, dir, fotos] = await Promise.all([
    todo(() => tabla('novedades').select('*').eq('obra_id', obraId).order('fecha', { ascending: false }).order('id', { ascending: false })),
    directorio(), listarFotos(obraId),
  ]);
  return nov.map((n) => ({ ...n, usuario: dir[n.creado_por] || '', fotos: fotos.filter((f) => f.novedad_id === n.id) }));
}
export const crearNovedad = (obraId, p) => rpc('crear_novedad', { p_obra: Number(obraId), p });
export const anularNovedad = (id, motivo) => rpc('anular_novedad', { p_id: id, p_motivo: motivo || null });
export const marcarFotoCliente = (id, visible) => rpc('marcar_foto_cliente', { p_foto: id, p_visible: visible });
export const definirDatosPortal = (obraId, p) => rpc('definir_datos_portal', { p_obra: Number(obraId), p });

/** Clientes de una obra (para dirigirles una consulta). */
export async function clientesDeObra(obraId) {
  const [oc, dir] = await Promise.all([todo(() => tabla('obra_clientes').select('*').eq('obra_id', obraId)), directorio()]);
  return oc.map((c) => ({ id: c.usuario_id, nombre: dir[c.usuario_id] || 'Cliente' }));
}
// ── Plan de obra y documentos (portal, etapa 2) ────────────────────────────
/** rubros: [{ id, inicio, fin }] (fechas vacías = sin planificar). Administrador. */
export const definirPlan = (obraId, rubros) => rpc('definir_plan', { p_obra: Number(obraId), p: { rubros } });

export const CATEGORIA_DOC = { plano: 'Plano', contrato: 'Contrato', permiso: 'Permiso municipal', memoria: 'Memoria y especificaciones',
  certificado: 'Certificado', garantia: 'Garantía o manual', otro: 'Otro' };
export const ICONO_DOC = { plano: '📐', contrato: '📝', permiso: '🏛️', memoria: '📘', certificado: '✅', garantia: '🧾', otro: '📄' };

export async function listarDocumentos(obraId) {
  const [docs, dir] = await Promise.all([
    todo(() => tabla('documentos').select('*').eq('obra_id', obraId).eq('anulado', false).order('creado_en', { ascending: false }).order('id')),
    directorio(),
  ]);
  const ids = docs.map((d) => d.adjunto_id);
  const adj = ids.length ? chk(await tabla('adjuntos').select('id, ruta, nombre, mime, tamano').in('id', ids)) : [];
  const porId = Object.fromEntries(adj.map((a) => [a.id, a]));
  const orden = Object.keys(CATEGORIA_DOC);
  docs.sort((a, b) => orden.indexOf(a.categoria) - orden.indexOf(b.categoria) || b.creado_en.localeCompare(a.creado_en) || a.id - b.id);
  return docs.map((d) => ({ ...d, ruta: porId[d.adjunto_id]?.ruta, nombre: porId[d.adjunto_id]?.nombre,
    mime: porId[d.adjunto_id]?.mime, tamano: porId[d.adjunto_id]?.tamano, usuario: dir[d.creado_por] || '' }));
}
export async function crearDocumento(obraId, { archivo, titulo, categoria, visible_cliente }) {
  if (!archivo) throw new ApiError(400, 'Elegí el archivo del documento');
  const adj = await subirAdjunto(obraId, archivo);
  return rpc('crear_documento', { p_obra: Number(obraId), p: { adjunto_id: adj.id, titulo, categoria, visible_cliente } });
}
export const marcarDocumentoCliente = (id, visible) => rpc('marcar_documento_cliente', { p_id: id, p_visible: visible });
export const anularDocumento = (id) => rpc('anular_documento', { p_id: id });

/** Abre un archivo del bucket con un enlace temporal (60 s), sólo si hay permiso para verlo. */
export async function abrirArchivo(ruta) {
  const w = window.open('', '_blank');
  if (w) w.opener = null; // la pestaña nueva no puede manipular la app
  try {
    const { signedUrl } = chk(await supabase.storage.from('adjuntos').createSignedUrl(ruta, 60));
    if (!signedUrl) throw new ApiError(403, 'No tenés acceso a este archivo');
    if (w) w.location.href = signedUrl; else window.location.href = signedUrl;
  } catch (e) { w?.close(); throw e; }
}

/** Administración: obras asignadas a cada cliente. */
export const asignacionesClientes = () => todo(() => tabla('obra_clientes').select('*'));
export const asignarObrasCliente = (usuarioId, obras) => rpc('asignar_obras_cliente', { p_usuario: usuarioId, p_obras: obras });

// ── Ayuda por rol (bucket privado 'ayuda', migración 012) ───────────────────
// Cada usuario sólo puede abrir lo de su perfil: la base lo controla; esta lista sólo ordena y describe el material.
export const MATERIAL_AYUDA = [
  { ruta: 'empresa/video-empresa.mp4', perfil: 'empresa', tipo: 'video', titulo: 'Guía en video para administradores y encargados',
    texto: 'Gastos, pagos, movimientos, avance, partes de gremios, fotos, reclamos, el Tablero, informes y las tareas del administrador.' },
  { ruta: 'empresa/video-obra-completa.mp4', perfil: 'empresa', tipo: 'video', titulo: 'Una obra de punta a punta',
    texto: 'Cómo trabajan juntos la empresa, los gremios y el cliente en una obra, desde que se crea hasta que el cliente sigue el avance.' },
  { ruta: 'empresa/instructivo.pdf', perfil: 'empresa', tipo: 'pdf', titulo: 'Instructivo completo en PDF',
    texto: 'Paso a paso con capturas de cada pantalla, preguntas frecuentes y quién puede hacer qué.' },
  { ruta: 'gremios/video-gremios.mp4', perfil: 'gremios', tipo: 'video', titulo: 'Guía para gremios',
    texto: 'Informar el avance con fotos y hacer reclamos desde el celular.' },
  { ruta: 'clientes/video-clientes.mp4', perfil: 'clientes', tipo: 'video', titulo: 'Guía para clientes',
    texto: 'Seguir tu obra: avance, cronograma, clima, novedades, fotos, documentos, informe mensual y consultas.' },
  { ruta: 'clientes/video-contratos.mp4', perfil: 'clientes', tipo: 'video', titulo: 'Cómo firmar tu contrato',
    texto: 'Leer el contrato o la adenda, firmarlo con el dedo o el mouse, confirmar con el código que llega por email y descargar la copia firmada.' },
];
const PERFILES_AYUDA = { admin: ['empresa', 'gremios', 'clientes'], encargado: ['empresa', 'gremios', 'clientes'], gremio: ['gremios'], cliente: ['clientes'] };

/** Material de ayuda que puede ver el usuario, con enlaces temporales (2 horas). Lo que no existe o no está permitido no aparece. */
export async function materialAyuda(rol) {
  const perfiles = PERFILES_AYUDA[rol] || [];
  const items = MATERIAL_AYUDA.filter((m) => perfiles.includes(m.perfil));
  const res = await Promise.all(items.map(async (m) => {
    const { data, error } = await supabase.storage.from('ayuda').createSignedUrl(m.ruta, 7200);
    return error || !data?.signedUrl ? { ...m, url: null } : { ...m, url: data.signedUrl };
  }));
  return res;
}
/** Administrador: sube o reemplaza un archivo de ayuda. */
export async function subirAyuda(ruta, archivo) {
  const tipo = ruta.endsWith('.pdf') ? 'application/pdf' : 'video/mp4';
  if (archivo.type && archivo.type !== tipo) throw new ApiError(400, `El archivo tiene que ser ${tipo === 'application/pdf' ? 'un PDF' : 'un video MP4'}`);
  if (archivo.size > 50 * 1024 * 1024) throw new ApiError(400, 'El archivo supera 50 MB');
  chk(await supabase.storage.from('ayuda').upload(ruta, archivo, { upsert: true, contentType: tipo, cacheControl: '3600' }));
}

// ── Contratos y adendas con firma electrónica (migración 014) ───────────────
// La huella SHA-256 identifica el PDF: se calcula al subirlo y otra vez sobre el archivo que abre cada firmante.
export const ESTADO_CONTRATO = { borrador: 'Falta la firma de la empresa', firmado_empresa: 'Falta la firma del cliente', firmado: 'Firmado por las dos partes', anulado: 'Anulado' };
export const TIPO_CONTRATO = { contrato: 'Contrato', adenda: 'Adenda' };

export async function huella(bytes) {
  if (!globalThis.crypto?.subtle) throw new ApiError(400, 'Este navegador no permite firmar. Probá con Chrome, Edge o Safari actualizados.');
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export const listarContratos = (obraId) => rpc('contratos_obra', { p_obra: Number(obraId) });

export async function crearContrato(obraId, { archivo, tipo, titulo }) {
  if (!archivo) throw new ApiError(400, 'Elegí el PDF del contrato');
  if (archivo.type !== 'application/pdf') throw new ApiError(400, 'El contrato tiene que ser un PDF');
  const h = await huella(await archivo.arrayBuffer());
  const adj = await subirAdjunto(obraId, archivo);
  return rpc('crear_contrato', { p_obra: Number(obraId), p: { adjunto_id: adj.id, tipo, titulo, huella: h } });
}

/** Descarga el PDF original y verifica que sea el mismo que se subió. Devuelve { bytes, huella }. */
export async function bajarContrato(c) {
  const blob = chk(await supabase.storage.from('adjuntos').download(c.ruta));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const h = await huella(bytes);
  if (h !== c.huella) throw new ApiError(400, 'El archivo guardado no coincide con la huella del contrato. Avisale a Andorinas.');
  return { bytes, huella: h };
}

export const firmarContratoEmpresa = (id, p) => rpc('firmar_contrato_empresa', { p_id: id, p });
export const firmarContratoCliente = (id, p) => rpc('firmar_contrato_cliente', { p_id: id, p });
export const anularContrato = (id, motivo) => rpc('anular_contrato', { p_id: id, p_motivo: motivo });

/** Envía al email de la cuenta un código de un solo uso (plantilla "Magic Link" de Supabase con {{ .Token }}). */
export async function pedirCodigoFirma(email) {
  chk(await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } }));
}
/** Verifica el código: renueva la sesión y deja constancia (en el token) de que se confirmó por email recién. */
export async function verificarCodigoFirma(email, codigo) {
  const { error } = await supabase.auth.verifyOtp({ email, token: codigo.replace(/\D/g, ''), type: 'email' });
  if (error) throw new ApiError(400, /expired|invalid|otp/i.test(error.message) ? 'El código no es correcto o venció. Pedí uno nuevo.' : traducir(error.message));
}

/** Arma y descarga el PDF firmado: el original (sin cambios en su contenido) + la hoja de constancia de firmas. */
export async function descargarContratoFirmado(c) {
  const { bytes } = await bajarContrato(c);
  const { armarPdfFirmado } = await import('./constancia.js');
  const salida = await armarPdfFirmado(bytes, c);
  const nombre = `${(c.titulo || 'contrato').replace(/[^\p{L}\p{N}]+/gu, '_')}_${c.estado === 'firmado' ? 'firmado' : 'firma_parcial'}.pdf`;
  const url = URL.createObjectURL(new Blob([salida], { type: 'application/pdf' }));
  const a = document.createElement('a'); a.href = url; a.download = nombre; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
