import { isIP } from "node:net";
import { NextRequest, NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";
import { isSmtpConfigured, sendVerificationEmail } from "@/lib/ddsMailer";

export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function POST(request: NextRequest) {
  const input: unknown = await request.json().catch(() => null);
  if (!isRecord(input)) {
    return NextResponse.json({ error: "Données d'inscription invalides." }, { status: 400 });
  }

  const { email, password } = input;
  if (typeof email !== "string" || typeof password !== "string") {
    return NextResponse.json({ error: "Données d'inscription invalides." }, { status: 400 });
  }
  if (password.length < 6) {
    return NextResponse.json(
      { error: "Le mot de passe doit comporter au moins 6 caractères." },
      { status: 400 },
    );
  }

  const serviceKey = process.env.DDS_API_SERVICE_KEY;
  if (!serviceKey || !isSmtpConfigured()) {
    return NextResponse.json(
      { error: "Le service d'inscription n'est pas configuré." },
      { status: 503 },
    );
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };
  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0].trim();
  if (clientIp && isIP(clientIp)) {
    headers["X-DDS-Client-IP"] = clientIp;
  }

  let backendResponse: Response;
  try {
    backendResponse = await fetch(`${DDS_API_URL}/internal/auth/signup`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email, password }),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { error: "Le service d'inscription est temporairement indisponible." },
      { status: 503 },
    );
  }

  const result: unknown = await backendResponse.json().catch(() => null);
  if (!backendResponse.ok) {
    const details = isRecord(result) ? result : null;
    return NextResponse.json(
      {
        error: typeof details?.error === "string" ? details.error : "Inscription impossible.",
        ...(typeof details?.code === "string" ? { code: details.code } : {}),
      },
      {
        status: backendResponse.status,
        headers: backendResponse.headers.has("retry-after")
          ? { "Retry-After": backendResponse.headers.get("retry-after") || "" }
          : undefined,
      },
    );
  }

  const created = isRecord(result) ? result : null;
  if (created?.created === true) {
    if (
      typeof created.email !== "string" ||
      typeof created.verification_token !== "string"
    ) {
      return NextResponse.json(
        { error: "La confirmation n'a pas pu être préparée." },
        { status: 502 },
      );
    }

    try {
      await sendVerificationEmail(created.email, created.verification_token);
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error && typeof error.code === "string"
          ? error.code
          : "unknown";
      console.error("Échec de l'envoi du courriel de confirmation", { code });
      return NextResponse.json(
        { error: "Le courriel n'a pas pu être envoyé. Réessayez ou demandez un nouveau lien." },
        { status: 503 },
      );
    }
  }

  return NextResponse.json(
    {
      message:
        "Si cette adresse peut être inscrite, un courriel de confirmation va lui être envoyé. Consultez aussi vos courriers indésirables.",
    },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}
