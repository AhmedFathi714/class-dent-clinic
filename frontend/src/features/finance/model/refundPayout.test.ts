import { describe,it,expect } from 'vitest'
import { refundPayoutMethods } from './refundPayout'
describe('V1 refund source payouts',()=>{
 it.each([['CASH',['CASH']],['INSTAPAY',['INSTAPAY']],['CARD',[]],['BANK_TRANSFER',[]],['ELECTRONIC_WALLET',[]]] as const)('limits %s to existing backend policy',(source,expected)=>expect(refundPayoutMethods(source)).toEqual(expected))
})
