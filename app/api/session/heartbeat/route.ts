import { NextRequest, NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { user, token } = await getAuthenticatedUser(req);
    if (!user || !token) {
      return NextResponse.json({ error: "Non authentifié" }, { status: 401 });
    }

    const body = await req.json();
    const response = await fetch(`${DDS_API_URL}/session/heartbeat`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { "Content-Type": response.headers.get("content-type") || "application/json" },
    });
  } catch (error) {
    console.error("Erreur d’envoi du statut de présence à l’API DDS.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}
