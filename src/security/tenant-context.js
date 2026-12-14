export const TENANT_SESSION_HEADER = "x-family-session";

export class TenantAccessError extends Error {
  constructor(message, { status = 403, code = "TENANT_ACCESS_DENIED" } = {}) {
    super(message);
    this.name = "TenantAccessError";
    this.status = status;
    this.code = code;
  }
}

export function createTenantContext({
  familyId,
  userId = null,
  role = null,
  sessionId = null,
  source = "parent_session"
} = {}) {
  const normalizedFamilyId = Number(familyId);
  if (!Number.isInteger(normalizedFamilyId) || normalizedFamilyId <= 0) {
    throw new TenantAccessError("家庭租户上下文无效", {
      status: 401,
      code: "TENANT_CONTEXT_INVALID"
    });
  }
  return Object.freeze({
    familyId: normalizedFamilyId,
    userId: userId === null ? null : Number(userId),
    role: role || null,
    sessionId: sessionId === null ? null : Number(sessionId),
    source
  });
}

export function assertFamilyAccess(context, familyId) {
  if (!context) {
    throw new TenantAccessError("缺少家庭租户上下文", {
      status: 401,
      code: "TENANT_CONTEXT_REQUIRED"
    });
  }
  if (
    context.role === "admin" &&
    context.familyId === null &&
    context.source === "platform_admin"
  ) {
    return true;
  }
  if (context.familyId !== Number(familyId)) {
    throw new TenantAccessError("不能访问其他家庭的数据", {
      status: 403,
      code: "FAMILY_ACCESS_DENIED"
    });
  }
  return true;
}

export function assertStudentAccess(context, student) {
  if (!student) {
    throw new TenantAccessError("没有找到这个孩子", {
      status: 404,
      code: "STUDENT_NOT_FOUND"
    });
  }
  assertFamilyAccess(context, student.familyId);
  return student;
}

export function resolveRequestTenantContext({
  repository,
  headers = {},
  allowDefaultFamily = true
} = {}) {
  const token = String(headers[TENANT_SESSION_HEADER] || "").trim();
  if (token) {
    const session = repository.resolveFamilySession(token);
    if (!session) {
      throw new TenantAccessError("家长会话无效或已过期", {
        status: 401,
        code: "FAMILY_SESSION_INVALID"
      });
    }
    return createTenantContext({
      familyId: session.familyId,
      userId: session.userId,
      role: session.role,
      sessionId: session.id,
      source: "parent_session"
    });
  }

  if (!allowDefaultFamily) return null;
  const defaultFamily = repository.getDefaultFamily();
  if (!defaultFamily) {
    throw new TenantAccessError("没有可用的默认家庭", {
      status: 503,
      code: "DEFAULT_FAMILY_MISSING"
    });
  }
  return createTenantContext({
    familyId: defaultFamily.id,
    source: "legacy_default"
  });
}
