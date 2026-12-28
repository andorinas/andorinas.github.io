// Contratos y adendas con firma electrónica: lista, firma dibujada y confirmación (la empresa con su sesión; el cliente con código por email).
import { useEffect, useRef, useState } from 'react';
import { bajarContrato, firmarContratoEmpresa, firmarContratoCliente, pedirCodigoFirma, verificarCodigoFirma,
  descargarContratoFirmado, abrirArchivo, ESTADO_CONTRATO, TIPO_CONTRATO } from '../datos.js';
import { dmy } from '../lib.js';
import { useAuth, useToast } from '../ctx.js';
import { Sheet, Campo, Aviso, Chip, useCargando } from './ui.jsx';

const TONO = { borrador: 'alerta', firmado_empresa: 'info', firmado: 'ok', anulado: 'neutro' };

/** Lienzo para dibujar la firma con el dedo, lápiz o mouse. Devuelve un PNG (data URL) o null si está vacío. */
export function PanelFirma({ onChange }) {
  const ref = useRef(null);
  const trazo = useRef(null);
  const [vacio, setVacio] = useState(true);
  const punto = (e) => {
    const r = ref.current.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * ref.current.width, ((e.clientY - r.top) / r.height) * ref.current.height];
  };
  const empezar = (e) => {
    e.preventDefault();
    try { ref.current.setPointerCapture?.(e.pointerId); } catch { /* puntero simulado o ya liberado */ }
    const ctx = ref.current.getContext('2d');
    ctx.lineWidth = 3.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#141417';
    const [x, y] = punto(e);
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 0.1, y + 0.1); ctx.stroke();
    trazo.current = { x, y, n: 0 };
  };
  const mover = (e) => {
    if (!trazo.current) return;
    e.preventDefault();
    const ctx = ref.current.getContext('2d');
    const [x, y] = punto(e);
    ctx.beginPath(); ctx.moveTo(trazo.current.x, trazo.current.y); ctx.lineTo(x, y); ctx.stroke();
    trazo.current = { x, y, n: trazo.current.n + 1 };
  };
  const terminar = () => {
    if (!trazo.current) return;
    const largo = trazo.current.n; trazo.current = null;
    if (largo < 1 && vacio) return; // un toque suelto (sin movimiento) no es una firma
    setVacio(false); onChange(ref.current.toDataURL('image/png'));
  };
  const borrar = () => {
    ref.current.getContext('2d').clearRect(0, 0, ref.current.width, ref.current.height);
    setVacio(true); onChange(null);
  };
  return (
    <div className="firma-panel">
      <canvas ref={ref} width={600} height={200} className="firma-lienzo" aria-label="Espacio para dibujar tu firma"
        onPointerDown={empezar} onPointerMove={mover} onPointerUp={terminar} onPointerCancel={terminar} onPointerLeave={terminar} />
      <div className="fila-entre">
        <span className="chico texto-suave">{vacio ? 'Firmá dentro del recuadro con el dedo o el mouse' : 'Firma lista'}</span>
        <button type="button" className="link chico" onClick={borrar} disabled={vacio}>Borrar y volver a firmar</button>
      </div>
    </div>
  );
}

