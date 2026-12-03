import { DDS_API_URL } from "./ddsClient";

export type PaidInvoiceInput = {
  user_id: string;
  invoice_number: string;
  description: string;
  amount_cents: number;
  license_id?: string | null;
  metadata: Record<string, unknown>;
  stripe_session_id?: string;
};

export async function createPaidInvoice(
  input: PaidInvoiceInput,
  serviceKey: string,
): Promise<unknown> {
  const response = await fetch(`${DDS_API_URL}/internal/invoices/create-paid`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    },
    cache: "no-store",
    body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok || !result.invoice) {
    throw new Error(result.error || "Impossible d'enregistrer la facture.");
  }
  return result.invoice;
}
