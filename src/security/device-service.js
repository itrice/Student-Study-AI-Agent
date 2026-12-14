import { createHash, randomBytes } from "node:crypto";
import { AuthError } from "./auth-service.js";

const DEFAULT_PAIRING_TTL_MS = 10 * 60 * 1000;
const MIN_PAIRING_TTL_MS = 60 * 1000;
const MAX_PAIRING_TTL_MS = 60 * 60 * 1000;
const PAIRING_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const DEVICE_KINDS = new Set(["eink", "tablet", "phone", "other"]);

function hashToken(token) {
  return createHash("sha256").update(String(token || "")).digest("hex");
}

function hashPairingCode(code) {
  return createHash("sha256")
    .update(String(code || "").trim().toUpperCase().replace(/\s+/g, ""))
    .digest("hex");
}

function generatePairingCode(length = 8) {
  const bytes = randomBytes(length);
  let code = "";
  for (let index = 0; index < length; index += 1) {
    code += PAIRING_CODE_ALPHABET[bytes[index] % PAIRING_CODE_ALPHABET.length];
  }
  return code;
}

function normalizeDeviceKind(value) {
  const kind = String(value || "eink").trim().toLowerCase();
  return DEVICE_KINDS.has(kind) ? kind : null;
}

function deviceError(message, { status = 400, code = "DEVICE_ERROR" } = {}) {
  return new AuthError(message, { status, code });
}

function mapDeviceNotFound(error) {
  if (error?.code === "DEVICE_NOT_FOUND") {
    return deviceError("设备不存在或不属于当前家庭", {
      status: 404,
      code: "DEVICE_NOT_FOUND"
    });
  }
  return error;
}

export function createDeviceService({ repository } = {}) {
  function ensureParentContext(context) {
    if (!context || context.source !== "parent_session" || !context.userId) {
      throw new AuthError("请先登录家长账号", {
        status: 401,
        code: "PARENT_SESSION_REQUIRED"
      });
    }
    return context;
  }

  function insertAudit(context, action, targetType, targetId, before, after) {
    repository.insertAuditEvent({
      familyId: context.familyId,
      actorType: "parent",
      actorId: context.userId,
      action,
      targetType,
      targetId,
      before,
      after
    });
  }

  function publicDevice(device) {
    if (!device) return null;
    return {
      id: device.id,
      publicId: device.publicId,
      name: device.name,
      kind: device.kind,
      boundStudentId: device.boundStudentId,
      studentName: device.studentName || null,
      studentGrade: device.studentGrade ?? null,
      status: device.status,
      pairedAt: device.pairedAt,
      lastSeenAt: device.lastSeenAt,
      createdAt: device.createdAt,
      updatedAt: device.updatedAt,
      revokedAt: device.revokedAt
    };
  }

  return {
    issuePairingCode(context, { studentId, ttlMs = DEFAULT_PAIRING_TTL_MS } = {}) {
      ensureParentContext(context);
      const duration = Number(ttlMs);
      if (
        !Number.isFinite(duration) ||
        duration < MIN_PAIRING_TTL_MS ||
        duration > MAX_PAIRING_TTL_MS
      ) {
        throw deviceError("配对码有效期必须为 1～60 分钟", {
          code: "PAIRING_CODE_TTL_INVALID"
        });
      }
      const code = generatePairingCode();
      const expiresAt = new Date(Date.now() + duration).toISOString();
      let pairing;
      try {
        pairing = repository.createDevicePairingCode({
          familyId: context.familyId,
          studentId,
          codeHash: hashPairingCode(code),
          expiresAt,
          createdByUserId: context.userId
        });
      } catch (error) {
        if (error?.code === "DEVICE_STUDENT_NOT_FOUND") {
          throw deviceError("绑定孩子不存在或不属于当前家庭", {
            status: 404,
            code: "DEVICE_STUDENT_NOT_FOUND"
          });
        }
        throw error;
      }
      insertAudit(
        context,
        "device.pairing_code_created",
        "device_pairing_code",
        pairing.id,
        {},
        { studentId: pairing.studentId, expiresAt: pairing.expiresAt }
      );
      return {
        code,
        expiresAt: pairing.expiresAt,
        studentId: pairing.studentId
      };
    },

    pairDevice({ code, name, kind } = {}) {
      const normalizedCode = String(code || "").trim();
      if (!normalizedCode) {
        throw deviceError("请输入配对码", {
          code: "PAIRING_CODE_REQUIRED"
        });
      }
      const normalizedKind = normalizeDeviceKind(kind);
      if (!normalizedKind) {
        throw deviceError("设备类型无效", {
          code: "DEVICE_KIND_INVALID"
        });
      }
      const token = randomBytes(32).toString("base64url");
      const publicId = `dev_${randomBytes(8).toString("hex")}`;
      const redeemed = repository.redeemDevicePairingCode({
        codeHash: hashPairingCode(normalizedCode),
        publicId,
        name: String(name || "").trim(),
        kind: normalizedKind,
        tokenHash: hashToken(token)
      });
      repository.insertAuditEvent({
        familyId: redeemed.device.familyId,
        actorType: "system",
        actorId: null,
        action: "device.paired",
        targetType: "device",
        targetId: redeemed.device.id,
        before: { pairingCodeId: redeemed.code.id },
        after: {
          publicId: redeemed.device.publicId,
          name: redeemed.device.name,
          kind: redeemed.device.kind,
          studentId: redeemed.device.boundStudentId
        }
      });
      return {
        token,
        device: publicDevice(redeemed.device),
        student: {
          id: redeemed.student.id,
          name: redeemed.student.name,
          grade: redeemed.student.grade
        }
      };
    },

    listDevices(context) {
      ensureParentContext(context);
      return repository
        .listFamilyDevices(context.familyId)
        .map((device) => publicDevice(device));
    },

    rebindDevice(context, deviceId, { studentId } = {}) {
      ensureParentContext(context);
      let result;
      try {
        result = repository.updateDeviceBinding({
          deviceId,
          familyId: context.familyId,
          studentId
        });
      } catch (error) {
        throw mapDeviceNotFound(error);
      }
      insertAudit(
        context,
        "device.rebound",
        "device",
        result.after.id,
        { studentId: result.before.boundStudentId },
        { studentId: result.after.boundStudentId }
      );
      return publicDevice({
        ...result.after,
        studentName: result.student.name,
        studentGrade: result.student.grade
      });
    },

    revokeDevice(context, deviceId) {
      ensureParentContext(context);
      let result;
      try {
        result = repository.revokeDevice({
          deviceId,
          familyId: context.familyId
        });
      } catch (error) {
        throw mapDeviceNotFound(error);
      }
      insertAudit(
        context,
        "device.revoked",
        "device",
        result.after.id,
        { status: result.before.status },
        { status: result.after.status, revokedAt: result.after.revokedAt }
      );
      return publicDevice(result.after);
    },

    getDeviceProfile(context) {
      if (!context || context.source !== "device_token" || !context.deviceId) {
        throw deviceError("需要设备令牌", {
          status: 401,
          code: "DEVICE_SESSION_REQUIRED"
        });
      }
      const device = repository.getDevice(context.deviceId, context.familyId);
      if (!device) {
        throw deviceError("设备不存在", {
          status: 404,
          code: "DEVICE_NOT_FOUND"
        });
      }
      return publicDevice(device);
    },

    heartbeat(context) {
      const profile = this.getDeviceProfile(context);
      const touched = repository.touchDevice(context.deviceId);
      return { ...publicDevice(touched), studentName: profile.studentName };
    }
  };
}