/** Hoja para firmar: abre el PDF verificado, pide nombre, DNI y firma. El cliente confirma con un código que le llega por email. */
export function FirmarContrato({ contrato: c, parte, onClose, onListo }) {
  const { user } = useAuth();
  const toast = useToast();
  const [archivo, setArchivo] = useState(null); // { url, huella }
  const [f, setF] = useState({ nombre: parte === 'empresa' ? user.nombre || '' : '', dni: '', firma: null, leido: false, codigo: '' });
  const [codigoEnviado, setCodigoEnviado] = useState(0); // momento del último envío
  const [ahora, setAhora] = useState(Date.now());
  const [error, setError] = useState(null);
  const [cargando, run] = useCargando();
  const esCliente = parte === 'cliente';

  useEffect(() => {
    let url = null, vivo = true;
    bajarContrato(c).then(({ bytes, huella }) => {
      if (!vivo) return;
      url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      setArchivo({ url, huella });
    }).catch((e) => vivo && setError(e.message));
    return () => { vivo = false; if (url) URL.revokeObjectURL(url); };
  }, [c]);
  useEffect(() => { if (!codigoEnviado) return undefined; const t = setInterval(() => setAhora(Date.now()), 1000); return () => clearInterval(t); }, [codigoEnviado]);
  const espera = Math.max(0, 60 - Math.floor((ahora - codigoEnviado) / 1000));

  const abrir = () => {
    const w = window.open(archivo.url, '_blank');
    if (w) w.opener = null; else window.location.href = archivo.url;
  };
  const validar = () => {
    if (!archivo) return 'Esperá a que se cargue el contrato';
    if (!f.leido) return 'Confirmá que leíste el contrato';
    if (f.nombre.trim().length < 3) return 'Escribí tu nombre y apellido';
    if (!/^\d{6,11}$/.test(f.dni.replace(/\D/g, ''))) return 'Escribí tu DNI (sólo números)';
    if (!f.firma) return 'Dibujá tu firma';
    return null;
  };
  const datos = () => ({ nombre: f.nombre.trim(), dni: f.dni.replace(/\D/g, ''), firma: f.firma, huella: archivo.huella });

  const enviarCodigo = () => {
    const e = validar(); if (e) return setError(e);
    run(async () => {
      try { setError(null); await pedirCodigoFirma(user.email); setCodigoEnviado(Date.now()); setAhora(Date.now()); toast(`Te enviamos un código a ${user.email}`); }
      catch (err) { setError(err.message); }
    });
  };
  const firmar = (ev) => {
    ev.preventDefault();
    const e = validar(); if (e) return setError(e);
    if (esCliente && !codigoEnviado) return enviarCodigo();
    if (esCliente && !/^\d{6,10}$/.test(f.codigo.replace(/\D/g, ''))) return setError('Escribí el código que te llegó por email');
    run(async () => {
      try {
        setError(null);
        if (esCliente) {
          await verificarCodigoFirma(user.email, f.codigo);
          await firmarContratoCliente(c.id, datos());
        } else {
          await firmarContratoEmpresa(c.id, datos());
        }
        toast(esCliente ? '¡Listo! Firmaste el contrato' : 'Firmado por la empresa: ya lo puede firmar el cliente');
        onListo();
      } catch (err) { setError(err.message); }
    });
  };

  return (
    <Sheet titulo={`Firmar ${TIPO_CONTRATO[c.tipo].toLowerCase()}`} obra={c.obra} onClose={onClose}>
      <form className="form" onSubmit={firmar}>
        <div className="grupo">
          <strong>{c.titulo}</strong>
          <span className="chico texto-suave">{c.nombre_archivo}</span>
          {archivo ? <button type="button" className="btn btn-sec" onClick={abrir}>📄 Abrir y leer el {TIPO_CONTRATO[c.tipo].toLowerCase()}</button>
            : !error && <div className="esqueleto" style={{ height: 40 }} />}
          <label className="check"><input type="checkbox" checked={f.leido} onChange={(e) => setF({ ...f, leido: e.target.checked })} disabled={!archivo} />
            Leí el documento completo y acepto sus términos{esCliente ? '' : ' en nombre de Andorinas'}</label>
        </div>
        <div className="fila-campos">
          <Campo label="Nombre y apellido" req><input value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} maxLength={150} autoComplete="name" /></Campo>
          <Campo label="DNI" req><input value={f.dni} onChange={(e) => setF({ ...f, dni: e.target.value })} inputMode="numeric" maxLength={14} placeholder="Sólo números" /></Campo>
        </div>
        <Campo label="Tu firma" req><PanelFirma onChange={(firma) => setF((x) => ({ ...x, firma }))} /></Campo>
        {esCliente && codigoEnviado > 0 && (
          <Campo label="Código que te llegó por email" req hint={`Lo enviamos a ${user.email}. Si no lo ves, revisá Spam o Promociones.`}>
            <input value={f.codigo} onChange={(e) => setF({ ...f, codigo: e.target.value })} inputMode="numeric" autoComplete="one-time-code" maxLength={12} autoFocus />
          </Campo>
        )}
        {error && <Aviso tipo="error">{error}</Aviso>}
        <p className="texto-suave chico">
          {esCliente
            ? 'Para confirmar que sos vos, te enviamos un código al email de tu cuenta. Al firmar quedan registrados tu nombre, DNI, la fecha y hora, y la huella del documento.'
            : 'Firmás con tu sesión de administrador. Después, el cliente lo ve en su portal y firma con un código que le llega por email.'}
        </p>
        <div className="pie-form">
          <button type="button" className="btn btn-fantasma" onClick={onClose}>Cancelar</button>
          {esCliente && codigoEnviado > 0 && (
            <button type="button" className="btn btn-sec" onClick={enviarCodigo} disabled={cargando || espera > 0}>{espera > 0 ? `Reenviar (${espera})` : 'Reenviar código'}</button>
          )}
          <button className="btn btn-primario" disabled={cargando || !archivo}>
            {cargando ? 'Un momento…' : esCliente && !codigoEnviado ? 'Enviarme el código' : esCliente ? 'Confirmar y firmar' : 'Firmar'}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

const firmaDe = (c, parte) => (c.firmas || []).find((x) => x.parte === parte);

/** Lista de contratos con su estado y acciones. puedeFirmar(c) decide si mostrar "Firmar". */
export function ListaContratos({ contratos, puedeFirmar, onFirmar, onAnular, vacia = 'Todavía no hay contratos.' }) {
  const toast = useToast();
  const [cargando, run] = useCargando();
  if (!contratos.length) return <p className="texto-suave">{vacia}</p>;
  const descargar = (c) => run(async () => { try { await descargarContratoFirmado(c); } catch (e) { toast(e.message, 'error'); } });
  return (
    <ul className="documentos contratos">
      {contratos.map((c) => {
        const emp = firmaDe(c, 'empresa'), cli = firmaDe(c, 'cliente');
        return (
          <li key={c.id} className={c.estado === 'anulado' ? 'anulado' : ''}>
            <div className="contrato-cab">
              <span className="doc-icono" aria-hidden="true">{c.estado === 'firmado' ? '✅' : c.tipo === 'adenda' ? '📎' : '📝'}</span>
              <span className="doc-txt">
                <strong>{c.titulo}</strong>
                <span className="chico texto-suave">{TIPO_CONTRATO[c.tipo]} · subido el {dmy(c.creado_en)}</span>
                <span><Chip tipo={TONO[c.estado]}>{ESTADO_CONTRATO[c.estado]}</Chip></span>
                {emp && <span className="chico">Empresa: {emp.nombre} · {dmy(emp.firmado_en)}</span>}
                {cli && <span className="chico">Cliente: {cli.nombre} · {dmy(cli.firmado_en)}</span>}
                {c.estado === 'anulado' && c.motivo_anulacion && <span className="chico texto-suave">Motivo: {c.motivo_anulacion}</span>}
              </span>
            </div>
            <div className="doc-acciones envolver">
              {puedeFirmar?.(c) && <button type="button" className="btn btn-primario btn-chico" onClick={() => onFirmar(c)}>✍ Firmar</button>}
              <button type="button" className="link chico" onClick={() => abrirArchivo(c.ruta).catch((e) => toast(e.message, 'error'))}>Ver original</button>
              {emp && c.estado !== 'anulado' && <button type="button" className="link chico" disabled={cargando} onClick={() => descargar(c)}>
                {cargando ? 'Preparando…' : c.estado === 'firmado' ? '⬇ Descargar firmado' : '⬇ Descargar con firma de la empresa'}</button>}
              {onAnular && ['borrador', 'firmado_empresa'].includes(c.estado) && <button type="button" className="link chico" onClick={() => onAnular(c)}>Anular</button>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
