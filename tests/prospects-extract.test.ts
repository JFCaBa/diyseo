import assert from "node:assert/strict";
import test from "node:test";
import { FREE_PROVIDERS, isFreeProvider, registrableDomain } from "../lib/prospects/domain";
import { ROLE_LOCAL_PARTS, isRoleLocalPart } from "../lib/prospects/roles";
import { contactLinks, extractEmails, pageText, selectBestEmail, type FoundEmail } from "../lib/prospects/extract";

test("registrableDomain", () => {
  assert.equal(registrableDomain("https://www.Academia-X.co.uk/contact"), "academia-x.co.uk");
  assert.equal(registrableDomain("blog.ejemplo.es"), "ejemplo.es");
  assert.equal(registrableDomain("www.ejemplo.com.es"), "ejemplo.com.es");
  assert.equal(registrableDomain("10.0.0.1"), null);
  assert.equal(registrableDomain("http://[::1]/x"), null);
  assert.equal(registrableDomain("localhost"), null);
  assert.equal(registrableDomain(""), null);
});

test("registrableDomain groups ccTLD second-level suffixes and never returns a bare suffix", () => {
  assert.equal(registrableDomain("clinica.com.co"), "clinica.com.co");
  assert.equal(registrableDomain("https://www.clinica.com.co/contacto"), "clinica.com.co");
  assert.equal(registrableDomain("a.org.br"), "a.org.br");
  assert.equal(registrableDomain("empresa.co"), "empresa.co");
  assert.equal(registrableDomain("bbc.co.uk"), "bbc.co.uk");
  assert.equal(registrableDomain("ejemplo.es"), "ejemplo.es");
  assert.equal(registrableDomain("x.ministere.gouv.fr"), "ministere.gouv.fr");
  assert.equal(registrableDomain("blog.example.com"), "example.com");
  assert.equal(registrableDomain("com.co"), null);
  assert.equal(registrableDomain("www.com.co"), null);
  assert.equal(registrableDomain("co.uk"), null);
  assert.equal(registrableDomain("gouv.fr"), null);
});

test("free providers and roles", () => {
  assert.ok(FREE_PROVIDERS.has("gmail.com"));
  assert.ok(isFreeProvider("Gmail.com"));
  assert.ok(!isFreeProvider("ejemplo.es"));
  assert.ok(ROLE_LOCAL_PARTS.has("info"));
  assert.ok(isRoleLocalPart("info"));
  assert.ok(isRoleLocalPart("Info.Valencia"));
  assert.ok(isRoleLocalPart("contacto2"));
  assert.ok(isRoleLocalPart("atencion-al-cliente"));
  assert.ok(!isRoleLocalPart("maria.garcia"));
  assert.ok(!isRoleLocalPart("academiaprisiones"));
  assert.ok(!isRoleLocalPart(""));
});

test("extractEmails", () => {
  assert.deepEqual(extractEmails('<a href="mailto:Info@ejemplo.es">x</a>', "ejemplo.es").map((e) => [e.email, e.kind]), [["info@ejemplo.es", "own-domain-role"]]);
  assert.deepEqual(extractEmails("escríbenos: contacto [arroba] ejemplo [punto] es", "ejemplo.es").map((e) => e.email), ["contacto@ejemplo.es"]);
  assert.deepEqual(extractEmails("maria.garcia@ejemplo.es", "ejemplo.es"), []);
  assert.deepEqual(extractEmails("info@otrodominio.com", "ejemplo.es"), []);
  assert.deepEqual(extractEmails("academiaprisiones@gmail.com", "ejemplo.es").map((e) => e.kind), ["free-provider-other"]);
  assert.deepEqual(extractEmails("info.valencia@gmail.com", "ejemplo.es").map((e) => e.kind), ["free-provider-role"]);
  assert.deepEqual(extractEmails('<img src="logo@2x.png">', "ejemplo.es"), []);
  assert.deepEqual(extractEmails("info@mail.ejemplo.es", "ejemplo.es").map((e) => e.email), ["info@mail.ejemplo.es"]);
});

