export type StockStatus = 'OUT_OF_STOCK' | 'LOW_STOCK' | 'NEAR_MINIMUM' | 'OK'
export type StockMovementType = 'PURCHASE_RECEIPT' | 'USAGE' | 'ADJUSTMENT_IN' | 'ADJUSTMENT_OUT'
export interface InventoryItem { id: string; name: string; sku: string | null; unit: string; minimumLevel: string; status: 'ACTIVE' | 'INACTIVE'; branchId: string; branchName: string; quantity: string; stockStatus: StockStatus }
export interface StockMovement { id: string; itemId: string; itemName?: string; branchId: string; branchName?: string; type: StockMovementType; quantity: string; quantityDelta: string; balanceQuantity: string; reference: string | null; reason: string; occurredAt: string }
interface Envelope<T> { success: boolean; data: T }
interface ErrorEnvelope { error?: { message?: string } }
async function request<T>(token: string, path: string, init?: RequestInit): Promise<T> { const response = await fetch(`/api/inventory${path}`, { ...init, credentials: 'include', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...init?.headers } }); if (!response.ok) { const body = await response.json().catch(() => ({})) as ErrorEnvelope; throw new Error(body.error?.message ?? 'تعذر تنفيذ عملية المخزون') } return ((await response.json()) as Envelope<T>).data }
export const inventoryApi = {
  supplyOptions:(token:string)=>request<InventoryItem[]>(token,'/supply-options'),
  supplies:(token:string)=>request<SupplyRequest[]>(token,'/supply-requests'),
  createSupply:(token:string,input:Record<string,unknown>)=>request<SupplyRequest>(token,'/supply-requests',{method:'POST',body:JSON.stringify(input)}),
  fulfillSupply:(token:string,id:string,input:Record<string,unknown>,returning=false)=>request<SupplyRequest>(token,`/supply-requests/${id}/${returning?'return':'issue'}`,{method:'POST',body:JSON.stringify(input)}),
  items: (token: string) => request<InventoryItem[]>(token, '/items'),
  movements: (token: string) => request<StockMovement[]>(token, '/movements?limit=100'),
  createItem: (token: string, input: { name: string; sku?: string; unit: string; minimumLevel: string }) => request(token, '/items', { method: 'POST', body: JSON.stringify(input) }),
  movement: (token: string, input: { branchId: string; itemId: string; type: StockMovementType; quantity: string; reason: string; reference?: string; idempotencyKey: string }) => request<StockMovement>(token, '/movements', { method: 'POST', body: JSON.stringify(input) }),
  count: (token: string, input: { branchId: string; itemId: string; countedQuantity: string; note?: string; idempotencyKey: string }) => request(token, '/counts', { method: 'POST', body: JSON.stringify(input) }),
}
export interface SupplyRequest {id:string;branch_id:string;requested_date:string;status:'DRAFT'|'PARTIALLY_ISSUED'|'ISSUED';destination:string|null;note:string|null;lines:Array<{id:string;item_id:string;item_name:string;unit_snapshot:string;requested_quantity:string;issued_quantity:string;returned_quantity:string}>}

