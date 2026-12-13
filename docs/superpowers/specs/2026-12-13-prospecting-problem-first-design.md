# Captación: borradores centrados en el problema (parte 3.1)

Fecha: 2026-12-13. Origen: feedback de Juan con un correo de ejemplo de otro producto (estructura gancho, dolores numerados, solución, objeción, llamada a la acción). Es el primero de tres trabajos (1: redacción, 2: seguimiento, 3: plantilla visual), que se diseñan por separado.

## Intención

Los borradores abren presentándose y enumerando funciones. El cliente responde más cuando el correo empieza por su problema. Queremos que cada primer correo siga esta estructura para **cualquier negocio**, no solo para serfuncionario: lo genérico va en el prompt común y lo propio de cada negocio en su perfil.

## Objetivos

- Añadir dos campos al perfil de captación, editables por el usuario:
  - **Problemas que resuelves** (`painPoints`): hasta 4 líneas cortas, en el lenguaje del cliente.
  - **Objeción que hay que resolver** (`objection`): una o dos frases.
- El botón de sugerencias que ya existe los propone a partir de la oferta y el cliente ideal, igual que propone búsquedas, señales, guía y enfoques. Los valores que ya tiene el usuario se mantienen.
- El borrador (primer correo y reescrituras) sigue este orden cuando hay problemas en el perfil:
  1. Gancho: una frase con el problema, enlazada con algo concreto de la web del candidato.
  2. Los problemas (2 a 4) como lista corta en texto plano, presentados como lo que «vemos en negocios como el vuestro».
  3. La solución en un párrafo, solo con datos del perfil y del Brand DNA.
  4. La objeción resuelta, si la hay.
  5. Una sola llamada a la acción.
- Cada enfoque (A/B) decide con qué problema se abre el correo. La guía del enfoque ya llega al prompt; la regla dice que el gancho sale del enfoque cuando lo hay.

## No objetivos

- Seguimientos y plantilla HTML: son los trabajos 2 y 3.
- Cambiar el saludo, la firma, la baja o los enlaces permitidos.

## Antiobjetivos

- La IA no puede afirmar que **esa** academia tiene un problema concreto: los problemas se plantean como patrón general («vemos en…»), nunca como hecho del candidato. Siguen vigentes las reglas anti-invención.
- Nada específico de un negocio o un sector en el código ni en el prompt común.

## Restricciones

- Límite del cuerpo: de 120 a **170 palabras** (decisión mía, para que quepan los problemas; el ejemplo de Juan tiene unas 230 en HTML).
- Texto plano. La lista usa guiones o números en líneas propias.
- Si `painPoints` está vacío, el borrador sigue la forma actual. Los perfiles existentes no cambian hasta que el usuario rellene los campos.
- Límites: `painPoints` hasta 4 líneas y 600 caracteres; `objection` hasta 300 caracteres. Validación Zod en `lib/validations.ts`, textos de interfaz en en/es/pt/fr.
- Migración aditiva: dos columnas de texto con valor por defecto vacío.

## Enfoques considerados

- **A) Solo prompt:** la IA deduce los problemas de la oferta. Descartado: varían entre correos, no se controlan y rozan las reglas anti-invención.
- **B) Dos campos en el perfil, sugeridos por la IA y editables** (elegido por Jose): mismo comportamiento para cualquier negocio, el usuario controla qué se dice y encaja con los enfoques.

## Lo que queda para quien lo construya

- La redacción exacta de las reglas del prompt.
- Dónde van los campos en el formulario: junto a la guía del mensaje.
- Pruebas: el prompt con y sin problemas, la sugerencia, la validación y el guardado.

## Tras desplegar

Rellenar los dos campos de serfuncionario (con la sugerencia o a mano) y regenerar los 10 borradores para revisarlos.
