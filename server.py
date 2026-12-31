#!/usr/bin/env python3
"""
La señora de las Plantas App — Servidor local de identificación y cuidado de plantas con Gemini Vision.
Sin dependencias externas: usa solo la biblioteca estándar de Python 3.
"""

import base64
import datetime
import json
import mimetypes
import os
import re
import socket
import ssl
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
PUBLIC_DIR = BASE_DIR / "public"
DATA_DIR = BASE_DIR / "data"
UPLOADS_DIR = DATA_DIR / "uploads"
GARDEN_FILE = DATA_DIR / "garden.json"
CONFIG_FILE = DATA_DIR / "config.json"
LOG_FILE = DATA_DIR / "server.log"

DATA_LOCK = threading.Lock()
LOG_LOCK = threading.Lock()


def write_log(line):
    ts = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    entry = f"[{ts}] {line}\n"
    sys.stderr.write(entry)
    try:
        with LOG_LOCK:
            with LOG_FILE.open("a", encoding="utf-8") as f:
                f.write(entry)
    except Exception:
        pass


def safe_int_days(val, default=4):
    """Convierte números o textos como '3-4 días' a un entero positivo seguro."""
    if isinstance(val, bool) or val is None:
        return default
    if isinstance(val, (int, float)):
        return max(1, min(90, int(round(val))))
    m = re.search(r"\d+", str(val))
    if m:
        return max(1, min(90, int(m.group(0))))
    return default
DEFAULT_PORT = int(os.environ.get("PORT", "8080"))

DEFAULT_CONFIG = {
    "apiKey": "",
    "model": "gemini-3.8-flash",
    "season": "verano",
    "household": {
        "hasCats": True,
        "hasDogs": False,
        "hasBirds": False,
        "hasRabbitsRodents": False,
        "hasReptiles": False,
        "hasKids": False,
    },
    "climateNote": "",
}

VALID_MODELS = [
    "gemini-3.8-flash",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-flash-latest",
    "gemini-3.1-pro-preview",
]


def fetch_available_models(api_key):
    """Consulta a Gemini API los modelos reales disponibles para generateContent."""
    if not api_key:
        return list(VALID_MODELS)
    url = "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100"
    req = urllib.request.Request(
        url,
        headers={"x-goog-api-key": api_key},
        method="GET",
    )
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=15, context=ctx) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    models = []
    skip_tokens = ("embedding", "imagen", "veo", "tts", "audio", "robotics", "computer-use", "deep-research")
    for m in data.get("models") or []:
        methods = m.get("supportedGenerationMethods") or []
        if "generateContent" not in methods:
            continue
        raw_name = str(m.get("name") or "")
        model_id = raw_name.replace("models/", "", 1)
        low = model_id.lower()
        if not low.startswith("gemini-"):
            continue
        if any(tok in low for tok in skip_tokens):
            continue
        models.append(model_id)

    # Priorizar modelos Gemini 3.x flash más recientes arriba
    def sort_key(name):
        if name == "gemini-3.8-flash":
            tier = 0
        elif name.startswith("gemini-3.") and "flash" in name and "image" not in name and "preview" not in name:
            tier = 1
        elif name == "gemini-flash-latest":
            tier = 2
        elif "flash" in name and "image" not in name:
            tier = 3
        elif "pro" in name and "image" not in name:
            tier = 4
        else:
            tier = 5
        return (tier, name)

    models = sorted(set(models), key=sort_key)
    return models or list(VALID_MODELS)


def ensure_dirs():
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    if not GARDEN_FILE.exists():
        GARDEN_FILE.write_text(json.dumps({"plants": []}, indent=2, ensure_ascii=False), encoding="utf-8")
    if not CONFIG_FILE.exists():
        CONFIG_FILE.write_text(json.dumps(DEFAULT_CONFIG, indent=2, ensure_ascii=False), encoding="utf-8")


def read_garden():
    with DATA_LOCK:
        try:
            data = json.loads(GARDEN_FILE.read_text(encoding="utf-8"))
            if "plants" not in data or not isinstance(data["plants"], list):
                data = {"plants": []}
            return data
        except Exception:
            return {"plants": []}


def write_garden(data):
    with DATA_LOCK:
        tmp = GARDEN_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp.replace(GARDEN_FILE)


def read_config():
    with DATA_LOCK:
        cfg = json.loads(json.dumps(DEFAULT_CONFIG))
        try:
            saved = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                cfg.update(saved)
                if isinstance(saved.get("household"), dict):
                    cfg["household"] = {**DEFAULT_CONFIG["household"], **saved["household"]}
        except Exception:
            pass
        return cfg


def write_config(cfg):
    with DATA_LOCK:
        tmp = CONFIG_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
        tmp.replace(CONFIG_FILE)


def get_effective_api_key(cfg=None):
    cfg = cfg or read_config()
    key = (cfg.get("apiKey") or "").strip()
    if not key:
        key = (os.environ.get("GEMINI_API_KEY") or "").strip()
    return key


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.settimeout(0.5)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        try:
            return socket.gethostbyname(socket.gethostname())
        except Exception:
            return "127.0.0.1"


