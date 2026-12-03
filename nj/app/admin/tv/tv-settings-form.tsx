"use client";

import { useEffect, useMemo, useState } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type Props = {
  initialPlaylistId: string | null;
  initialPlaylistUrl: string | null;
  initialUpdatedAt: string | null;
};

type MusicTrack =
  | { type: "yt"; id: string }
  | { type: "ytlist"; id: string }
  | { type: "audio"; url: string }
  | { type: "bad"; error: string };

function classifyMusicLine(text: string): MusicTrack | null {
  const line = text.trim();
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

function parseMusicLinks(raw: string):
  | { ok: true; text: string; summary: string }
  | { ok: false; error: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (!lines.length) {
    return { ok: false, error: "Pegá al menos un link, uno por línea." };
  }

  const tracks: MusicTrack[] = [];
  for (let i = 0; i < lines.length; i++) {
    const track = classifyMusicLine(lines[i]);
    if (!track || track.type === "bad") {
      return {
        ok: false,
        error:
          "Línea " +
          (i + 1) +
          ": " +
          (track && track.type === "bad" ? track.error : "link vacío."),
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
  const parts: string[] = [];
  if (yt) parts.push(yt + (yt === 1 ? " tema de YouTube" : " temas de YouTube"));
  if (audio) parts.push(audio + (audio === 1 ? " audio" : " audios"));
  if (ytLists) parts.push("1 playlist de YouTube");

  return {
    ok: true,
    text: lines.join("\n"),
    summary: parts.join(" · ") || tracks.length + " links",
  };
}

function trackKey(track: MusicTrack | null): string {
  if (!track || track.type === "bad") return "";
  if (track.type === "audio") return "audio:" + track.url;
  return track.type + ":" + track.id;
}

function filenameTitle(url: string): string {
  try {
    const path = decodeURIComponent(new URL(url).pathname.split("/").pop() || "Audio");
    return path.replace(/\.(mp3|m4a|aac|ogg|wav)$/i, "") || "Audio";
  } catch {
    return "Audio";
  }
}

async function resolveTitle(line: string): Promise<string> {
  const track = classifyMusicLine(line);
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
    const data = (await res.json()) as { title?: string };
    return data.title || (track.type === "ytlist" ? "Playlist de YouTube" : "Tema de YouTube");
  } catch {
    return track.type === "ytlist" ? "Playlist de YouTube" : "Tema de YouTube";
  }
}

function splitLines(raw: string | null): string[] {
  return String(raw || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function TvSettingsForm({
  initialPlaylistId,
  initialPlaylistUrl,
  initialUpdatedAt,
}: Props) {
  const [draft, setDraft] = useState("");
  const [savedLines, setSavedLines] = useState<string[]>(() =>
    splitLines(initialPlaylistUrl || initialPlaylistId)
  );
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt);
  const [status, setStatus] = useState<{
    kind: "" | "ok" | "warn" | "err";
    msg: string;
  }>({ kind: "", msg: "" });
  const [busy, setBusy] = useState(false);

  const savedKey = savedLines.join("\n");

  useEffect(() => {
    let cancelled = false;
    savedLines.forEach((line) => {
      void resolveTitle(line).then((title) => {
        if (cancelled) return;
        setTitles((prev) => (prev[line] === title ? prev : { ...prev, [line]: title }));
      });
    });
    return () => {
      cancelled = true;
    };
  }, [savedKey, savedLines]);

  const meta = useMemo(() => {
    if (!savedLines.length) {
      return "Sin música. La tele queda en silencio hasta que agregues un tema.";
    }
    const parsed = parseMusicLinks(savedLines.join("\n"));
    const when = updatedAt
      ? new Date(updatedAt).toLocaleString("es-AR", {
          timeZone: "America/Argentina/Buenos_Aires",
        })
      : "—";
    const summary = parsed.ok
      ? parsed.summary
      : "hay un link que la tele no puede reproducir";
    return `En la tele: ${summary} · Actualizada: ${when}`;
  }, [savedLines, updatedAt]);

  async function persist(lines: string[], okMsg: string) {
    setBusy(true);
    setStatus({ kind: "", msg: "" });
    try {
      const musicText = lines.length ? lines.join("\n") : null;

      const supabase = getSupabaseBrowserClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();

      const payload = {
        id: 1,
        youtube_playlist_id: null,
        youtube_playlist_url: musicText,
        updated_at: new Date().toISOString(),
        updated_by: user?.id ?? null,
      };

      const { error } = await supabase
        .from("tv_local_settings")
        .upsert(payload, { onConflict: "id" });

      if (error) {
        setStatus({
          kind: "err",
          msg: "Error al guardar: " + (error.message || String(error)),
        });
        return;
      }

      setSavedLines(lines);
      setUpdatedAt(payload.updated_at);
      setStatus({ kind: "ok", msg: okMsg });
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function addFromDraft() {
    const parsed = parseMusicLinks(draft);
    if (!parsed.ok) {
      setStatus({ kind: "err", msg: parsed.error });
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
      setStatus({ kind: "warn", msg: "Esos temas ya están en la lista." });
      return;
    }

    const all = parseMusicLinks(merged.join("\n"));
    if (!all.ok) {
      setStatus({ kind: "err", msg: all.error });
      return;
    }

    const ok = await persist(
      merged,
      added === 1 ? "Tema agregado a la lista." : added + " temas agregados a la lista."
    );
    if (ok) setDraft("");
  }

  return (
    <div style={{ maxWidth: 720 }}>
      <label style={{ display: "block", marginBottom: 8, fontWeight: 600 }}>
        Agregar links (uno por línea)
      </label>
      <textarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={"https://www.youtube.com/watch?v=…\nhttps://youtu.be/…\nhttps://ejemplo.com/tema.mp3"}
        disabled={busy}
        rows={5}
        spellCheck={false}
        style={{
          width: "100%",
          padding: "12px 14px",
          borderRadius: 8,
          border: "1px solid #ddd",
          fontSize: 15,
          boxSizing: "border-box",
          marginBottom: 14,
          fontFamily: "inherit",
          lineHeight: 1.45,
          resize: "vertical",
        }}
      />
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <button
          type="button"
          disabled={busy}
          onClick={() => void addFromDraft()}
          style={{
            padding: "10px 18px",
            borderRadius: 8,
            border: "none",
            background: "#CD844D",
            color: "#fff",
            fontWeight: 700,
            cursor: busy ? "wait" : "pointer",
          }}
        >
          Agregar a la lista
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (confirm("¿Vaciar la lista de música de la TV?")) {
              void persist([], "Lista vacía. La tele queda en silencio en el próximo refresh.");
            }
          }}
          style={{
            padding: "10px 18px",
            borderRadius: 8,
            border: "1px solid #ddd",
            background: "#f5f5f5",
            cursor: busy ? "wait" : "pointer",
          }}
        >
          Vaciar lista
        </button>
        <a
          href="/tv-fyl-7k3q/"
          target="_blank"
          rel="noopener noreferrer"
          style={{
            padding: "10px 18px",
            borderRadius: 8,
            border: "1px solid #ddd",
            background: "#fff",
            textDecoration: "none",
            color: "#333",
          }}
        >
          Abrir TV
        </a>
      </div>
      <p
        style={{
          marginTop: 14,
          color:
            status.kind === "err"
              ? "#b91c1c"
              : status.kind === "warn"
                ? "#9a3412"
                : status.kind === "ok"
                  ? "#166534"
                  : "#555",
          minHeight: "1.3em",
        }}
      >
        {status.msg}
      </p>
      <ul style={{ listStyle: "none", margin: "16px 0 0", padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {savedLines.length === 0 ? (
          <li style={{ color: "#777", fontSize: 14 }}>Todavía no hay temas cargados.</li>
        ) : (
          savedLines.map((line, index) => (
            <li
              key={trackKey(classifyMusicLine(line)) || line}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                padding: "10px 12px",
                border: "1px solid #eee",
                borderRadius: 8,
                background: "#fafafa",
              }}
            >
              <span style={{ flex: 1, minWidth: 0, fontSize: 15 }}>
                {titles[line] || "Cargando nombre…"}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const next = savedLines.filter((_, i) => i !== index);
                  void persist(
                    next,
                    next.length
                      ? "Tema quitado de la lista."
                      : "Lista vacía. La tele queda en silencio en el próximo refresh."
                  );
                }}
                style={{
                  padding: "8px 12px",
                  borderRadius: 8,
                  border: "1px solid #ddd",
                  background: "#fff",
                  cursor: busy ? "wait" : "pointer",
                }}
              >
                Quitar
              </button>
            </li>
          ))
        )}
      </ul>
      <p style={{ marginTop: 8, color: "#777", fontSize: 13 }}>{meta}</p>
    </div>
  );
}
