"use client";

import { useEffect } from "react";
import { ddsClient } from "@/lib/ddsClient";

export type GeoLocation = {
  ip: string;
  city: string;
  region: string;
  country: string;
  country_code: string;
  flag: string;
  latitude: number;
  longitude: number;
  org: string;
  isLocal?: boolean;
};

export type ConnectedUserPresence = {
  user_id: string;
  email: string;
  role: string;
  connectedAt: string;
  device: string;
  location: GeoLocation;
  last_seen?: string;
};

export default function PresenceTracker() {
  useEffect(() => {
    let active = true;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let onFocus: (() => void) | null = null;

    async function initPresence() {
      const { data: sessionData, error } = await ddsClient.auth.getSession();
      const user = sessionData.session?.user;
      const token = sessionData.session?.access_token;
      if (error || !user || !token || !active) return;

      let connectedAt = "";
      try {
        connectedAt = sessionStorage.getItem("dds_session_connected_at") || "";
        if (!connectedAt) {
          connectedAt = new Date().toISOString();
          sessionStorage.setItem("dds_session_connected_at", connectedAt);
        }
      } catch {
        connectedAt = new Date().toISOString();
      }

      const userAgent = navigator.userAgent;
      const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(userAgent);
      const deviceType = isMobile ? "📱 Mobile" : "💻 Ordinateur";
      const browserName = userAgent.includes("Edg")
        ? "Microsoft Edge"
        : userAgent.includes("Chrome")
          ? "Google Chrome"
          : userAgent.includes("Firefox")
            ? "Firefox"
            : userAgent.includes("Safari")
              ? "Safari"
              : "Navigateur Web";

      let location: GeoLocation = {
        ip: "127.0.0.1",
        city: "Paris",
        region: "Île-de-France",
        country: "France",
        country_code: "FR",
        flag: "🇫🇷",
        latitude: 48.8566,
        longitude: 2.3522,
        org: "DigitalDocs Solutions",
      };

      try {
        const cached = sessionStorage.getItem("dds_session_geo");
        if (cached) {
          location = JSON.parse(cached);
        } else {
          const response = await fetch("/api/session/geo");
          if (response.ok) {
            const geo = await response.json();
            if (!geo.error) {
              location = geo;
              sessionStorage.setItem("dds_session_geo", JSON.stringify(geo));
            }
          }
        }
      } catch (geoError) {
        console.warn("Localisation de présence DDS indisponible.", geoError);
      }

      const sendHeartbeat = async () => {
        if (!active) return;
        try {
          const response = await fetch("/api/session/heartbeat", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              connectedAt,
              device: `${deviceType} (${browserName})`,
              location,
            }),
          });
          if (!response.ok) {
            console.warn(`L’API DDS a refusé le statut de présence (${response.status}).`);
          }
        } catch (heartbeatError) {
          console.warn("Impossible d’envoyer le statut de présence DDS.", heartbeatError);
        }
      };

      void sendHeartbeat();
      heartbeatTimer = setInterval(() => void sendHeartbeat(), 10000);
      onFocus = () => void sendHeartbeat();
      window.addEventListener("focus", onFocus);
    }

    void initPresence().catch((error: unknown) => {
      console.error("Erreur d’initialisation de la présence DDS.", error);
    });

    return () => {
      active = false;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (onFocus) window.removeEventListener("focus", onFocus);
    };
  }, []);

  return null;
}
