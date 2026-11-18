import { decryptEmail } from "../lib/crypto.js";
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../lib/prisma.js";
import { attachClinicianIdToUser } from "../lib/clinicianLink.js";
import { defineAbilityFor, AppAbility } from "../lib/permissions.js";
import authConfig from "../config/authConfig.js";
import { logger } from "../lib/logger.js";
import { setAuthenticatedAuditContext } from "./auditContext.js";
import { sendServerError } from "../lib/sendServerError.js";
import { isTokenRevoked } from "../services/revocationService.js";

export interface AuthRequest extends Request {
  user?: any;
  ability?: AppAbility;
}

export const verifyToken = async (req: AuthRequest, res: Response, next: NextFunction) => {
  let token: string | undefined;

  if (req.headers.authorization?.startsWith("Bearer ")) {
    token = req.headers.authorization.split(" ")[1];
  } else if ((req as any).cookies && (req as any).cookies[authConfig.cookies.name]) {
    token = (req as any).cookies[authConfig.cookies.name];
  }

  if (!token) {
    return res.status(401).json({
      code: "AUTH_TOKEN_MISSING",
      message: "Not authorised - no token provided",
    });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET as string) as jwt.JwtPayload & {
      id: string;
      role?: string;
      email?: string;
      tv?: number;
      jti?: string;
    };

    // Check if individual token has been revoked by jti on logout (AUTH 04 / R3)
    if (decoded.jti && (await isTokenRevoked(decoded.jti))) {
      return res.status(401).json({
        code: "TOKEN_INVALID",
        message: "Token has been revoked",
      });
    }

    // Reject tokens missing tv (tokenVersion) claim (AUTH 04)
    if (decoded.tv === undefined || typeof decoded.tv !== "number") {
      return res.status(401).json({
        code: "TOKEN_INVALID",
        message: "Token invalid",
      });
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
    });

    if (!user) {
      return res.status(401).json({
        code: "AUTH_USER_NOT_FOUND",
        message: "User not found",
      });
    }

    if (user.isActive === false) {
      return res.status(403).json({
        code: "AUTH_ACCOUNT_DEACTIVATED",
        message: "Account deactivated - contact admin",
      });
    }

    // Verify tokenVersion matches database (instant revocation across all instances)
    if (decoded.tv !== user.tokenVersion) {
      return res.status(401).json({
        code: "TOKEN_INVALID",
        message: "Session revoked or token invalid",
      });
    }

    let email = user.email;
    if (user.emailEncrypted) {
      try {
        email = decryptEmail(user.emailEncrypted, user.id, { fieldName: "emailEncrypted", recordId: user.id });
      } catch (err: any) {
        return sendServerError(req, res, err, "UserSessionDecryption");
      }
    }

    const authUser = {
      id: user.id,
      _id: user.id,
      email,
      name: user.fullName,
      fullName: user.fullName,
      role: user.role,
      isActive: user.isActive,
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
    };

    const linkedUser = await attachClinicianIdToUser(authUser);
    req.user = linkedUser;
    req.ability = defineAbilityFor(linkedUser as any);
    setAuthenticatedAuditContext(linkedUser);

    return next();
  } catch (error: any) {
    if (error.name === "TokenExpiredError") {
      return res.status(401).json({
        code: "TOKEN_EXPIRED",
        message: "Session expired. Please refresh your token.",
        expiredAt: error.expiredAt,
        requiresRefresh: true,
      });
    }
    if (error.name === "JsonWebTokenError" || error.name === "NotBeforeError") {
      return res.status(401).json({
        code: "TOKEN_INVALID",
        message: "Token invalid",
      });
    }
    return next(error);
  }
};

export const optionalAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  let token: string | undefined;
  if (req.headers.authorization?.startsWith("Bearer ")) {
    token = req.headers.authorization.split(" ")[1];
  } else if ((req as any).cookies && (req as any).cookies[authConfig.cookies.name]) {
    token = (req as any).cookies[authConfig.cookies.name];
  }
  if (!token) return next();
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET as string) as jwt.JwtPayload & {
      id: string;
      role?: string;
      email?: string;
      tv?: number;
      jti?: string;
    };
    if (decoded.jti && (await isTokenRevoked(decoded.jti))) {
      return next();
    }
    if (decoded.tv === undefined || typeof decoded.tv !== "number") {
      return next();
    }
    const user = await prisma.user.findUnique({ where: { id: decoded.id } });
    if (user && user.isActive !== false && user.tokenVersion === decoded.tv) {
      let email = user.email;
      if (user.emailEncrypted) {
        try {
          email = decryptEmail(user.emailEncrypted, user.id, { fieldName: "emailEncrypted", recordId: user.id });
        } catch (err: any) {
          return sendServerError(req, res, err, "OptionalAuthDecryption");
        }
      }
      const authUser = {
        id: user.id,
        _id: user.id,
        email,
        name: user.fullName,
        fullName: user.fullName,
        role: user.role,
        isActive: user.isActive,
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
      };
      const linkedUser = await attachClinicianIdToUser(authUser);
      req.user = linkedUser;
      req.ability = defineAbilityFor(linkedUser as any);
    setAuthenticatedAuditContext(linkedUser);
    }
  } catch (error: any) {
    logger.warn({ err: error }, "[optionalAuth] Token validation failed");
  }
  return next();
};

export const authenticate = verifyToken;
