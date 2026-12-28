// Hoja de constancia de firma electrónica que se agrega al final del PDF original del contrato.
// Sin dependencias del navegador (se prueba también en Node): recibe los bytes del original y el contrato de contratos_obra().
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

const TINTA = rgb(0.078, 0.078, 0.09), NAVY = rgb(0.12, 0.23, 0.36), GRIS = rgb(0.36, 0.36, 0.38), LINEA = rgb(0.85, 0.85, 0.83);
const FONDO = rgb(0.91, 0.93, 0.96);
const PARTE = { empresa: 'Por la empresa (Andorinas)', cliente: 'Por el cliente' };
const METODO = { sesion: 'Sesión de administrador en ControlAr', codigo_email: 'Código de un solo uso enviado al email de la cuenta' };

/** Las fuentes estándar del PDF sólo admiten Latin-1: reemplaza lo demás. */
const limpio = (s) => String(s ?? '').normalize('NFC').replace(/[“”«»]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, '-')
  .replace(/…/g, '...').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
export const fechaHora = (iso) => new Intl.DateTimeFormat('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', day: '2-digit', month: '2-digit',
  year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(iso)) + ' (hora de Argentina)';

function partir(texto, fuente, tam, ancho) {
  const out = []; let linea = '';
  for (const palabra of limpio(texto).split(/\s+/)) {
    const prueba = linea ? `${linea} ${palabra}` : palabra;
    if (fuente.widthOfTextAtSize(prueba, tam) <= ancho) { linea = prueba; continue; }
    if (linea) out.push(linea);
    linea = palabra;
    while (fuente.widthOfTextAtSize(linea, tam) > ancho) { // palabra larguísima (p. ej. navegador): se corta
      let i = linea.length; while (i > 1 && fuente.widthOfTextAtSize(linea.slice(0, i), tam) > ancho) i--;
      out.push(linea.slice(0, i)); linea = linea.slice(i);
    }
  }
  if (linea) out.push(linea);
  return out;
}

