// La señora de las Plantas App — Frontend SPA (ES Module sin dependencias externas)

const state = {
  view: "garden", // garden | analyze | detail | calendar | settings
  selectedPlantId: null,
  selectedPhotoIdx: 0,
  plants: [],
  config: {
    hasApiKey: false,
    apiKeyMasked: "",
    model: "gemini-3.8-flash",
    validModels: ["gemini-3.8-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-flash-latest", "gemini-3.1-pro-preview"],
    liveModelsLoaded: false,
    season: "verano",
    household: {
      hasCats: true,
      hasDogs: false,
      hasBirds: false,
      hasRabbitsRodents: false,
      hasReptiles: false,
      hasKids: false,
    },
    climateNote: "",
    localUrl: "",
  },
  search: "",
  filter: "all", // all | due | tasks | safe
  analyzeDraft: {
    images: [], // data URLs
    location: "",
    season: "",
    notes: "",
    autoSave: true,
    loading: false,
    result: null,
    error: null,
  },
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toast(message, type = "info") {
  const container = $("#toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s ease";
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const text = await res.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const err = new Error(data.error || `Error ${res.status}`);
    err.status = res.status;
    err.code = data.error;
    throw err;
  }
  return data;
}

// ---------- Date & Watering Helpers ----------

function getIntervalDays(plant) {
  const w = plant.watering || {};
  if (w.customDays && Number(w.customDays) > 0) return Number(w.customDays);
  const season = state.config.season || "verano";
  if (season === "verano" || season === "primavera") {
    return Number(w.summerDays || 4);
  }
  return Number(w.winterDays || 8);
}

function getWateringStatus(plant) {
  const interval = getIntervalDays(plant);
  const lastStr = plant.watering?.lastWatered || plant.createdAt;
  const lastDate = lastStr ? new Date(lastStr) : new Date();
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const lastStart = new Date(lastDate);
  lastStart.setHours(0, 0, 0, 0);

  const nextDate = new Date(lastStart);
  nextDate.setDate(nextDate.getDate() + interval);

  const msPerDay = 24 * 60 * 60 * 1000;
  const daysLeft = Math.round((nextDate - todayStart) / msPerDay);
  const daysSince = Math.max(0, Math.round((todayStart - lastStart) / msPerDay));
  const progress = Math.min(100, Math.max(8, Math.round((daysSince / interval) * 100)));

  let label = "";
  let urgency = "ok"; // ok | soon | due
  if (daysLeft < 0) {
    const overdue = Math.abs(daysLeft);
    label = overdue === 1 ? "Atrasada 1 día" : `Atrasada ${overdue} días`;
    urgency = "due";
  } else if (daysLeft === 0) {
    label = "¡Toca regar hoy!";
    urgency = "due";
  } else if (daysLeft === 1) {
    label = "Regar mañana";
    urgency = "soon";
  } else {
    label = `Regar en ${daysLeft} días`;
    urgency = "ok";
  }

  return { interval, lastDate, nextDate, daysLeft, daysSince, progress, label, urgency };
}

function formatDateShort(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("es-CL", { day: "numeric", month: "short" });
}

function formatDateTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("es-CL", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const DOMESTIC_ANIMALS = [
  { key: "cats", hhKey: "hasCats", icon: "🐱", label: "Gatos", short: "gatos" },
  { key: "dogs", hhKey: "hasDogs", icon: "🐶", label: "Perros", short: "perros" },
  { key: "birds", hhKey: "hasBirds", icon: "🐦", label: "Aves", short: "aves" },
  { key: "rabbitsRodents", hhKey: "hasRabbitsRodents", icon: "🐰", label: "Conejos y roedores", short: "conejos" },
  { key: "reptiles", hhKey: "hasReptiles", icon: "🐢", label: "Reptiles / tortugas", short: "reptiles" },
  { key: "kids", hhKey: "hasKids", icon: "👶", label: "Niños", short: "niños" },
];

function isToxicText(val) {
  const v = String(val || "").toLowerCase();
  return (v.includes("tóxica") || v.includes("toxica")) && !v.includes("no tóxica") && !v.includes("no toxica");
}

function getSafetyColorStyle(val) {
  const v = String(val || "").toLowerCase();
  if (v.includes("no tóxica") || v.includes("no toxica") || v.includes("segura")) return "color:var(--ok)";
  if (isToxicText(v)) return "color:var(--danger)";
  return "color:var(--warn)";
}

function getSafetyBadge(safety) {
  const s = safety || {};
  const hh = state.config.household || {};
  const activePets = DOMESTIC_ANIMALS.filter((a) => a.key !== "kids" && hh[a.hhKey]);
  const riskyForMyPets = activePets.filter((a) => isToxicText(s[a.key]));

  if (riskyForMyPets.length) {
    const names = riskyForMyPets.map((a) => a.short).slice(0, 2).join("/");
    return { cls: "badge-danger", text: `⚠️ Tóxica (${names})` };
  }

  const lvl = (s.level || "precaucion").toLowerCase();
  if (lvl === "segura") {
    return { cls: "badge-ok", text: "🐾 Segura animales" };
  }
  if (lvl === "toxica") {
    return { cls: "badge-danger", text: "⚠️ Tóxica mascotas" };
  }
  return { cls: "badge-warn", text: "🐾 Precaución" };
}

function renderDomesticSafetyGrid(safety) {
  const s = safety || {};
  const hh = state.config.household || {};
  return `<div class="safety-grid">
    ${DOMESTIC_ANIMALS.map((a) => {
      const val = s[a.key] || "Verificar";
      const inHome = Boolean(hh[a.hhKey]);
      return `<div class="safety-box ${inHome ? "highlight" : ""}">
        <div class="s-icon">${a.icon}</div>
        <div class="s-who">${a.label}</div>
        ${inHome ? `<div class="s-home">En casa</div>` : ""}
        <div class="s-val" style="${getSafetyColorStyle(val)}">${escapeHtml(val)}</div>
      </div>`;
    }).join("")}
  </div>`;
}

function getHealthBadge(health) {
  const st = (health?.status || "bueno").toLowerCase();
  if (st === "critico") return { cls: "badge-danger", text: "🩺 Atención urgente" };
  if (st === "atencion") return { cls: "badge-warn", text: "🩺 Revisar salud" };
  return { cls: "badge-ok", text: "🌿 Saludable" };
}

function getLogEmoji(type) {
  const map = {
    riego: "💧",
    poda: "✂️",
    fertilizacion: "🧪",
    limpieza: "🧽",
    diagnostico: "🩺",
    nota: "📝",
  };
  return map[type] || "🌱";
}

function compressImageFile(file, maxDim = 1280, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("No se pudo leer la imagen."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve(reader.result); // fallback si es formato no decodificable en canvas
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ---------- Data Loading & Shell Sync ----------

async function refreshData() {
  const [cfg, garden] = await Promise.all([api("/api/config"), api("/api/plants")]);
  state.config = { ...state.config, ...cfg };
  state.plants = garden.plants || [];
  if (!state.analyzeDraft.season) {
    state.analyzeDraft.season = cfg.season || "verano";
  }
  if (cfg.hasApiKey && !state.config.liveModelsLoaded) {
    try {
      const mRes = await api("/api/models");
      if (Array.isArray(mRes.models) && mRes.models.length) {
        state.config.validModels = mRes.models;
        state.config.liveModelsLoaded = Boolean(mRes.live);
      }
    } catch {
      // mantiene lista por defecto si falla consulta
    }
  }
  syncChrome();
}

function syncChrome() {
  const dueCount = state.plants.filter((p) => getWateringStatus(p).urgency === "due").length;
  $("#nav-plant-count").textContent = String(state.plants.length);

  const navDue = $("#nav-due-count");
  const bnavDue = $("#bnav-due-count");
  if (dueCount > 0) {
    navDue.textContent = String(dueCount);
    navDue.classList.remove("hidden");
    bnavDue.textContent = String(dueCount);
    bnavDue.classList.remove("hidden");
  } else {
    navDue.classList.add("hidden");
    bnavDue.classList.add("hidden");
  }

  const dot = $("#nav-api-dot");
  dot.classList.toggle("connected", Boolean(state.config.hasApiKey));
  dot.title = state.config.hasApiKey
    ? `Gemini conectado (${state.config.model})`
    : "Falta configurar tu Gemini API key";

  const seasonNames = { verano: "☀️ Verano", otono: "🍂 Otoño", invierno: "❄️ Invierno", primavera: "🌸 Primavera" };
  $("#sidebar-season-pill").textContent = `Temporada: ${seasonNames[state.config.season] || "Verano"}`;

  const hh = state.config.household || {};
  const who = DOMESTIC_ANIMALS.filter((a) => hh[a.hhKey]).map((a) => `${a.icon} ${a.label.split(" ")[0]}`);
  $("#sidebar-household-pill").textContent = who.length ? `Hogar: ${who.join(" · ")}` : "Hogar: Sin mascotas";

  const activeTab = state.view === "detail" ? "garden" : state.view;
  $$("[data-nav]").forEach((el) => {
    if (el.classList.contains("nav-item") || el.classList.contains("bottom-nav-item")) {
      el.classList.toggle("active", el.dataset.nav === activeTab);
    }
  });
}

function navigate(view, opts = {}) {
  state.view = view;
  if (opts.plantId) {
    state.selectedPlantId = opts.plantId;
    state.selectedPhotoIdx = 0;
  }
  syncChrome();
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// ---------- Modals ----------

function openModal(html) {
  const backdrop = $("#modal-backdrop");
  const box = $("#modal-box");
  box.innerHTML = html;
  backdrop.classList.remove("hidden");
  backdrop.onclick = (e) => {
    if (e.target === backdrop) closeModal();
  };
  const closeBtn = box.querySelector("[data-close-modal]");
  if (closeBtn) closeBtn.onclick = closeModal;
}

function closeModal() {
  $("#modal-backdrop").classList.add("hidden");
  $("#modal-box").innerHTML = "";
}

// ---------- View 1: Mi Jardín ----------

function renderGardenView() {
  const plants = state.plants;
  const dueCount = plants.filter((p) => getWateringStatus(p).urgency === "due").length;
  const pendingTasks = plants.reduce(
    (sum, p) => sum + (p.health?.tasks || []).filter((t) => !t.done).length,
    0
  );
  const safeCount = plants.filter((p) => p.safety?.level === "segura").length;

  const filtered = plants.filter((p) => {
    const q = state.search.trim().toLowerCase();
    if (q) {
      const hay = `${p.nickname} ${p.commonName} ${p.scientificName} ${p.location}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (state.filter === "due") return getWateringStatus(p).urgency === "due";
    if (state.filter === "tasks") return (p.health?.tasks || []).some((t) => !t.done);
    if (state.filter === "safe") return p.safety?.level === "segura";
    if (state.filter === "risk") return p.safety?.level === "toxica" || p.safety?.level === "precaucion";
    return true;
  });

  const apiBanner = !state.config.hasApiKey
    ? `<div class="banner banner-info">
        <div>
          <strong>✨ Activa el análisis automático con Gemini AI</strong>
          <div style="font-size:0.86rem;opacity:0.9;">Agrega tu clave gratuita de Google AI Studio en Ajustes para identificar cualquier planta nueva por foto.</div>
        </div>
        <button class="btn btn-sm btn-primary" id="banner-goto-settings">Configurar clave</button>
      </div>`
    : "";

  const cardsHtml = filtered.length
    ? `<div class="plant-grid">
        ${filtered
          .map((plant) => {
            const ws = getWateringStatus(plant);
            const cover = (plant.photos && plant.photos[0]) || "/icon.svg";
            const safety = getSafetyBadge(plant.safety);
            const health = getHealthBadge(plant.health);
            const openTasks = (plant.health?.tasks || []).filter((t) => !t.done).length;

            return `<article class="plant-card" data-plant-id="${escapeHtml(plant.id)}">
              <div class="plant-card-media" data-open-plant="${escapeHtml(plant.id)}">
                <img src="${escapeHtml(cover)}" alt="${escapeHtml(plant.nickname)}" loading="lazy" />
                <div class="media-badges">
                  <span class="badge badge-glass">${health.text}</span>
                  <span class="badge ${safety.cls}">${safety.text}</span>
                </div>
              </div>
              <div class="plant-card-body">
                <div>
                  <h2 class="plant-card-title" data-open-plant="${escapeHtml(plant.id)}">${escapeHtml(plant.nickname || plant.commonName)}</h2>
                  <div class="plant-scientific">${escapeHtml(plant.scientificName || plant.commonName)}</div>
                </div>
                <div class="plant-meta-row">
                  <span>📍 ${escapeHtml(plant.location || "Sin ubicación")}</span>
                  <span>·</span>
                  <span>☀️ ${escapeHtml(plant.sunlight?.level || "Luz indirecta")}</span>
                  ${openTasks > 0 ? `<span>·</span><span>📋 ${openTasks} tarea${openTasks > 1 ? "s" : ""}</span>` : ""}
                </div>
                <div class="watering-box ${ws.urgency === "due" ? "due" : ""}">
                  <div class="watering-box-top">
                    <span>💧 ${ws.label}</span>
                    <span style="font-weight:500;color:var(--text-muted)">cada ${ws.interval}d</span>
                  </div>
                  <div class="progress-track">
                    <div class="progress-fill ${ws.urgency === "due" ? "due" : ""}" style="width:${ws.progress}%"></div>
                  </div>
                </div>
                <div class="plant-card-actions">
                  <button class="btn btn-sm btn-water" data-quick-water="${escapeHtml(plant.id)}">💧 Regar hoy</button>
                  <button class="btn btn-sm btn-secondary" data-open-plant="${escapeHtml(plant.id)}">Ver ficha</button>
                </div>
              </div>
            </article>`;
          })
          .join("")}
      </div>`
    : `<div class="empty-state">
        <div class="empty-emoji">🌱</div>
        <h3>${plants.length ? "Ninguna planta coincide con ese filtro" : "Tu jardín está esperando su primera planta"}</h3>
        <p style="color:var(--text-muted);max-width:420px;margin:8px auto 18px;">
          ${plants.length ? "Prueba limpiar la búsqueda o cambiar el filtro." : "Sube una o varias fotos y obtén luz, riego, diagnóstico de salud y toxicidad al instante."}
        </p>
        ${plants.length ? `<button class="btn btn-secondary" id="btn-clear-filters">Mostrar todas</button>` : `<button class="btn btn-primary" data-nav="analyze">📷 Analizar primera planta</button>`}
      </div>`;

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Mi Jardín</h1>
        <p class="page-subtitle">Seguimiento de luz, riegos, diagnóstico visual y seguridad para tu hogar.</p>
      </div>
      <button class="btn btn-primary" data-nav="analyze">📷 Analizar nueva planta</button>
    </div>

    ${apiBanner}

    <div class="stats-grid">
      <div class="stat-card">
        <div class="stat-icon" style="background:var(--primary-soft)">🪴</div>
        <div>
          <div class="stat-value">${plants.length}</div>
          <div class="stat-label">Plantas registradas</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon" style="background:${dueCount ? "var(--terracotta-soft)" : "var(--water-soft)"}">💧</div>
        <div>
          <div class="stat-value">${dueCount}</div>
          <div class="stat-label">${dueCount === 1 ? "Riego pendiente hoy" : "Riegos pendientes"}</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon" style="background:var(--sun-soft)">🩺</div>
        <div>
          <div class="stat-value">${pendingTasks}</div>
          <div class="stat-label">Cuidados por hacer</div>
        </div>
      </div>
      <div class="stat-card">
        <div class="stat-icon" style="background:var(--ok-soft)">🐾</div>
        <div>
          <div class="stat-value">${safeCount}/${plants.length}</div>
          <div class="stat-label">Seguras mascotas</div>
        </div>
      </div>
    </div>

    <div class="toolbar">
      <div class="search-box">
        <span class="search-icon">🔍</span>
        <input type="search" id="garden-search" placeholder="Buscar por nombre, especie o ubicación..." value="${escapeHtml(state.search)}" />
      </div>
      <div class="filter-pills">
        <button class="pill ${state.filter === "all" ? "active" : ""}" data-filter="all">Todas (${plants.length})</button>
        <button class="pill ${state.filter === "due" ? "active" : ""}" data-filter="due">💧 Toca regar (${dueCount})</button>
        <button class="pill ${state.filter === "tasks" ? "active" : ""}" data-filter="tasks">📋 Con tareas</button>
        <button class="pill ${state.filter === "safe" ? "active" : ""}" data-filter="safe">🐾 Seguras mascotas</button>
        <button class="pill ${state.filter === "risk" ? "active" : ""}" data-filter="risk">⚠️ Riesgo mascotas</button>
      </div>
    </div>

    ${cardsHtml}
  `;
}

function bindGardenEvents() {
  const gotoSettings = $("#banner-goto-settings");
  if (gotoSettings) gotoSettings.onclick = () => navigate("settings");

  const search = $("#garden-search");
  if (search) {
    search.oninput = (e) => {
      state.search = e.target.value;
      render();
      const el = $("#garden-search");
      if (el) {
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      }
    };
  }

  $$("[data-filter]").forEach((btn) => {
    btn.onclick = () => {
      state.filter = btn.dataset.filter;
      render();
    };
  });

  const clearBtn = $("#btn-clear-filters");
  if (clearBtn) {
    clearBtn.onclick = () => {
      state.search = "";
      state.filter = "all";
      render();
    };
  }

  $$("[data-open-plant]").forEach((el) => {
    el.onclick = () => navigate("detail", { plantId: el.dataset.openPlant });
  });

  $$("[data-quick-water]").forEach((btn) => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const id = btn.dataset.quickWater;
      btn.disabled = true;
      try {
        await api(`/api/plants/${id}/water`, { method: "POST", body: JSON.stringify({}) });
        await refreshData();
        render();
        toast("💧 Riego registrado. ¡Próxima fecha actualizada!", "success");
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    };
  });
}

// ---------- View 2: Detalle de Planta ----------

function renderDetailView() {
  const plant = state.plants.find((p) => p.id === state.selectedPlantId);
  if (!plant) {
    return `<div class="empty-state">
      <h3>Planta no encontrada</h3>
      <button class="btn btn-primary" data-nav="garden">Volver a Mi Jardín</button>
    </div>`;
  }

  const ws = getWateringStatus(plant);
  const photos = plant.photos && plant.photos.length ? plant.photos : ["/icon.svg"];
  const currentIdx = Math.min(state.selectedPhotoIdx, photos.length - 1);
  const safety = getSafetyBadge(plant.safety);
  const health = getHealthBadge(plant.health);
  const isRiskyPlant = (plant.safety?.level || "").toLowerCase() === "toxica";

  return `
    <div class="back-row">
      <button class="btn btn-secondary btn-sm" data-nav="garden">← Volver a Mi Jardín</button>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn btn-soft btn-sm" id="btn-rediagnose">🩺 Nuevo diagnóstico con foto</button>
        <button class="btn btn-secondary btn-sm" id="btn-edit-plant">✏️ Editar</button>
        <button class="btn btn-danger-soft btn-sm" id="btn-delete-plant">🗑️ Eliminar</button>
      </div>
    </div>

    <div class="detail-hero">
      <div>
        <div class="gallery-main">
          <img src="${escapeHtml(photos[currentIdx])}" alt="${escapeHtml(plant.nickname)}" />
        </div>
        <div class="gallery-thumbs">
          ${photos
            .map(
              (src, idx) => `<button class="thumb ${idx === currentIdx ? "active" : ""}" data-thumb-idx="${idx}" aria-label="Foto ${idx + 1}">
                <img src="${escapeHtml(src)}" alt="" />
              </button>`
            )
            .join("")}
          <button class="thumb-add" id="btn-add-photo" title="Subir nueva foto de seguimiento">
            <span style="font-size:1.2rem;">+</span>
            <span>Foto</span>
          </button>
          <input type="file" id="input-add-photo" accept="image/*" multiple class="hidden" />
        </div>
      </div>

      <div class="card detail-summary-card">
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          <span class="badge ${health.cls}">${health.text}</span>
          <span class="badge ${safety.cls}">${safety.text}</span>
          <span class="badge badge-sun">📍 ${escapeHtml(plant.location || "Sin ubicación")}</span>
        </div>

        <div>
          <h1 class="detail-title">${escapeHtml(plant.nickname || plant.commonName)}</h1>
          <div style="margin-top:4px;color:var(--text-muted);">
            <strong>${escapeHtml(plant.commonName)}</strong>
            ${plant.scientificName ? `· <em>${escapeHtml(plant.scientificName)}</em>` : ""}
          </div>
          ${plant.otherNames?.length ? `<div style="font-size:0.82rem;color:var(--text-soft);margin-top:3px;">También conocida como: ${escapeHtml(plant.otherNames.join(", "))}</div>` : ""}
        </div>

        <div class="water-banner ${ws.urgency === "due" ? "due" : ""}">
          <div>
            <div style="font-weight:700;font-size:1rem;">💧 ${ws.label}</div>
            <div style="font-size:0.83rem;color:var(--text-muted);margin-top:2px;">
              Último riego: <strong>${formatDateShort(plant.watering?.lastWatered)}</strong> · Próximo: <strong>${formatDateShort(ws.nextDate.toISOString())}</strong> (cada ${ws.interval} días)
            </div>
          </div>
          <button class="btn btn-water" id="btn-water-now">💧 Regar ahora</button>
        </div>

        ${plant.notes ? `<div style="font-size:0.9rem;color:var(--text-muted);background:var(--surface-soft);padding:10px 12px;border-radius:10px;border:1px solid var(--border);">📝 ${escapeHtml(plant.notes)}</div>` : ""}

        <div style="font-size:0.8rem;color:var(--text-soft);margin-top:auto;">
          Identificación: ${escapeHtml(plant.confidence || "IA")} · Último chequeo: ${formatDateShort(plant.health?.lastChecked)}
        </div>
      </div>
    </div>

    <div class="care-sections-grid">
      <!-- Sol y Luz -->
      <section class="card section-card">
        <h3>☀️ Exposición al Sol y Luz</h3>
        <div class="info-list">
          <div>
            <div class="info-item-label">Nivel ideal</div>
            <div class="info-item-value"><strong>${escapeHtml(plant.sunlight?.level || "—")}</strong></div>
          </div>
          <div>
            <div class="info-item-label">Sol directo</div>
            <div class="info-item-value">${escapeHtml(plant.sunlight?.directSun || "—")}</div>
          </div>
          ${plant.sunlight?.details ? `<div><div class="info-item-label">Recomendación</div><div class="info-item-value">${escapeHtml(plant.sunlight.details)}</div></div>` : ""}
        </div>
      </section>

      <!-- Riego -->
      <section class="card section-card">
        <h3>💧 Riego e Hidratación</h3>
        <div class="info-list">
          <div>
            <div class="info-item-label">Periodicidad</div>
            <div class="info-item-value"><strong>${escapeHtml(plant.watering?.frequencySummary || `Cada ${ws.interval} días`)}</strong></div>
          </div>
          <div>
            <div class="info-item-label">Cantidad y técnica</div>
            <div class="info-item-value">${escapeHtml(plant.watering?.amount || "—")}</div>
          </div>
          <div>
            <div class="info-item-label">Cómo comprobar</div>
            <div class="info-item-value">${escapeHtml(plant.watering?.checkMethod || "—")}</div>
          </div>
          ${plant.watering?.specialNote ? `<div><div class="info-item-label">Nota especial</div><div class="info-item-value">${escapeHtml(plant.watering.specialNote)}</div></div>` : ""}
        </div>
      </section>

      <!-- Cuidados Completos -->
      <section class="card section-card">
        <h3>🪴 Cuidados Completos</h3>
        <div class="info-list">
          <div><div class="info-item-label">Sustrato</div><div class="info-item-value">${escapeHtml(plant.care?.soil || "—")}</div></div>
          <div><div class="info-item-label">Humedad ambiental</div><div class="info-item-value">${escapeHtml(plant.care?.humidity || "—")}</div></div>
          <div><div class="info-item-label">Temperatura ideal</div><div class="info-item-value">${escapeHtml(plant.care?.temperature || "—")}</div></div>
          <div><div class="info-item-label">Fertilización</div><div class="info-item-value">${escapeHtml(plant.care?.fertilizer || "—")}</div></div>
          <div><div class="info-item-label">Poda y reproducción</div><div class="info-item-value">${escapeHtml(plant.care?.pruning || "—")}</div></div>
        </div>
      </section>

      <!-- Seguridad Animales Domésticos -->
      <section class="card section-card">
        <h3>🐾 Seguridad para Animales Domésticos</h3>
        ${renderDomesticSafetyGrid(plant.safety)}
        <div class="info-list">
          ${plant.safety?.toxicParts ? `<div class="safety-callout ${isRiskyPlant ? "danger" : ""}"><div class="info-item-label">Partes de riesgo</div><div class="info-item-value">${escapeHtml(plant.safety.toxicParts)}</div></div>` : ""}
          ${plant.safety?.symptoms ? `<div><div class="info-item-label">Posibles síntomas si la muerden</div><div class="info-item-value">${escapeHtml(plant.safety.symptoms)}</div></div>` : ""}
          ${plant.safety?.summary ? `<div><div class="info-item-label">Referencia veterinaria</div><div class="info-item-value">${escapeHtml(plant.safety.summary)}</div></div>` : ""}
          ${plant.safety?.precaution ? `<div><div class="info-item-label">Consejos para convivir con mascotas</div><div class="info-item-value">${escapeHtml(plant.safety.precaution)}</div></div>` : ""}
        </div>
      </section>
    </div>

    <!-- Diagnóstico de Salud y Tareas -->
    <section class="card section-card" style="margin-bottom:20px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <h3 style="margin:0;">🩺 Diagnóstico de Salud y Plan de Acción</h3>
        <span class="badge ${health.cls}">${escapeHtml(plant.health?.statusLabel || health.text)}</span>
      </div>
      <p style="margin:0 0 12px;color:var(--text);">${escapeHtml(plant.health?.summary || "Sin observaciones recientes.")}</p>

      <div class="task-list">
        ${(plant.health?.tasks || []).length
          ? plant.health.tasks
              .map(
                (t) => `<label class="task-item ${t.done ? "done" : ""}">
                  <input type="checkbox" data-toggle-task="${escapeHtml(t.id)}" ${t.done ? "checked" : ""} />
                  <span>${escapeHtml(t.text)}</span>
                  <span class="prio-tag prio-${escapeHtml(t.priority || "media")}">${escapeHtml(t.priority || "media")}</span>
                </label>`
              )
              .join("")
          : `<div style="font-size:0.88rem;color:var(--text-muted);">No hay tareas pendientes para esta planta.</div>`}
      </div>

      <form id="form-add-task" class="log-form" style="margin-top:12px;margin-bottom:0;">
        <input type="text" id="input-new-task" placeholder="Añadir tarea de cuidado (ej. Podar hojas secas, rotar maceta)..." />
        <button type="submit" class="btn btn-soft btn-sm">+ Añadir tarea</button>
      </form>
    </section>

    <!-- Bitácora -->
    <section class="card section-card">
      <h3>📜 Bitácora de Cuidados</h3>
      <form id="form-add-log" class="log-form">
        <select id="log-type">
          <option value="riego">💧 Riego</option>
          <option value="poda">✂️ Poda</option>
          <option value="fertilizacion">🧪 Fertilización</option>
          <option value="limpieza">🧽 Limpieza hojas</option>
          <option value="nota">📝 Nota general</option>
        </select>
        <input type="text" id="log-note" placeholder="Escribe una nota rápida (ej. Agregué humus de lombriz)..." required />
        <button type="submit" class="btn btn-primary btn-sm">Guardar</button>
      </form>

      <div class="log-list">
        ${(plant.logs || [])
          .map(
            (l) => `<div class="log-entry">
              <div class="log-emoji">${getLogEmoji(l.type)}</div>
              <div>
                <div style="font-size:0.92rem;">${escapeHtml(l.note)}</div>
                <div class="log-date">${formatDateTime(l.date)}</div>
              </div>
            </div>`
          )
          .join("")}
      </div>
    </section>
  `;
}

function bindDetailEvents() {
  const plant = state.plants.find((p) => p.id === state.selectedPlantId);
  if (!plant) return;

  $$("[data-thumb-idx]").forEach((btn) => {
    btn.onclick = () => {
      state.selectedPhotoIdx = Number(btn.dataset.thumbIdx);
      render();
    };
  });

  const addPhotoBtn = $("#btn-add-photo");
  const addPhotoInput = $("#input-add-photo");
  if (addPhotoBtn && addPhotoInput) {
    addPhotoBtn.onclick = () => addPhotoInput.click();
    addPhotoInput.onchange = async (e) => {
      const files = Array.from(e.target.files || []).slice(0, 4);
      if (!files.length) return;
      try {
        toast("Subiendo foto(s)...");
        const images = await Promise.all(files.map((f) => compressImageFile(f)));
        await api(`/api/plants/${plant.id}/photos`, {
          method: "POST",
          body: JSON.stringify({ images }),
        });
        await refreshData();
        state.selectedPhotoIdx = 0;
        render();
        toast("📷 Foto añadida a la galería", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }

  const waterBtn = $("#btn-water-now");
  if (waterBtn) {
    waterBtn.onclick = async () => {
      waterBtn.disabled = true;
      try {
        await api(`/api/plants/${plant.id}/water`, { method: "POST", body: JSON.stringify({}) });
        await refreshData();
        render();
        toast("💧 Riego registrado hoy", "success");
      } catch (err) {
        toast(err.message, "error");
        waterBtn.disabled = false;
      }
    };
  }

  $$("[data-toggle-task]").forEach((cb) => {
    cb.onchange = async () => {
      const taskId = cb.dataset.toggleTask;
      const tasks = (plant.health?.tasks || []).map((t) =>
        t.id === taskId ? { ...t, done: cb.checked } : t
      );
      try {
        await api(`/api/plants/${plant.id}`, {
          method: "PUT",
          body: JSON.stringify({ health: { tasks } }),
        });
        await refreshData();
        render();
      } catch (err) {
        toast(err.message, "error");
      }
    };
  });

  const taskForm = $("#form-add-task");
  if (taskForm) {
    taskForm.onsubmit = async (e) => {
      e.preventDefault();
      const input = $("#input-new-task");
      const text = input.value.trim();
      if (!text) return;
      const tasks = [
        ...(plant.health?.tasks || []),
        { id: `task-${Date.now()}`, text, priority: "media", done: false },
      ];
      try {
        await api(`/api/plants/${plant.id}`, {
          method: "PUT",
          body: JSON.stringify({ health: { tasks } }),
        });
        await refreshData();
        render();
        toast("Tarea añadida", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }

  const logForm = $("#form-add-log");
  if (logForm) {
    logForm.onsubmit = async (e) => {
      e.preventDefault();
      const type = $("#log-type").value;
      const note = $("#log-note").value.trim();
      if (!note) return;
      try {
        await api(`/api/plants/${plant.id}/log`, {
          method: "POST",
          body: JSON.stringify({ type, note }),
        });
        await refreshData();
        render();
        toast("Entrada guardada en la bitácora", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }

  const editBtn = $("#btn-edit-plant");
  if (editBtn) {
    editBtn.onclick = () => openEditModal(plant);
  }

  const rediagBtn = $("#btn-rediagnose");
  if (rediagBtn) {
    rediagBtn.onclick = () => openRediagnoseModal(plant);
  }

  const delBtn = $("#btn-delete-plant");
  if (delBtn) {
    delBtn.onclick = async () => {
      if (!confirm(`¿Eliminar "${plant.nickname || plant.commonName}" de Mi Jardín?`)) return;
      try {
        await api(`/api/plants/${plant.id}`, { method: "DELETE" });
        await refreshData();
        navigate("garden");
        toast("Planta eliminada");
      } catch (err) {
        toast(err.message, "error");
      }
    };
  }
}

function openEditModal(plant) {
  openModal(`
    <div class="modal-header">
      <h3>✏️ Editar ficha</h3>
      <button class="icon-close" data-close-modal>✕</button>
    </div>
    <form id="modal-edit-form" class="form-grid">
      <div class="field full">
        <label>Nombre / Apodo en tu jardín</label>
        <input name="nickname" value="${escapeHtml(plant.nickname)}" required />
      </div>
      <div class="field">
        <label>Nombre común</label>
        <input name="commonName" value="${escapeHtml(plant.commonName)}" />
      </div>
      <div class="field">
        <label>Nombre científico</label>
        <input name="scientificName" value="${escapeHtml(plant.scientificName)}" />
      </div>
      <div class="field">
        <label>Ubicación</label>
        <input name="location" value="${escapeHtml(plant.location)}" />
      </div>
      <div class="field">
        <label>Frecuencia actual de riego (días)</label>
        <input type="number" min="1" max="60" name="customDays" value="${getIntervalDays(plant)}" required />
      </div>
      <div class="field full">
        <label>Notas personales</label>
        <textarea name="notes" rows="3">${escapeHtml(plant.notes || "")}</textarea>
      </div>
      <div class="field full" style="flex-direction:row;justify-content:flex-end;gap:10px;margin-top:6px;">
        <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
        <button type="submit" class="btn btn-primary">Guardar cambios</button>
      </div>
    </form>
  `);

  $("#modal-edit-form").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api(`/api/plants/${plant.id}`, {
        method: "PUT",
        body: JSON.stringify({
          nickname: fd.get("nickname"),
          commonName: fd.get("commonName"),
          scientificName: fd.get("scientificName"),
          location: fd.get("location"),
          notes: fd.get("notes"),
          watering: { customDays: Number(fd.get("customDays")) },
        }),
      });
      closeModal();
      await refreshData();
      render();
      toast("Cambios guardados", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  };
}

function openRediagnoseModal(plant) {
  let diagImages = [];
  openModal(`
    <div class="modal-header">
      <h3>🩺 Nuevo diagnóstico con IA</h3>
      <button class="icon-close" data-close-modal>✕</button>
    </div>
    <p style="margin-top:0;color:var(--text-muted);font-size:0.9rem;">
      Sube 1 a 4 fotos actuales de <strong>${escapeHtml(plant.nickname)}</strong> para detectar hojas amarillas, hongos, plagas o revisar su evolución.
    </p>
    ${!state.config.hasApiKey ? `<div class="banner banner-warn" style="margin-bottom:14px;">Necesitas configurar tu Gemini API key en <strong>Ajustes</strong> para ejecutar el diagnóstico con IA.</div>` : ""}
    <div class="dropzone" id="diag-dropzone" style="padding:22px;">
      <div>📷 Toca para elegir o tomar fotos</div>
      <input type="file" id="diag-file-input" accept="image/*" multiple class="hidden" />
    </div>
    <div id="diag-previews" class="upload-previews"></div>
    <div class="field" style="margin-top:14px;">
      <label>¿Qué notas distinto? (opcional)</label>
      <textarea id="diag-notes" rows="2" placeholder="Ej. Aparecieron manchas café en los bordes o bichitos blancos..."></textarea>
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px;">
      <button class="btn btn-secondary" data-close-modal>Cancelar</button>
      <button class="btn btn-primary" id="btn-run-diag" ${!state.config.hasApiKey ? "disabled" : ""}>✨ Analizar salud</button>
    </div>
  `);

  const dz = $("#diag-dropzone");
  const fi = $("#diag-file-input");
  const prev = $("#diag-previews");

  const renderPrevs = () => {
    prev.innerHTML = diagImages
      .map((src, i) => `<div class="upload-preview"><img src="${src}" /><button class="upload-remove" data-rm="${i}">×</button></div>`)
      .join("");
    prev.querySelectorAll("[data-rm]").forEach((b) => {
      b.onclick = () => {
        diagImages.splice(Number(b.dataset.rm), 1);
        renderPrevs();
      };
    });
  };

  dz.onclick = () => fi.click();
  fi.onchange = async (e) => {
    const files = Array.from(e.target.files || []).slice(0, 4 - diagImages.length);
    const compressed = await Promise.all(files.map((f) => compressImageFile(f)));
    diagImages = [...diagImages, ...compressed].slice(0, 4);
    renderPrevs();
  };

  $("#btn-run-diag").onclick = async () => {
    if (!diagImages.length) {
      toast("Sube al menos una foto primero.", "error");
      return;
    }
    const btn = $("#btn-run-diag");
    btn.disabled = true;
    btn.textContent = "Analizando con Gemini...";
    try {
      await api(`/api/plants/${plant.id}/diagnose`, {
        method: "POST",
        body: JSON.stringify({
          images: diagImages,
          notes: $("#diag-notes").value.trim(),
        }),
      });
      closeModal();
      await refreshData();
      state.selectedPhotoIdx = 0;
      render();
      toast("🩺 Diagnóstico actualizado con nuevas recomendaciones", "success");
    } catch (err) {
      toast(err.message, "error");
      btn.disabled = false;
      btn.textContent = "✨ Analizar salud";
    }
  };
}

// ---------- View 3: Analizar Nueva Planta ----------

function renderAnalyzeView() {
  const d = state.analyzeDraft;

  if (d.result) {
    return renderAnalyzeResultView(d.result);
  }

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Analizar Nueva Planta</h1>
        <p class="page-subtitle">Adjunta de 1 a 4 fotos (hojas, tallo, maceta) y obtén su ficha completa con Gemini AI.</p>
      </div>
      <button class="btn btn-secondary btn-sm" id="btn-manual-create">✍️ Crear ficha manual</button>
    </div>

    ${
      !state.config.hasApiKey
        ? `<div class="banner banner-warn">
            <div>
              <strong>🔑 Aún no has pegado tu Gemini API key</strong>
              <div style="font-size:0.86rem;">Puedes obtener una gratis en Google AI Studio en 1 minuto, o probar el flujo ahora mismo con el modo demostración.</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button class="btn btn-sm btn-primary" data-nav="settings">Configurar API Key</button>
              <button class="btn btn-sm btn-secondary" id="btn-demo-analyze">Probar modo demo</button>
            </div>
          </div>`
        : ""
    }

    <div class="card">
      <div class="dropzone" id="analyze-dropzone">
        <div class="dropzone-icon">📸</div>
        <div style="font-weight:700;font-size:1.05rem;">Arrastra tus fotos aquí o toca para seleccionar / usar cámara</div>
        <div style="color:var(--text-muted);font-size:0.86rem;margin-top:4px;">Hasta 4 fotos (ej. vista general, acercamiento de hojas y maceta). Se optimizan automáticamente.</div>
        <input type="file" id="analyze-file-input" accept="image/*" multiple class="hidden" />
      </div>

      ${
        d.images.length
          ? `<div class="upload-previews">
              ${d.images
                .map(
                  (src, idx) => `<div class="upload-preview">
                    <img src="${src}" alt="Foto ${idx + 1}" />
                    <button class="upload-remove" data-rm-img="${idx}" title="Quitar">×</button>
                  </div>`
                )
                .join("")}
            </div>`
          : ""
      }

      <div class="form-grid" style="margin-top:20px;">
        <div class="field">
          <label>¿Dónde está ubicada? (opcional)</label>
          <input id="analyze-location" placeholder="Ej. Balcón semisombra, living cerca de ventana..." value="${escapeHtml(d.location)}" />
        </div>
        <div class="field">
          <label>Estación actual</label>
          <select id="analyze-season">
            <option value="verano" ${d.season === "verano" ? "selected" : ""}>☀️ Verano</option>
            <option value="primavera" ${d.season === "primavera" ? "selected" : ""}>🌸 Primavera</option>
            <option value="otono" ${d.season === "otono" ? "selected" : ""}>🍂 Otoño</option>
            <option value="invierno" ${d.season === "invierno" ? "selected" : ""}>❄️ Invierno</option>
          </select>
        </div>
        <div class="field full">
          <label>Notas o síntomas que quieres consultar (opcional)</label>
          <textarea id="analyze-notes" rows="2" placeholder="Ej. Algunas hojas están amarillas, la acabo de trasplantar, quiero saber si es segura para mi gato...">${escapeHtml(d.notes)}</textarea>
        </div>
      </div>

      ${d.error ? `<div class="banner banner-warn" style="margin-top:16px;margin-bottom:0;">⚠️ ${escapeHtml(d.error)}</div>` : ""}

      <div style="margin-top:16px;">
        <label class="toggle-chip" style="font-size:0.88rem;">
          <input type="checkbox" id="analyze-autosave" ${d.autoSave !== false ? "checked" : ""} />
          <span>🌿 Guardar automáticamente en <strong>Mi Jardín</strong> apenas termine el análisis</span>
        </label>
      </div>

      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;margin-top:18px;">
        <div style="font-size:0.83rem;color:var(--text-muted);">
          Modelo activo: <strong>${escapeHtml(state.config.model)}</strong> · Respaldo automático ante saturación (503)
        </div>
        <button class="btn btn-primary btn-lg" id="btn-run-analyze" ${d.loading ? "disabled" : ""}>
          ${d.loading ? "⏳ Analizando y guardando..." : "✨ Analizar con Gemini AI"}
        </button>
      </div>
    </div>
  `;
}

function renderAnalyzeResultView(r) {
  const safety = getSafetyBadge(r.safety);
  const health = getHealthBadge(r.health);
  const defaultInterval =
    state.config.season === "verano" || state.config.season === "primavera"
      ? r.watering?.summerDays || 4
      : r.watering?.winterDays || 8;

  return `
    <div class="back-row">
      <button class="btn btn-secondary btn-sm" id="btn-analyze-reset">← Analizar otras fotos</button>
      ${r.isDemo ? `<span class="badge badge-warn">Modo Demostración</span>` : `<span class="badge badge-ok">✨ Generado por Gemini AI</span>`}
    </div>

    <div class="card" style="margin-bottom:20px;">
      <div style="display:flex;flex-wrap:wrap;gap:20px;align-items:flex-start;">
        ${
          state.analyzeDraft.images[0]
            ? `<img src="${state.analyzeDraft.images[0]}" alt="" style="width:150px;height:150px;object-fit:cover;border-radius:16px;border:1px solid var(--border);" />`
            : ""
        }
        <div style="flex:1;min-width:240px;">
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
            <span class="badge ${health.cls}">${escapeHtml(r.health?.statusLabel || health.text)}</span>
            <span class="badge ${safety.cls}">${safety.text}</span>
            <span class="badge badge-glass">Confianza: ${escapeHtml(r.confidence || "Alta")}</span>
          </div>
          <h1 class="detail-title" style="font-size:1.65rem;">${escapeHtml(r.commonName)}</h1>
          <div style="font-style:italic;color:var(--text-muted);">${escapeHtml(r.scientificName || "")}</div>

          <div class="form-grid" style="margin-top:14px;">
            <div class="field">
              <label>Nombre en Mi Jardín</label>
              <input id="save-nickname" value="${escapeHtml(r.commonName)}" />
            </div>
            <div class="field">
              <label>Ubicación</label>
              <input id="save-location" value="${escapeHtml(state.analyzeDraft.location || r.location || "Interior")}" />
            </div>
            <div class="field">
              <label>Recordar riego cada (días)</label>
              <input type="number" min="1" max="60" id="save-days" value="${defaultInterval}" />
            </div>
            <div class="field" style="justify-content:flex-end;">
              <button class="btn btn-primary btn-lg" id="btn-save-analyzed">🌿 Guardar en Mi Jardín</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div class="care-sections-grid">
      <div class="card section-card">
        <h3>☀️ Exposición al Sol</h3>
        <div class="info-list">
          <div><div class="info-item-label">Nivel</div><div class="info-item-value"><strong>${escapeHtml(r.sunlight?.level)}</strong></div></div>
          <div><div class="info-item-label">Sol directo</div><div class="info-item-value">${escapeHtml(r.sunlight?.directSun)}</div></div>
          <div><div class="info-item-label">Detalle</div><div class="info-item-value">${escapeHtml(r.sunlight?.details)}</div></div>
        </div>
      </div>

      <div class="card section-card">
        <h3>💧 Riego</h3>
        <div class="info-list">
          <div><div class="info-item-label">Periodicidad</div><div class="info-item-value"><strong>${escapeHtml(r.watering?.frequencySummary)}</strong></div></div>
          <div><div class="info-item-label">Cantidad</div><div class="info-item-value">${escapeHtml(r.watering?.amount)}</div></div>
          <div><div class="info-item-label">Cómo comprobar</div><div class="info-item-value">${escapeHtml(r.watering?.checkMethod)}</div></div>
          ${r.watering?.specialNote ? `<div><div class="info-item-label">Nota</div><div class="info-item-value">${escapeHtml(r.watering.specialNote)}</div></div>` : ""}
        </div>
      </div>

      <div class="card section-card">
        <h3>🪴 Cuidados Completos</h3>
        <div class="info-list">
          <div><div class="info-item-label">Sustrato</div><div class="info-item-value">${escapeHtml(r.care?.soil)}</div></div>
          <div><div class="info-item-label">Humedad</div><div class="info-item-value">${escapeHtml(r.care?.humidity)}</div></div>
          <div><div class="info-item-label">Temperatura</div><div class="info-item-value">${escapeHtml(r.care?.temperature)}</div></div>
          <div><div class="info-item-label">Fertilización</div><div class="info-item-value">${escapeHtml(r.care?.fertilizer)}</div></div>
          <div><div class="info-item-label">Poda</div><div class="info-item-value">${escapeHtml(r.care?.pruning)}</div></div>
        </div>
      </div>

      <div class="card section-card">
        <h3>🐾 Seguridad Animales Domésticos y 🩺 Diagnóstico</h3>
        ${renderDomesticSafetyGrid(r.safety)}
        <div class="info-list">
          ${r.safety?.toxicParts ? `<div><div class="info-item-label">Partes de riesgo</div><div class="info-item-value">${escapeHtml(r.safety.toxicParts)}</div></div>` : ""}
          ${r.safety?.symptoms ? `<div><div class="info-item-label">Síntomas posibles</div><div class="info-item-value">${escapeHtml(r.safety.symptoms)}</div></div>` : ""}
          <div><div class="info-item-value">${escapeHtml(r.safety?.summary)}</div></div>
          <div><div class="info-item-label">Diagnóstico visual</div><div class="info-item-value">${escapeHtml(r.health?.summary)}</div></div>
          ${
            (r.health?.tasks || []).length
              ? `<div><div class="info-item-label">Acciones sugeridas</div><ul style="margin:6px 0 0 18px;padding:0;">${r.health.tasks.map((t) => `<li>${escapeHtml(t.text || t)}</li>`).join("")}</ul></div>`
              : ""
          }
        </div>
      </div>
    </div>
  `;
}

function bindAnalyzeEvents() {
  const d = state.analyzeDraft;

  if (d.result) {
    $("#btn-analyze-reset").onclick = () => {
      d.result = null;
      d.error = null;
      render();
    };
    $("#btn-save-analyzed").onclick = async () => {
      const btn = $("#btn-save-analyzed");
      btn.disabled = true;
      btn.textContent = "Guardando...";
      const payload = {
        ...d.result,
        nickname: $("#save-nickname").value.trim() || d.result.commonName,
        location: $("#save-location").value.trim() || d.result.location,
        photos: d.images,
        notes: d.notes,
        watering: {
          ...(d.result.watering || {}),
          customDays: Number($("#save-days").value) || 4,
        },
      };
      try {
        const created = await api("/api/plants", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        state.analyzeDraft = {
          images: [],
          location: "",
          season: state.config.season || "verano",
          notes: "",
          loading: false,
          result: null,
          error: null,
        };
        await refreshData();
        navigate("detail", { plantId: created.id });
        toast("🌿 Planta guardada en Mi Jardín", "success");
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
        btn.textContent = "🌿 Guardar en Mi Jardín";
      }
    };
    return;
  }

  const dz = $("#analyze-dropzone");
  const fi = $("#analyze-file-input");

  const handleFiles = async (fileList) => {
    const remaining = 4 - d.images.length;
    if (remaining <= 0) {
      toast("Máximo 4 fotos por análisis.");
      return;
    }
    const files = Array.from(fileList).filter((f) => f.type.startsWith("image/")).slice(0, remaining);
    if (!files.length) return;
    try {
      const compressed = await Promise.all(files.map((f) => compressImageFile(f)));
      d.images = [...d.images, ...compressed].slice(0, 4);
      d.error = null;
      render();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  dz.onclick = () => fi.click();
  dz.ondragover = (e) => {
    e.preventDefault();
    dz.classList.add("dragover");
  };
  dz.ondragleave = () => dz.classList.remove("dragover");
  dz.ondrop = (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    handleFiles(e.dataTransfer.files);
  };
  fi.onchange = (e) => handleFiles(e.target.files);

  $$("[data-rm-img]").forEach((btn) => {
    btn.onclick = () => {
      d.images.splice(Number(btn.dataset.rmImg), 1);
      render();
    };
  });

  $("#analyze-location").oninput = (e) => (d.location = e.target.value);
  $("#analyze-season").onchange = (e) => (d.season = e.target.value);
  $("#analyze-notes").oninput = (e) => (d.notes = e.target.value);
  const autoSaveCb = $("#analyze-autosave");
  if (autoSaveCb) autoSaveCb.onchange = (e) => (d.autoSave = e.target.checked);

  const runAnalysis = async (demo = false) => {
    if (!demo && !d.images.length) {
      toast("Adjunta al menos una foto de tu planta primero.", "error");
      return;
    }
    const shouldAutoSave = !demo && d.autoSave !== false;
    d.loading = true;
    d.error = null;
    render();
    try {
      const result = await api("/api/analyze", {
        method: "POST",
        body: JSON.stringify({
          images: d.images,
          location: d.location,
          season: d.season,
          notes: d.notes,
          demo,
          autoSave: shouldAutoSave,
        }),
      });
      if (result.savedPlant && result.savedPlant.id) {
        const savedId = result.savedPlant.id;
        const usedModel = result._usedModel ? ` (${result._usedModel})` : "";
        state.analyzeDraft = {
          images: [],
          location: "",
          season: state.config.season || "verano",
          notes: "",
          autoSave: true,
          loading: false,
          result: null,
          error: null,
        };
        await refreshData();
        navigate("detail", { plantId: savedId });
        toast(`🌿 ¡Planta identificada y guardada en Mi Jardín!${usedModel}`, "success");
        return;
      }
      d.result = result;
      d.loading = false;
      render();
      toast(demo ? "Ficha de demostración lista" : "✨ ¡Planta identificada! Pulsa 'Guardar en Mi Jardín' para registrarla.", "success");
    } catch (err) {
      d.loading = false;
      if (err.code === "NO_API_KEY") {
        d.error = "Configura tu Gemini API key gratuita en Ajustes para analizar fotos con IA (o usa el botón Probar modo demo).";
      } else {
        d.error = err.message;
      }
      render();
    }
  };

  $("#btn-run-analyze").onclick = () => runAnalysis(false);
  const demoBtn = $("#btn-demo-analyze");
  if (demoBtn) demoBtn.onclick = () => runAnalysis(true);

  $("#btn-manual-create").onclick = () => openManualPlantModal();
}

function openManualPlantModal() {
  openModal(`
    <div class="modal-header">
      <h3>✍️ Añadir planta manualmente</h3>
      <button class="icon-close" data-close-modal>✕</button>
    </div>
    <form id="manual-plant-form" class="form-grid">
      <div class="field full">
        <label>Nombre de la planta *</label>
        <input name="commonName" placeholder="Ej. Monstera deliciosa, Aloe vera..." required />
      </div>
      <div class="field">
        <label>Nombre científico</label>
        <input name="scientificName" placeholder="Opcional" />
      </div>
      <div class="field">
        <label>Ubicación</label>
        <input name="location" placeholder="Ej. Balcón, Interior luminoso" />
      </div>
      <div class="field">
        <label>Riego en verano (cada cuántos días)</label>
        <input type="number" min="1" max="60" name="summerDays" value="4" required />
      </div>
      <div class="field">
        <label>Riego en invierno (cada cuántos días)</label>
        <input type="number" min="1" max="60" name="winterDays" value="9" required />
      </div>
      <div class="field">
        <label>Nivel de luz</label>
        <input name="sunLevel" value="Luz indirecta abundante" />
      </div>
      <div class="field">
        <label>Seguridad para animales domésticos</label>
        <select name="safetyLevel">
          <option value="segura">🐾 Segura (No tóxica)</option>
          <option value="precaucion" selected>⚠️ Precaución / Por verificar</option>
          <option value="toxica">🚫 Tóxica para mascotas</option>
        </select>
      </div>
      <div class="field full">
        <label>Notas</label>
        <textarea name="notes" rows="2" placeholder="Cuidados especiales o recordatorios..."></textarea>
      </div>
      <div class="field full" style="flex-direction:row;justify-content:flex-end;gap:10px;">
        <button type="button" class="btn btn-secondary" data-close-modal>Cancelar</button>
        <button type="submit" class="btn btn-primary">Guardar planta</button>
      </div>
    </form>
  `);

  $("#manual-plant-form").onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const created = await api("/api/plants", {
        method: "POST",
        body: JSON.stringify({
          commonName: fd.get("commonName"),
          scientificName: fd.get("scientificName"),
          location: fd.get("location") || "Interior",
          photos: state.analyzeDraft.images,
          sunlight: { level: fd.get("sunLevel") },
          safety: (() => {
            const lvl = fd.get("safetyLevel") || "precaucion";
            const label = lvl === "segura" ? "No tóxica" : lvl === "toxica" ? "Tóxica" : "Verificar";
            return {
              level: lvl,
              cats: label,
              dogs: label,
              birds: label,
              rabbitsRodents: label,
              reptiles: label,
              kids: lvl === "segura" ? "No tóxica" : "Precaución",
              summary: "Configurado manualmente al crear la planta.",
            };
          })(),
          watering: {
            summerDays: Number(fd.get("summerDays")),
            winterDays: Number(fd.get("winterDays")),
          },
          notes: fd.get("notes"),
        }),
      });
      closeModal();
      state.analyzeDraft.images = [];
      await refreshData();
      navigate("detail", { plantId: created.id });
      toast("Planta agregada a Mi Jardín", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  };
}

// ---------- View 4: Calendario de Riego ----------

function renderCalendarView() {
  const enriched = state.plants
    .map((p) => ({ plant: p, ws: getWateringStatus(p) }))
    .sort((a, b) => a.ws.daysLeft - b.ws.daysLeft);

  const due = enriched.filter((x) => x.ws.daysLeft <= 0);
  const soon = enriched.filter((x) => x.ws.daysLeft > 0 && x.ws.daysLeft <= 7);
  const later = enriched.filter((x) => x.ws.daysLeft > 7);

  const renderGroup = (title, items) => {
    if (!items.length) return "";
    return `<section class="schedule-group">
      <h2 class="schedule-group-title">${title}</h2>
      <div class="schedule-list">
        ${items
          .map(({ plant, ws }) => {
            const cover = (plant.photos && plant.photos[0]) || "/icon.svg";
            return `<div class="schedule-row">
              <img src="${escapeHtml(cover)}" class="schedule-thumb" data-open-plant="${escapeHtml(plant.id)}" alt="" />
              <div class="schedule-info">
                <div class="schedule-name" data-open-plant="${escapeHtml(plant.id)}">${escapeHtml(plant.nickname || plant.commonName)}</div>
                <div class="schedule-sub">
                  <strong>${ws.label}</strong> · Próximo: ${formatDateShort(ws.nextDate.toISOString())} · Cada ${ws.interval} días · 📍 ${escapeHtml(plant.location)}
                </div>
                <div class="schedule-sub" style="margin-top:2px;">💡 ${escapeHtml(plant.watering?.checkMethod || "")}</div>
              </div>
              <button class="btn btn-sm btn-water" data-cal-water="${escapeHtml(plant.id)}">💧 Regada</button>
            </div>`;
          })
          .join("")}
      </div>
    </section>`;
  };

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Calendario de Riego</h1>
        <p class="page-subtitle">Organizado por prioridad según la temporada actual (${escapeHtml(state.config.season)}).</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <a class="btn btn-secondary btn-sm" href="/api/calendar.ics" download="la-senora-de-las-plantas-riegos.ics">📅 Exportar al Calendario (.ics)</a>
        <button class="btn btn-soft btn-sm" id="btn-notify-test">🔔 Activar avisos navegador</button>
      </div>
    </div>

    ${
      enriched.length
        ? `${renderGroup("🔴 Atrasadas o para regar hoy", due)}
           ${renderGroup("🟡 Próximos 7 días", soon)}
           ${renderGroup("🟢 Al día (más de 7 días)", later)}`
        : `<div class="empty-state">
            <div class="empty-emoji">💧</div>
            <h3>Aún no tienes plantas en el calendario</h3>
            <button class="btn btn-primary" data-nav="analyze">Analizar mi primera planta</button>
          </div>`
    }
  `;
}

function bindCalendarEvents() {
  $$("[data-open-plant]").forEach((el) => {
    el.onclick = () => navigate("detail", { plantId: el.dataset.openPlant });
  });

  $$("[data-cal-water]").forEach((btn) => {
    btn.onclick = async () => {
      const id = btn.dataset.calWater;
      btn.disabled = true;
      try {
        await api(`/api/plants/${id}/water`, { method: "POST", body: JSON.stringify({}) });
        await refreshData();
        render();
        toast("💧 ¡Riego registrado!", "success");
      } catch (err) {
        toast(err.message, "error");
        btn.disabled = false;
      }
    };
  });

  const notifyBtn = $("#btn-notify-test");
  if (notifyBtn) {
    notifyBtn.onclick = async () => {
      if (!("Notification" in window)) {
        toast("Tu navegador no soporta notificaciones locales. Usa 'Exportar al Calendario (.ics)'.");
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === "granted") {
        const due = state.plants.filter((p) => getWateringStatus(p).urgency === "due");
        new Notification("🌿 La señora de las Plantas App", {
          body: due.length
            ? `Tienes ${due.length} planta(s) pendientes de riego hoy.`
            : "¡Todas tus plantas están al día con el riego!",
        });
        toast("🔔 Notificaciones activadas", "success");
      } else {
        toast("Permiso de notificaciones denegado.");
      }
    };
  }
}

// ---------- View 5: Ajustes e IA ----------

function renderSettingsView() {
  const cfg = state.config;
  const hh = cfg.household || {};

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">Ajustes e Inteligencia Artificial</h1>
        <p class="page-subtitle">Configura tu clave gratuita de Gemini, tu hogar y acceso desde el celular.</p>
      </div>
    </div>

    <div style="display:flex;flex-direction:column;gap:20px;">
      <!-- Gemini API Key -->
      <section class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
          <h3 style="margin:0;font-family:var(--font-serif);color:var(--primary);">✨ Conexión con Gemini AI</h3>
          <span class="badge ${cfg.hasApiKey ? "badge-ok" : "badge-warn"}">
            ${cfg.hasApiKey ? `Conectado (${escapeHtml(cfg.apiKeyMasked)})` : "Sin API Key configurada"}
          </span>
        </div>

        <p style="margin-top:0;font-size:0.9rem;color:var(--text-muted);">
          Tu clave se guarda únicamente de forma local en este equipo (<code>data/config.json</code>).
          Puedes crear una clave gratuita en <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener" style="color:var(--primary);font-weight:600;">Google AI Studio ↗</a>.
        </p>

        <form id="form-ai-config" class="form-grid">
          <div class="field">
            <label>Gemini API Key</label>
            <input type="password" id="cfg-apikey" placeholder="${cfg.hasApiKey ? "Clave guardada (" + escapeHtml(cfg.apiKeyMasked) + ") — escribe para cambiar" : "Pega aquí tu clave AIza..."}" autocomplete="off" />
          </div>
          <div class="field">
            <label>Modelo de Visión ${cfg.liveModelsLoaded ? '<span style="font-weight:500;color:var(--ok);font-size:0.78rem;">(lista actualizada de tu API)</span>' : ""}</label>
            <select id="cfg-model">
              ${(() => {
                const list = Array.from(new Set([cfg.model, ...(cfg.validModels || ["gemini-3.8-flash"])].filter(Boolean)));
                return list
                  .map((m) => `<option value="${escapeHtml(m)}" ${cfg.model === m ? "selected" : ""}>${escapeHtml(m)}${m === "gemini-3.8-flash" || m === "gemini-3.5-flash-lite" ? " (Recomendado)" : ""}</option>`)
                  .join("");
              })()}
            </select>
          </div>
          <div class="field full" style="flex-direction:row;flex-wrap:wrap;gap:10px;">
            <button type="submit" class="btn btn-primary">Guardar configuración IA</button>
            <button type="button" class="btn btn-secondary" id="btn-test-key">🔌 Probar conexión</button>
            <button type="button" class="btn btn-soft" id="btn-refresh-models">🔄 Cargar modelos disponibles</button>
            ${cfg.hasApiKey ? `<button type="button" class="btn btn-danger-soft" id="btn-clear-key">Quitar clave</button>` : ""}
          </div>
        </form>
      </section>

      <!-- Perfil del hogar -->
      <section class="card">
        <h3 style="margin:0 0 12px;font-family:var(--font-serif);color:var(--primary);">🏡 Perfil de tu Hogar y Temporada</h3>
        <p style="margin-top:0;font-size:0.9rem;color:var(--text-muted);">
          La IA usa estos datos para priorizar alertas de toxicidad, elegir fertilizantes seguros y calcular la frecuencia de riego según la estación.
        </p>

        <form id="form-home-config" class="form-grid">
          <div class="field full">
            <label>¿Qué animales domésticos o personas vulnerables viven en casa?</label>
            <div class="toggle-grid">
              <label class="toggle-chip"><input type="checkbox" id="hh-cats" ${hh.hasCats ? "checked" : ""} /> 🐱 Gatos</label>
              <label class="toggle-chip"><input type="checkbox" id="hh-dogs" ${hh.hasDogs ? "checked" : ""} /> 🐶 Perros</label>
              <label class="toggle-chip"><input type="checkbox" id="hh-birds" ${hh.hasBirds ? "checked" : ""} /> 🐦 Aves</label>
              <label class="toggle-chip"><input type="checkbox" id="hh-rabbits" ${hh.hasRabbitsRodents ? "checked" : ""} /> 🐰 Conejos y roedores</label>
              <label class="toggle-chip"><input type="checkbox" id="hh-reptiles" ${hh.hasReptiles ? "checked" : ""} /> 🐢 Reptiles / tortugas</label>
              <label class="toggle-chip"><input type="checkbox" id="hh-kids" ${hh.hasKids ? "checked" : ""} /> 👶 Niños pequeños</label>
            </div>
          </div>
          <div class="field">
            <label>Estación actual</label>
            <select id="cfg-season">
              <option value="verano" ${cfg.season === "verano" ? "selected" : ""}>☀️ Verano</option>
              <option value="primavera" ${cfg.season === "primavera" ? "selected" : ""}>🌸 Primavera</option>
              <option value="otono" ${cfg.season === "otono" ? "selected" : ""}>🍂 Otoño</option>
              <option value="invierno" ${cfg.season === "invierno" ? "selected" : ""}>❄️ Invierno</option>
            </select>
          </div>
          <div class="field">
            <label>Nota sobre tu clima o espacio</label>
            <input id="cfg-climate" value="${escapeHtml(cfg.climateNote || "")}" placeholder="Ej. Departamento con balcón norte, clima seco..." />
          </div>
          <div class="field full">
            <button type="submit" class="btn btn-primary" style="width:fit-content;">Guardar perfil del hogar</button>
          </div>
        </form>
      </section>

      <!-- Acceso desde celular -->
      <section class="card">
        <h3 style="margin:0 0 10px;font-family:var(--font-serif);color:var(--primary);">📱 Usar desde tu celular (mismo Wi-Fi)</h3>
        <p style="margin-top:0;font-size:0.9rem;color:var(--text-muted);">
          Abre esta dirección en Safari o Chrome desde tu teléfono conectado al mismo Wi-Fi para sacar fotos directo con la cámara y ver las mismas plantas sincronizadas:
        </p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <code style="background:var(--surface-soft);border:1px solid var(--border);padding:10px 14px;border-radius:10px;font-size:0.95rem;font-weight:600;" id="local-url-text">${escapeHtml(cfg.localUrl || window.location.origin)}</code>
          <button class="btn btn-secondary btn-sm" id="btn-copy-url">📋 Copiar enlace</button>
        </div>
        <p style="margin:12px 0 0;font-size:0.83rem;color:var(--text-soft);">
          Tip: En el celular, toca "Compartir → Agregar a pantalla de inicio" para abrir La señora de las Plantas App como una app nativa.
        </p>
      </section>
    </div>
  `;
}

function bindSettingsEvents() {
  $("#form-ai-config").onsubmit = async (e) => {
    e.preventDefault();
    const apiKey = $("#cfg-apikey").value.trim();
    const model = $("#cfg-model").value;
    try {
      await api("/api/config", {
        method: "POST",
        body: JSON.stringify({ apiKey: apiKey || undefined, model }),
      });
      state.config.liveModelsLoaded = false;
      await refreshData();
      render();
      toast("✨ Configuración de Gemini guardada", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  };

  $("#btn-test-key").onclick = async () => {
    const btn = $("#btn-test-key");
    btn.disabled = true;
    btn.textContent = "Probando...";
    try {
      const typedKey = $("#cfg-apikey").value.trim();
      const model = $("#cfg-model").value;
      const res = await api("/api/test-key", {
        method: "POST",
        body: JSON.stringify({ apiKey: typedKey, model }),
      });
      toast(`✅ ¡Conexión exitosa con ${res.model}!`, "success");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "🔌 Probar conexión";
    }
  };

  const refreshModelsBtn = $("#btn-refresh-models");
  if (refreshModelsBtn) {
    refreshModelsBtn.onclick = async () => {
      refreshModelsBtn.disabled = true;
      refreshModelsBtn.textContent = "Consultando...";
      try {
        const res = await api("/api/models");
        if (Array.isArray(res.models) && res.models.length) {
          state.config.validModels = res.models;
          state.config.liveModelsLoaded = Boolean(res.live);
          render();
          toast(`🔄 ${res.models.length} modelos disponibles cargados`, "success");
        } else {
          toast("No se encontraron modelos adicionales.");
        }
      } catch (err) {
        toast(err.message, "error");
      } finally {
        refreshModelsBtn.disabled = false;
      }
    };
  }

  const clearBtn = $("#btn-clear-key");
  if (clearBtn) {
    clearBtn.onclick = async () => {
      if (!confirm("¿Quitar la API key guardada?")) return;
      await api("/api/config", { method: "POST", body: JSON.stringify({ apiKey: "__CLEAR__" }) });
      await refreshData();
      render();
      toast("API key eliminada");
    };
  }

  $("#form-home-config").onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api("/api/config", {
        method: "POST",
        body: JSON.stringify({
          season: $("#cfg-season").value,
          climateNote: $("#cfg-climate").value.trim(),
          household: {
            hasCats: $("#hh-cats").checked,
            hasDogs: $("#hh-dogs").checked,
            hasBirds: $("#hh-birds").checked,
            hasRabbitsRodents: $("#hh-rabbits").checked,
            hasReptiles: $("#hh-reptiles").checked,
            hasKids: $("#hh-kids").checked,
          },
        }),
      });
      await refreshData();
      render();
      toast("🏡 Perfil del hogar actualizado", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  };

  $("#btn-copy-url").onclick = async () => {
    const url = $("#local-url-text").textContent.trim();
    try {
      await navigator.clipboard.writeText(url);
      toast("Enlace copiado al portapapeles", "success");
    } catch {
      toast("Copia manualmente: " + url);
    }
  };
}

// ---------- Main Render Loop ----------

function render() {
  const container = $("#view-container");
  if (state.view === "garden") {
    container.innerHTML = renderGardenView();
    bindGardenEvents();
  } else if (state.view === "detail") {
    container.innerHTML = renderDetailView();
    bindDetailEvents();
  } else if (state.view === "analyze") {
    container.innerHTML = renderAnalyzeView();
    bindAnalyzeEvents();
  } else if (state.view === "calendar") {
    container.innerHTML = renderCalendarView();
    bindCalendarEvents();
  } else if (state.view === "settings") {
    container.innerHTML = renderSettingsView();
    bindSettingsEvents();
  }

  // Re-bind global nav triggers inside rendered view
  container.querySelectorAll("[data-nav]").forEach((el) => {
    el.onclick = () => navigate(el.dataset.nav);
  });
}

async function init() {
  $$("[data-nav]").forEach((el) => {
    el.onclick = () => navigate(el.dataset.nav);
  });

  try {
    await refreshData();
    render();
  } catch (err) {
    $("#view-container").innerHTML = `
      <div class="empty-state">
        <div class="empty-emoji">⚠️</div>
        <h3>No se pudo conectar con el servidor local</h3>
        <p style="color:var(--text-muted);">${escapeHtml(err.message)}</p>
      </div>`;
  }
}

init();
