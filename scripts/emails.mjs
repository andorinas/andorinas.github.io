// Plantillas de los mails de autenticación (Supabase → Authentication → Emails), con la marca de Andorinas.
// Genera supabase/emails/<plantilla>.html para pegar en el panel de Supabase (usan sus variables {{ .ConfirmationURL }}, etc.).
// Con --muestra genera además versiones con datos de ejemplo (para ver cómo quedan): node scripts/emails.mjs --muestra <carpeta>
import fs from 'node:fs';
import path from 'node:path';

// Logos publicados en el sitio (los clientes de correo los descargan de ahí).
const ISO = 'https://andorinas.github.io/marca/isologo-blanco.png';
const TEXTO = 'https://andorinas.github.io/marca/texto-blanco.png';
const C = { tinta: '#141417', navy: '#1f3b5c', fondo: '#f4f3f0', gris: '#5b5b62', linea: '#e2e1dc', claro: '#e8eef5' };
const FUENTE = "'Montserrat', 'Segoe UI', Arial, Helvetica, sans-serif";

// Cada mail: asunto, título, párrafos (HTML simple), texto del botón y notas finales.
export const PLANTILLAS = {
  confirmar: {
    panel: 'Confirm sign up',
    asunto: 'Confirmá tu cuenta en ControlAr',
    titulo: '¡Bienvenido a ControlAr!',
    parrafos: [
      'Recibimos tu registro en <strong>ControlAr</strong>, la app de Andorinas para seguir las obras.',
      'Para activar tu cuenta, confirmá que este email es tuyo:',
    ],
    boton: 'Confirmar mi email',
    despues: [
      'Después, Andorinas te habilita y te asigna tu obra o tus rubros. Te vamos a avisar cuando esté todo listo.',
    ],
    nota: 'Si no creaste una cuenta en ControlAr, ignorá este mensaje.',
  },
  recuperar: {
    panel: 'Reset password',
    asunto: 'Elegí una contraseña nueva para ControlAr',
    titulo: 'Cambiá tu contraseña',
    parrafos: [
      'Pediste elegir una contraseña nueva para entrar a <strong>ControlAr</strong>.',
      'Tocá el botón y escribí la nueva contraseña:',
    ],
    boton: 'Elegir contraseña nueva',
    despues: [
      'El enlace vence en <strong>1 hora</strong> y sirve una sola vez. Abrilo en el mismo celular o computadora donde lo pediste.',
    ],
    nota: 'Si no lo pediste vos, ignorá este mensaje: tu contraseña sigue siendo la misma.',
  },
  invitar: {
    panel: 'Invite user',
    asunto: 'Andorinas te invitó a ControlAr',
    titulo: 'Te invitamos a ControlAr',
    parrafos: [
      '<strong>Andorinas · Ingeniería &amp; Construcción</strong> te invitó a usar ControlAr, la app donde seguimos cada obra.',
      'Tocá el botón para aceptar la invitación y elegir tu contraseña:',
    ],
    boton: 'Aceptar la invitación',
    despues: ['Después vas a poder entrar desde el celular o la computadora, cuando quieras.'],
    nota: 'Si no esperabas esta invitación, ignorá este mensaje.',
  },
  cambio_email: {
    panel: 'Change email address',
    asunto: 'Confirmá tu nuevo email en ControlAr',
    titulo: 'Confirmá tu nuevo email',
    parrafos: [
      'Pediste cambiar el email de tu cuenta de ControlAr de <strong>{{ .Email }}</strong> a <strong>{{ .NewEmail }}</strong>.',
      'Para terminar el cambio, confirmalo acá:',
    ],
    boton: 'Confirmar el nuevo email',
    despues: ['Hasta que lo confirmes, seguís entrando con tu email de siempre.'],
    nota: 'Si no pediste este cambio, avisanos respondiendo este mail.',
  },
  // Código para firmar contratos (la app lo pide con signInWithOtp): muestra el código, sin botón.
  codigo: {
    panel: 'Magic Link',
    asunto: 'Tu código para firmar en ControlAr',
    titulo: 'Tu código de firma',
    codigo: true,
    parrafos: [
      'Estás por firmar un documento de tu obra en <strong>ControlAr</strong>.',
      'Escribí este código en la app para confirmar que sos vos:',
    ],
    despues: ['El código vence en <strong>1 hora</strong> y sirve una sola vez.'],
    nota: 'Si no estás firmando nada en ControlAr, ignorá este mensaje y avisanos respondiendo este mail.',
  },
};

