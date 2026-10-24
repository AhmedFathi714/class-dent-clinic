export interface NotificationItem { id:string;type:'SYSTEM_NOTIFICATION'|'MANAGEMENT_ANNOUNCEMENT';title:string;body:string;createdAt:string;readAt:string|null;signature?:string }
interface Envelope<T>{success:boolean;data:T}
async function request<T>(token:string,path:string,init?:RequestInit){const response=await fetch(`/api/notifications${path}`,{...init,credentials:'include',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,...init?.headers}});if(!response.ok)throw new Error('تعذر تحميل الإشعارات');return((await response.json())as Envelope<T>).data}
export const notificationApi={
  list:(token:string)=>request<NotificationItem[]>(token,''),
  markRead:(token:string,id:string,signature?:string)=>request<{read:true}>(token,`/${id}/read`,{method:'POST',body:JSON.stringify(signature?{signature}:{})}),
  markAllRead:(token:string)=>request<{read:true}>(token,'/read-all',{method:'POST'}),
  announce:(token:string,input:{title:string;body:string;targets:{all:boolean;roles:string[];branchIds:string[];userIds:string[]}})=>request(token,'/announcements',{method:'POST',body:JSON.stringify(input)}),
}