def parse_data_url(data_url):
    """Extrae (mime_type, raw_bytes, ext) de un data URL base64."""
    if not isinstance(data_url, str):
        raise ValueError("Imagen inválida")
    match = re.match(r"^data:([a-zA-Z0-9.+/-]+);base64,(.+)$", data_url.strip(), re.DOTALL)
    if not match:
        raise ValueError("Formato de imagen base64 no reconocido")
    mime = match.group(1).lower()
    if not mime.startswith("image/"):
        mime = "image/jpeg"
    b64_data = re.sub(r"\s+", "", match.group(2))
    raw = base64.b64decode(b64_data)
    ext_map = {
        "image/jpeg": ".jpg",
        "image/jpg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
        "image/heic": ".heic",
        "image/heif": ".heif",
        "image/gif": ".gif",
    }
    ext = ext_map.get(mime, ".jpg")
    return mime, raw, ext, b64_data


def save_uploaded_images(images_data_urls, prefix="plant"):
    saved_paths = []
    for idx, item in enumerate(images_data_urls[:6]):
        if isinstance(item, str) and item.startswith("/uploads/"):
            saved_paths.append(item)
            continue
        _, raw, ext, _ = parse_data_url(item)
        filename = f"{prefix}_{uuid.uuid4().hex[:10]}_{idx + 1}{ext}"
        target = UPLOADS_DIR / filename
        target.write_bytes(raw)
        saved_paths.append(f"/uploads/{filename}")
    return saved_paths


def build_household_text(cfg):
    hh = cfg.get("household") or {}
    items = []
    if hh.get("hasCats"):
        items.append("gatos")
    if hh.get("hasDogs"):
        items.append("perros")
    if hh.get("hasBirds"):
        items.append("aves domésticas (periquitos, canarios, loros)")
    if hh.get("hasRabbitsRodents"):
        items.append("conejos y roedores (hámsters, cobayas)")
    if hh.get("hasReptiles"):
        items.append("reptiles y tortugas")
    if hh.get("hasKids"):
        items.append("niños pequeños")
    if not items:
        return "Sin mascotas específicas seleccionadas (incluir igualmente la evaluación completa para todos los animales domésticos: gatos, perros, aves, conejos/roedores y reptiles)."
    return "En el hogar conviven: " + ", ".join(items) + ". Prioriza advertencias prácticas, ubicación segura y fertilizantes aptos para ellos."


def extract_json_object(text):
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text)
        text = re.sub(r"\s*```$", "", text)
    parsed = None
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            parsed = json.loads(text[start : end + 1])
        else:
            raise
    if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
        return parsed[0]
    if not isinstance(parsed, dict):
        raise ValueError("Gemini no devolvió un objeto JSON válido.")
    return parsed


def _single_gemini_call(api_key, model, prompt_text, images_b64):
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{urllib.parse.quote(model)}:generateContent"
    parts = [{"text": prompt_text}]
    for mime, b64 in images_b64:
        parts.append({"inline_data": {"mime_type": mime, "data": b64}})

    payload = {
        "contents": [{"parts": parts}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.25,
        },
    }

    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=75, context=ctx) as resp:
        body = json.loads(resp.read().decode("utf-8"))

    candidates = body.get("candidates") or []
    if not candidates:
        raise RuntimeError("Gemini no devolvió respuesta. Intenta con una foto más clara.")

    text_parts = []
    for part in candidates[0].get("content", {}).get("parts", []):
        if "text" in part:
            text_parts.append(part["text"])
    raw_text = "\n".join(text_parts).strip()
    if not raw_text:
        raise RuntimeError("La respuesta de Gemini vino vacía.")
    return extract_json_object(raw_text)


def call_gemini_api(api_key, model, prompt_text, images_b64, allow_fallback=True):
    """Llama a Gemini Vision con respaldo automático si hay 503/429/404 por alta demanda."""
    candidates_models = [model]
    if allow_fallback:
        for fb in ("gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.8-flash", "gemini-flash-latest"):
            if fb not in candidates_models:
                candidates_models.append(fb)

    last_err = None
    for idx, m in enumerate(candidates_models):
        try:
            res = _single_gemini_call(api_key, m, prompt_text, images_b64)
            if isinstance(res, dict):
                res["_usedModel"] = m
            if idx > 0:
                write_log(f"Gemini fallback exitoso usando modelo {m} (original {model})")
            return res
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="replace")
            try:
                err_json = json.loads(err_body)
                msg = err_json.get("error", {}).get("message", err_body)
            except Exception:
                msg = err_body
            last_err = f"Error de Gemini API ({e.code}): {msg}"
            write_log(f"Gemini HTTP {e.code} en modelo {m}: {msg[:200]}")
            if e.code in (503, 429, 404) and allow_fallback and idx < len(candidates_models) - 1:
                continue
            raise RuntimeError(last_err)
        except urllib.error.URLError as e:
            last_err = f"No se pudo conectar con Gemini API: {e.reason}"
            write_log(f"Gemini URLError en modelo {m}: {e.reason}")
            raise RuntimeError(last_err)

    raise RuntimeError(last_err or "No se pudo completar el análisis con Gemini.")


