import type { Metadata } from 'next';
import { ReporteVivo } from './reporte-vivo.tsx';

export const metadata: Metadata = { title: 'NutriPey · Escuela' };

// Reporte simulado para escritorio y proyector (#152, #155). Solo agregados, sin alumnos.
export default function PaginaEscuela() {
  return <ReporteVivo />;
}
