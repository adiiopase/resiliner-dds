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
  if (!isRecord(input) || typeof input.email !== "string") {
    return NextResponse.json({ error: "Adresse e-mail invalide." }, { status: 400 });
  }

  const email = input.email.trim();
  const serviceKey = process.env.DDS_API_SERVICE_KEY;
  if (!serviceKey || !isSmtpConfigured()) {
    return NextResponse.json(
      { error: "Le service d'envoi est temporairement indisponible." },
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
    backendResponse = await fetch(`${DDS_API_URL}/internal/auth/resend-verification`, {
      method: "POST",
      headers,
      body: JSON.stringify({ email }),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { error: "Le service d'envoi est temporairement indisponible." },
      { status: 503 },
    );
  }

  const result: unknown = await backendResponse.json().catch(() => null);
  if (!backendResponse.ok) {
    const details = isRecord(result) ? result : null;
    return NextResponse.json(
      {
        error: typeof details?.error === "string" ? details.error : "Demande impossible.",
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

  const resend = isRecord(result) ? result : null;
  if (resend?.should_send === true) {
    if (typeof resend.email !== "string" || typeof resend.verification_token !== "string") {
      return NextResponse.json(
        { error: "La confirmation n'a pas pu être préparée." },
        { status: 502 },
      );
    }

    try {
      await sendVerificationEmail(resend.email, resend.verification_token);
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error && typeof error.code === "string"
          ? error.code
          : "unknown";
      console.error("Échec du renvoi du courriel de confirmation", { code });
      return NextResponse.json(
        { error: "Le courriel n'a pas pu être envoyé. Réessayez plus tard." },
        { status: 503 },
      );
    }
  }

  return NextResponse.json(
    {
      message:
        "Si un compte attend la confirmation pour cette adresse, un nouveau lien lui sera envoyé.",
    },
    { status: 202, headers: { "Cache-Control": "no-store" } },
  );
}
