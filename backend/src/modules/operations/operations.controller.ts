import type { NextFunction, Response } from 'express'
import { AppError } from '../../shared/errors/appError'
import type { AuthenticatedRequest } from '../../shared/middleware/auth.middleware'
import type { OperationsService } from './application/operations.service'

export class OperationsController {
  constructor(private readonly service: OperationsService) {}
  list = this.handle((request) => this.service.list(this.context(request)))
  snooze = this.handle((request) => this.service.snooze(this.context(request), String(request.params.sourceType), String(request.params.sourceId), request.body as Record<string, unknown>))
  private handle(work:(request:AuthenticatedRequest)=>Promise<unknown>){return async(request:AuthenticatedRequest,response:Response,next:NextFunction)=>{try{response.json({success:true,data:await work(request)})}catch(error){next(error)}}}
  private context(request:AuthenticatedRequest){if(!request.auth)throw new AppError('Authentication is required',401,'AUTH_UNAUTHENTICATED');return request.auth}
}
