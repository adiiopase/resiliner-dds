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
        { success: false, error: "Non autorisé", message: "Veuillez vous connecter." },
        { status: 401 }
      );
    }

    const body = await req.json();
    const sessionId = body?.sessionId;

    if (typeof sessionId !== "string" || sessionId === "") {
      return NextResponse.json(
        { success: false, error: "Paramètres manquants", message: "Le sessionId Stripe est requis." },
        { status: 400 }
      );
    }

    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      return NextResponse.json(
        { success: false, error: "Configuration Stripe manquante" },
        { status: 503 }
      );
    }

    const stripe = new Stripe(secretKey);
    const session = await stripe.checkout.sessions.retrieve(sessionId);

    const meta = session.metadata || {};
    if (
      session.mode !== "payment" ||
      session.status !== "complete" ||
      session.payment_status !== "paid"
    ) {
      return NextResponse.json({
        success: false,
        payment_status: session.payment_status,
        message: "Le paiement Stripe n'a pas été validé. Aucune facture n'a été créée.",
      });
    }
    if (meta.user_id !== user.id || meta.source !== "mobile-scan") {
      return NextResponse.json({ success: false, error: "Cette session ne vous appartient pas." }, { status: 403 });
    }
    if (session.amount_total === null || !Number.isSafeInteger(session.amount_total)) {
      return NextResponse.json({ success: false, error: "Montant Stripe invalide." }, { status: 400 });
    }

    {
      const invoiceNumber = meta.invoice_number || `FAC-SCAN-${new Date().getFullYear()}-${Math.floor(10000 + Math.random() * 90000)}`;
      const description = meta.description || `Numérisation Souveraine - Paiement Stripe Validé`;
      const scanCount = parseInt(meta.scan_count || "1", 10);
      const totalBytes = parseInt(meta.total_bytes || "0", 10);
      const totalMb = parseInt(meta.total_mb || "1", 10);
      const amountCents = session.amount_total;
      const amountHtCents = Math.round(amountCents / 1.2);
      let documentIds: string[] = [];
      try {
        if (meta.document_ids) {
          const parsed = JSON.parse(meta.document_ids);
          if (!Array.isArray(parsed) || !parsed.every((id: unknown) => typeof id === "string")) {
            throw new Error("Liste de documents invalide.");
          }
          documentIds = parsed;
        }
      } catch (error) {
        console.error("Métadonnées de documents Stripe invalides.", error);
        return NextResponse.json({ success: false, error: "Données de session invalides." }, { status: 400 });
      }

      // Check if invoice already created for this stripe session
      const { data: invoices, error: invoiceLookupError } = await ddsClient
        .from("invoices")
        .select("*")
        .eq("user_id", user.id);
      if (invoiceLookupError) {
        return NextResponse.json({ success: false, error: "Impossible de vérifier la facture existante." }, { status: 502 });
      }

      const existingInvoice = (invoices || []).find((invoice: { metadata?: unknown }) => {
        let metadata = invoice.metadata;
        if (typeof metadata === "string") {
          try {
            metadata = JSON.parse(metadata);
          } catch {
            return false;
          }
        }
        return (metadata as Record<string, unknown> | null)?.stripe_session_id === sessionId;
      });

      if (existingInvoice) {
        return NextResponse.json({
          success: true,
          message: "Facture validée et payée.",
          invoice: existingInvoice,
        });
      }

      const serviceKey = process.env.DDS_API_SERVICE_KEY;
      if (!serviceKey) {
        return NextResponse.json({ success: false, error: "Service de facturation non configuré." }, { status: 503 });
      }
      const newInvoice = await createPaidInvoice({
        user_id: user.id,
        invoice_number: invoiceNumber,
        description,
        amount_cents: amountCents,
        metadata: {
          stripe_payment_status: session.payment_status,
          scan_count: scanCount,
          total_bytes: totalBytes,
          total_mb: totalMb,
          amount_ht_cents: amountHtCents,
          document_ids: documentIds,
          paid_at: new Date().toISOString(),
        },
        stripe_session_id: sessionId,
      }, serviceKey);

      return NextResponse.json({
        success: true,
        message: "Paiement Stripe confirmé et facture enregistrée avec succès.",
        invoice: newInvoice,
      });
    }
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : "Erreur serveur";
    console.error("Erreur vérification session Stripe:", err);
    return NextResponse.json({ success: false, error: errorMsg }, { status: 500 });
  }
}
