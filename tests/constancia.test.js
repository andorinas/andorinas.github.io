// PDF firmado: el original sin cambios + hoja de constancia con los datos de cada firma.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { armarPdfFirmado, fechaHora } from '../client/src/constancia.js';

/** PNG válido mínimo (ancho × alto, gris). */
function png(w = 40, h = 12) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (tipo, datos) => { const l = Buffer.alloc(4); l.writeUInt32BE(datos.length); const td = Buffer.concat([Buffer.from(tipo), datos]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 0;
  const filas = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w, 90)])));
  const b = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(filas)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${b.toString('base64')}`;
}

async function original(paginas = 2) {
  const d = await PDFDocument.create();
  for (let i = 0; i < paginas; i++) d.addPage([595, 842]).drawText(`Clausula ${i + 1}`, { x: 50, y: 700 });
  return d.save();
}
const firma = (parte, extra = {}) => ({ parte, nombre: parte === 'empresa' ? 'Alejandro Rolandi' : 'Juana Pérez Ñandú', dni: '30123456', email: `${parte}@test`,
  firma: png(), huella: 'a'.repeat(64), metodo: parte === 'empresa' ? 'sesion' : 'codigo_email', ip: '181.1.2.3',
  navegador: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', firmado_en: '2026-12-28T15:04:05Z', ...extra });
const contrato = (firmas, estado) => ({ id: 7, tipo: 'contrato', titulo: 'Contrato de obra “Casa Benítez” – etapa 1', obra: 'Casa Benítez', nombre_archivo: 'contrato.pdf',
  huella: 'a'.repeat(64), estado, firmas });

test('agrega una hoja de constancia al final sin tocar las páginas originales', async () => {
  const orig = await original(3);
  const salida = await armarPdfFirmado(orig, contrato([firma('empresa'), firma('cliente')], 'firmado'));
  const d = await PDFDocument.load(salida);
  assert.equal(d.getPageCount(), 4);
  const o = await PDFDocument.load(orig);
  for (let i = 0; i < 3; i++) assert.deepEqual(d.getPage(i).getSize(), o.getPage(i).getSize());
  assert.match(d.getTitle(), /firmado/);
});

test('firma parcial (falta el cliente) y textos con caracteres fuera de Latin-1', async () => {
  const salida = await armarPdfFirmado(await original(1), contrato([firma('empresa', { nombre: 'José → Ñ 😀' })], 'firmado_empresa'));
  assert.equal((await PDFDocument.load(salida)).getPageCount(), 2);
});

test('fecha y hora en horario de Argentina', () => {
  assert.equal(fechaHora('2026-12-28T15:04:05Z'), '28/12/2026, 12:04:05 (hora de Argentina)');
});
