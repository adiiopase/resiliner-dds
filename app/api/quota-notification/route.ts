import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/ddsServer";
import { isSmtpConfigured, sendSmtpMail } from "@/lib/ddsMailer";

export async function POST(request: NextRequest) {
  const { user } = await getAuthenticatedUser(request);

  if (!user?.email) {
    return NextResponse.json({ error: "Utilisateur non connecté" }, { status: 401 });
  }

  if (!isSmtpConfigured()) {
    return NextResponse.json(
      { sent: false, error: "Configuration SMTP incomplète." },
      { status: 503 }
    );
  }

  try {
    await sendSmtpMail({
      to: user.email,
      subject: "Votre quota Digital Docs Solutions est atteint",
      text: "Votre quota de stockage est atteint. Aucun nouvel upload ne sera accepté pendant la période de blocage prévue.",
    });

    return NextResponse.json({ sent: true });
  } catch (error) {
    console.error("Erreur envoi notification quota", error);
    return NextResponse.json({ sent: false, error: "Erreur d’envoi de l’e-mail." }, { status: 500 });
  }
}
