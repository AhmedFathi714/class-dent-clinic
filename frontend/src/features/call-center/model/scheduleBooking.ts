export interface ScheduleSlotContext { doctorId:string;branchId:string;date:string;startTime:string }
export const bookingStateForSlot=(slot:ScheduleSlotContext)=>({slot:{...slot}})
export const hasCompleteScheduleSlot=(slot?:Partial<ScheduleSlotContext>)=>Boolean(slot?.doctorId&&slot.branchId&&slot.date&&slot.startTime)
export const futureBookableStarts=(starts:string[],now=new Date())=>starts.filter(start=>new Date(start).getTime()>now.getTime())
