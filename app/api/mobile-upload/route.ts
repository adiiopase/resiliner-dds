import { NextRequest, NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { user, token } = await getAuthenticatedUser(req);
    if (!user || !token) {
      return NextResponse.json({ error: "Authentification requise." }, { status: 401 });
    }

    const contentType = req.headers.get("content-type");
    const headers = new Headers({ Authorization: `Bearer ${token}` });
    if (contentType) headers.set("Content-Type", contentType);

    const response = await fetch(`${DDS_API_URL}/documents/upload`, {
      method: "POST",
      headers,
      body: await req.arrayBuffer(),
      cache: "no-store",
    });
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Erreur de connexion à l’API DDS pour l’upload mobile.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}
