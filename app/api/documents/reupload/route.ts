import { NextRequest, NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { user, token } = await getAuthenticatedUser(req);
    if (!user || !token) {
      return NextResponse.json({ error: "Non autorisé" }, { status: 401 });
    }

    const form = await req.formData();
    const documentId = form.get("documentId");
    const file = form.get("file");
    if (typeof documentId !== "string" || !documentId || !(file instanceof File)) {
      return NextResponse.json(
        { error: "Identifiant et nouveau fichier obligatoires." },
        { status: 400 },
      );
    }

    const forwardForm = new FormData();
    forwardForm.append("file", file, file.name);
    forwardForm.append("fileName", file.name);
    const response = await fetch(
      `${DDS_API_URL}/documents/${encodeURIComponent(documentId)}/replace`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: forwardForm,
        cache: "no-store",
      },
    );
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Erreur de connexion à l’API DDS pour le ré-upload.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}
