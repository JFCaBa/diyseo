# Prospecting: enfoques, mejor plantilla e informe con gráficos

Fecha: 2026-12-13. Parte 2 de la captación (spec base: `2026-12-12-prospecting-design.md`).

## Por qué

La primera prueba real (SerFuncionario, 10 borradores) y el feedback de Juan muestran tres cosas:

1. Los borradores suenan a plantilla: «Hola:» con dos puntos, «Soy de…», y una llamada a la acción poco clara.
2. Un solo mensaje no basta. Para el mismo negocio hay ángulos distintos (para SerFuncionario: valor para el
   opositor, valor para la academia, «delegad la tecnología y centraos en enseñar»), y no sabemos cuál funciona.
   Hay que poder probar varios y medir.
3. El usuario quiere ver de un vistazo qué se mandó, a quién, con qué enfoque, y qué respondió: con gráficos.

Éxito: un cliente define 2 o 3 enfoques, los borradores se reparten entre ellos solos, y en unas semanas el
informe le dice qué enfoque tiene más respuestas.

## Objetivos

- **Enfoques** por sitio: hasta 3, cada uno con nombre y una indicación. Cada borrador nuevo lleva uno.
- **Reparto automático**: cada borrador nuevo recibe el enfoque activo menos usado.
- **Cambiar de enfoque** en la Bandeja al reescribir un borrador.
- **Plantilla base mejor para todos los clientes**: saludo natural, primera persona del plural en nombre del
  negocio, una llamada a la acción fácil.
- **Arreglo**: una reescritura que falla no gasta la reescritura del día ni la cuota de IA.
- **Informe con gráficos**: evolución semanal, comparación por enfoque y lista de enviados.

## No objetivos

- Leer el buzón del cliente para detectar respuestas. Las respuestas se siguen marcando a mano («Ha respondido»).
- Elegir automáticamente el enfoque ganador o dejar de usar uno. El usuario decide con los datos.
- Enviar nada sin que el usuario pulse enviar (sin cambios).
- Gráficos en el Panel del sitio: solo en el Informe de captación.
- Librerías de gráficos: SVG en línea, como `components/seo-performance-section.tsx`.

## Enfoques considerados

- **A. Enfoques definidos por cada cliente (elegido).** Cada sitio define sus enfoques; sirve para cualquier
  negocio y la comparación tiene sentido para ese negocio.
- **B. Dos estilos fijos para todos (conservador / directo).** Más simple, pero «directo» no significa lo mismo
  para una academia que para una clínica, y no recoge ángulos de contenido (opositor vs. academia).
- **C. Variantes A/B del mismo borrador (dos textos por candidato).** Dobla el coste de IA y obliga al usuario a
  elegir en cada uno; no mide nada si el usuario siempre elige el mismo.

Jose aprobó A el 2026-12-13.

## Diseño

### Modelo de datos

Modelo nuevo `ProspectAngle`:

- `id`, `siteProjectId` (cascade al borrar el sitio), `name` (1..60), `guidance` (1..600),
  `position` (0..2), `archivedAt DateTime?`, `createdAt`, `updatedAt`.
- Como mucho 3 enfoques activos (`archivedAt` null) por sitio.
- Borrar un enfoque desde Ajustes lo **archiva** (no lo borra), para que el informe siga mostrando su historial.
  Un enfoque archivado no recibe borradores nuevos y no aparece en el selector de la Bandeja.

`Prospect` gana `angleId String?` (FK a `ProspectAngle`, `onDelete: SetNull`) con índice `(siteProjectId, angleId)`.
Los prospectos ya existentes quedan con `angleId` null («Sin enfoque»).

`ProspectProfile.messageGuidance` se mantiene como indicación **común** a todos los enfoques (tono, qué evitar).
El enfoque añade **de qué va** este correo.

### Ajustes de captación

- Nueva sección «Enfoques» en el formulario del perfil, debajo de «Tono y enfoque» (que pasa a llamarse
  «Tono común»): hasta 3 filas, cada una con nombre e indicación, y botones añadir / quitar.
