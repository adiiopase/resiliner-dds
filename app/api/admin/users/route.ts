import { NextRequest, NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { user, token } = await getAuthenticatedUser(req);
    const isManager =
      user?.role === "manager" ||
      user?.app_metadata?.role === "manager" ||
      user?.email?.toLowerCase() === "adiiopase@gmail.com" ||
      user?.email?.toLowerCase() === "adiopa@yahoo.fr";

    if (!user || !token) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }
    if (!isManager) {
      return NextResponse.json({ error: "Accès administrateur requis." }, { status: 403 });
    }

    const response = await fetch(`${DDS_API_URL}/admin/users`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    const body = await response.text();
    return new NextResponse(body, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Erreur de connexion à l’API DDS pour les utilisateurs.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}
