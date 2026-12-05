// ============================================================================
// DigitalDocs Solutions - API client for the PHP/MySQL backend
// Backend: https://dds.digitds.cloud/api
// ============================================================================

export const DDS_API_URL = process.env.NEXT_PUBLIC_API_URL || "https://dds.digitds.cloud/api";

type QueryError = { message: string; code?: string };
type AuthUser = {
  id?: string;
  email?: string;
  role?: string;
  [key: string]: unknown;
};
type AuthSession = {
  access_token: string;
  token_type?: string;
  user: AuthUser;
};
type UploadOptions = {
  category?: string;
  contentType?: string;
  upsert?: boolean;
  cacheControl?: string;
};

export type DDSRowMap = {
  documents: {
    id: string;
    name: string;
    path?: string | null;
    created_at: string;
    size_bytes: number;
    category: string;
    expires_at?: string;
    user_id?: string;
  };
  user_quotas: {
    used_bytes: number;
    quota_limit_bytes: number;
  };
  invoices: {
    id: string;
    user_id: string;
    invoice_number: string;
    order_number: string | null;
    description: string;
    product: string | null;
    quantity: number | null;
    quantity_unit: string | null;
    amount_ht_cents: number | null;
    amount_cents?: number;
    vat_rate: number;
    total_ttc_cents: number;
    status: "draft" | "sent" | "paid" | "cancelled";
    due_date: string | null;
    created_at: string;
    source?: string | null;
    customer_confirmed?: boolean;
    validated_by_admin?: boolean;
    metadata?: unknown;
  };
  order_requests: {
    id: string;
    user_id: string;
    company?: string;
    product: string;
    quantity: number;
    quantity_unit: string;
    message?: string | null;
    order_number: string | null;
    status: "new" | "reviewing" | "confirmed" | "cancelled";
    author_confirmed: boolean;
    author_confirmed_at?: string | null;
    created_at: string;
  };
  products: {
    id: string;
    product_code: string;
    name: string;
    category: string;
    description: string;
    details: string[] | string;
    price: string;
    unit_price_ht: number | string;
    price_per_page?: number | string | null;
    price_per_page_cents?: number | string | null;
    price_per_mb?: number | string | null;
    default_unit: string;
    is_volume_based: boolean;
    min_quantity: number | string;
    badge?: string | null;
    billing_frequency?: "one-time" | "per-mb" | "monthly" | "yearly";
    sort_order: number;
    is_active: boolean;
  };
  user_licenses: {
    id: string;
    license_number?: string | null;
    user_id: string;
    status: string;
    valid_until: string;
    plan_name: string;
    license_type?: string;
    storage_quota_bytes: number;
  };
  quote_requests: Record<string, unknown>;
};

export type DDSRow<Table extends string> =
  Table extends keyof DDSRowMap ? DDSRowMap[Table] : Record<string, unknown>;

export type QueryData<Row, Single extends boolean> =
  Single extends true ? Row | null : Row[] | null;

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message || fallback;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message || fallback;
  }
  return fallback;
}

function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("dds_token") || getCookie("dds_session_token");
}

function getStoredUser(): AuthUser | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem("dds_user");
  if (!raw) return null;
  try {
    const user: unknown = JSON.parse(raw);
    return user && typeof user === "object" ? user as AuthUser : null;
  } catch {
    return null;
  }
}

function setCookie(name: string, val: string, days = 30) {
  if (typeof document === "undefined") return;
  const expires = new Date(Date.now() + days * 864e5).toUTCString();
  document.cookie = `${name}=${encodeURIComponent(val)}; expires=${expires}; path=/; SameSite=Lax`;
}

function getCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp("(^| )" + name + "=([^;]+)"));
  return match ? decodeURIComponent(match[2]) : null;
}

function clearSession() {
  if (typeof window !== "undefined") {
    localStorage.removeItem("dds_token");
    localStorage.removeItem("dds_user");
    document.cookie = "dds_session_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;";
  }
}

export type QueryResult<T = unknown> = {
  data: T;
  error: QueryError | null;
  count?: number | null;
};

class QueryBuilder<Row, Single extends boolean = false> {
  private table: string;
  private action: "select" | "insert" | "update" | "delete" = "select";
  private filters: Array<{ column: string; operator: string; value: unknown }> = [];
  private orderClause: { column: string; direction: string } | null = null;
  private limitVal: number | null = null;
  private isSingle = false;
  private payload: unknown = null;
  private countMode: string | null = null;
  private headOnly = false;

  constructor(table: string) {
    this.table = table;
  }

  select(_fields?: string, options?: { count?: string; head?: boolean }) {
    this.action = "select";
    if (options?.count) this.countMode = options.count;
    this.headOnly = options?.head ?? false;
    return this;
  }

  insert(data: unknown) {
    this.action = "insert";
    this.payload = data;
    return this;
  }

  update(data: unknown) {
    this.action = "update";
    this.payload = data;
    return this;
  }

  delete() {
    this.action = "delete";
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push({ column, operator: "=", value });
    return this;
  }

