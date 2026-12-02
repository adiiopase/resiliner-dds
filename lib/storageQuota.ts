import { ddsClient } from "./ddsClient";

export const MAX_QUOTA = 2 * 1024 * 1024; // 2 Mo

export async function getUserStorageUsage(userId: string) {
    const { data: documents, error } = await ddsClient
        .from("documents")
        .select("size_bytes")
        .eq("user_id", userId);

    if (error) throw new Error(`Erreur de chargement du quota DDS : ${error.message}`);

    return (documents ?? []).reduce(
        (total: number, document: { size_bytes?: number }) => total + (document.size_bytes ?? 0),
        0,
    );
}
