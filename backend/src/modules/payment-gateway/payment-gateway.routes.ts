import { Router } from "express";
import type { NextFunction, Response } from "express";
import { requireAuth, type AuthenticatedRequest, type RequestAuthenticator } from "../../shared/middleware/auth.middleware";
import { AppError } from "../../shared/errors/appError";
import type { PaymentGateway } from "./contracts/payment-gateway";

export function createPaymentGatewayRouter(auth:RequestAuthenticator,gateway:PaymentGateway){
  const router=Router();router.use(requireAuth(auth));
  const context=(request:AuthenticatedRequest)=>{if(!request.auth)throw new AppError("Authentication required",401,"AUTH_UNAUTHENTICATED");return request.auth};
  router.get("/status",(request:AuthenticatedRequest,response:Response)=>{context(request);response.json({success:true,data:{enabled:gateway.enabled,provider:gateway.providerName,sandboxVerified:false,livePaymentsEnabled:false,supportsRefunds:gateway.supportsRefunds,message:"بوابة الدفع غير مهيأة"}})});
  router.post("/requests",async(request:AuthenticatedRequest,_response:Response,next:NextFunction)=>{try{const authContext=context(request);if(!authContext.permissions.includes("payments.create"))throw new AppError("Forbidden",403,"AUTH_FORBIDDEN");await gateway.createHostedPaymentRequest(request.body)}catch(error){next(error)}});
  return router;
}