- Se guarda con «Guardar perfil», en la misma acción (`saveProspectProfileAction`) y la misma transacción.
  Las filas llevan su `id` si existen; una fila quitada se archiva; una nueva se crea. Cambiar el texto de un
  enfoque existente lo edita en sitio (el historial sigue contando para él).
- Sin enfoques, todo funciona como hoy (`angleId` null).
- «Rellenar desde el Brand DNA» también propone 2 o 3 enfoques (la IA de `suggestProspectQueries` devuelve
  `angles: [{name, guidance}]`, 0..3). Solo rellena la sección si está vacía, como el resto de campos de «keep()».

### Reparto

Al crear un borrador en `discover` (justo antes de la llamada de valoración de cada candidato), se elige el
enfoque activo con **menos prospectos con borrador** (`countedAt` no null) en ese sitio en los últimos 30 días;
empate, el de menor `position`. El enfoque elegido va al prompt y se guarda en `Prospect.angleId` en la misma
escritura que guarda el borrador. Un candidato descartado (no encaja) no guarda enfoque.

No hace falta bloqueo: un run por sitio a la vez (lease) y el reparto solo tiene que ser aproximado.

Importar CSV no crea borradores, así que no asigna enfoque.

### Bandeja

- Cada tarjeta muestra el enfoque como etiqueta junto al encaje («Enfoque: Academia»), o nada si es null.
- Junto a «Escribir otro borrador» hay un selector con los enfoques activos (por defecto el actual). Reescribir
  usa el enfoque elegido y lo guarda en `angleId` si el borrador nuevo se escribe bien.
- Editar el texto a mano no cambia el enfoque.
- En la pestaña «Enviados» también se ve la etiqueta.

### Plantilla base (para todos los clientes)

En `buildProspectAssessmentSystemPrompt`, reglas nuevas del borrador:

- Saludo natural de una persona real en ese idioma, seguido de lo que pida la convención del idioma
  (en español «Hola,» y nunca «Hola:»). Sin nombre si no se conoce.
- Primera persona del plural, en nombre del negocio («os escribimos desde…»), nunca «Soy de…».
- Una sola llamada a la acción, fácil: responder al correo, una llamada corta o probarlo, usando solo lo que
  diga el perfil.
- Si hay enfoque: bloque «--- ANGLE FOR THIS EMAIL ---» con nombre e indicación, y la regla «lead with this
  angle; do not mix in the other angles».

Las reglas de no inventar datos (`articleFactsRules`) y el límite de 120 palabras no cambian.

### Arreglo de la reescritura

Hoy `reserveScoring({rewrite: true})` pone `rewrittenAt = now` antes de la llamada a la IA. Si la IA falla o
devuelve el mismo texto, el usuario pierde la reescritura del día y la reserva cuenta para el tope diario.

Cambio: si la reescritura no termina guardando un borrador nuevo (fallo de IA, mismo texto, borrador ya no
editable), se devuelve `rewrittenAt` a su valor anterior con una escritura condicional
(`where: { id, rewrittenAt: now }`). Así la reserva deja de contar y el usuario puede reintentar. Fallar la
visita al sitio ya ocurre antes de reservar y no cambia.

### Informe semanal → Informe de captación

La página `/prospects/report` mantiene las cifras de los últimos 7 días y las señales comunes, y añade:

1. **Gráfico de 8 semanas**: barras agrupadas por semana (lunes a domingo, UTC) con enviados, respondidos y
   bajas. SVG en línea, sin librería, con leyenda y texto alternativo. Semanas sin datos salen a cero.
2. **Por enfoque** (mismas 8 semanas): tabla con enfoque, enviados, respondidos, % de respuesta y bajas,
   incluidos los archivados que tengan envíos y la fila «Sin enfoque» si tiene envíos. Con menos de 20 enviados
   en un enfoque, el % se muestra atenuado con la nota «pocos datos».
3. **Enviados** (mismas 8 semanas, más reciente primero, 50 por página con «Ver más»): fecha, negocio, correo,
   asunto, enfoque y estado (enviado, respondido, baja). El asunto se ve completo; el cuerpo no.

