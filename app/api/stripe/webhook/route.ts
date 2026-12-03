import Stripe from "stripe";
import { NextResponse } from "next/server";
import { DDS_API_URL } from "@/lib/ddsClient";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const serviceKey = process.env.DDS_API_SERVICE_KEY;
  const signature = request.headers.get("stripe-signature");

  if (!secretKey || !webhookSecret || !serviceKey) {
    return NextResponse.json(
      { error: "Configuration Stripe ou API DDS incomplète." },
      { status: 503 },
    );
  }
  if (!signature) {
    return NextResponse.json({ error: "Signature Stripe manquante." }, { status: 400 });
  }

  const stripe = new Stripe(secretKey);
  const body = await request.text();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret);
  } catch (error) {
    console.error("Signature du webhook Stripe invalide.", error);
    return NextResponse.json({ error: "Signature Stripe invalide." }, { status: 400 });
  }

  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;
    if (session.mode !== "payment" || session.payment_status !== "paid") {
      return NextResponse.json({ received: true });
    }
    const invoiceId = session.metadata?.invoice_id;
    if (invoiceId) {
      try {
        const response = await fetch(`${DDS_API_URL}/internal/invoices/mark-paid`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${serviceKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ invoice_id: invoiceId }),
          cache: "no-store",
        });
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          console.error("L’API DDS n’a pas pu mettre la facture à jour.", result);
          return NextResponse.json({ error: "Mise à jour de la facture impossible." }, { status: 502 });
        }
      } catch (error) {
        console.error("API DDS indisponible pendant le webhook Stripe.", error);
        return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
      }
    }
  }

  return NextResponse.json({ received: true });
}
