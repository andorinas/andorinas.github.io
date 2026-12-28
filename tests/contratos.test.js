// Contratos y adendas con firma electrónica: firma la empresa, después el cliente con código de email; lo firmado no se toca.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { entorno, obraCon } from './helpers.js';
import { como, crearUsuario } from './db.js';

let ctx, O, B, cli, otro, gremio;
const HUELLA = crypto.createHash('sha256').update('contrato de prueba').digest('hex');
const OTRA = crypto.createHash('sha256').update('otro archivo').digest('hex');
const FIRMA = `data:image/png;base64,${'iVBORw0KGgo'.padEnd(400, 'A')}`;
const datos = (extra = {}) => ({ nombre: 'Juana Pérez', dni: '30.123.456', firma: FIRMA, huella: HUELLA, ...extra });

const subir = async (c, obraId, nombre, mime = 'application/pdf') => {
  const ruta = `obra-${obraId}/${nombre}`;
  await c.query("insert into storage.objects (bucket_id, name) values ('adjuntos', $1)", [ruta]);
  return c.rpc('registrar_adjunto', { p_obra: obraId, p_ruta: ruta, p_nombre: nombre, p_mime: mime, p_tamano: 10 });
};

/** Usuario cuya sesión verificó un código de email hace `hace` segundos (como el claim 'amr' de Supabase Auth). */
const conCodigo = (pg, userId, hace = 30, metodo = 'otp') => ({
  rpc: (fn, args = {}) => pg.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId]);
    await tx.query("select set_config('request.jwt.claims', $1, true)",
      [JSON.stringify({ sub: userId, amr: [{ method: metodo, timestamp: Math.floor(Date.now() / 1000) - hace }] })]);
    await tx.query("select set_config('request.headers', $1, true)", [JSON.stringify({ 'x-forwarded-for': '181.1.2.3, 10.0.0.1', 'user-agent': 'Prueba/1.0' })]);
    const ks = Object.keys(args);
    const sql = `select public.${fn}(${ks.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
    return (await tx.query(sql, ks.map((k) => (args[k] !== null && typeof args[k] === 'object' ? JSON.stringify(args[k]) : args[k])))).rows[0].r;
  }),
});

before(async () => {
  ctx = await entorno({ cotizaciones: false });
  const { pg, admin } = ctx;
  O = await obraCon(admin);
  B = await obraCon(admin, ['Pintura']);
  cli = como(pg, await crearUsuario(pg, 'cliente@test', 'cliente'));
  otro = como(pg, await crearUsuario(pg, 'otro@test', 'cliente'));
  gremio = como(pg, await crearUsuario(pg, 'gremio@test', 'gremio'));
  await admin.rpc('asignar_obras_cliente', { p_usuario: cli.id, p_obras: [O.obraId] });
  await admin.rpc('asignar_obras_cliente', { p_usuario: otro.id, p_obras: [B.obraId] });
  await admin.rpc('asignar_rubros_gremio', { p_usuario: gremio.id, p_rubros: [O.r.Electricidad] });
  await admin.rpc('actualizar_usuario', { p_id: ctx.enc.id, p: { obras: [O.obraId] } });
});

test('alta: sólo el administrador, con un PDF de la obra, tipo válido y huella', async () => {
  const { admin, enc } = ctx;
  const pdf = await subir(admin, O.obraId, 'contrato.pdf');
  const foto = await subir(admin, O.obraId, 'foto.jpg', 'image/jpeg');
  const ok = { adjunto_id: pdf, tipo: 'contrato', titulo: 'Contrato de obra', huella: HUELLA };
  await assert.rejects(() => enc.rpc('crear_contrato', { p_obra: O.obraId, p: ok }), /administrador/);
  await assert.rejects(() => cli.rpc('crear_contrato', { p_obra: O.obraId, p: ok }), /administrador/);
  await assert.rejects(() => admin.rpc('crear_contrato', { p_obra: O.obraId, p: { ...ok, adjunto_id: foto } }), /PDF/);
  await assert.rejects(() => admin.rpc('crear_contrato', { p_obra: B.obraId, p: ok }), /PDF/);
  await assert.rejects(() => admin.rpc('crear_contrato', { p_obra: O.obraId, p: { ...ok, tipo: 'factura' } }), /adenda/);
  await assert.rejects(() => admin.rpc('crear_contrato', { p_obra: O.obraId, p: { ...ok, huella: 'abc' } }), /huella/);
  const { id } = await admin.rpc('crear_contrato', { p_obra: O.obraId, p: ok });
  const lista = await enc.rpc('contratos_obra', { p_obra: O.obraId });
  assert.deepEqual(lista.map((c) => [c.id, c.estado, c.tipo, c.huella, c.nombre_archivo]), [[id, 'borrador', 'contrato', HUELLA, 'contrato.pdf']]);
  // El borrador no lo ve el cliente (ni el archivo)
  assert.deepEqual(await cli.rpc('contratos_obra', { p_obra: O.obraId }), []);
  assert.equal((await cli.query("select * from storage.objects where name like '%contrato.pdf'")).length, 0);
  await assert.rejects(() => gremio.rpc('contratos_obra', { p_obra: O.obraId }), /acceso/);
  await assert.rejects(() => otro.rpc('contratos_obra', { p_obra: O.obraId }), /acceso/);
  // Nadie lee ni escribe las tablas directamente
  await assert.rejects(() => admin.query('select * from contratos'), /permission denied/);
  await assert.rejects(() => cli.query('select * from contrato_firmas'), /permission denied/);
  await assert.rejects(() => admin.query("update contratos set titulo = 'x'"), /permission denied/);
});

test('circuito completo: firma la empresa, el cliente confirma con código, queda firmado y bloqueado', async () => {
  const { admin, enc, pg } = ctx;
  const pdf = await subir(admin, O.obraId, 'contrato-2.pdf');
  const { id } = await admin.rpc('crear_contrato', { p_obra: O.obraId, p: { adjunto_id: pdf, tipo: 'contrato', titulo: 'Contrato principal', huella: HUELLA } });
  const adminCod = conCodigo(pg, admin.id);
  const cliCod = conCodigo(pg, cli.id);

  // El cliente no puede firmar antes que la empresa (ni ver el contrato)
  await assert.rejects(() => cliCod.rpc('firmar_contrato_cliente', { p_id: id, p: datos() }), /acceso/);
  // Empresa: sólo el administrador, con datos completos y la huella correcta
  await assert.rejects(() => enc.rpc('firmar_contrato_empresa', { p_id: id, p: datos() }), /administrador/);
  await assert.rejects(() => admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos({ nombre: '' }) }), /nombre/);
  await assert.rejects(() => admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos({ dni: '12' }) }), /DNI/);
  await assert.rejects(() => admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos({ firma: 'data:image/png;base64,AAAA' }) }), /firma/);
  await assert.rejects(() => admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos({ firma: '<script>' }) }), /firma/);
  await assert.rejects(() => admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos({ huella: OTRA }) }), /no coincide/);
  await adminCod.rpc('firmar_contrato_empresa', { p_id: id, p: datos({ nombre: 'Alejandro Rolandi', dni: '25111222' }) });
  await assert.rejects(() => admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos() }), /ya no está esperando/);

  // Ahora el cliente lo ve y puede abrir el PDF; el otro cliente y el gremio no
  let [c] = (await cli.rpc('contratos_obra', { p_obra: O.obraId })).filter((x) => x.id === id);
  assert.equal(c.estado, 'firmado_empresa');
  assert.deepEqual(c.firmas.map((f) => [f.parte, f.nombre, f.dni, f.email, f.metodo, f.ip, f.navegador]),
    [['empresa', 'Alejandro Rolandi', '25111222', 'admin@test', 'sesion', '181.1.2.3', 'Prueba/1.0']]);
  assert.equal((await cli.query("select * from storage.objects where name like '%contrato-2.pdf'")).length, 1);
  assert.equal((await cli.query("select * from adjuntos where nombre = 'contrato-2.pdf'")).length, 1);
  assert.equal((await otro.query("select * from storage.objects where name like '%contrato-2.pdf'")).length, 0);
  assert.equal((await gremio.query("select * from storage.objects where name like '%contrato-2.pdf'")).length, 0);

  // Cliente: exige código de email reciente, ser cliente de la obra y la huella correcta
  await assert.rejects(() => cli.rpc('firmar_contrato_cliente', { p_id: id, p: datos() }), /código/);
  await assert.rejects(() => conCodigo(pg, cli.id, 20 * 60).rpc('firmar_contrato_cliente', { p_id: id, p: datos() }), /código/);
  await assert.rejects(() => conCodigo(pg, cli.id, 30, 'password').rpc('firmar_contrato_cliente', { p_id: id, p: datos() }), /código/);
  await assert.rejects(() => conCodigo(pg, otro.id).rpc('firmar_contrato_cliente', { p_id: id, p: datos() }), /acceso/);
  await assert.rejects(() => conCodigo(pg, admin.id).rpc('firmar_contrato_cliente', { p_id: id, p: datos() }), /acceso/);
  await assert.rejects(() => cliCod.rpc('firmar_contrato_cliente', { p_id: id, p: datos({ huella: OTRA }) }), /no coincide/);
  await cliCod.rpc('firmar_contrato_cliente', { p_id: id, p: datos() });
  await assert.rejects(() => cliCod.rpc('firmar_contrato_cliente', { p_id: id, p: datos() }), /ya está firmado/);

  [c] = (await admin.rpc('contratos_obra', { p_obra: O.obraId })).filter((x) => x.id === id);
  assert.equal(c.estado, 'firmado');
  assert.deepEqual(c.firmas.map((f) => [f.parte, f.nombre, f.dni, f.email, f.metodo, f.huella]),
    [['empresa', 'Alejandro Rolandi', '25111222', 'admin@test', 'sesion', HUELLA], ['cliente', 'Juana Pérez', '30123456', 'cliente@test', 'codigo_email', HUELLA]]);

  // Lo firmado no se anula, ni se modifica o borra por debajo (ni el dueño de la base)
  await assert.rejects(() => admin.rpc('anular_contrato', { p_id: id, p_motivo: 'Error' }), /adenda/);
  await assert.rejects(() => pg.query("update contratos set titulo = 'Otro' where id = $1", [id]), /firmado/);
  await assert.rejects(() => pg.query('update contrato_firmas set dni = $1 where contrato_id = $2', ['1', id]), /no se pueden modificar/);
  await assert.rejects(() => pg.query('delete from contratos where id = $1', [id]), /firmados/);
  // Auditoría
  const acc = (await pg.query("select accion from auditoria where entidad = 'contrato' and entidad_id = $1 order by id", [id])).rows.map((x) => x.accion);
  assert.deepEqual(acc, ['alta', 'firma_empresa', 'firma_cliente']);
});

test('adenda: mismo circuito; anular antes de la firma del cliente, con motivo', async () => {
  const { admin, pg } = ctx;
  const pdf = await subir(admin, O.obraId, 'adenda-1.pdf');
  const { id } = await admin.rpc('crear_contrato', { p_obra: O.obraId, p: { adjunto_id: pdf, tipo: 'adenda', titulo: 'Adenda 1: ampliación', huella: OTRA } });
  await admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos({ huella: OTRA }) });
  await assert.rejects(() => cli.rpc('anular_contrato', { p_id: id, p_motivo: 'No' }), /administrador/);
  await assert.rejects(() => admin.rpc('anular_contrato', { p_id: id, p_motivo: '' }), /motivo/);
  await admin.rpc('anular_contrato', { p_id: id, p_motivo: 'Cambió el precio' });
  await assert.rejects(() => admin.rpc('anular_contrato', { p_id: id, p_motivo: 'Otra vez' }), /ya estaba anulado/);
  // Anulado: el cliente ya no lo ve, no lo puede firmar ni abrir el archivo
  assert.ok(!(await cli.rpc('contratos_obra', { p_obra: O.obraId })).some((x) => x.id === id));
  await assert.rejects(() => conCodigo(pg, cli.id).rpc('firmar_contrato_cliente', { p_id: id, p: datos({ huella: OTRA }) }), /acceso/);
  assert.equal((await cli.query("select * from storage.objects where name like '%adenda-1.pdf'")).length, 0);
  const [c] = (await admin.rpc('contratos_obra', { p_obra: O.obraId })).filter((x) => x.id === id);
  assert.deepEqual([c.estado, c.motivo_anulacion, c.tipo], ['anulado', 'Cambió el precio', 'adenda']);
});

test('respaldo incluye contratos; una obra con contratos firmados no se puede eliminar, sin firmados sí', async () => {
  const { admin, pg } = ctx;
  const r = await admin.rpc('exportar_respaldo');
  assert.ok(r.contratos.length >= 3 && r.contrato_firmas.length >= 3);
  await assert.rejects(() => admin.rpc('eliminar_obra', { p_obra: O.obraId, p_confirmacion: 'Obra de prueba' }), /firmados/);
  assert.equal((await pg.query('select count(*)::int n from contratos where obra_id = $1', [O.obraId])).rows[0].n, 3, 'no borró nada');
  // Obra B: contrato sólo firmado por la empresa → se puede eliminar la obra
  const pdf = await subir(admin, B.obraId, 'contrato-b.pdf');
  const { id } = await admin.rpc('crear_contrato', { p_obra: B.obraId, p: { adjunto_id: pdf, tipo: 'contrato', titulo: 'Contrato B', huella: HUELLA } });
  await admin.rpc('firmar_contrato_empresa', { p_id: id, p: datos() });
  await admin.rpc('eliminar_obra', { p_obra: B.obraId, p_confirmacion: 'Obra de prueba' });
  assert.equal((await pg.query('select count(*)::int n from contrato_firmas where contrato_id = $1', [id])).rows[0].n, 0);
});
