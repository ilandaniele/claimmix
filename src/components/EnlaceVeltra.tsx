/** El nombre de la empresa detrás de ClaimMix, con su sitio: lo que Meta mira para aceptar «Marca by Empresa». */
export const URL_DE_VELTRA = "https://www.veltraoficial.com/";

export function EnlaceVeltra({ className }: { className?: string }) {
  return (
    <a href={URL_DE_VELTRA} target="_blank" rel="noopener noreferrer" className={className}>
      Veltra
    </a>
  );
}
