import { readdir } from "node:fs/promises";
import path from "node:path";
import { DDS_API_URL } from "@/lib/ddsClient";

const allowedImageExtension = /\.(avif|gif|jpe?g|png|webp)$/i;

export async function GET() {
  try {
    const response = await fetch(`${DDS_API_URL}/homepage-banners`, {
      cache: "no-store",
    });
    if (response.ok) {
      const payload = await response.json();
      const banners = payload.images || payload.data || [];
      return Response.json(
        {
          images: banners.map((banner: { title?: string; alt_text?: string; image_url?: string }) => ({
            src: banner.image_url,
            alt: banner.alt_text || banner.title || "",
          })),
        },
        { headers: { "Cache-Control": "no-store, max-age=0" } },
      );
    }

    console.error(`L’API DDS a répondu ${response.status} pour les bannières.`);
  } catch (error) {
    console.error("API DDS indisponible pour les bannières publiques.", error);
  }

  try {
    const imageDirectory = path.join(process.cwd(), "public", "images", "carousel");
    const entries = await readdir(imageDirectory, { withFileTypes: true });
    const images = entries
      .filter((entry) => entry.isFile() && allowedImageExtension.test(entry.name))
      .map((entry) => ({
        src: `/images/carousel/${encodeURIComponent(entry.name)}`,
        alt: entry.name.replace(/\.[^.]+$/, "").replace(/[-_]/g, " "),
      }))
      .sort((left, right) => left.src.localeCompare(right.src));

    return Response.json(
      { images },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  } catch (error) {
    console.error("Impossible de charger les images locales du carrousel.", error);
    return Response.json({ error: "Images du carrousel indisponibles." }, { status: 500 });
  }
}
