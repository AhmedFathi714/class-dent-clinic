import type { PaymentMethod } from '../../journey/api/journeyApi'
// V1 supports cash-to-cash and InstaPay-to-InstaPay. Unknown historical
// policies also permit only the source method; other providers are unsupported.
export function refundPayoutMethods(source:PaymentMethod):Array<'CASH'|'INSTAPAY'>{
 return source==='CASH'?['CASH']:source==='INSTAPAY'?['INSTAPAY']:[]
}
