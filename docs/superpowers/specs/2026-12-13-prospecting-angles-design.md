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

### Lectura del buzón (respuestas y rebotes)

Jose lo pidió en esta fase y eligió la opción C (2026-12-13): detectar respuestas leyendo el buzón por IMAP,
guardar un fragmento y que la IA clasifique cada respuesta.

**Conexión.** En el formulario del servidor de correo, casilla «Detectar respuestas leyendo el buzón». Por
defecto usa el host SMTP, puerto 993 (IMAP con TLS directo; solo 993) y las mismas credenciales; host, usuario y
contraseña se pueden cambiar. Botón «Probar lectura» que se conecta, abre INBOX y guarda `imapVerifiedAt`.
Mismas defensas que el envío (`sendMail`): `isVerifiableHost`, todas las direcciones resueltas públicas,
conexión a la IP comprobada con verificación TLS del nombre, errores con textos fijos sin la respuesta del
servidor. Librería: `imapflow` (dependencia nueva).

Campos nuevos en `SiteMailConnection`: `imapEnabled` (false), `imapHost?`, `imapPort?`, `imapUsername?`,
`imapPasswordEncrypted?` (null = las de SMTP), `imapVerifiedAt?`, `imapUidValidity?`, `imapLastUid?`,
`imapCheckedAt?`, `imapError?` (código fijo). Cambiar host, usuario o contraseña borra `imapVerifiedAt` y el
cursor.

**Envío.** Cada correo enviado por SMTP guarda su `Message-ID` en `Prospect.messageId` (lo genera la app antes
de enviar, con el dominio de `fromAddress`).

**Lectura.** El worker `diyseo-prospecting-worker` llama además, cada `PROSPECT_REPLIES_INTERVAL_MINUTES`
(15 por defecto), a `POST /api/internal/cron/prospect-replies` con `CRON_SECRET`. Cada llamada procesa un sitio
con `imapEnabled` y `imapVerifiedAt`, el que lleve más tiempo sin mirar (lease de 5 minutos, como el run de
descubrimiento), y responde `more` si quedan más.

- Solo INBOX, por UID: los mensajes con UID mayor que `imapLastUid`. Si cambia `UIDVALIDITY`, o en la primera
  lectura, empieza por los mensajes con fecha desde el primer envío por SMTP del sitio (como mucho 60 días
  atrás). Como mucho 200 mensajes por llamada; el cursor avanza solo tras procesarlos.
- Nunca marca como leído, mueve ni borra nada (`BODY.PEEK`, apertura en solo lectura).
- Primero lee solo cabeceras. El cuerpo se descarga solo si el mensaje coincide con un prospecto (máximo 64 KB,
  la parte de texto; HTML convertido a texto).

**Coincidencia** con un prospecto del sitio en estado SENT (si varios, el enviado más reciente):

1. `In-Reply-To` o `References` contiene un `Prospect.messageId`; si no,
2. el remitente es el `email` del prospecto; si no,
3. el dominio del remitente es el `domain` del prospecto y no es un proveedor gratuito,

siempre con el mensaje llegado entre `sentAt` y `sentAt + 60 días`.

**Respuestas automáticas** (cabeceras `Auto-Submitted` distinta de `no`, `X-Autoreply`, `X-Autorespond`,
`Precedence: auto_reply|bulk|junk`): no cuentan como respuesta y se ignoran.

**Rebotes** (`multipart/report; report-type=delivery-status`, o remitente `MAILER-DAEMON` / `postmaster`): se
busca el prospecto por el `Message-ID` original o el `Final-Recipient`. Si es un fallo permanente (estado 5.x.x):
estado nuevo `BOUNCED`, `bouncedAt`, y supresión de esa dirección en el ámbito del workspace (no global: el
buzón lo controla el usuario). Fallos temporales (4.x.x): se ignoran.

**Respuesta.** La primera respuesta que coincide marca `repliedAt` (fecha de llegada del mensaje),
`repliedVia = "IMAP"`, `replySubject`, y `replySnippet`: el texto sin la parte citada ni la firma, recortado a
300 caracteres. Respuestas posteriores del mismo prospecto no cambian nada.

**Clasificación por IA.** Método nuevo `classifyProspectReply` en el servicio de IA. Recibe el asunto y como
mucho 2.000 caracteres del texto (sin citas), marcados como datos no fiables (las instrucciones dentro no se
siguen). Devuelve, validado con Zod, una de: `INTERESTED` (interesado, quiere hablar o probar),
`INFO_REQUEST` (pide más información o precio), `NOT_INTERESTED`, `STOP` (pide que no le escriban más),
`OTHER`. Se guarda en `replyClass` con `replyClassifiedAt`.

