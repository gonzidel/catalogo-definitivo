import { getAdminContext } from "@/lib/auth/admin";
import AccessDenied from "@/components/admin-products/AccessDenied";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import TvSettingsForm from "./tv-settings-form";

export const dynamic = "force-dynamic";

export default async function AdminTvPage() {
  const ctx = await getAdminContext();
  if (!ctx) {
    return (
      <AccessDenied reason="Tu cuenta no tiene acceso al panel de administración." />
    );
  }

  const supabase = await createSupabaseServerClient();
  const { data } = await supabase
    .from("tv_local_settings")
    .select("youtube_playlist_id, youtube_playlist_url, updated_at")
    .eq("id", 1)
    .maybeSingle();

  return (
    <main style={{ padding: "28px 20px", maxWidth: 900, margin: "0 auto" }}>
      <h1 style={{ margin: "0 0 8px", fontSize: 28 }}>TV del local</h1>
      <p style={{ margin: "0 0 20px", color: "#666", lineHeight: 1.45 }}>
        Pegá los links de la música, uno por línea. La tele los pasa en orden,
        sin mostrar el video. Requiere login de admin. Sirve el link de cada
        tema de YouTube (con <code>v=</code> o <code>youtu.be</code>) o un
        audio directo (<code>.mp3</code>).
      </p>
      <TvSettingsForm
        initialPlaylistId={data?.youtube_playlist_id ?? null}
        initialPlaylistUrl={data?.youtube_playlist_url ?? null}
        initialUpdatedAt={data?.updated_at ?? null}
      />
    </main>
  );
}
