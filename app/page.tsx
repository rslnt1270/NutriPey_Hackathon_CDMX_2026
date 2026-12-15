import type { Metadata } from 'next';
import Link from 'next/link';
import { Logo } from '@/src/lib/marca/logo.tsx';
import brote from './(tutor)/tutor/brote.png';
import s from './inicio.module.css';

// Portada pública de la demo (#164): qué se puede probar, qué es real y qué es simulado.
export const metadata: Metadata = {
  title: 'NutriPey · Cobro sin efectivo para la cooperativa escolar',
  description: 'Recarga por CoDi con pey, pulsera para pagar y reglas del tutor. Demo pública del Hackatón México 2026.',
  icons: { icon: { url: brote.src, type: 'image/png', sizes: '64x64' } },
};

const REPO = 'https://github.com/rslnt1270/NutriPey_Hackathon_CDMX_2026';

export default function Inicio() {
  return (
    <div className={s.pagina}>
      <header className={s.cabecera}>
        <Logo tono="oscuro" altura={44} />
        <nav aria-label="Demo">
          <Link href="/tutor">Tutor</Link>
          <Link href="/caja">Caja</Link>
          <Link href="/escuela">Escuela</Link>
          <a href={REPO}>Código</a>
        </nav>
      </header>

      <main>
        <section className={s.portada} aria-labelledby="titulo">
          <p className={s.sello}><span aria-hidden="true">●</span> Pago CoDi real verificado en producción</p>
          <h1 id="titulo">La cooperativa escolar, <em>sin efectivo</em>.</h1>
          <p className={s.entrada}>
            El tutor recarga por CoDi desde la app de su banco, el alumno paga con su pulsera y la escuela
            sabe qué se vende. El dinero llega directo a la cuenta de la cooperativa: NutriPey nunca lo custodia.
          </p>
          <div className={s.acciones}>
            <Link className={s.primario} href="/tutor">Probar la recarga CoDi</Link>
            <Link className={s.secundario} href="/caja">Ver la caja</Link>
          </div>
        </section>

        <section className={s.flujo} aria-labelledby="como">
          <h2 id="como">Cómo funciona una recarga</h2>
          <ol>
            <li><b>1</b><h3>Mensaje de Cobro</h3><p>NutriPey crea el cobro CoDi con pey, hacia la cuenta de la cooperativa.</p></li>
            <li><b>2</b><h3>Pago en el banco</h3><p>El tutor escanea el QR desde su app bancaria. Sin terminal ni comisión por tarjeta.</p></li>
            <li><b>3</b><h3>Saldo al instante</h3><p>pey avisa con un webhook firmado y el ledger acredita una sola vez.</p></li>
          </ol>
        </section>

        <section className={s.tarjetas} aria-label="Pantallas de la demo">
          <Link href="/tutor" className={s.tarjeta}>
            <span className={`${s.etiqueta} ${s.real}`}>Real · $0.01</span>
            <h3>Portal del tutor</h3>
            <p>Recarga por CoDi. Con la credencial de las instrucciones de entrega el pago es real; sin ella, simulado.</p>
            <span className={s.ir}>Abrir →</span>
          </Link>
          <Link href="/caja" className={s.tarjeta}>
            <span className={s.etiqueta}>Simulado</span>
            <h3>Caja de la cooperativa</h3>
            <p>Cobro con pulsera desde el celular del cajero. Las reglas del tutor bloquean bebidas azucaradas.</p>
            <span className={s.ir}>Abrir →</span>
          </Link>
          <Link href="/escuela" className={s.tarjeta}>
            <span className={s.etiqueta}>Simulado</span>
            <h3>Reporte de la escuela</h3>
            <p>Ventas, rechazos y recargas agregados, sin datos personales de los alumnos.</p>
            <span className={s.ir}>Abrir →</span>
          </Link>
        </section>

        <section className={s.honesto} aria-labelledby="estado">
          <h2 id="estado">Qué es real hoy</h2>
          <dl>
            <div><dt>Real en producción</dt><dd>Mensaje de Cobro CoDi con pey, webhook firmado, ledger de doble partida en PostgreSQL y HTTPS en AWS.</dd></div>
            <div><dt>Simulado y rotulado</dt><dd>Lectura NFC de la pulsera, caja y reporte escolar. Datos ficticios: solo iniciales.</dd></div>
          </dl>
        </section>
      </main>

      <footer className={s.pie}>
        <p>Hackatón México 2026 · Next.js · PostgreSQL · CoDi con pey · AWS</p>
        <a href={REPO}>Código y pruebas en GitHub</a>
      </footer>
    </div>
  );
}