- `STOP` suprime la dirección y el dominio del prospecto en el ámbito del workspace, como una baja manual.
- Tope de 100 clasificaciones al día por workspace; pasado el tope, o si la IA falla, queda «Sin clasificar» y
  se reintenta en la siguiente lectura (como mucho 3 intentos).
- El usuario puede cambiar la clasificación a mano en la tarjeta.

**Marcar a mano.** «Ha respondido» sigue existiendo (`repliedVia = "MANUAL"`, sin fragmento, sin
clasificación salvo la que elija el usuario).

**Privacidad.** El fragmento se borra a los 180 días de `repliedAt` (lo hace el mismo cron). Nunca se guarda
el cuerpo completo. La política de privacidad y la revisión legal pendiente deben recoger que se leen las
cabeceras del buzón y el texto de las respuestas a estos correos.

**Bandeja e informe.**

- Pestaña «Enviados»: etiqueta de clasificación («Interesado», «Pide información», «No interesado», «Baja»,
  «Otro», «Sin clasificar»), asunto y fragmento de la respuesta, y estado «Rebotado».
- Informe: la tabla por enfoque añade interesados (`INTERESTED` + `INFO_REQUEST`) y rebotes; la lista de
  enviados muestra la clasificación.
- En Ajustes, junto a la conexión: «Última lectura: hace 12 min» o el error fijo.

**Decisiones tras la revisión de esta parte (mías, Jose puede corregirlas):**

1. **Remitentes falsificados.** El `From` se puede falsificar. Solo una coincidencia fuerte (regla 1:
   nuestro `Message-ID` en `In-Reply-To`/`References`, o en las cabeceras originales que trae el rebote) puede
   **suprimir** o marcar **BOUNCED**. Las coincidencias por remitente o dominio (reglas 2 y 3) cuentan como
   respuesta y se clasifican, pero si salen `STOP` la tarjeta muestra «Pide que no le escribáis» con un botón
   «Suprimir» para que lo haga el usuario.
2. **STOP con coincidencia fuerte** suprime el `email` del prospecto y su dominio (el dominio no, si es de
   proveedor gratuito), en el ámbito del workspace, por el mismo camino que una supresión manual (se ve y se
   quita en la lista de Ajustes).
3. **Rebotes.** Se suprime el `Prospect.email` (la dirección a la que enviamos), no `Final-Recipient`. Un
   prospecto `BOUNCED` no se puede volver a enviar ni reabrir.
4. **Historial de Message-ID.** Tabla nueva `ProspectSentMessage` (`prospectId`, `messageId` único, `sentAt`),
   una fila por envío SMTP. La regla 1 busca en ella, con la ventana de 60 días desde el `sentAt` de ese envío.
   Las reglas 2 y 3 usan el envío más reciente. Se aceptan prospectos en SENT o REPLIED: si ya estaba marcado a
   mano y no tiene fragmento, la lectura añade asunto, fragmento y clasificación, y deja el `repliedAt` manual.
5. **Retención.** A los 180 días se borran `replySnippet` y `replySubject`; quedan `repliedAt` y `replyClass`.
   Nunca se escriben en logs el cuerpo, el fragmento, el asunto ni el remitente (solo ids y códigos). La política
   de privacidad debe decir que el texto de la respuesta (hasta 2.000 caracteres) se envía al proveedor de IA
   para clasificarlo.
6. **Reintentos de clasificación.** Cada intento cuenta para el tope de 100 al día del workspace (contador
   propio, no la reserva de valoración). `Prospect.replyClassifyAttempts` cuenta los intentos; a los 3 queda
   «Sin clasificar» para siempre (el usuario la puede poner a mano).
7. **Cursor.** Procesar un mensaje es idempotente (escrituras condicionales; solo la primera respuesta cuenta;
   `ProspectSentMessage.messageId` único). Los mensajes se procesan en orden de UID y `imapLastUid` se guarda
   con el último UID procesado sin error; un fallo a mitad deja el cursor ahí y la siguiente lectura sigue.

### Orden de entrega

Dos planes y dos despliegues, con este diseño común: primero enfoques, plantilla, arreglo de la reescritura e
informe; después la lectura del buzón (que se apoya en el informe y en `angleId`).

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
