// admin/tv.js — links de música de la TV del local (requiere admin)
import { requireAuth } from "./admin-auth.js?v=m260607";
import { supabase } from "../scripts/supabase-client.js?v=m260607";

const SETTINGS_ID = 1;

function setStatus(msg, kind) {
  const el = document.getElementById("status");
  if (!el) return;
  el.textContent = msg || "";
  el.className = "status" + (kind ? ` ${kind}` : "");
}

function setMeta(html) {
  const el = document.getElementById("meta");
  if (el) el.innerHTML = html;
}

function classifyMusicLine(text) {
  const line = String(text || "").trim();
  if (!line) return null;

  let video = line.match(/[?&]v=([A-Za-z0-9_-]{11})/);
  if (!video) video = line.match(/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (!video) {
    video = line.match(/youtube\.com\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/i);
  }
  if (video && /youtube|youtu\.be/i.test(line)) {
    return { type: "yt", id: video[1] };
  }
  if (/^[A-Za-z0-9_-]{11}$/.test(line)) return { type: "yt", id: line };

  if (/[?&]list=(?:RD|PLRD)/i.test(line)) {
    return {
      type: "bad",
      error: "es un mix o radio (RD). Copiá el link de cada tema: tiene que verse v=.",
    };
  }

  const playlist = line.match(/[?&]list=(PL[A-Za-z0-9_-]+)/i);
  if (playlist && /youtube|youtu\.be/i.test(line)) {
    return { type: "ytlist", id: playlist[1] };
  }

  if (/^https?:\/\//i.test(line) && /\.(mp3|m4a|aac|ogg|wav)(\?|#|$)/i.test(line)) {
    return { type: "audio", url: line };
  }

  if (/youtube|youtu\.be/i.test(line)) {
    return {
      type: "bad",
      error: "no tiene un tema (v= o youtu.be). Abrí el video y copiá ese link.",
    };
  }

  return {
    type: "bad",
    error: "no lo reconozco. Usá un link de YouTube o un audio .mp3 / .m4a / .ogg.",
  };
}

function parseMusicLinks(raw) {
  const lines = String(raw || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!lines.length) {
    return { ok: false, error: "Pegá al menos un link, uno por línea." };
  }

  const tracks = [];
  for (let i = 0; i < lines.length; i++) {
    const track = classifyMusicLine(lines[i]);
    if (!track || track.type === "bad") {
      return {
        ok: false,
        error: "Línea " + (i + 1) + ": " + (track && track.error ? track.error : "link vacío."),
      };
    }
    tracks.push(track);
  }

  const ytLists = tracks.filter((t) => t.type === "ytlist").length;
  if (ytLists && tracks.length > 1) {
    return {
      ok: false,
      error: "Si pegás varios links, usá el link de cada tema (con v=), no una playlist.",
    };
  }

  const yt = tracks.filter((t) => t.type === "yt").length;
  const audio = tracks.filter((t) => t.type === "audio").length;
  const parts = [];
  if (yt) parts.push(yt + (yt === 1 ? " tema de YouTube" : " temas de YouTube"));
  if (audio) parts.push(audio + (audio === 1 ? " audio" : " audios"));
  if (ytLists) parts.push("1 playlist de YouTube");

  return {
    ok: true,
    text: lines.join("\n"),
    summary: parts.join(" · ") || tracks.length + " links",
  };
}

let savedLines = [];
let savingLines = false;

function trackKey(track) {
  if (!track || track.type === "bad") return "";
  if (track.type === "audio") return "audio:" + track.url;
  return track.type + ":" + track.id;
}

function filenameTitle(url) {
  try {
    const path = decodeURIComponent(new URL(url).pathname.split("/").pop() || "Audio");
    return path.replace(/\.(mp3|m4a|aac|ogg|wav)$/i, "") || "Audio";
  } catch {
    return "Audio";
  }
}

async function resolveTitle(track, line) {
  if (!track || track.type === "bad") return line;
  if (track.type === "audio") return filenameTitle(track.url);
  const watch =
    track.type === "ytlist"
      ? "https://www.youtube.com/playlist?list=" + track.id
      : "https://www.youtube.com/watch?v=" + track.id;
  try {
    const res = await fetch(
      "https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(watch)
    );
    if (!res.ok) return track.type === "ytlist" ? "Playlist de YouTube" : "Tema de YouTube";
    const data = await res.json();
    return (data && data.title) || (track.type === "ytlist" ? "Playlist de YouTube" : "Tema de YouTube");
  } catch {
    return track.type === "ytlist" ? "Playlist de YouTube" : "Tema de YouTube";
  }
}

function renderTrackList() {
  const list = document.getElementById("track-list");
  if (!list) return;
  list.innerHTML = "";

  if (!savedLines.length) {
    const empty = document.createElement("li");
    empty.className = "track-empty";
    empty.textContent = "Todavía no hay temas cargados.";
    list.appendChild(empty);
    return;
  }

  savedLines.forEach((line, index) => {
    const track = classifyMusicLine(line);
    const li = document.createElement("li");
    li.className = "track-row";

    const name = document.createElement("span");
    name.className = "track-name";
    name.textContent = "Cargando nombre…";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn-secondary track-remove";
    btn.textContent = "Quitar";
    btn.addEventListener("click", () => {
      removeTrack(index).catch((err) => console.error("[admin/tv]", err));
    });

    li.appendChild(name);
    li.appendChild(btn);
    list.appendChild(li);

    resolveTitle(track, line).then((title) => {
      name.textContent = title;
    });
  });
}

function formatWhen(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-AR", {
      timeZone: "America/Argentina/Buenos_Aires",
    });
  } catch {
    return String(iso);
  }
}