Enviados = `sentAt` en el periodo; respondidos = `repliedAt`; bajas = `unsubscribedAt`. Todo filtrado por
`workspaceId` y `siteProjectId`. El cálculo por semanas va en una función pura de `lib/prospects/` con tests.

El título del menú y de la página pasa a «Informe» («Report», «Relatório», «Rapport»), ya que no es solo
semanal.

### Idiomas

Todos los textos nuevos en en/es/pt/fr según las reglas de `lib/i18n`. Los errores nuevos de Zod o de acciones
van en `en.errors`.

## Restricciones

- Las páginas y acciones siguen el patrón actual: `requireSitePage` / `memberOrNull`, consultas con
  `workspaceId` y `siteProjectId`.
- Migración de Prisma escrita sin el `DROP INDEX` de `ProspectSuppression_global_value_key`
  (ver CLAUDE.md).
- Nada cambia en envío, supresión, límites de dominio ni cuotas, salvo el arreglo de la reescritura.
- Tests con `node:test` para: reparto (menos usado, empates, archivados fuera, sin enfoques), devolución de la
  reserva, cálculo semanal y por enfoque, guardar perfil con altas / ediciones / archivados, y el prompt
  (bloque de enfoque y reglas de saludo).

## Decisiones tomadas tras la revisión (mías, Jose puede corregirlas)

1. **Cómo cuenta el informe.** El gráfico semanal cuenta **actividad**: cada cifra va a la semana de su propia
   fecha (`sentAt`, `repliedAt`, `unsubscribedAt`). La tabla por enfoque cuenta **por cohorte**: los correos
   enviados en las 8 semanas, y de esos, cuántos tienen `repliedAt` / `unsubscribedAt` (sea cuando sea). Así el
   % nunca pasa de 100 y compara enfoques sobre los mismos envíos.
2. **El enfoque de un borrador** se fija al escribirlo; reescribir con otro enfoque lo cambia (aún no se ha
   enviado, así que no altera el historial). Editar la indicación de un enfoque lo edita en sitio y conserva su
   historial; la ayuda del formulario dice «si cambias la idea del enfoque, mejor crea uno nuevo». No se guarda
   copia del texto en cada prospecto.
3. **Reparto.** Cuenta solo prospectos con borrador guardado (`countedAt` no null, `angleId` del enfoque) en los
   últimos 30 días, y se vuelve a consultar para cada candidato (una consulta agrupada pequeña). Un fallo de IA
   o un descarte no guarda nada y no cuenta.
4. **Guardar enfoques.** El límite de 3 activos se valida sobre el resultado final del guardado (quitar uno y
   añadir otro a la vez es válido). `position` se reasigna 0..n-1 en el orden del formulario. Quitar siempre
   archiva, tenga o no prospectos.
5. **Respuestas.** `repliedAt` es el momento en que el usuario pulsa «Ha respondido» (como hoy). Si las marca
   tarde, el gráfico semanal las pone en esa semana; la tabla por cohorte no se ve afectada. Aceptado.
6. **Devolver la reescritura.** `reserveScoring` lee el `rewrittenAt` anterior dentro de su transacción y lo
   devuelve (`{ reserved: true, previousRewrittenAt }`); la devolución escribe ese valor con
   `where: { id, rewrittenAt: <el de esta reserva> }`, así no pisa otra reserva posterior.
7. **Sugerencia desde el Brand DNA.** «Vacía» = 0 filas de enfoque en el formulario (los archivados no cuentan).
8. **Título «Informe».** Se cambian solo los valores de las claves existentes (`nav.prospectsReport`,
   `prospects.report.title`), no las claves.

## Lo que decide quien lo construya

- La forma exacta del gráfico (colores dentro de la paleta actual, alto, etiquetas de ejes).
- Cómo se ve el selector de enfoque en la tarjeta.
- Si el reparto se calcula una vez por run o por candidato (debe ser por candidato o equivalente).
