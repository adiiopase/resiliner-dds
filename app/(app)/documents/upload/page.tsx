"use client";

import { useEffect, useRef, useState } from "react";
import { ddsClient } from "@/lib/ddsClient";

export default function UploadPage() {
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState("Administratif");
  const [status, setStatus] = useState<string>("");
  const [isUploading, setIsUploading] = useState(false);
  const [quota, setQuota] = useState<{ used_bytes: number; quota_limit_bytes: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function loadQuota() {
    const { data } = await ddsClient
      .from("user_quotas")
      .select("used_bytes, quota_limit_bytes")
      .single();
    setQuota(data);
  }

  useEffect(() => {
    void Promise.resolve().then(() => loadQuota());
  }, []);

  const quotaLimit = quota?.quota_limit_bytes ?? 2 * 1024 * 1024; // fallback 2 Mo
  const usedBytes = quota?.used_bytes ?? 0;
  const percent = Math.min((usedBytes / quotaLimit) * 100, 100);
  const quotaExceeded = usedBytes >= quotaLimit;

  async function handleUpload() {
    if (!file) {
      setStatus("Veuillez choisir un fichier.");
      return;
    }

    if (quotaExceeded) {
      setStatus("Quota dépassé : supprimez des documents pour continuer.");
      return;
    }

    setStatus("Upload en cours...");
    setIsUploading(true);

    try {
      const { data: userData, error: authError } = await ddsClient.auth.getUser();
      if (authError || !userData.user) {
        setStatus("Utilisateur non connecté.");
        return;
      }

      const { error: uploadError } = await ddsClient.storage
        .from("documents")
        .upload(file.name, file, { category });

      if (uploadError) {
        setStatus(`Upload refusé : ${uploadError.message}`);
        if (uploadError.message.toLowerCase().includes("quota")) {
          await fetch("/api/quota-notification", { method: "POST" });
        }
        return;
      }

      setStatus("Upload réussi. Le document sera conservé conformément à vos règles.");
      setFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      await loadQuota();
    } finally {
      setIsUploading(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Gestion documentaire</p>
        <h1 className="mt-2 text-3xl font-bold text-slate-900">Upload de document</h1>
        <p className="mt-2 text-slate-600">Importez vos fichiers pour indexation, OCR et archivage sécurisé.</p>
      </div>

      {/* Mobile Scan Prompt Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-blue-900 to-indigo-900 p-5 text-white shadow-sm flex flex-col sm:flex-row items-center justify-between gap-4">
        <div className="space-y-1 text-center sm:text-left">
          <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
            En déplacement ?
          </p>
          <h3 className="text-base font-bold">Numérisez directement avec votre smartphone</h3>
          <p className="text-xs text-slate-300">
            Utilisez la caméra de votre mobile avec nos filtres OCR pour envoyer vos documents en direct.
          </p>
        </div>
        <a
          href="/documents/scan"
          className="whitespace-nowrap rounded-xl bg-blue-500 px-4 py-2.5 text-xs font-bold text-white hover:bg-blue-400 transition shadow-sm"
        >
          📱 Ouvrir le scanner mobile →
        </a>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-6 rounded-lg bg-blue-50 p-4 text-sm text-slate-700">
          <p className="font-semibold">Quota utilisé</p>

          <div className="mt-2 w-full bg-blue-100 rounded-full h-3">
            <div
              className="bg-blue-600 h-3 rounded-full transition-all"
              style={{ width: `${percent}%` }}
            ></div>
          </div>

          <p className="mt-2 text-xl font-bold text-blue-700">
            {quota
              ? `${(quota.used_bytes / 1024 / 1024).toFixed(2)} Mo (${Math.round(
                (quota.used_bytes / (quota.quota_limit_bytes || 1)) * 100
              )} %)`
              : "Chargement..."}
          </p>
          <p>Limite : {quota ? `${(quota.quota_limit_bytes / 1024 / 1024).toFixed(0)} Mo` : "2 Mo"}</p>

          {quotaExceeded && (
            <p className="mt-2 text-red-600 font-semibold">
              Quota dépassé : supprimez des documents pour continuer.
            </p>
          )}
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              Sélectionner un fichier
            </label>
            <input
              ref={fileInputRef}
              type="file"
              className="w-full p-3 border rounded-lg bg-gray-50 text-sm"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-700 mb-2">
              Catégorie du document
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg border p-3 bg-gray-50 text-sm"
            >
              <option>Administratif</option>
              <option>Identité</option>
              <option>Comptabilité</option>
              <option>Juridique</option>
              <option>Ressources humaines</option>
              <option>Commercial</option>
              <option>Autre</option>
            </select>
          </div>

          <button
            onClick={handleUpload}
            disabled={isUploading || quotaExceeded}
            className="w-full bg-blue-700 text-white p-3 rounded-lg font-semibold hover:bg-blue-800 transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isUploading ? "Upload en cours..." : "Téléverser le document"}
          </button>

          {status && (
            <p className="mt-4 text-center text-sm font-medium text-slate-800 bg-slate-100 p-3 rounded-lg">
              {status}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
