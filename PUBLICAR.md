# Publicar ControlAr (GitHub Pages + Supabase, gratis y sin tarjeta)

> **Instalación actual:** la app está en **https://www.andorinas.com.ar/controlar**, que redirige a **https://controlar.andorinas.com.ar**, publicada desde el repositorio `andorinas/andorinas.github.io` (organización de GitHub **andorinas**). Esta guía queda como referencia para una instalación nueva.

## Dónde está todo (titularidad y respaldos)

| Qué | Dónde | Titulares |
|---|---|---|
| Código y publicación de la app | GitHub, organización **andorinas** → `andorinas/andorinas.github.io` | andorinaslp@gmail.com (empresa) y pablojab@gmail.com |
| Base de datos, usuarios y archivos | Supabase, organización **Andorinas** → proyecto `controlar` (São Paulo) | andorinaslp@gmail.com (empresa) y pablojab@gmail.com |
| Copias de seguridad | GitHub, repositorio **privado** `andorinas/respaldos` | los mismos dueños de la organización |
| Dirección de la app | Hosting de andorinas.com.ar (cPanel): registro DNS `controlar` (CNAME a `andorinas.github.io`) y carpeta `public_html/controlar` que redirige | quien administra el hosting de Andorinas |

* **Copia automática** todos los lunes a las 3:00 (Argentina): base de datos completa, usuarios, fotos y comprobantes. Cada semana queda en el historial, así que se puede volver a cualquier fecha. Para hacer una en el momento: `andorinas/respaldos` → Actions → *Copia de seguridad semanal* → **Run workflow**. Si falla, GitHub avisa por email. La guía para restaurar está en el README de ese repositorio.
* La copia usa dos secretos guardados en GitHub (`SUPABASE_DB_PASSWORD` y `SUPABASE_SECRET_KEY`, la clave "respaldos" de Supabase). Si se cambia la contraseña de la base o se renueva esa clave, hay que actualizarlos ahí.
* La empresa (andorinaslp@gmail.com) es dueña en las dos organizaciones; conviene que siempre haya **dos dueños**, para no perder el acceso si una cuenta queda bloqueada.
* **Dirección propia:** `controlar.andorinas.com.ar` está cargado como dominio en GitHub → `andorinas/andorinas.github.io` → Settings → Pages, con *Enforce HTTPS*. La dirección vieja `andorinas.github.io` redirige sola a la nueva. `www.andorinas.com.ar/controlar` es una carpeta del hosting (`public_html/controlar`, con un `.htaccess` y un `index.html`) que redirige a la app sin tocar el WordPress del sitio; para quitarla alcanza con borrar esa carpeta. En Supabase → Authentication → URL Configuration, la Site URL es `https://controlar.andorinas.com.ar/` y las dos direcciones figuran en Redirect URLs.
* Contraseñas: nunca se escriben en este repositorio ni en el de respaldos. Guardarlas en un gestor de contraseñas de la empresa.

Tiempo estimado: 20 minutos. Conviene crear las cuentas con un email de **Andorinas**, así la empresa queda como dueña de la app y de sus datos.

## 1. Supabase (datos y usuarios)

1. Entrá a **supabase.com** → *Start your project* → creá la cuenta (con GitHub o email).
2. *New project*:
   * **Name**: `controlar`
   * **Database password**: tocá *Generate a password* y guardala en un lugar seguro (no la vas a necesitar en la app).
   * **Region**: *South America (São Paulo)*.
   * Plan **Free** → *Create new project*. Esperá 1–2 minutos.
3. Menú izquierdo → **SQL Editor** → *New query*.
   * Abrí el archivo `supabase/instalar.sql` de esta carpeta, copiá todo y pegalo.
   * Al **final** del texto, reemplazá `TU-EMAIL@EJEMPLO.COM` por el email de quien va a administrar la app.
   * Tocá **Run**. Debe decir *Success*.
