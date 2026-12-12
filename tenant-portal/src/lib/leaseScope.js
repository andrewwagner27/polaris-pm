// Tenant ids whose maintenance requests this tenant may see: their own, plus current members of their current
// lease (wp1_my_lease_tenant_ids, migration STAGED_20261208000000). If that function is not deployed or fails,
// fall back to the tenant's own id — the behaviour before shared maintenance — so nothing is ever widened by the
// client. RLS decides what is returned either way; this only stops the query from hiding lease-mates' requests.
export async function maintenanceTenantIds(client, ownTenantId) {
  if (!ownTenantId) return [];
  try {
    const { data, error } = await client.rpc("wp1_my_lease_tenant_ids");
    if (error || !Array.isArray(data)) return [ownTenantId];
    const ids = data.map((r) => (typeof r === "string" ? r : r?.wp1_my_lease_tenant_ids)).filter(Boolean);
    return ids.includes(ownTenantId) ? ids : [ownTenantId, ...ids];
  } catch {
    return [ownTenantId];
  }
}
