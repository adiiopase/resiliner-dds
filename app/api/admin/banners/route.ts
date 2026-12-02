import { NextRequest, NextResponse } from "next/server";
import { ADMIN_PIN_COOKIE, verifyAdminPinSessionToken } from "@/lib/adminPin";
import { DDS_API_URL } from "@/lib/ddsClient";
import { getAuthenticatedUser } from "@/lib/ddsServer";

export const dynamic = "force-dynamic";

async function authorize(req: NextRequest) {
  const { user } = await getAuthenticatedUser(req);
  const email = user?.email?.toLowerCase();
  const isManager = Boolean(
    user &&
      (user.role === "manager" ||
        user.app_metadata?.role === "manager" ||
        email === "adiiopase@gmail.com" ||
        email === "adiopa@yahoo.fr"),
  );

  if (!user || !isManager) {
    return {
      error: NextResponse.json(
        { error: user ? "Accès administrateur requis." : "Authentification requise." },
        { status: user ? 403 : 401 },
      ),
    };
  }
  if (!verifyAdminPinSessionToken(req.cookies.get(ADMIN_PIN_COOKIE)?.value)) {
    return {
      error: NextResponse.json(
        { error: "Authentification administrateur renforcée requise." },
        { status: 403 },
      ),
    };
  }

  const token =
    req.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim() ||
    req.cookies.get("dds_session_token")?.value;
  if (!token) {
    return { error: NextResponse.json({ error: "Session expirée." }, { status: 401 }) };
  }
  return { token };
}

async function forward(
  req: NextRequest,
  method: "GET" | "POST" | "DELETE",
  action?: "update",
) {
  const authorization = await authorize(req);
  if (authorization.error) return authorization.error;

  const headers = new Headers({
    Authorization: `Bearer ${authorization.token}`,
  });
  let body: BodyInit | undefined;

  if (method !== "GET") {
    if (action === "update" && req.headers.get("content-type")?.includes("multipart/form-data")) {
      const form = await req.formData();
      form.set("action", "update");
      body = form;
    } else if (action === "update") {
      const data = await req.json();
      headers.set("Content-Type", "application/json");
      body = JSON.stringify({ ...data, action: "update" });
    } else {
      const contentType = req.headers.get("content-type");
      if (contentType) headers.set("Content-Type", contentType);
      body = await req.arrayBuffer();
    }
  }

  try {
    const response = await fetch(`${DDS_API_URL}/admin/banners`, {
      method,
      headers,
      body,
      cache: "no-store",
    });
    const responseBody = await response.text();
    return new NextResponse(responseBody, {
      status: response.status,
      headers: {
        "Content-Type": response.headers.get("content-type") || "application/json",
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Erreur de connexion à l’API DDS pour les bannières.", error);
    return NextResponse.json({ error: "API DDS indisponible." }, { status: 502 });
  }
}

export async function GET(req: NextRequest) {
  return forward(req, "GET");
}

export async function POST(req: NextRequest) {
  return forward(req, "POST");
}

export async function PATCH(req: NextRequest) {
  return forward(req, "POST", "update");
}

export async function DELETE(req: NextRequest) {
  return forward(req, "DELETE");
}