def build_plant_analysis_prompt(context_info, cfg):
    season = context_info.get("season") or cfg.get("season") or "verano"
    location = context_info.get("location") or "No especificada (infiérela si se aprecia en las fotos)"
    notes = context_info.get("notes") or "Ninguna"
    household = build_household_text(cfg)

    return f"""Eres un botánico y especialista en jardinería doméstica experto en identificar plantas por fotografía y diagnosticar su estado de salud.
Analiza con sumo cuidado TODAS las fotos adjuntas y responde EXCLUSIVAMENTE con un objeto JSON válido en español (sin markdown ni texto extra).

Contexto del usuario:
- Ubicación: {location}
- Estación actual: {season}
- Hogar y seguridad: {household}
- Notas del usuario: {notes}

Devuelve un JSON con exactamente esta estructura:
{{
  "commonName": "Nombre común principal en español (ej. Potus, Monstera, Planta del dinero)",
  "otherNames": ["Otros nombres comunes frecuentes"],
  "scientificName": "Nombre científico exacto (Género especie)",
  "confidence": "Alta | Media | Baja",
  "location": "Ubicación sugerida o detectada (ej. Interior luminoso, Balcón semisombra)",
  "sunlight": {{
    "level": "Sol directo | Luz indirecta abundante | Semisombra luminosa | Sombra clara",
    "directSun": "Cuántas horas de sol directo tolera y en qué horario",
    "details": "Recomendación práctica clara basada en lo que se ve en la foto"
  }},
  "watering": {{
    "summerDays": 3,
    "winterDays": 8,
    "amount": "Cantidad aproximada y técnica de riego (drenaje, plato, etc.)",
    "frequencySummary": "Resumen corto (ej. Cada 2–4 días en verano · Cada 7–10 días en invierno)",
    "checkMethod": "Cómo comprobar manualmente cuándo toca regar (ej. prueba del dedo 2-3 cm, peso maceta)",
    "specialNote": "Observación útil según la maceta, sustrato o temporada actual"
  }},
  "care": {{
    "soil": "Mezcla de sustrato recomendada y comentario sobre el sustrato visible si se aprecia",
    "humidity": "Nivel de humedad ambiental ideal y si conviene pulverizar",
    "temperature": "Rango ideal en °C y sensibilidad a heladas o corrientes",
    "fertilizer": "Frecuencia y tipo de abono recomendado (considerando mascotas si hay)",
    "pruning": "Consejos de poda, limpieza y cómo reproducirla"
  }},
  "health": {{
    "status": "bueno | atencion | critico",
    "statusLabel": "Etiqueta corta (ej. Bueno · Crecimiento activo, Atención · Posible estrés hídrico)",
    "summary": "Diagnóstico visual detallado basado específicamente en lo que muestran las fotos (hojas, tallos, manchas, plagas, tierra, maceta)",
    "tasks": [
      {{
        "text": "Acción concreta y práctica para mejorar o mantener la planta",
        "priority": "alta | media | baja"
      }}
    ]
  }},
  "safety": {{
    "level": "segura | precaucion | toxica",
    "cats": "No tóxica | Precaución leve | Tóxica | Muy tóxica",
    "dogs": "No tóxica | Precaución leve | Tóxica | Muy tóxica",
    "birds": "No tóxica | Precaución | Tóxica",
    "rabbitsRodents": "No tóxica | Precaución | Tóxica",
    "reptiles": "No tóxica | Precaución | Tóxica",
    "kids": "No tóxica | Precaución leve | Tóxica",
    "toxicParts": "Partes de riesgo (ej. 'Ninguna', 'Hojas y savia con oxalatos de calcio', 'Bulbo y semillas')",
    "symptoms": "Síntomas posibles si una mascota la muerde o ingiere (o 'Sin toxicidad conocida; solo posible malestar digestivo leve por fibra')",
    "summary": "Explicación clara de seguridad para animales domésticos basada en fuentes veterinarias reconocidas (como ASPCA)",
    "precaution": "Consejo práctico para convivir con mascotas (altura/ubicación, evitar pesticidas o abonos químicos)"
  }}
}}

Reglas importantes:
1. summerDays y winterDays deben ser números enteros positivos (ej. 3, 7, 14).
2. Sé muy específico con lo que REALMENTE observas en las fotografías (no inventes plagas si la planta se ve sana, pero sí señala hojas secas, polvo, manchas, mordiscos, sustrato muy seco/húmedo o maceta pequeña si los ves).
3. Incluye entre 2 y 5 tareas prácticas en health.tasks.
4. Si la seguridad para gatos/perros tiene matices, sé riguroso y preventivo."""


def build_rediagnosis_prompt(plant, notes, cfg):
    household = build_household_text(cfg)
    return f"""Eres un especialista en salud vegetal. El usuario sube foto(s) actualizadas de su planta ya registrada para un nuevo chequeo de salud.
Responde EXCLUSIVAMENTE con un objeto JSON válido en español.

Planta registrada:
- Nombre: {plant.get('commonName')} ({plant.get('scientificName')})
- Ubicación: {plant.get('location')}
- Estado anterior: {plant.get('health', {}).get('statusLabel')} — {plant.get('health', {}).get('summary')}
- Hogar: {household}
- Comentario del usuario sobre esta foto: {notes or 'Sin comentarios adicionales'}

Devuelve exactamente esta estructura JSON:
{{
  "status": "bueno | atencion | critico",
  "statusLabel": "Etiqueta corta del estado actual",
  "summary": "Diagnóstico detallado de lo observado en la nueva foto (hojas amarillas, hongos, plagas, falta o exceso de agua, nuevos brotes, etc.)",
  "wateringAdjustmentNote": "Sugerencia breve de si conviene espaciar, aumentar o mantener el riego actual",
  "tasks": [
    {{
      "text": "Acción concreta recomendada ahora",
      "priority": "alta | media | baja"
    }}
  ]
}}"""