function html(p) {
  const parrafo = (t) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.55;color:${C.tinta}">${t}</p>`;
  return `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${p.asunto}</title>
</head>
<body style="margin:0;padding:0;background:${C.fondo};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${p.parrafos[0].replace(/<[^>]+>/g, '')}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.fondo};font-family:${FUENTE}">
  <tr><td align="center" style="padding:28px 12px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid ${C.linea}">
      <tr><td style="background:${C.tinta};padding:18px 28px" align="left">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="padding-right:12px;vertical-align:middle"><img src="${ISO}" alt="" width="40" height="43" style="display:block;width:40px;height:43px;border:0"></td>
          <td style="vertical-align:middle"><img src="${TEXTO}" alt="Andorinas · Ingeniería &amp; Construcción" width="190" height="37" style="display:block;width:190px;height:37px;border:0"></td>
        </tr></table>
      </td></tr>
      <tr><td style="padding:32px 28px 8px">
        <p style="margin:0 0 6px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:${C.navy};font-weight:700">ControlAr</p>
        <h1 style="margin:0 0 18px;font-size:24px;line-height:1.25;color:${C.tinta};font-weight:800">${p.titulo}</h1>
        ${p.parrafos.map(parrafo).join('\n        ')}
      </td></tr>
      <tr><td align="left" style="padding:6px 28px 22px">${p.codigo ? `
        <p style="margin:0;display:inline-block;padding:16px 26px;background:${C.claro};border-radius:10px;font-size:32px;letter-spacing:.3em;font-weight:800;color:${C.tinta};font-family:Consolas,'Courier New',monospace">{{ .Token }}</p>` : `
        <table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:10px;background:${C.tinta}">
          <a href="{{ .ConfirmationURL }}" style="display:inline-block;padding:15px 26px;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:10px;font-family:${FUENTE}">${p.boton}</a>
        </td></tr></table>`}
      </td></tr>
      <tr><td style="padding:0 28px 8px">
        ${p.despues.map(parrafo).join('\n        ')}
        <p style="margin:18px 0 0;padding:14px 16px;background:${C.claro};border-radius:10px;font-size:13px;line-height:1.5;color:${C.gris}">${p.nota}</p>
      </td></tr>
${p.codigo ? '<tr><td style="padding:0 0 18px"></td></tr>' : `      <tr><td style="padding:18px 28px 26px">
        <p style="margin:0;font-size:12px;line-height:1.5;color:${C.gris}">¿El botón no funciona? Copiá este enlace en el navegador:<br>
        <a href="{{ .ConfirmationURL }}" style="color:${C.navy};word-break:break-all">{{ .ConfirmationURL }}</a></p>
      </td></tr>`}
    </table>
    <p style="margin:18px 0 0;font-size:12px;line-height:1.5;color:${C.gris};text-align:center;font-family:${FUENTE}">
      <strong style="color:${C.tinta}">Andorinas · Ingeniería &amp; Construcción</strong><br>
      ¿Dudas? Respondé este mail y te ayudamos.
    </p>
  </td></tr>
</table>
</body>
</html>
`;
}

const SALIDA = path.join('supabase', 'emails');
fs.mkdirSync(SALIDA, { recursive: true });
const asuntos = [];
for (const [nombre, p] of Object.entries(PLANTILLAS)) {
  fs.writeFileSync(path.join(SALIDA, `${nombre}.html`), html(p));
  asuntos.push(`- **${p.panel}** → \`${nombre}.html\` · asunto: “${p.asunto}”`);
}
fs.writeFileSync(path.join(SALIDA, 'LEEME.md'), `# Mails de autenticación con la marca de Andorinas

Generados por \`node scripts/emails.mjs\`. Se pegan en Supabase → Authentication → Emails → Templates
(requiere SMTP propio: Gmail de andorinaslp@gmail.com con contraseña de aplicación).

${asuntos.join('\n')}
`);
console.log('Plantillas en', SALIDA);

const i = process.argv.indexOf('--muestra');
if (i > 0) {
  const dir = process.argv[i + 1]; fs.mkdirSync(dir, { recursive: true });
  for (const [nombre, p] of Object.entries(PLANTILLAS)) {
    const ej = html(p).replaceAll('{{ .ConfirmationURL }}', 'https://srrpqyxyozqwstfqbjiw.supabase.co/auth/v1/verify?token=ejemplo&type=signup&redirect_to=https://andorinas.github.io/')
      .replaceAll('{{ .Token }}', '483915').replaceAll('{{ .Email }}', 'familia.benitez@ejemplo.com').replaceAll('{{ .NewEmail }}', 'benitez.casa@ejemplo.com');
    fs.writeFileSync(path.join(dir, `${nombre}.html`), ej);
  }
  console.log('Muestras en', dir);
}
