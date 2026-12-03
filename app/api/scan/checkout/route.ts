import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { createPaidInvoice } from "@/lib/ddsInternal";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const { user, client: ddsClient } = await getAuthenticatedUser(req);

    if (!user || !ddsClient) {
      return NextResponse.json(
        { error: "Non autorisé", message: "Veuillez vous connecter pour valider la facturation du scan." },
        { status: 401 }
      );
    }

    const body = await req.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Données de scan invalides." }, { status: 400 });
    }
    const {
      paymentMethod, // 'license' or 'direct'
      licenseNumber = "",
      licenseId = null,
      totalBytes = 0,
      scanCount = 1,
      documentIds = [],
    } = body;

    if (paymentMethod !== "license" && paymentMethod !== "direct") {
      return NextResponse.json({ error: "Mode de paiement invalide." }, { status: 400 });
    }
    if (
      !Number.isSafeInteger(totalBytes) ||
      totalBytes < 0 ||
      !Number.isSafeInteger(scanCount) ||
      scanCount < 1 ||
      !Array.isArray(documentIds) ||
      !documentIds.every((id: unknown) => typeof id === "string") ||
      typeof licenseNumber !== "string" ||
      (licenseId !== null && typeof licenseId !== "string")
    ) {
      return NextResponse.json({ error: "Données de scan invalides." }, { status: 400 });
    }

    // Quantités obligatoirement en nombres entiers sans décimales
    const totalMb = Math.max(1, Math.ceil(totalBytes / (1024 * 1024))); // Nombre entier de Mo
    const pricePerMbCents = 10; // 0.10 € TTC = 10 centimes par Mo

    let invoiceAmountTtcCents = 0;
    let invoiceAmountHtCents = 0;
    let invoiceDescription = "";
    let licenseUsedId: string | null = null;
    let activeLicenseInfo: { plan_name: string; valid_until: string; license_number?: string } | null = null;

    if (paymentMethod === "license") {
      // 1. Verify license in user_licenses
      const { data: licenses, error: licenseError } = await ddsClient
        .from("user_licenses")
        .select("*")
        .eq("status", "active")
        .order("valid_until", { ascending: false });
      if (licenseError) {
        return NextResponse.json({ error: "Impossible de vérifier la licence." }, { status: 502 });
      }

      const cleanLicenseNumber = licenseNumber.trim().toLowerCase();
      const matchedLic = (licenses || []).filter((license: {
        id: string;
        license_number?: string | null;
        user_id: string;
      }) => {
        if (licenseId) return license.id === licenseId;
        if (cleanLicenseNumber) {
          return (
            license.id.toLowerCase() === cleanLicenseNumber ||
            license.license_number?.toLowerCase() === cleanLicenseNumber
          );
        }
        return license.user_id === user.id;
      });
      const foundLicense = matchedLic[0] || null;

      if (
        !foundLicense ||
        foundLicense.status !== "active" ||
        new Date(foundLicense.valid_until).getTime() <= Date.now()
      ) {
        return NextResponse.json(
          {
            error: "Licence invalide ou expirée",
            message: "La licence renseignée n'est pas active ou est expirée. Veuillez saisir un numéro de licence valide.",
          },
          { status: 400 }
        );
      }

      licenseUsedId = foundLicense.id;
      activeLicenseInfo = {
        plan_name: foundLicense.plan_name,
        valid_until: foundLicense.valid_until,
        license_number: foundLicense.license_number || foundLicense.id,
      };
      invoiceAmountTtcCents = 0;
      invoiceAmountHtCents = 0;
      invoiceDescription = `Numérisation Souveraine (${scanCount} document(s), ${totalMb} Mo) - Inclus dans Licence N° ${
        foundLicense.license_number || foundLicense.id
      } (${foundLicense.plan_name})`;
    } else {
      // Direct payment per MB (Integer quantity)
      invoiceAmountTtcCents = totalMb * pricePerMbCents; // Nombre entier en centimes
      invoiceAmountHtCents = Math.round(invoiceAmountTtcCents / 1.2);
      invoiceDescription = `Numérisation Souveraine (${scanCount} document(s), ${totalMb} Mo au tarif de 0,10 €/Mo - Paiement Stripe)`;
    }

    const year = new Date().getFullYear();
    const invoiceNumber = `FAC-SCAN-${year}-${Math.floor(10000 + Math.random() * 90000)}`;

    const isDirectPayment = paymentMethod === "direct";

    // 2. If direct payment, DO NOT CREATE AN INVOICE YET in the database!
    // The invoice will ONLY be inserted when Stripe payment is confirmed (payment_status === 'paid').
    if (isDirectPayment) {
      const secretKey = process.env.STRIPE_SECRET_KEY;
      if (!secretKey) {
        return NextResponse.json(
          { error: "Stripe non configuré", message: "La clé STRIPE_SECRET_KEY est manquante." },
          { status: 503 }
        );
      }

      const stripe = new Stripe(secretKey);
      const origin = new URL(req.url).origin;
      const stripeChargeAmount = Math.max(50, invoiceAmountTtcCents); // minimum 50 cents EUR on Stripe

      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        line_items: [
          {
            price_data: {
              currency: "eur",
              product_data: {
                name: `Numérisation & Scan Mobile (${scanCount} scan(s), ${totalMb} Mo)`,
                description: `Facture N° ${invoiceNumber} - DigitalDocs Solutions`,
              },
              unit_amount: stripeChargeAmount,
            },
            quantity: 1,
          },
        ],
        metadata: {
          user_id: user.id,
          invoice_number: invoiceNumber,
          description: invoiceDescription,
          scan_count: String(scanCount),
          total_bytes: String(totalBytes),
          total_mb: String(totalMb),
          amount_cents: String(invoiceAmountTtcCents),
          amount_ht_cents: String(invoiceAmountHtCents),
          document_ids: JSON.stringify(documentIds),
          source: "mobile-scan",
        },
        success_url: `${origin}/documents/scan?payment=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/documents/scan?payment=cancelled`,
        billing_address_collection: "auto",
      });

      return NextResponse.json({
        success: true,
        stripeCheckout: true,
        checkoutUrl: session.url,
      });
    }

    // 3. If License payment -> Immediate confirmation and paid invoice creation
    const serviceKey = process.env.DDS_API_SERVICE_KEY;
    if (!serviceKey) {
      return NextResponse.json({ error: "Service de facturation non configuré." }, { status: 503 });
    }
    const invoice = await createPaidInvoice({
      user_id: user.id,
      invoice_number: invoiceNumber,
      description: invoiceDescription,
      amount_cents: 0,
      license_id: licenseUsedId,
      metadata: {
        scan_count: scanCount,
        total_bytes: totalBytes,
        document_ids: documentIds,
        payment_method: "license",
        license_number: activeLicenseInfo?.license_number || null,
        license_applied: activeLicenseInfo ? activeLicenseInfo.plan_name : "Licence Vérifiée",
      },
    }, serviceKey);

    return NextResponse.json({
      success: true,
      stripeCheckout: false,
      message: "Paiement validé avec succès par votre licence souveraine.",
      invoice,
      license: activeLicenseInfo,
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : "Erreur interne";
    console.error("Erreur checkout scan:", err);
    return NextResponse.json({ error: "Erreur serveur", message: errorMsg }, { status: 500 });
  }
}