def get_demo_analysis(context_info):
    loc = context_info.get("location") or "Interior con luz indirecta"
    return {
        "isDemo": True,
        "commonName": "Potus / Teléfono (Ejemplo Demo)",
        "otherNames": ["Pothos", "Hiedra del diablo", "Julieta"],
        "scientificName": "Epipremnum aureum",
        "confidence": "Modo Demostración",
        "location": loc,
        "sunlight": {
            "level": "Luz indirecta brillante a media",
            "directSun": "Evitar sol directo fuerte; tolera luz filtrada suave.",
            "details": "Este es un resultado de demostración para que pruebes el flujo completo. Configura tu API key gratuita de Gemini en Ajustes para analizar tus fotos reales con IA.",
        },
        "watering": {
            "summerDays": 5,
            "winterDays": 10,
            "amount": "Riego moderado hasta humedecer parejo el sustrato y que drene el exceso.",
            "frequencySummary": "Cada 4–6 días en verano · Cada 8–12 días en invierno",
            "checkMethod": "Introduce el dedo 3–4 cm en el sustrato; riega cuando esté seco en la mitad superior.",
            "specialNote": "Prefiere quedarse ligeramente seca antes que encharcada.",
        },
        "care": {
            "soil": "Sustrato aireado para plantas de interior con perlita o corteza fina.",
            "humidity": "Media (45–65%). Tolera humedad doméstica normal.",
            "temperature": "Ideal entre 18 °C y 28 °C. Evitar corrientes frías bajo 12 °C.",
            "fertilizer": "Una vez al mes en primavera y verano con abono líquido para plantas verdes.",
            "pruning": "Recorta guías largas por debajo de un nudo y enraíza los esquejes en agua.",
        },
        "health": {
            "status": "bueno",
            "statusLabel": "Modo Demo · Configura tu API Key",
            "summary": "Ficha de ejemplo cargada en modo demostración. Al pegar tu clave gratuita de Google AI Studio en Ajustes, el diagnóstico analizará las hojas, tallos y plagas reales de tu fotografía.",
            "tasks": [
                {"text": "Configurar tu Gemini API key gratuita en la pestaña Ajustes.", "priority": "alta"},
                {"text": "Comprobar humedad del sustrato antes del próximo riego.", "priority": "media"},
            ],
        },
        "safety": {
            "level": "toxica",
            "cats": "Tóxica",
            "dogs": "Tóxica",
            "birds": "Tóxica",
            "rabbitsRodents": "Tóxica",
            "reptiles": "Tóxica",
            "kids": "Precaución",
            "toxicParts": "Todas las partes (hojas, tallos y savia contienen cristales insolubles de oxalato de calcio).",
            "symptoms": "Irritación oral intensa, babeo excesivo, dificultad para tragar y vómitos si un animal doméstico la mastica.",
            "summary": "El potus real (Epipremnum aureum) es tóxico para gatos, perros, aves, conejos, roedores y reptiles por sus oxalatos de calcio.",
            "precaution": "Colocar siempre en maceta colgante o repisa alta fuera del alcance de animales domésticos y recoger hojas caídas.",
        },
    }


