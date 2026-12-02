import { NextRequest, NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const { user, token } = await getAuthenticatedUser(req);
    if (!user || !token) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const response = await fetch(
      `${DDS_API_URL}/documents/download/${encodeURIComponent(id)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      },
    );
    if (!response.ok) {
      return new NextResponse(await response.text(), {
        status: response.status,
        headers: { "Content-Type": response.headers.get("content-type") || "application/json" },
      });
    }

    const headers = new Headers();
    const contentType = response.headers.get("content-type");
    const contentDisposition = response.headers.get("content-disposition");
    if (contentType) headers.set("Content-Type", contentType);
    if (contentDisposition) headers.set("Content-Disposition", contentDisposition);
    headers.set("Cache-Control", "private, no-store");
    return new NextResponse(response.body, { status: response.status, headers });
  } catch (error) {
    console.error("Erreur de connexion à l’API DDS pour le téléchargement.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}
