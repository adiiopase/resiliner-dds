import { NextResponse, type NextRequest } from "next/server";
import nodemailer from "nodemailer";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export async function POST(request: NextRequest) {
  const { user } = await getAuthenticatedUser(request);

  if (!user?.email) {
    return NextResponse.json({ error: "Utilisateur non connecté" }, { status: 401 });
  }

  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT || 587);
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;
  if (!host || !from || !process.env.SMTP_USER || !process.env.SMTP_PASSWORD) {
    return NextResponse.json(
      { sent: false, error: "Configuration SMTP incomplète." },
      { status: 503 }
    );
  }

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: process.env.SMTP_SECURE === "true",
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASSWORD,
      },
    });
    await transporter.sendMail({
      from,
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
