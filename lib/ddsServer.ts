import { NextRequest } from "next/server";
import {
  DDS_API_URL,
  type DDSRow,
  type QueryData,
  type QueryResult,
} from "./ddsClient";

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

class ServerQueryBuilder<Row, Single extends boolean = false> {
  private action: "select" | "insert" | "update" | "delete" = "select";
  private singleMode = false;
  private payload: unknown;
  private readonly filters: Filter[] = [];
  private orderClause: { column: string; direction: string } | null = null;
  private limitValue: number | null = null;

  constructor(private readonly table: string, private readonly token: string | null) {}

  select(_fields?: string) {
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

  order(column: string, options?: { ascending?: boolean }) {
    this.orderClause = { column, direction: options?.ascending ? "ASC" : "DESC" };
    return this;
  }

  limit(value: number) {
    this.limitValue = value;
    return this;
  }

  single(): ServerQueryBuilder<Row, true> {
    this.singleMode = true;
    return this as ServerQueryBuilder<Row, true>;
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

  async execute(): Promise<QueryResult<QueryData<Row, Single>>> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const response = await fetch(`${DDS_API_URL}/query`, {
      method: "POST",
      headers,
      cache: "no-store",
      body: JSON.stringify({
        table: this.table,
        action: this.action,
        filters: this.filters,
        order: this.orderClause,
        limit: this.limitValue,
        single: this.singleMode,
        data: this.payload,
      }),
    });
    const result = await response.json() as { data?: unknown; error?: string; count?: number | null };
    if (!response.ok) {
      return { data: null, error: { message: result.error || "Requête DDS refusée." } };
    }
    return {
      data: (result.data ?? null) as QueryData<Row, Single>,
      error: null,
      count: result.count ?? null,
    };
  }

  then<TResult1 = QueryResult<QueryData<Row, Single>>, TResult2 = never>(
    onfulfilled?: ((value: QueryResult<QueryData<Row, Single>>) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    if (onrejected) return this.execute().then(onfulfilled, onrejected);
    return this.execute().then(onfulfilled, (reason: unknown) => {
      const errorResult: QueryResult<QueryData<Row, Single>> = {
        data: null,
        error: {
          message: reason instanceof Error ? reason.message : "API DDS indisponible.",
        },
      };
      return onfulfilled ? onfulfilled(errorResult) : errorResult as TResult1;
    });
  }
}

export function createServerQueryClient(token: string | null) {
  return {
    from<Table extends string>(table: Table) {
      return new ServerQueryBuilder<DDSRow<Table>>(table, token);
    },
  };
}
