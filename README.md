# Brote Voces

App para cantar encima de una canción y sumar varias voces tuyas, una arriba de la otra, con video o solo audio. El logo y la mascota son Brote (de `dev/brote`). El nombre "Brote Voces" es provisorio.

## Cómo abrirla

**En el celular (o cualquier lado):** https://elmpl.github.io/brote-voces/
- Android (Chrome): menú ⋮ → *Agregar a la pantalla principal* / *Instalar app*.
- iPhone (Safari): botón Compartir → *Agregar a inicio*.
Las grabaciones quedan guardadas solo en el teléfono, nunca se suben.

**En la PC, sin internet:**

doble clic en `abrir.bat` (o `python servidor.py`), y se abre en `http://localhost:8770`.
Hace falta Chrome o Edge. El navegador deja usar el micrófono y la cámara solo en localhost o https, por eso se sirve con ese mini servidor.

## Cómo se usa

1. **Canción**: subí un mp3, wav, m4a, ogg o un video (también se puede arrastrar el archivo a la página). Sin canción podés grabar a capela.
2. **Tono** ♭ ♯: sube o baja la canción de a medio tono sin cambiar la velocidad.
3. Elegí **🎥 Video** o **🎙️ Audio** y tocá **●**. Después de la cuenta regresiva arranca la pista y se graba tu voz.
4. Cuando termina, el cabezal vuelve al lugar donde empezaste: tocá ● otra vez para grabar otra voz encima mientras escuchás las anteriores.
5. Hacé clic en la línea de tiempo para empezar desde otro punto.
6. **Cortar (✂️)**: cada voz y la canción tienen un editor. Arrastrás sobre la onda para elegir una parte (con − y + hacés zoom, y podés mover los bordes de la selección) y elegís:
   - *Dejar solo la selección*: recorta el principio y el final.
   - *Borrar la selección*: ese tramo queda en silencio y el resto no se corre del tiempo. Si es una voz con video, el video tampoco aparece en esa parte.
   - *Dividir en el cursor*: parte una voz en dos, cada una con su volumen.
   - *Deshacer* y *Volver al original*: los cortes nunca borran la grabación original.
   Si recortás el principio de la canción, todas las voces se corren con ella y siguen en el tiempo.
7. **Exportar**: video final (vertical, cuadrado u horizontal, en mp4 si el navegador puede) o solo el audio (WAV).

Atajos: Espacio reproduce o pausa, R graba, Inicio vuelve al principio.

## Sin desfase

- El micrófono se graba con un AudioWorklet que sabe el número exacto de muestra del reloj de audio, así cada voz cae justo donde empezó la pista.
- Se descuenta el desfase de ida y vuelta del equipo. En **Ajustes → Desfase del micrófono** se mide:
  - *con parlantes*: la app hace sonar clics y los escucha (automático);
  - *aplaudiendo*: con auriculares (incluso bluetooth), aplaudís en cada pitido.
- El video se alinea con el audio comparando el sonido que grabó la cámara.
- Cada voz tiene un ajuste fino de ±5 ms por si hace falta.
- Usá auriculares: si no, la pista se cuela en el micrófono.

El proyecto se guarda solo en el navegador (IndexedDB). *Empezar un proyecto nuevo*, en Ajustes, lo borra.

## Archivos

- `js/engine.js`: audio, grabación, compensación de desfase y alineación del video
- `js/capture-worklet.js`: captura del micrófono muestra por muestra
- `js/pitch-worker.js`: cambio de tono (vocoder de fase)
- `js/calibrate.js`: medición del desfase
- `js/stage.js`, `js/layout.js`: mosaicos de video que aparecen a medida que suenan
- `js/timeline.js`, `js/export.js`, `js/store.js`, `js/brote.js` (Brote en pixel art, portado de `dev/brote/src/Sprite.cs`)

## Publicar cambios

`git push` actualiza la página de GitHub Pages en uno o dos minutos. Si la app instalada no se actualiza, cerrala y abrila de nuevo.
