const FAILURE_DEFINITIONS = Object.freeze({
  UNGROUNDED_TEXT: {
    severity: "blocker",
    retryable: true,
    targetType: "field",
    resolution: "user_override",
    message: "有识别字段无法追溯到 OCR 原文，请核对或手工修改"
  },
  UNVERIFIED_VISION_TEXT: {
    severity: "blocker",
    retryable: true,
    targetType: "field",
    resolution: "user_override",
    message: "视觉补充文字未能与原图区域对齐，请核对"
  },
  HANDWRITING_UNCERTAIN: {
    severity: "warning",
    retryable: true,
    targetType: "field",
    resolution: "user_override",
    message: "手写内容置信度较低，请核对"
  },
  HANDWRITING_UNRECOGNIZED: {
    severity: "blocker",
    retryable: true,
    targetType: "field",
    resolution: "user_override",
    message: "检测到未归属的作答墨迹，请补充手写答案"
  },
  STUDENT_ANSWER_UNMAPPED: {
    severity: "warning",
    retryable: true,
    targetType: "part",
    resolution: "user_override",
    message: "学生答案未能明确归属到小问，请核对"
  },
  LOW_OCR_CONFIDENCE: {
    severity: "warning",
    retryable: true,
    targetType: "block",
    resolution: "user_override",
    message: "部分文字识别置信度较低，请核对"
  },
  QUESTION_BOUNDARY_UNCERTAIN: {
    severity: "warning",
    retryable: true,
    targetType: "candidate",
    resolution: "user_override",
    message: "题目边界需要核对"
  },
  MISSING_QUESTION: {
    severity: "blocker",
    retryable: true,
    targetType: "candidate",
    resolution: "user_override",
    message: "没有找到完整题干，请补充或重新框选"
  },
  NO_ANSWER_REQUIRED: {
    severity: "warning",
    retryable: false,
    targetType: "part",
    resolution: "user_override",
    message: "该小问没有可直接判定的标准答案"
  },
  ANSWER_MISSING: {
    severity: "blocker",
    retryable: true,
    targetType: "part",
    resolution: "user_override",
    message: "标准答案缺失，请补充后确认"
  },
  MISSING_PART: {
    severity: "blocker",
    retryable: true,
    targetType: "part",
    resolution: "user_override",
    message: "小问内容不完整，请补充"
  },
  INVALID_REGION: {
    severity: "blocker",
    retryable: true,
    targetType: "region",
    resolution: "user_override",
    message: "题目区域无效，请重新框选"
  },
  FORMULA_UNRECOGNIZED: {
    severity: "warning",
    retryable: true,
    targetType: "field",
    resolution: "user_override",
    message: "检测到公式，请对照原图核对"
  },
  FIGURE_PRESENT: {
    severity: "warning",
    retryable: true,
    targetType: "field",
    resolution: "user_override",
    message: "题目包含图形，图形关系请对照原图核对"
  },
  FIGURE_MISSING: {
    severity: "warning",
    retryable: true,
    targetType: "field",
    resolution: "user_override",
    message: "题目可能缺少关联图形，请核对"
  },
  MULTI_QUESTION_REGION: {
    severity: "warning",
    retryable: true,
    targetType: "candidate",
    resolution: "split",
    message: "当前区域可能包含多道题，请拆分核对"
  },
  PAGE_BREAK_CONTINUATION: {
    severity: "blocker",
    retryable: false,
    targetType: "candidate",
    resolution: "merge",
    message: "题目可能跨页；首期仅支持单页单图"
  },
  ANALYSIS_STALE: {
    severity: "blocker",
    retryable: true,
    targetType: "candidate",
    resolution: "retry_analysis",
    message: "图片或识别结果已变化，请重新分析"
  },
  OCR_UNAVAILABLE: {
    severity: "blocker",
    retryable: true,
    targetType: "candidate",
    resolution: "manual_entry",
    message: "OCR 不可用，可保留图片并手工补录"
  },
  LLM_UNAVAILABLE: {
    severity: "warning",
    retryable: true,
    targetType: "candidate",
    resolution: "manual_entry",
    message: "题目结构化服务不可用，请核对规则整理结果"
  },
  VLM_TIMEOUT: {
    severity: "warning",
    retryable: true,
    targetType: "candidate",
    resolution: "retry_analysis",
    message: "单题视觉校对超时，请核对或重试"
  },
  TAGS_INVALID: {
    severity: "blocker",
    retryable: true,
    targetType: "request",
    resolution: "user_override",
    message: "标签格式无效"
  }
});

