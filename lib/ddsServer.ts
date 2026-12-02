import { NextRequest } from "next/server";
import { DDS_API_URL } from "./ddsClient";

export type AuthUser = {
  id: string;
  email: string;
  role?: string;
  app_metadata?: { role?: string };
  user_metadata?: { role?: string };
};

export type AuthContext = {
  user: AuthUser | null;
  token: string | null;
  client: ReturnType<typeof createServerQueryClient>;
};

type Filter = { column: string; operator: string; value: unknown };

export async function getAuthenticatedUser(req: NextRequest): Promise<AuthContext> {
  const authorization = req.headers.get("authorization");
  const token =
    (authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() || null) ??
    req.cookies.get("dds_session_token")?.value ??
    null;

  if (!token) {
    return { user: null, token: null, client: createServerQueryClient(null) };
  }

  const response = await fetch(`${DDS_API_URL}/auth/user`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (response.status === 401) {
    return { user: null, token: null, client: createServerQueryClient(null) };
  }
  if (!response.ok) {
    throw new Error(`L’API DDS a répondu ${response.status} pendant la vérification de session.`);
  }

  const payload = await response.json();
  const rawUser = payload.user;
  if (!rawUser?.id || !rawUser?.email) {
    return { user: null, token: null, client: createServerQueryClient(null) };
  }

  const role = rawUser.role || "user";
  const user: AuthUser = {
    id: rawUser.id,
    email: rawUser.email,
    role,
    app_metadata: { role },
    user_metadata: { role },
  };
  return { user, token, client: createServerQueryClient(token) };
}

export function createServerQueryClient(token: string | null) {
  return {
    from(table: string) {
      let action: "select" | "insert" | "update" | "delete" = "select";
      let single = false;
      let payload: unknown;
      const filters: Filter[] = [];
      let order: { column: string; direction: string } | null = null;
      let limit: number | null = null;

      const builder = {
        select(_fields?: string) {
          return builder;
        },
        eq(column: string, value: unknown) {
          filters.push({ column, operator: "=", value });
          return builder;
        },
        neq(column: string, value: unknown) {
          filters.push({ column, operator: "!=", value });
          return builder;
        },
        order(column: string, options?: { ascending?: boolean }) {
          order = { column, direction: options?.ascending ? "ASC" : "DESC" };
          return builder;
        },
        limit(value: number) {
          limit = value;
          return builder;
        },
        single() {
          single = true;
          return builder;
        },
        insert(data: unknown) {
          action = "insert";
          payload = data;
          return builder;
        },
        update(data: unknown) {
          action = "update";
          payload = data;
          return builder;
        },
        delete() {
          action = "delete";
          return builder;
        },
        async then(resolve: (value: any) => unknown, reject?: (reason: unknown) => unknown) {
          try {
            const headers: Record<string, string> = { "Content-Type": "application/json" };
            if (token) headers.Authorization = `Bearer ${token}`;
            const response = await fetch(`${DDS_API_URL}/query`, {
              method: "POST",
              headers,
              cache: "no-store",
              body: JSON.stringify({
                table,
                action,
                filters,
                order,
                limit,
                single,
                data: payload,
              }),
            });
            const result = await response.json();
            if (!response.ok) {
              return resolve({ data: null, error: { message: result.error || "Requête DDS refusée." } });
            }
            return resolve({
              data: result.data ?? null,
              error: null,
              count: result.count ?? null,
            });
          } catch (error) {
            if (reject) return reject(error);
            return resolve({
              data: null,
              error: { message: error instanceof Error ? error.message : "API DDS indisponible." },
            });
          }
        },
      };

      return builder;
    },
  };
}