test("extractEmails de-obfuscation and JSON-LD", () => {
  assert.deepEqual(extractEmails("info(at)ejemplo.es", "ejemplo.es").map((e) => e.email), ["info@ejemplo.es"]);
  assert.deepEqual(extractEmails("info [at] ejemplo (dot) es", "ejemplo.es").map((e) => e.email), ["info@ejemplo.es"]);
  assert.deepEqual(extractEmails("Write to hola at ejemplo (dot) es today", "ejemplo.es").map((e) => e.email), ["hola@ejemplo.es"]);
  assert.deepEqual(extractEmails("Contact at ejemplo.es", "ejemplo.es"), []);
  assert.deepEqual(extractEmails("Email at ejemplo.es", "ejemplo.es"), []);
  assert.deepEqual(extractEmails("Write to hola at ejemplo.es today", "ejemplo.es"), []);
  assert.deepEqual(extractEmails("info(arroba)ejemplo(punto)es", "ejemplo.es").map((e) => e.email), ["info@ejemplo.es"]);
  assert.deepEqual(extractEmails('{"@type":"Organization","email":"info@x.es"}', "x.es").map((e) => e.email), ["info@x.es"]);
});

test("extractEmails returns duplicates once", () => {
  const html = '<a href="mailto:info@ejemplo.es">info@ejemplo.es</a> INFO@ejemplo.es {"email":"info@ejemplo.es"}';
  assert.deepEqual(extractEmails(html, "ejemplo.es").map((e) => e.email), ["info@ejemplo.es"]);
});

const fe = (email: string, kind: FoundEmail["kind"]): FoundEmail => {
  const [local, domain] = email.split("@");
  return { email, local, domain, kind };
};

test("selectBestEmail", () => {
  assert.equal(selectBestEmail([fe("academiax@gmail.com", "free-provider-other"), fe("soporte@ejemplo.es", "own-domain-role"), fe("info@ejemplo.es", "own-domain-role")])?.email, "info@ejemplo.es");
  assert.equal(selectBestEmail([]), null);
  assert.equal(selectBestEmail([fe("a@gmail.com", "free-provider-other"), fe("info.x@gmail.com", "free-provider-role")])?.email, "info.x@gmail.com");
  assert.equal(selectBestEmail([fe("admin@e.es", "own-domain-role"), fe("hola@e.es", "own-domain-role"), fe("contacto@e.es", "own-domain-role")])?.email, "contacto@e.es");
  assert.equal(selectBestEmail([fe("admin@e.es", "own-domain-role"), fe("soporte@e.es", "own-domain-role")])?.email, "admin@e.es");
  assert.equal(selectBestEmail([fe("ventas@e.es", "own-domain-role"), fe("admin@e.es", "own-domain-role")])?.email, "ventas@e.es");
  assert.equal(selectBestEmail([fe("ventas@e.es", "own-domain-role"), fe("ventas@e.es", "own-domain-role"), fe("info@e.es", "own-domain-role")])?.email, "info@e.es");
});

test("contactLinks", () => {
  assert.deepEqual(contactLinks('<a href="/contacto">Contacto</a><a href="https://evil.com/contact">c</a>', "https://ejemplo.es/"), ["https://ejemplo.es/contacto"]);
  const html = '<a href="/quienes">Quiénes</a><a href="/contactanos">Contáctanos</a><a href="/legal#x">L</a><a href="/contact">C</a><a href="/aviso-legal">A</a><a href="mailto:a@b.es">contact</a>';
  assert.deepEqual(contactLinks(html, "https://www.ejemplo.es/"), [
    "https://www.ejemplo.es/contact",
    "https://www.ejemplo.es/aviso-legal",
    "https://www.ejemplo.es/legal",
  ]);
  assert.deepEqual(contactLinks('<a href="/x">Fale com contato</a>', "https://ejemplo.es/"), ["https://ejemplo.es/x"]);
});

test("pageText", () => {
  assert.equal(pageText("<style>a{}</style><script>var x=1</script><p>Hola&nbsp;<b>mundo</b></p>\n\n<!-- c --> fin"), "Hola mundo fin");
  assert.equal(pageText("<p>abcdef</p>", 3), "abc");
});

function ms(fn: () => void): number {
  const t = Date.now();
  fn();
  return Date.now() - t;
}

test("untrusted input does not blow up (regression)", () => {
  const big = "a".repeat(200_000);
  assert.ok(ms(() => extractEmails(big, "x.es")) < 500);
  assert.ok(ms(() => extractEmails(big + " at " + big, "x.es")) < 500);
  assert.ok(ms(() => extractEmails(" ".repeat(200_000) + "[at" , "x.es")) < 500);
  assert.ok(ms(() => extractEmails("[".repeat(100_000), "x.es")) < 500);
  assert.ok(ms(() => extractEmails("a@".repeat(100_000), "x.es")) < 500);
  assert.ok(ms(() => pageText("<!--".repeat(25_000))) < 500);
  assert.ok(ms(() => pageText("<script>".repeat(15_000))) < 500);
  assert.ok(ms(() => pageText("<".repeat(100_000))) < 500);
  assert.ok(ms(() => pageText("<a ".repeat(40_000))) < 500);
});
