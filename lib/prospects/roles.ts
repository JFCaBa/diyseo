export const ROLE_LOCAL_PARTS: ReadonlySet<string> = new Set([
  "info", "contacto", "contact", "hola", "hello", "hi", "admin", "administracion",
  "secretaria", "office", "oficina", "academia", "atencion", "atencionalcliente",
  "comercial", "ventas", "sales", "support", "soporte", "geral", "bonjour", "accueil",
  "reservas", "citas", "clientes", "inscripciones", "formacion", "cursos", "direccion",
  "recepcion", "mail", "email", "enquiries", "enquiry",
]);

/** Local part with digits and `-_.` separators removed, lowercased. */
export function normalizeLocalPart(local: string): string {
  return local.toLowerCase().replace(/[\d\-_.]/g, "");
}

export function isRoleLocalPart(local: string): boolean {
  const n = normalizeLocalPart(local);
  if (!n) return false;
  return ROLE_LOCAL_PARTS.has(n) || n.startsWith("info") || n.startsWith("contact");
}
