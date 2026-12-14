import type { Metadata } from 'next';
import { demoHabilitada } from '../_datos/fuente.ts';
import { PanelTutor } from './panel.tsx';

export const metadata: Metadata = { title: 'NutriPey · Tutor' };
export const dynamic = 'force-dynamic';

// Los datos se cargan desde el panel con una acción de servidor: así la sesión demo (cookie) se
// crea en la misma solicitud que la usa.
export default function PaginaTutor() {
  if (!demoHabilitada()) {
    return (
      <main style={{ maxWidth: 480, margin: '0 auto', padding: 16 }}>
        <h1>NutriPey · Tutor</h1>
        <p>El inicio de sesión del tutor todavía no está disponible.</p>
      </main>
    );
  }
  return <PanelTutor />;
}