async function loadSettings() {
  const { data, error } = await supabase
    .from("tv_local_settings")
    .select("youtube_playlist_id, youtube_playlist_url, updated_at, updated_by")
    .eq("id", SETTINGS_ID)
    .maybeSingle();

  if (error) {
    setStatus(
      "No se pudo leer la config. ¿Está aplicada la migración 383 en Supabase? " +
        (error.message || ""),
      "err"
    );
    setMeta("Error de lectura.");
    return null;
  }

  const stored = data?.youtube_playlist_url || data?.youtube_playlist_id || "";
  savedLines = String(stored)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  renderTrackList();

  if (!savedLines.length) {
    setMeta("Sin música. La tele queda en silencio hasta que agregues un tema.");
  } else {
    const parsed = parseMusicLinks(savedLines.join("\n"));
    const summary = parsed.ok ? parsed.summary : "hay un link que la tele no puede reproducir";
    setMeta(`En la tele: ${summary}<br>Actualizada: ${formatWhen(data?.updated_at)}`);
    if (!parsed.ok) setStatus(parsed.error, "warn");
  }
  return data;
}

async function persistLines(lines, okMsg) {
  if (savingLines) return false;
  savingLines = true;
  const saveBtn = document.getElementById("save-btn");
  const clearBtn = document.getElementById("clear-btn");
  if (saveBtn) saveBtn.disabled = true;
  if (clearBtn) clearBtn.disabled = true;

  try {
    const musicText = lines.length ? lines.join("\n") : null;
    const {
      data: { user },
    } = await supabase.auth.getUser();

    const payload = {
      id: SETTINGS_ID,
      youtube_playlist_id: null,
      youtube_playlist_url: musicText,
      updated_at: new Date().toISOString(),
      updated_by: user?.id || null,
    };

    const { error } = await supabase
      .from("tv_local_settings")
      .upsert(payload, { onConflict: "id" });

    if (error) {
      setStatus("Error al guardar: " + (error.message || error), "err");
      return false;
    }

    setStatus(okMsg, "ok");
    await loadSettings();
    return true;
  } finally {
    savingLines = false;
    if (saveBtn) saveBtn.disabled = false;
    if (clearBtn) clearBtn.disabled = false;
  }
}

async function addFromInput() {
  const raw = document.getElementById("playlist-url")?.value || "";
  const parsed = parseMusicLinks(raw);
  if (!parsed.ok) {
    setStatus(parsed.error, "err");
    return;
  }

  const incoming = parsed.text.split("\n");
  const merged = savedLines.slice();
  const seen = new Set(
    merged.map((line) => trackKey(classifyMusicLine(line))).filter(Boolean)
  );
  let added = 0;

  incoming.forEach((line) => {
    const key = trackKey(classifyMusicLine(line));
    if (!key || seen.has(key)) return;
    seen.add(key);
    merged.push(line);
    added += 1;
  });

  if (!added) {
    setStatus("Esos temas ya están en la lista.", "warn");
    return;
  }

  const all = parseMusicLinks(merged.join("\n"));
  if (!all.ok) {
    setStatus(all.error, "err");
    return;
  }

  const ok = await persistLines(
    merged,
    added === 1 ? "Tema agregado a la lista." : added + " temas agregados a la lista."
  );
  if (ok) {
    const input = document.getElementById("playlist-url");
    if (input) input.value = "";
  }
}

async function removeTrack(index) {
  const next = savedLines.filter((_, i) => i !== index);
  await persistLines(
    next,
    next.length ? "Tema quitado de la lista." : "Lista vacía. La tele queda en silencio en el próximo refresh."
  );
}

async function init() {
  const user = await requireAuth();
  if (!user) return;

  document.getElementById("save-btn")?.addEventListener("click", () => {
    addFromInput().catch((err) => console.error("[admin/tv]", err));
  });
  document.getElementById("clear-btn")?.addEventListener("click", () => {
    if (confirm("¿Vaciar la lista de música de la TV?")) {
      persistLines([], "Lista vacía. La tele queda en silencio en el próximo refresh.").catch((err) =>
        console.error("[admin/tv]", err)
      );
    }
  });

  await loadSettings();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    init().catch((err) => console.error("[admin/tv]", err));
  });
} else {
  init().catch((err) => console.error("[admin/tv]", err));
}
