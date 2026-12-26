/** The reply shape of the rota API ({ success, data, message }), and a handler that keeps to it for refused input. */
import { NextFunction, Request, RequestHandler, Response } from "express";
import { asyncHandler } from "./asyncHandler.js";

export const ok = (res: Response, data: any, message = "OK", status = 200) => res.status(status).json({ success: true, data, message });
export const fail = (res: Response, status: number, message: string) => res.status(status).json({ success: false, data: null, message });

/**
 * An error that carries a statusCode is a message for the user. The general error handler of the server
 * hides messages in production, so it is answered here; any other error still goes there.
 */
export const replyHandler = (fn: (req: Request, res: Response, next: NextFunction) => any): RequestHandler =>
  asyncHandler(async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (err: any) {
      if (!err.statusCode) throw err;
      fail(res, err.statusCode, err.message);
    }
  });