  neq(column: string, value: unknown) {
    this.filters.push({ column, operator: "!=", value });
    return this;
  }

  order(column: string, opts?: { ascending?: boolean }) {
    this.orderClause = {
      column,
      direction: opts?.ascending ? "ASC" : "DESC",
    };
    return this;
  }

  limit(n: number) {
    this.limitVal = n;
    return this;
  }

  single(): QueryBuilder<Row, true> {
    this.isSingle = true;
    return this as QueryBuilder<Row, true>;
  }

  async execute(): Promise<QueryResult<QueryData<Row, Single>>> {
    try {
      const token = getStoredToken();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }

      // If selecting homepage_banners or home-carousel, use dedicated endpoint
      if (this.table === "homepage_banners" || this.table === "home-carousel") {
        if (this.action === "select") {
          const res = await fetch(`${DDS_API_URL}/homepage-banners`, { headers });
          const json = await res.json() as { images?: Row[]; data?: Row[] };
          const items = json.images || json.data || [];
          return {
            data: (this.isSingle ? (items[0] || null) : items) as QueryData<Row, Single>,
            error: null,
            count: items.length,
          };
        }
      }

      // Standard /query bridge
      const res = await fetch(`${DDS_API_URL}/query`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          table: this.table,
          action: this.action,
          filters: this.filters,
          order: this.orderClause,
          limit: this.limitVal,
          single: this.isSingle,
          count: this.countMode,
          head: this.headOnly,
          data: this.payload,
        }),
      });

      const result = await res.json() as { data?: unknown; error?: string; count?: number | null };
      if (!res.ok) {
        return { data: null, error: { message: result.error || "Query failed" }, count: 0 };
      }
      const data = result.data;
      const count = result.count ?? (Array.isArray(data) ? data.length : data ? 1 : 0);
      return { data: data as QueryData<Row, Single>, error: null, count };
    } catch (err: unknown) {
      return { data: null, error: { message: getErrorMessage(err, "Network error") }, count: 0 };
    }
  }

  then<TResult1 = QueryResult<QueryData<Row, Single>>, TResult2 = never>(
    onfulfilled?: ((value: QueryResult<QueryData<Row, Single>>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }
}

export const ddsClient = {
  auth: {
    async signInWithPassword({ email, password }: { email: string; password: string }) {
      try {
        const res = await fetch(`${DDS_API_URL}/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          return {
            data: null,
            error: {
              message: data.error || "Identifiants incorrects",
              ...(typeof data.code === "string" ? { code: data.code } : {}),
            },
          };
        }

        const token = data.session?.access_token;
        const user = data.user;
        if (typeof window !== "undefined") {
          if (token) {
            localStorage.setItem("dds_token", token);
            setCookie("dds_session_token", token);
          }
          if (user) {
            localStorage.setItem("dds_user", JSON.stringify(user));
          }
        }
        return { data: { user, session: data.session }, error: null };
      } catch (err: unknown) {
        return { data: null, error: { message: getErrorMessage(err, "Erreur de connexion") } };
      }
    },

    async signUp({ email, password }: { email: string; password: string }) {
      try {
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        });
        const data = await res.json();
        if (!res.ok) {
          return {
            data: null,
            error: {
              message: data.error || "Erreur inscription",
              ...(typeof data.code === "string" ? { code: data.code } : {}),
            },
          };
        }

        return { data: { message: data.message }, error: null };
      } catch (err: unknown) {
        return {
          data: null,
          error: { message: err instanceof Error ? err.message : "Erreur inscription" },
        };
      }
    },

    async resendVerification({ email }: { email: string }) {
      try {
        const response = await fetch("/api/auth/resend-verification", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        });
        const data = await response.json();
        if (!response.ok) {
          return { data: null, error: { message: data.error || "Renvoi impossible." } };
        }
        return { data: { message: data.message }, error: null };
      } catch (err: unknown) {
        return {
          data: null,
          error: { message: err instanceof Error ? err.message : "Renvoi impossible." },
        };
      }
    },

    async verifyEmail({ token }: { token: string }) {
      try {
        const response = await fetch(`${DDS_API_URL}/auth/verify-email`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
          cache: "no-store",
        });
        const data = await response.json();
        if (!response.ok) {
          return { data: null, error: { message: data.error || "Confirmation impossible." } };
        }
        return { data: { verified: data.verified === true }, error: null };
      } catch (err: unknown) {
        return {
          data: null,
          error: { message: err instanceof Error ? err.message : "Confirmation impossible." },
        };
      }
    },

    async signOut() {
      const token = getStoredToken();
      clearSession();
      try {
        const response = await fetch(`${DDS_API_URL}/auth/logout`, {
          method: "POST",
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!response.ok) return { error: { message: "La déconnexion serveur a échoué." } };
      } catch (err: unknown) {
        return { error: { message: getErrorMessage(err, "API DDS indisponible.") } };
      }
      return { error: null };
    },

    async getUser() {
      const token = getStoredToken();
      if (!token) return { data: { user: null }, error: null };
      try {
        const response = await fetch(`${DDS_API_URL}/auth/user`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const payload = await response.json();
        if (!response.ok) {
          if (response.status === 401) clearSession();
          return { data: { user: null }, error: { message: payload.error || "Session invalide." } };
        }
        const user = payload.user;
        if (!user?.id) {
          clearSession();
          return { data: { user: null }, error: { message: "Réponse d’authentification DDS invalide." } };
        }
        localStorage.setItem("dds_user", JSON.stringify(user));
        return {
          data: {
            user: {
              ...user,
              app_metadata: { role: user.role },
              user_metadata: { role: user.role },
            },
          },
          error: null,
        };
      } catch (err: unknown) {
        return { data: { user: null }, error: { message: getErrorMessage(err, "API DDS indisponible.") } };
      }
    },

    async getSession() {
      const token = getStoredToken();
      if (token) {
        const { data } = await this.getUser();
        const user = data.user;
        if (!user) return { data: { session: null }, error: null };
        return {
          data: {
            session: {
              access_token: token,
              token_type: "bearer",
              user: {
                ...user,
                app_metadata: user.app_metadata || { role: user.role },
                user_metadata: user.user_metadata || { role: user.role },
              },
            },
          },
          error: null,
        };
      }
      return { data: { session: null }, error: null };
    },

    onAuthStateChange(callback: (event: string, session: AuthSession | null) => void) {
      if (typeof window !== "undefined") {
        const user = getStoredUser();
        const token = getStoredToken();
        if (user && token) {
          callback("SIGNED_IN", {
            access_token: token,
            user: {
              ...user,
              app_metadata: { role: user.role },
              user_metadata: { role: user.role },
            },
          });
        }
      }
      return {
        data: {
          subscription: {
            unsubscribe: () => {},
          },
        },
      };
    },
  },

  from<Table extends string>(table: Table) {
    return new QueryBuilder<DDSRow<Table>>(table);
  },

  storage: {
    from(bucket: string) {
      return {
        async list(
          _path?: string,
          _options?: unknown,
        ): Promise<{ data: Array<{ name: string; metadata?: { size?: number } }> | null; error: QueryError | null }> {
          if (bucket !== "documents") {
            return { data: null, error: { message: "Conteneur DDS non pris en charge." } };
          }
          try {
            const token = getStoredToken();
            const response = await fetch(`${DDS_API_URL}/documents`, {
              headers: token ? { Authorization: `Bearer ${token}` } : {},
              cache: "no-store",
            });
            const payload = await response.json();
            if (!response.ok) {
              return { data: null, error: { message: payload.error || "Chargement des documents impossible." } };
            }
            const documents = payload.documents || payload.data || [];
            return {
              data: documents.map((doc: { id: string; size_bytes?: number }) => ({
                name: doc.id,
                metadata: { size: doc.size_bytes || 0 },
              })),
              error: null,
            };
          } catch (err: unknown) {
            return { data: null, error: { message: getErrorMessage(err, "API DDS indisponible.") } };
          }
        },

        async upload(filePath: string, file: File | Blob | Buffer, options?: UploadOptions) {
          try {
            const token = getStoredToken();
            const formData = new FormData();
            const uploadFile = file instanceof Blob ? file : new Blob([new Uint8Array(file)]);
            formData.append("file", uploadFile);
            formData.append("fileName", filePath.split("/").pop() || "document");
            if (options?.category) formData.append("category", options.category);

            const headers: Record<string, string> = {};
            if (token) headers["Authorization"] = `Bearer ${token}`;

            const res = await fetch(`${DDS_API_URL}/documents/upload`, {
              method: "POST",
              headers,
              body: formData,
            });
            const data = await res.json();
            if (!res.ok) return { data: null, error: { message: data.error || "Upload failed" } };
            return { data: data.document || data, error: null };
          } catch (err: unknown) {
            return { data: null, error: { message: getErrorMessage(err, "Upload error") } };
          }
        },

        async createSignedUrl(
          filePath: string,
          _expiresIn = 3600,
          _options?: unknown,
        ) {
          if (filePath.startsWith("http://") || filePath.startsWith("https://")) {
            return { data: { signedUrl: filePath }, error: null };
          }
          const signedUrl = typeof window === "undefined"
            ? `${DDS_API_URL}/documents/download/${encodeURIComponent(filePath)}`
            : `${window.location.origin}/api/documents/${encodeURIComponent(filePath)}/download`;
          return { data: { signedUrl }, error: null };
        },

        async remove(paths: string[]) {
          try {
            const token = getStoredToken();
            for (const p of paths) {
              const response = await fetch(`${DDS_API_URL}/documents/${encodeURIComponent(p)}`, {
                method: "DELETE",
                headers: token ? { Authorization: `Bearer ${token}` } : {},
              });
              if (!response.ok) {
                const payload = await response.json();
                return { data: null, error: { message: payload.error || "Suppression du document impossible." } };
              }
            }
            return { data: paths, error: null };
          } catch (err: unknown) {
            return { data: null, error: { message: getErrorMessage(err, "API DDS indisponible.") } };
          }
        },
      };
    },
  },

};