const LEGACY_FAILURE_ALIASES = Object.freeze({
  LOW_CONFIDENCE: "LOW_OCR_CONFIDENCE",
  ANSWER_PENDING: "ANSWER_MISSING",
  FORMULA_UNCERTAIN: "FORMULA_UNRECOGNIZED",
  GEOMETRY_UNCERTAIN: "FIGURE_PRESENT",
  MISSING_SOURCE_BLOCKS: "UNGROUNDED_TEXT",
  PART_PROMPT_MISSING: "MISSING_PART",
  PART_SPLIT_INFERRED: "QUESTION_BOUNDARY_UNCERTAIN",
  MULTI_QUESTION: "MULTI_QUESTION_REGION",
  LLM_NOT_CONFIGURED: "LLM_UNAVAILABLE",
  LLM_TIMEOUT: "LLM_UNAVAILABLE",
  LLM_ERROR: "LLM_UNAVAILABLE",
  OCR_FAILED: "OCR_UNAVAILABLE",
  OCR_TIMEOUT: "OCR_UNAVAILABLE",
  OCR_NETWORK_ERROR: "OCR_UNAVAILABLE",
  VISION_TIMEOUT: "VLM_TIMEOUT"
});

export const CANDIDATE_FAILURE_CODES = Object.freeze(
  Object.keys(FAILURE_DEFINITIONS)
);

export function normalizeCandidateFailureCode(value) {
  const code = String(value || "").trim().toUpperCase();
  if (!code) return null;
  const normalized = LEGACY_FAILURE_ALIASES[code] || code;
  return Object.hasOwn(FAILURE_DEFINITIONS, normalized) ? normalized : null;
}

export function getCandidateFailureDefinition(code) {
  return FAILURE_DEFINITIONS[normalizeCandidateFailureCode(code)] || null;
}

export function createCandidateFailure(code, target = {}) {
  const normalized = normalizeCandidateFailureCode(code);
  const definition = getCandidateFailureDefinition(normalized);
  if (!definition) return null;
  return {
    code: normalized,
    severity: definition.severity,
    retryable: definition.retryable,
    target: {
      scope: definition.targetType,
      ...target
    },
    resolution: definition.resolution,
    message: definition.message,
    resolvedBy: null,
    resolvedAt: null
  };
}

export function normalizeCandidateFailures(values, targetFactory = null) {
  const failures = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const code =
      typeof value === "string"
        ? normalizeCandidateFailureCode(value)
        : normalizeCandidateFailureCode(value?.code);
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const fallbackTarget =
      typeof targetFactory === "function" ? targetFactory(code) : {};
    const failure = createCandidateFailure(code, {
      ...(value && typeof value === "object" ? value.target || {} : {}),
      ...(fallbackTarget && typeof fallbackTarget === "object"
        ? fallbackTarget
        : {})
    });
    if (!failure) continue;
    if (value && typeof value === "object") {
      if (typeof value.resolvedBy === "string" && value.resolvedBy) {
        failure.resolvedBy = value.resolvedBy;
      }
      if (typeof value.resolvedAt === "string" && value.resolvedAt) {
        failure.resolvedAt = value.resolvedAt;
      }
    }
    failures.push(failure);
  }
  return failures;
}

export function failureCodesFromReasons(reasons, target = {}) {
  return normalizeCandidateFailures(reasons, () => target).map(
    (failure) => failure.code
  );
}

export function unresolvedBlockerCount(failures) {
  return (Array.isArray(failures) ? failures : []).filter(
    (failure) =>
      failure.severity === "blocker" && !failure.resolvedAt
  ).length;
}

export function warningCount(failures) {
  return (Array.isArray(failures) ? failures : []).filter(
    (failure) => failure.severity === "warning" && !failure.resolvedAt
  ).length;
}

export function detectQuestionFailureCodes(text) {
  const value = String(text || "");
  const codes = [];
  if (
    /[√∫∑π]|\^\s*\d|\b[a-zA-Z]\s*[²³]|\d+\s*\/\s*\d+/u.test(value)
  ) {
    codes.push("FORMULA_UNRECOGNIZED");
  }
  if (
    /(?:如图|图中|下图|上图|阴影部分|几何图形|三角形|长方形|正方形|圆形|扇形|圆柱|圆锥|长方体|正方体)/u.test(
      value
    )
  ) {
    codes.push("FIGURE_PRESENT");
  }
  if (
    /(?:求作|画出|作图|尺规作图)/u.test(value) &&
    !/(?:如图|图中|阴影部分)/u.test(value)
  ) {
    codes.push("FIGURE_MISSING");
  }
  return codes;
}

export function isNoAnswerRequired(questionType, prompt) {
  return (
    ["proof", "drawing"].includes(String(questionType || "")) ||
    /(?:证明|说明理由|写出过程|作图)/u.test(String(prompt || ""))
  );
}