export async function armarPdfFirmado(bytesOriginal, c) {
  const doc = await PDFDocument.load(bytesOriginal, { ignoreEncryption: true, updateMetadata: false });
  const paginasOriginal = doc.getPageCount();
  const [R, B, M] = await Promise.all([doc.embedFont(StandardFonts.Helvetica), doc.embedFont(StandardFonts.HelveticaBold), doc.embedFont(StandardFonts.Courier)]);
  const W = 595.28, H = 841.89, X = 48, ANCHO = W - 2 * X;
  let pag, y;
  const nueva = () => {
    pag = doc.addPage([W, H]);
    pag.drawRectangle({ x: 0, y: H - 64, width: W, height: 64, color: TINTA });
    pag.drawText('ANDORINAS', { x: X, y: H - 36, size: 16, font: B, color: rgb(1, 1, 1) });
    pag.drawText(limpio('Ingeniería & Construcción · ControlAr'), { x: X, y: H - 52, size: 9, font: R, color: rgb(0.85, 0.87, 0.9) });
    y = H - 98;
  };
  const texto = (t, { f = R, tam = 10, color = TINTA, x = X, ancho = ANCHO, sep = 3 } = {}) => {
    for (const l of partir(t, f, tam, ancho)) {
      if (y < 60) nueva();
      pag.drawText(l, { x, y, size: tam, font: f, color }); y -= tam + sep;
    }
  };
  const dato = (k, v, opt = {}) => {
    if (y < 60) nueva();
    pag.drawText(limpio(k), { x: X + 12, y, size: 8.5, font: B, color: GRIS });
    const xv = X + 132; const yAntes = y;
    texto(v, { x: xv, ancho: ANCHO - 144, tam: 9.5, ...opt });
    if (y === yAntes) y -= 12.5;
  };

  nueva();
  texto('Constancia de firma electrónica', { f: B, tam: 20, sep: 8 });
  texto(`${c.tipo === 'adenda' ? 'Adenda' : 'Contrato'} n.º ${c.id} · Obra: ${c.obra || ''}`, { tam: 11, color: NAVY, sep: 14 });

  pag.drawRectangle({ x: X, y: y - 62, width: ANCHO, height: 74, color: FONDO });
  y -= 6;
  dato('Documento', c.titulo);
  dato('Archivo', `${c.nombre_archivo || ''} (páginas 1 a ${paginasOriginal} de este PDF)`);
  dato('Huella SHA-256', c.huella, { f: M, tam: 8 });
  dato('Estado', c.estado === 'firmado' ? 'Firmado por las dos partes' : c.estado === 'firmado_empresa' ? 'Firmado por la empresa; falta la firma del cliente' : 'Sin firmas');
  y -= 26;

  const firmas = c.firmas || [];
  for (const parte of ['empresa', 'cliente']) {
    const f = firmas.find((x) => x.parte === parte);
    if (y < 260) nueva();
    pag.drawLine({ start: { x: X, y: y + 6 }, end: { x: X + ANCHO, y: y + 6 }, thickness: 1, color: LINEA });
    y -= 10;
    texto(PARTE[parte], { f: B, tam: 12, color: NAVY, sep: 8 });
    if (!f) { texto('Pendiente de firma.', { color: GRIS, sep: 18 }); continue; }
    const yFirma = y;
    try {
      const img = await doc.embedPng(f.firma);
      const esc = Math.min(200 / img.width, 70 / img.height);
      pag.drawImage(img, { x: X + ANCHO - 210, y: yFirma - 70, width: img.width * esc, height: img.height * esc });
      pag.drawLine({ start: { x: X + ANCHO - 215, y: yFirma - 74 }, end: { x: X + ANCHO, y: yFirma - 74 }, thickness: 0.6, color: GRIS });
      pag.drawText('Firma', { x: X + ANCHO - 215, y: yFirma - 84, size: 7.5, font: R, color: GRIS });
    } catch { /* firma ilegible: quedan los datos */ }
    const anchoDatos = ANCHO - 240;
    const d = (k, v, opt) => { pag.drawText(limpio(k), { x: X + 12, y, size: 8.5, font: B, color: GRIS }); const y0 = y; texto(v, { x: X + 100, ancho: anchoDatos - 100, tam: 9.5, ...opt }); if (y === y0) y -= 12.5; };
    d('Nombre', f.nombre);
    d('DNI', f.dni);
    d('Email', f.email);
    d('Fecha y hora', fechaHora(f.firmado_en));
    y = Math.min(y, yFirma - 102);
    dato('Confirmación', METODO[f.metodo] || f.metodo);
    dato('Huella firmada', f.huella === c.huella ? `${f.huella} (coincide con el documento)` : f.huella, { f: M, tam: 8 });
    if (f.ip) dato('IP', f.ip);
    if (f.navegador) dato('Navegador', f.navegador, { tam: 8, color: GRIS });
    y -= 14;
  }

  if (y < 150) nueva();
  pag.drawLine({ start: { x: X, y: y + 6 }, end: { x: X + ANCHO, y: y + 6 }, thickness: 1, color: LINEA });
  y -= 8;
  texto('Firma electrónica en los términos de los artículos 5 de la Ley 25.506 y 288 del Código Civil y Comercial de la Nación. '
    + 'Cada firmante abrió el documento identificado por la huella SHA-256 indicada, lo aceptó y dibujó su firma; el cliente, además, '
    + 'confirmó su identidad con un código de un solo uso enviado al email de su cuenta. Cualquier cambio en el archivo original produce '
    + 'una huella distinta: para verificarlo, se puede descargar el original desde ControlAr y calcular su SHA-256.', { tam: 8.5, color: GRIS, sep: 2.5 });
  y -= 6;
  texto(`Constancia generada por ControlAr el ${fechaHora(new Date().toISOString())}. Registro completo en la auditoría de la obra.`, { tam: 8, color: GRIS });

  doc.setTitle(limpio(`${c.titulo} - firmado`));
  doc.setProducer('ControlAr · Andorinas');
  return doc.save();
}
