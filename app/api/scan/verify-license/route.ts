import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { user, client: ddsClient } = await getAuthenticatedUser(req);

    if (!user || !ddsClient) {
      return NextResponse.json(
        { valid: false, error: "Utilisateur non connecté", message: "Veuillez vous connecter pour vérifier votre licence." },
        { status: 401 }
      );
    }

    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json(
        { valid: false, error: "Données de licence invalides." },
        { status: 400 }
      );
    }
    const licenseNumberInput =
      typeof body.licenseNumber === "string" ? body.licenseNumber.trim() : "";

    if (!licenseNumberInput) {
      return NextResponse.json(
        { valid: false, error: "Numéro manquant", message: "Veuillez renseigner un numéro de licence." },
        { status: 400 }
      );
    }

    // 1. Check in user_licenses table by license_number or ID for this user or global license registry
    const { data: licenses, error: dbErr } = await ddsClient
      .from("user_licenses")
      .select("*")
      .order("created_at", { ascending: false });

    if (dbErr) {
      console.error("Erreur requête licence:", dbErr.message);
      return NextResponse.json(
        { valid: false, error: "Impossible de vérifier la licence." },
        { status: 502 }
      );
    }

    const normalizedInput = licenseNumberInput.toLowerCase();
    const foundLicense = (licenses || []).find((license: {
      id: string;
      license_number?: string | null;
      user_id: string;
    }) =>
      license.user_id === user.id &&
      (license.id.toLowerCase() === normalizedInput ||
        license.license_number?.toLowerCase() === normalizedInput)
    ) || null;

    if (!foundLicense) {
      return NextResponse.json(
        {
          valid: false,
          error: "Licence introuvable",
          message: `Le numéro de licence "${licenseNumberInput}" n'existe pas ou n'est pas rattaché à votre compte.`,
        },
        { status: 404 }
      );
    }

    // 3. Verify validity duration and status
    const now = new Date();
    const validUntilDate = new Date(foundLicense.valid_until);

    if (foundLicense.status !== "active" || validUntilDate.getTime() <= now.getTime()) {
      return NextResponse.json(
        {
          valid: false,
          error: "Licence expirée",
          message: `Cette licence (${foundLicense.plan_name}) a expiré le ${validUntilDate.toLocaleDateString("fr-FR")}.`,
          license: {
            id: foundLicense.id,
            license_number: foundLicense.license_number || foundLicense.id,
            plan_name: foundLicense.plan_name,
            status: "expired",
            valid_until: foundLicense.valid_until,
          },
        },
        { status: 400 }
      );
    }

    // Calculate remaining days
    const diffMs = validUntilDate.getTime() - now.getTime();
    const remainingDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

    return NextResponse.json({
      valid: true,
      message: "Licence valide et vérifiée avec succès.",
      license: {
        id: foundLicense.id,
        license_number: foundLicense.license_number || foundLicense.id,
        plan_name: foundLicense.plan_name,
        license_type: foundLicense.license_type, // 'monthly' or 'yearly'
        valid_until: foundLicense.valid_until,
        valid_until_formatted: validUntilDate.toLocaleDateString("fr-FR", {
          day: "2-digit",
          month: "long",
          year: "numeric",
        }),
        remaining_days: remainingDays,
        storage_quota_mb: Math.round(foundLicense.storage_quota_bytes / (1024 * 1024)),
        status: "active",
      },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Erreur serveur";
    return NextResponse.json({ valid: false, error: "Erreur serveur", message: msg }, { status: 500 });
  }
}
