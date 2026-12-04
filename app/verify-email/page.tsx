"use client";

import { useSyncExternalStore, useState } from "react";
import Link from "next/link";
import { ddsClient } from "@/lib/ddsClient";

function subscribeToHashChange(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}

function getHashToken() {
  return window.location.hash.slice(1);
}

function getServerHashToken() {
  return "";
}

export default function VerifyEmailPage() {
  const token = useSyncExternalStore(subscribeToHashChange, getHashToken, getServerHashToken);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState("");
  const [verified, setVerified] = useState(false);

  async function handleVerify() {
    if (!/^[a-f0-9]{64}$/.test(token)) {
      setMessage("Ce lien de confirmation est invalide ou a déjà été utilisé.");
      return;
    }

    setLoading(true);
    setMessage("");
    const { data, error } = await ddsClient.auth.verifyEmail({ token });
    if (error) {
      setMessage(error.message);
    } else if (data?.verified) {
      setVerified(true);
      window.history.replaceState(null, "", window.location.pathname);
      setMessage("Votre adresse e-mail est confirmée. Vous pouvez maintenant vous connecter.");
    } else {
      setMessage("La confirmation n'a pas abouti. Demandez un nouveau lien.");
    }
    setLoading(false);
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-4">
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-xl">
        <div className="mb-4 text-4xl" aria-hidden="true">
          {verified ? "✅" : "✉️"}
        </div>
        <h1 className="text-2xl font-bold text-slate-900">Confirmation de l’adresse e-mail</h1>
        <p className="mt-3 text-sm text-slate-600">
          {message ||
            (token
              ? "Confirmez votre adresse pour activer votre compte DDS."
              : "Le lien ne contient pas de jeton de confirmation valide. Demandez un nouveau lien depuis la page de connexion.")}
        </p>

        {token && !verified && (
          <button
            type="button"
            onClick={handleVerify}
            disabled={loading}
            className="mt-6 w-full rounded-xl bg-blue-600 p-3.5 font-bold text-white transition hover:bg-blue-700 disabled:opacity-50"
          >
            {loading ? "Confirmation en cours…" : "Confirmer mon adresse e-mail"}
          </button>
        )}

        {(verified || !token) && (
          <Link
            href="/login"
            className="mt-6 inline-block rounded-xl border-2 border-blue-600 px-5 py-3 font-semibold text-blue-700 hover:bg-blue-50"
          >
            Aller à la connexion
          </Link>
        )}
      </section>
    </main>
  );
}