def normalize_plant_payload(raw, cfg):
    now_iso = datetime.datetime.now().replace(microsecond=0).isoformat()
    watering = raw.get("watering") or {}
    summer_days = safe_int_days(watering.get("summerDays"), 4)
    winter_days = safe_int_days(watering.get("winterDays"), 9)
    season = (cfg.get("season") or "verano").lower()
    default_days = summer_days if season in ("verano", "primavera") else winter_days
    custom_days = safe_int_days(watering.get("customDays"), default_days)

    health = raw.get("health") or {}
    raw_tasks = health.get("tasks") or []
    tasks = []
    for idx, t in enumerate(raw_tasks):
        if isinstance(t, str):
            tasks.append({"id": f"task-{uuid.uuid4().hex[:6]}", "text": t, "priority": "media", "done": False})
        elif isinstance(t, dict) and t.get("text"):
            tasks.append({
                "id": t.get("id") or f"task-{uuid.uuid4().hex[:6]}-{idx}",
                "text": str(t["text"]),
                "priority": t.get("priority") if t.get("priority") in ("alta", "media", "baja") else "media",
                "done": bool(t.get("done", False)),
            })

    common = str(raw.get("commonName") or "Planta sin nombre").strip()
    nickname = str(raw.get("nickname") or common).strip()
    photos = raw.get("photos") or []
    saved_photos = save_uploaded_images(photos, prefix="plant") if photos else []

    plant_id = raw.get("id") or f"plant-{uuid.uuid4().hex[:8]}"
    last_watered = watering.get("lastWatered") or now_iso

    return {
        "id": plant_id,
        "nickname": nickname,
        "commonName": common,
        "otherNames": raw.get("otherNames") if isinstance(raw.get("otherNames"), list) else [],
        "scientificName": str(raw.get("scientificName") or "").strip(),
        "confidence": str(raw.get("confidence") or "Manual"),
        "location": str(raw.get("location") or "Interior").strip(),
        "photos": saved_photos,
        "createdAt": raw.get("createdAt") or now_iso,
        "watering": {
            "summerDays": summer_days,
            "winterDays": winter_days,
            "customDays": custom_days,
            "amount": str(watering.get("amount") or "Riego moderado con buen drenaje."),
            "frequencySummary": str(watering.get("frequencySummary") or f"Cada {summer_days} días en verano · Cada {winter_days} días en invierno"),
            "checkMethod": str(watering.get("checkMethod") or "Comprobar los primeros 2–3 cm de sustrato con el dedo."),
            "specialNote": str(watering.get("specialNote") or ""),
            "lastWatered": last_watered,
        },
        "sunlight": {
            "level": str((raw.get("sunlight") or {}).get("level") or "Luz indirecta"),
            "directSun": str((raw.get("sunlight") or {}).get("directSun") or "Evitar sol fuerte de mediodía."),
            "details": str((raw.get("sunlight") or {}).get("details") or ""),
        },
        "care": {
            "soil": str((raw.get("care") or {}).get("soil") or "Sustrato universal con perlita."),
            "humidity": str((raw.get("care") or {}).get("humidity") or "Moderada (40–60%)."),
            "temperature": str((raw.get("care") or {}).get("temperature") or "15 °C a 25 °C."),
            "fertilizer": str((raw.get("care") or {}).get("fertilizer") or "Abono suave en primavera y verano."),
            "pruning": str((raw.get("care") or {}).get("pruning") or "Retirar hojas secas regularmente."),
        },
        "health": {
            "status": health.get("status") if health.get("status") in ("bueno", "atencion", "critico") else "bueno",
            "statusLabel": str(health.get("statusLabel") or "Saludable"),
            "summary": str(health.get("summary") or "Sin anomalías registradas."),
            "lastChecked": health.get("lastChecked") or now_iso,
            "tasks": tasks,
        },
        "safety": {
            "level": (raw.get("safety") or {}).get("level") if (raw.get("safety") or {}).get("level") in ("segura", "precaucion", "toxica") else "precaucion",
            "cats": str((raw.get("safety") or {}).get("cats") or "Verificar"),
            "dogs": str((raw.get("safety") or {}).get("dogs") or "Verificar"),
            "birds": str((raw.get("safety") or {}).get("birds") or "Verificar"),
            "rabbitsRodents": str((raw.get("safety") or {}).get("rabbitsRodents") or "Verificar"),
            "reptiles": str((raw.get("safety") or {}).get("reptiles") or "Verificar"),
            "kids": str((raw.get("safety") or {}).get("kids") or "Verificar"),
            "toxicParts": str((raw.get("safety") or {}).get("toxicParts") or ""),
            "symptoms": str((raw.get("safety") or {}).get("symptoms") or ""),
            "summary": str((raw.get("safety") or {}).get("summary") or ""),
            "precaution": str((raw.get("safety") or {}).get("precaution") or ""),
        },
        "notes": str(raw.get("notes") or ""),
        "logs": raw.get("logs") if isinstance(raw.get("logs"), list) and raw.get("logs") else [
            {
                "id": f"log-{uuid.uuid4().hex[:6]}",
                "type": "diagnostico",
                "date": now_iso,
                "note": "Planta añadida a Mi Jardín.",
            }
        ],
    }


def generate_ics_calendar(garden, cfg):
    """Genera un archivo .ics compatible con Apple Calendar y Google Calendar."""
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//La senora de las Plantas App//Recordatorios de Riego//ES",
        "CALSCALE:GREGORIAN",
        "X-WR-CALNAME:La señora de las Plantas App - Riegos",
    ]
    now_stamp = datetime.datetime.utcnow().strftime("%Y%m%dT%H%M%SZ")
    season = (cfg.get("season") or "verano").lower()

    for plant in garden.get("plants", []):
        w = plant.get("watering") or {}
        interval = int(w.get("customDays") or (w.get("summerDays") if season in ("verano", "primavera") else w.get("winterDays")) or 4)
        last_str = w.get("lastWatered") or datetime.datetime.now().isoformat()
        try:
            last_dt = datetime.datetime.fromisoformat(last_str.replace("Z", ""))
        except Exception:
            last_dt = datetime.datetime.now()
        next_dt = last_dt + datetime.timedelta(days=interval)
        if next_dt.date() < datetime.date.today():
            next_dt = datetime.datetime.now()

        date_str = next_dt.strftime("%Y%m%d")
        name = plant.get("nickname") or plant.get("commonName") or "Planta"
        desc = f"Planta: {plant.get('commonName', '')} ({plant.get('scientificName', '')})\\nUbicación: {plant.get('location', '')}\\nCómo comprobar: {w.get('checkMethod', '')}\\nCantidad: {w.get('amount', '')}"
        uid = f"{plant.get('id', uuid.uuid4().hex)}@lasenoradelasplantas.local"

        lines.extend([
            "BEGIN:VEVENT",
            f"UID:{uid}",
            f"DTSTAMP:{now_stamp}",
            f"DTSTART;VALUE=DATE:{date_str}",
            f"RRULE:FREQ=DAILY;INTERVAL={max(1, interval)};COUNT=12",
            f"SUMMARY:💧 Regar {name}",
            f"DESCRIPTION:{desc}",
            "END:VEVENT",
        ])

    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


