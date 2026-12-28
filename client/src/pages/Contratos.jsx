// Contratos y adendas de la obra: el administrador sube el PDF y firma primero; después firma el cliente desde su portal.
import { useEffect, useState } from 'react';
import { listarContratos, crearContrato, anularContrato } from '../datos.js';
import { useAuth, useObra, useToast } from '../ctx.js';
import { Aviso, Campo, Segmentado, useCargando } from '../components/ui.jsx';
import { ListaContratos, FirmarContrato } from '../components/Contratos.jsx';

const VACIO = { tipo: 'contrato', titulo: '', archivo: null };

export default function Contratos() {
  const { obra, version, refrescar } = useObra();
  const { user } = useAuth();
  const toast = useToast();
  const esAdmin = user.rol === 'admin';
  const [lista, setLista] = useState(null);
  const [f, setF] = useState(VACIO);
  const [abierto, setAbierto] = useState(false);
  const [firmando, setFirmando] = useState(null);
  const [error, setError] = useState(null);
  const [cargando, run] = useCargando();
  useEffect(() => { listarContratos(obra.id).then(setLista).catch((e) => setError(e.message)); }, [obra.id, version]);

  const guardar = (e) => {
    e.preventDefault();
    run(async () => {
      try {
        setError(null);
        await crearContrato(obra.id, f);
        toast('Subido. Ahora falta que lo firme la empresa.');
        setF(VACIO); setAbierto(false); refrescar();
      } catch (err) { setError(err.message); }
    });
  };
  const anular = (c) => {
    const motivo = window.prompt(`¿Anular “${c.titulo}”? El cliente deja de verlo y no se puede firmar. Indicá el motivo:`);
    if (motivo === null) return;
    run(async () => {
      try { await anularContrato(c.id, motivo); toast('Anulado'); refrescar(); } catch (err) { toast(err.message, 'error'); }
    });
  };
  const activos = (lista || []).filter((c) => c.estado !== 'anulado');
  const anulados = (lista || []).filter((c) => c.estado === 'anulado');

  return (
    <section className="panel">
      <div className="fila-entre envolver">
        <h2>Contratos y adendas</h2>
        {esAdmin && !abierto && <button className="btn btn-primario" onClick={() => setAbierto(true)}>＋ Subir contrato o adenda</button>}
      </div>
      <p className="texto-suave chico">
        Se sube el PDF final, firma la empresa y después el cliente lo firma desde su portal, confirmando con un código que le llega por email.
        Una vez firmado por las dos partes no se puede cambiar: los cambios se hacen con una adenda.
        {!esAdmin && ' Subir, firmar y anular es tarea del administrador.'}
      </p>
      {error && <Aviso tipo="error">{error}</Aviso>}
      {abierto && (
        <form className="form grupo resaltado" onSubmit={guardar}>
          <Campo label="¿Qué es?"><Segmentado value={f.tipo} onChange={(v) => setF({ ...f, tipo: v })} nombre="Tipo" opciones={[['contrato', '📝 Contrato'], ['adenda', '📎 Adenda']]} /></Campo>
          <Campo label="PDF" req hint="El documento final, tal como lo van a firmar. Hasta 15 MB.">
            <input type="file" accept="application/pdf" onChange={(e) => {
              const a = e.target.files[0] || null;
              setF((x) => ({ ...x, archivo: a, titulo: x.titulo || (a?.name || '').replace(/\.[^.]+$/, '') }));
            }} />
          </Campo>
          <Campo label="Título" req><input value={f.titulo} onChange={(e) => setF({ ...f, titulo: e.target.value })} maxLength={150} required
            placeholder={f.tipo === 'adenda' ? 'Ej.: Adenda 1 – ampliación de quincho' : 'Ej.: Contrato de obra'} /></Campo>
          <div className="pie-form">
            <button type="button" className="btn btn-fantasma" onClick={() => { setAbierto(false); setF(VACIO); setError(null); }}>Cancelar</button>
            <button className="btn btn-primario" disabled={cargando}>{cargando ? 'Subiendo…' : 'Subir'}</button>
          </div>
        </form>
      )}
      {lista === null ? <div className="esqueleto" /> : (
        <>
          <ListaContratos contratos={activos} vacia="Todavía no se subió ningún contrato."
            puedeFirmar={(c) => esAdmin && c.estado === 'borrador'} onFirmar={setFirmando} onAnular={esAdmin ? anular : null} />
          {anulados.length > 0 && (
            <details className="mt"><summary className="chico texto-suave">Anulados ({anulados.length})</summary>
              <ListaContratos contratos={anulados} />
            </details>
          )}
        </>
      )}
      {firmando && <FirmarContrato contrato={firmando} parte="empresa" onClose={() => setFirmando(null)} onListo={() => { setFirmando(null); refrescar(); }} />}
    </section>
  );
}
