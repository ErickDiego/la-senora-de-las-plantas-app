# 🌿 La señora de las Plantas App

Aplicación web personal (compatible con PC, celular y Raspberry Pi en red local) para fotografiar tus plantas, identificarlas con **Gemini Vision**, diagnosticar su salud, evaluar toxicidad para animales domésticos/niños y llevar tu calendario de riego.

## 🚀 Cómo iniciar en macOS / PC

1. Abre una terminal en esta carpeta (o haz doble clic en `iniciar.command` en macOS):
   ```bash
   python3 server.py
   ```
2. Abre en tu navegador:
   - **En este equipo:** `http://localhost:8080`
   - **En tu celular (mismo Wi-Fi):** usa la dirección `http://<tu-ip-local>:8080` que aparece en la terminal y en la pestaña **Ajustes**.

*(No requiere instalar dependencias externas: usa solo la biblioteca estándar de Python 3).*

## ✨ Cómo activar el análisis automático con Gemini AI

1. Crea una API key gratuita en [Google AI Studio](https://aistudio.google.com/apikey).
2. En la app, ve a **Ajustes e IA**, pega tu clave, haz clic en **Guardar configuración IA** y luego en **Probar conexión**.
3. Opcionalmente también puedes definir la variable de entorno `GEMINI_API_KEY` antes de iniciar `server.py`.

> **Seguridad:** `data/config.json` y `.env` están excluidos en `.gitignore` para evitar exponer tu API key al versionar el proyecto en Git/GitHub.

## 🍓 Despliegue en Raspberry Pi (Red Local)

Como no tiene dependencias externas (solo Python 3), corre con consumo mínimo en cualquier Raspberry Pi (Zero 2W, 3, 4 o 5):

```bash
# 1. Clonar el repositorio en tu Raspberry Pi
git clone https://github.com/ErickDiego/la-senora-de-las-plantas-app.git ~/la-senora-de-las-plantas-app
cd ~/la-senora-de-las-plantas-app

# 2. Probar que inicia correctamente
python3 server.py
```

### Dejarla corriendo 24/7 con systemd
Edita `User=` y las rutas en `deploy/la-senora-de-las-plantas.service` si tu usuario no es `pi`, luego ejecuta:

```bash
sudo cp deploy/la-senora-de-las-plantas.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now la-senora-de-las-plantas.service
sudo systemctl status la-senora-de-las-plantas.service
```

Luego podrás abrir la app desde cualquier dispositivo de tu Wi-Fi entrando a `http://<IP_DE_TU_RASPBERRY>:8080` (o `http://raspberrypi.local:8080`).

## 📁 Estructura del proyecto

- `server.py` — Servidor HTTP local, almacenamiento persistente y conexión con Gemini Vision API.
- `public/` — Interfaz web responsiva (HTML, CSS, JavaScript ES Modules y manifiesto PWA).
- `data/garden.json` — Registro persistente de tus plantas, tareas de salud y bitácora.
- `data/config.example.json` — Plantilla segura de configuración (el archivo real `data/config.json` es local e ignorado por Git).
- `data/uploads/` — Fotografías subidas de tus plantas.
- `deploy/la-senora-de-las-plantas.service` — Servicio `systemd` para Raspberry Pi.
