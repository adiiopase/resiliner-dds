import { NextRequest, NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

async function forward(
  req: NextRequest,
  id: string,
  method: "GET" | "DELETE",
) {
  const { user, token } = await getAuthenticatedUser(req);
  if (!user || !token) {
    return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
  }

  const response = await fetch(`${DDS_API_URL}/documents/${encodeURIComponent(id)}`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const body = await response.text();
  if (!response.ok) {
    return new NextResponse(body, {
      status: response.status,
      headers: { "Content-Type": response.headers.get("content-type") || "application/json" },
    });
  }

  if (method === "GET") {
    const payload = JSON.parse(body);
    const document = payload.document || payload.data;
    if (document) {
      document.download_url = `${new URL(req.url).origin}/api/documents/${encodeURIComponent(id)}/download`;
    }
    return NextResponse.json({ ...payload, document }, { headers: { "Cache-Control": "no-store" } });
  }

  return new NextResponse(body, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("content-type") || "application/json" },
  });
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    return await forward(req, id, "GET");
  } catch (error) {
    console.error("Erreur de connexion à l’API DDS pour le document.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    return await forward(req, id, "DELETE");
  } catch (error) {
    console.error("Erreur de connexion à l’API DDS pour la suppression.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}