class GardenHandler(BaseHTTPRequestHandler):
    server_version = "LaSenoraDeLasPlantasApp/1.0"

    def log_message(self, format, *args):
        write_log(f"{self.address_string()} - {format % args}")

    def send_json(self, data, status=200):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def send_error_json(self, message, status=400):
        self.send_json({"error": message}, status=status)

    def read_json_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 35 * 1024 * 1024:
            raise ValueError("La solicitud supera el límite de 35 MB (reduce el número o tamaño de las fotos).")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def serve_file(self, file_path):
        if not file_path.exists() or not file_path.is_file():
            self.send_error_json("Archivo no encontrado", 404)
            return
        mime, _ = mimetypes.guess_type(str(file_path))
        if not mime:
            mime = "application/octet-stream"
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime + ("; charset=utf-8" if mime.startswith(("text/", "application/javascript", "application/json")) else ""))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        # API routes
        if path == "/api/health":
            self.send_json({"ok": True, "time": datetime.datetime.now().isoformat()})
            return

        if path == "/api/config":
            cfg = read_config()
            eff_key = get_effective_api_key(cfg)
            masked = ("••••" + eff_key[-4:]) if len(eff_key) >= 4 else ""
            self.send_json({
                "hasApiKey": bool(eff_key),
                "apiKeyMasked": masked,
                "apiKeySource": "config" if cfg.get("apiKey") else ("env" if eff_key else "none"),
                "model": cfg.get("model", "gemini-3.8-flash"),
                "validModels": VALID_MODELS,
                "season": cfg.get("season", "verano"),
                "household": cfg.get("household", DEFAULT_CONFIG["household"]),
                "climateNote": cfg.get("climateNote", ""),
                "localUrl": f"http://{get_local_ip()}:{self.server.server_port}",
            })
            return

        if path == "/api/models":
            cfg = read_config()
            eff_key = get_effective_api_key(cfg)
            if not eff_key:
                self.send_json({"models": list(VALID_MODELS), "live": False})
                return
            try:
                live_models = fetch_available_models(eff_key)
                self.send_json({"models": live_models, "live": True})
            except Exception as e:
                self.send_json({"models": list(VALID_MODELS), "live": False, "warning": str(e)})
            return

        if path == "/api/plants":
            garden = read_garden()
            self.send_json(garden)
            return

        if path.startswith("/api/plants/"):
            plant_id = path.split("/")[3]
            garden = read_garden()
            plant = next((p for p in garden["plants"] if p["id"] == plant_id), None)
            if not plant:
                self.send_error_json("Planta no encontrada", 404)
                return
            self.send_json(plant)
            return

        if path == "/api/calendar.ics":
            garden = read_garden()
            cfg = read_config()
            ics_text = generate_ics_calendar(garden, cfg).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/calendar; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="la-senora-de-las-plantas-riegos.ics"')
            self.send_header("Content-Length", str(len(ics_text)))
            self.end_headers()
            self.wfile.write(ics_text)
            return

        # Uploads
        if path.startswith("/uploads/"):
            rel = path[len("/uploads/"):]
            safe_name = os.path.basename(urllib.parse.unquote(rel))
            target = (UPLOADS_DIR / safe_name).resolve()
            if not str(target).startswith(str(UPLOADS_DIR.resolve())):
                self.send_error_json("Ruta no permitida", 403)
                return
            self.serve_file(target)
            return

        # Public static files
        if path == "/" or path == "":
            self.serve_file(PUBLIC_DIR / "index.html")
            return

        rel = path.lstrip("/")
        target = (PUBLIC_DIR / rel).resolve()
        if str(target).startswith(str(PUBLIC_DIR.resolve())) and target.exists() and target.is_file():
            self.serve_file(target)
            return

        # Fallback SPA
        self.serve_file(PUBLIC_DIR / "index.html")

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self.read_json_body()
        except Exception as e:
            self.send_error_json(str(e), 400)
            return

        # Update config
        if path == "/api/config":
            cfg = read_config()
            if "apiKey" in body and body["apiKey"] is not None:
                key_val = str(body["apiKey"]).strip()
                if key_val == "__CLEAR__":
                    cfg["apiKey"] = ""
                elif key_val != "":
                    cfg["apiKey"] = key_val
            if "model" in body and isinstance(body["model"], str):
                m_val = body["model"].strip()
                if re.match(r"^[a-zA-Z0-9._-]{3,80}$", m_val):
                    cfg["model"] = m_val
            if "season" in body and body["season"] in ("verano", "otono", "invierno", "primavera"):
                cfg["season"] = body["season"]
            if isinstance(body.get("household"), dict):
                cfg["household"] = {
                    "hasCats": bool(body["household"].get("hasCats")),
                    "hasDogs": bool(body["household"].get("hasDogs")),
                    "hasBirds": bool(body["household"].get("hasBirds")),
                    "hasRabbitsRodents": bool(body["household"].get("hasRabbitsRodents")),
                    "hasReptiles": bool(body["household"].get("hasReptiles")),
                    "hasKids": bool(body["household"].get("hasKids")),
                }
            if "climateNote" in body:
                cfg["climateNote"] = str(body["climateNote"] or "").strip()
            write_config(cfg)
            eff_key = get_effective_api_key(cfg)
            self.send_json({
                "ok": True,
                "hasApiKey": bool(eff_key),
                "apiKeyMasked": ("••••" + eff_key[-4:]) if len(eff_key) >= 4 else "",
                "model": cfg["model"],
                "season": cfg["season"],
                "household": cfg["household"],
                "climateNote": cfg["climateNote"],
            })
            return

        # Test Gemini API key
        if path == "/api/test-key":
            cfg = read_config()
            test_key = str(body.get("apiKey") or "").strip() or get_effective_api_key(cfg)
            model = body.get("model") or cfg.get("model") or "gemini-3.8-flash"
            if not test_key:
                self.send_error_json("No hay API key configurada para probar.", 400)
                return
            try:
                res = call_gemini_api(
                    test_key,
                    model,
                    'Responde únicamente con este JSON: {"ok": true, "message": "Conexión exitosa con Gemini"}',
                    [],
                    allow_fallback=False,
                )
                self.send_json({"ok": True, "model": model, "reply": res})
            except Exception as e:
                self.send_error_json(str(e), 400)
            return

        # Analyze new plant photos with Gemini Vision
        if path == "/api/analyze":
            cfg = read_config()
            images = body.get("images") or []
            demo = bool(body.get("demo"))
            context_info = {
                "location": body.get("location", ""),
                "season": body.get("season", cfg.get("season", "verano")),
                "notes": body.get("notes", ""),
            }

            if demo:
                self.send_json(get_demo_analysis(context_info))
                return

            if not images:
                self.send_error_json("Adjunta al menos una fotografía de tu planta.", 400)
                return

            api_key = get_effective_api_key(cfg)
            if not api_key:
                self.send_error_json("NO_API_KEY", 401)
                return

            try:
                parsed_imgs = []
                for img in images[:4]:
                    mime, _, _, b64 = parse_data_url(img)
                    parsed_imgs.append((mime, b64))
                prompt = build_plant_analysis_prompt(context_info, cfg)
                model = cfg.get("model") or "gemini-3.8-flash"
                result = call_gemini_api(api_key, model, prompt, parsed_imgs)
                auto_save = bool(body.get("autoSave", False))
                if auto_save:
                    to_save = dict(result)
                    to_save["photos"] = images[:4]
                    if context_info.get("location"):
                        to_save["location"] = context_info["location"]
                    if context_info.get("notes"):
                        to_save["notes"] = context_info["notes"]
                    saved_plant = normalize_plant_payload(to_save, cfg)
                    garden = read_garden()
                    garden["plants"].insert(0, saved_plant)
                    write_garden(garden)
                    write_log(f"Planta guardada automáticamente tras análisis: {saved_plant['id']} ({saved_plant['commonName']})")
                    result["savedPlant"] = saved_plant
                self.send_json(result)
            except Exception as e:
                write_log(f"Error en /api/analyze: {e}")
                self.send_error_json(str(e), 500)
            return

        # Create plant in garden
        if path == "/api/plants":
            cfg = read_config()
            try:
                new_plant = normalize_plant_payload(body, cfg)
            except Exception as e:
                write_log(f"Error en POST /api/plants: {e}")
                self.send_error_json(f"Error guardando la planta: {e}", 400)
                return
            garden = read_garden()
            garden["plants"].insert(0, new_plant)
            write_garden(garden)
            write_log(f"Planta guardada manualmente: {new_plant['id']} ({new_plant['commonName']})")
            self.send_json(new_plant, status=201)
            return

        # Actions on existing plant: /api/plants/<id>/<action>
        parts = path.strip("/").split("/")
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "plants":
            plant_id, action = parts[2], parts[3]
            garden = read_garden()
            plant = next((p for p in garden["plants"] if p["id"] == plant_id), None)
            if not plant:
                self.send_error_json("Planta no encontrada", 404)
                return

            now_iso = datetime.datetime.now().replace(microsecond=0).isoformat()

            if action == "water":
                watered_at = body.get("date") or now_iso
                note = str(body.get("note") or "Riego registrado.").strip()
                plant.setdefault("watering", {})["lastWatered"] = watered_at
                plant.setdefault("logs", []).insert(0, {
                    "id": f"log-{uuid.uuid4().hex[:6]}",
                    "type": "riego",
                    "date": watered_at,
                    "note": note,
                })
                write_garden(garden)
                self.send_json(plant)
                return

            if action == "log":
                log_type = body.get("type") if body.get("type") in ("riego", "poda", "fertilizacion", "limpieza", "diagnostico", "nota") else "nota"
                note = str(body.get("note") or "").strip()
                if not note:
                    self.send_error_json("Escribe una nota para la bitácora.", 400)
                    return
                entry = {
                    "id": f"log-{uuid.uuid4().hex[:6]}",
                    "type": log_type,
                    "date": now_iso,
                    "note": note,
                }
                plant.setdefault("logs", []).insert(0, entry)
                if log_type == "riego":
                    plant.setdefault("watering", {})["lastWatered"] = now_iso
                write_garden(garden)
                self.send_json(plant)
                return

            if action == "photos":
                images = body.get("images") or []
                if not images:
                    self.send_error_json("No se recibieron fotos.", 400)
                    return
                saved = save_uploaded_images(images, prefix=plant_id)
                plant.setdefault("photos", [])
                plant["photos"] = saved + plant["photos"]
                plant.setdefault("logs", []).insert(0, {
                    "id": f"log-{uuid.uuid4().hex[:6]}",
                    "type": "nota",
                    "date": now_iso,
                    "note": f"Se añadieron {len(saved)} foto(s) de seguimiento.",
                })
                write_garden(garden)
                self.send_json(plant)
                return

            if action == "diagnose":
                cfg = read_config()
                images = body.get("images") or []
                notes = str(body.get("notes") or "").strip()
                if not images:
                    self.send_error_json("Sube al menos una foto para el nuevo diagnóstico.", 400)
                    return
                api_key = get_effective_api_key(cfg)
                if not api_key:
                    self.send_error_json("NO_API_KEY", 401)
                    return
                try:
                    parsed_imgs = []
                    for img in images[:4]:
                        mime, _, _, b64 = parse_data_url(img)
                        parsed_imgs.append((mime, b64))
                    prompt = build_rediagnosis_prompt(plant, notes, cfg)
                    model = cfg.get("model") or "gemini-3.8-flash"
                    diag = call_gemini_api(api_key, model, prompt, parsed_imgs)
                except Exception as e:
                    self.send_error_json(str(e), 500)
                    return

                saved = save_uploaded_images(images, prefix=f"{plant_id}_diag")
                plant["photos"] = saved + plant.get("photos", [])
                new_tasks = []
                for t in diag.get("tasks") or []:
                    text = t.get("text") if isinstance(t, dict) else str(t)
                    prio = t.get("priority", "media") if isinstance(t, dict) else "media"
                    if text:
                        new_tasks.append({
                            "id": f"task-{uuid.uuid4().hex[:6]}",
                            "text": text,
                            "priority": prio if prio in ("alta", "media", "baja") else "media",
                            "done": False,
                        })

                plant["health"] = {
                    "status": diag.get("status") if diag.get("status") in ("bueno", "atencion", "critico") else "atencion",
                    "statusLabel": str(diag.get("statusLabel") or "Chequeo actualizado"),
                    "summary": str(diag.get("summary") or ""),
                    "lastChecked": now_iso,
                    "tasks": new_tasks,
                }
                extra_water = diag.get("wateringAdjustmentNote")
                if extra_water:
                    plant.setdefault("watering", {})["specialNote"] = str(extra_water)

                plant.setdefault("logs", []).insert(0, {
                    "id": f"log-{uuid.uuid4().hex[:6]}",
                    "type": "diagnostico",
                    "date": now_iso,
                    "note": f"Chequeo con IA ({plant['health']['statusLabel']}): {plant['health']['summary'][:240]}",
                })
                write_garden(garden)
                self.send_json(plant)
                return

        self.send_error_json("Endpoint no encontrado", 404)

    def do_PUT(self):
        parsed = urllib.parse.urlparse(self.path)
        parts = parsed.path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "plants":
            plant_id = parts[2]
            try:
                body = self.read_json_body()
            except Exception as e:
                self.send_error_json(str(e), 400)
                return

            garden = read_garden()
            idx = next((i for i, p in enumerate(garden["plants"]) if p["id"] == plant_id), None)
            if idx is None:
                self.send_error_json("Planta no encontrada", 404)
                return

            plant = garden["plants"][idx]
            # Allowed updates
            for field in ("nickname", "commonName", "scientificName", "location", "notes"):
                if field in body:
                    plant[field] = str(body[field] or "").strip()

            if isinstance(body.get("watering"), dict):
                w = plant.setdefault("watering", {})
                for k in ("summerDays", "winterDays", "customDays"):
                    if k in body["watering"]:
                        w[k] = max(1, int(body["watering"][k]))
                for k in ("amount", "frequencySummary", "checkMethod", "specialNote", "lastWatered"):
                    if k in body["watering"]:
                        w[k] = str(body["watering"][k] or "")

            if isinstance(body.get("health"), dict):
                h = plant.setdefault("health", {})
                if "tasks" in body["health"] and isinstance(body["health"]["tasks"], list):
                    h["tasks"] = body["health"]["tasks"]
                if "status" in body["health"] and body["health"]["status"] in ("bueno", "atencion", "critico"):
                    h["status"] = body["health"]["status"]
                if "statusLabel" in body["health"]:
                    h["statusLabel"] = str(body["health"]["statusLabel"])

            if isinstance(body.get("photos"), list):
                plant["photos"] = body["photos"]

            garden["plants"][idx] = plant
            write_garden(garden)
            self.send_json(plant)
            return

        self.send_error_json("Endpoint no encontrado", 404)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        parts = parsed.path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "plants":
            plant_id = parts[2]
            garden = read_garden()
            before = len(garden["plants"])
            garden["plants"] = [p for p in garden["plants"] if p["id"] != plant_id]
            if len(garden["plants"]) == before:
                self.send_error_json("Planta no encontrada", 404)
                return
            write_garden(garden)
            self.send_json({"ok": True, "deleted": plant_id})
            return

        self.send_error_json("Endpoint no encontrado", 404)


def run_server(port=DEFAULT_PORT):
    ensure_dirs()
    server = ThreadingHTTPServer(("0.0.0.0", port), GardenHandler)
    local_ip = get_local_ip()
    print("\n🌿 La señora de las Plantas App iniciada correctamente")
    print(f"   • En esta Mac:   http://localhost:{port}")
    print(f"   • En tu celular: http://{local_ip}:{port}  (mismo Wi-Fi)")
    print("   • Presiona Ctrl+C para detener el servidor.\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServidor detenido.")
        server.server_close()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT
    run_server(port)