4. **Authentication → URL Configuration** (completalo después del paso 2.4, cuando tengas la dirección de GitHub Pages):
   * **Site URL**: `https://ORGANIZACION.github.io/`
   * **Redirect URLs** → *Add URL*: la misma dirección.
5. **Project Settings → API** (o *API Keys*): anotá
   * **Project URL** (`https://xxxx.supabase.co`)
   * **Publishable key** (o *anon public*). Esta clave es pública por diseño: la seguridad la dan los permisos de la base.

## 2. GitHub (la app)

1. Entrá a **github.com** → creá la cuenta. El nombre de usuario forma parte de la dirección (`USUARIO.github.io`).
2. *New repository*: nombre `ORGANIZACION.github.io` (así la app queda en la raíz de la dirección), **Public** (GitHub Pages gratis requiere repositorio público; el código no tiene datos ni claves privadas), sin README → *Create repository*.
3. En el repositorio → **Settings → Secrets and variables → Actions → pestaña Variables → New repository variable**:
   * `SUPABASE_URL` = Project URL del paso 1.5
   * `SUPABASE_ANON_KEY` = Publishable key del paso 1.5
4. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
5. Subir el código (lo hace Claude con tu autorización; Git abre el navegador para que inicies sesión en GitHub).
6. En la pestaña **Actions** se ejecuta *Publicar en GitHub Pages*: corre las pruebas, compila y publica. Al terminar, la dirección es `https://ORGANIZACION.github.io/`.

## 3. Primer ingreso

1. Abrí la dirección → **Crear cuenta** con el email que pusiste en el paso 1.3 → confirmá el email que llega.
2. Ingresá: entrás como **administrador**.
3. **Dólar BNA**: cargá la cotización del día (bna.com.ar → Cotizaciones → Billetes → Dólar U.S.A → Venta).
4. **+ Nueva obra**, presupuestos y pesos.
5. Para sumar encargados: compartiles la dirección; crean su cuenta y vos los habilitás en **Usuarios**, eligiendo sus obras.
6. En el celular: abrí la dirección y usá *Agregar a pantalla de inicio* para tenerla como app.

## Mantenimiento

* **Cambios en la app**: se publican solos al subir a la rama `main`.
* **Base activa**: Supabase gratis pausa el proyecto tras 7 días sin uso. La tarea *Mantener activa la base* (pestaña Actions) la consulta una vez por día; baja el riesgo de pausa pero no lo garantiza (el plan Pro sí la evita). GitHub desactiva tareas programadas en repositorios sin actividad por 60 días: si pasa, reactivala desde Actions. Si el proyecto llega a pausarse, se reactiva desde el panel de Supabase sin perder datos.
* **Respaldo**: *Usuarios → Descargar copia de seguridad* (al menos una vez por semana, guardarla fuera de Supabase).
* **Límites del plan gratis de Supabase** (sujetos a cambios): 500 MB de base y 1 GB de archivos. Para una constructora alcanza para años de movimientos; las fotos son lo que más ocupa.
* **Emails de Supabase** (confirmación y recuperación de contraseña): el servicio gratuito envía pocos por hora. Si hace falta más, se configura un SMTP propio en *Authentication → Emails*.
* **Contratos con firma electrónica** (migración `014_contratos.sql`, incluida en `actualizar.sql`): el cliente confirma su firma con un código que le llega por email. Para eso, en *Authentication → Emails → Templates → Magic Link* tiene que estar pegada la plantilla `supabase/emails/codigo.html` (asunto “Tu código para firmar en ControlAr”), que muestra el código `{{ .Token }}`. Sin esa plantilla el mail llega con un enlace y el cliente no puede firmar. La base sólo acepta la firma del cliente si su sesión confirmó un código en los últimos 15 minutos; lo firmado por las dos partes queda bloqueado (los cambios se hacen con adendas) y una obra con contratos firmados no se puede eliminar. Es *firma electrónica* (Ley 25.506, art. 5, y art. 288 del Código Civil y Comercial), no *firma digital* con certificado: conviene que el contrato incluya una cláusula en la que las partes aceptan firmar por este medio.
