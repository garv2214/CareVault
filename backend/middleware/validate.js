function isEmpty(value) {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "")
  );
}

function coerceNumber(value) {
  if (typeof value === "number") return Number.isNaN(value) ? null : value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * Lightweight request-body validator. Unknown fields are allowed so controllers
 * can keep accepting their historical payload aliases.
 *
 * Rule shape:
 *   { required?: boolean, type?: "string"|"number"|"boolean"|"array"|"object",
 *     minLength?: number, maxLength?: number, min?: number, max?: number,
 *     enum?: string[] }
 */
function validateBody(schema) {
  return (req, res, next) => {
    const body =
      req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? req.body
        : {};
    const errors = [];

    for (const [field, rule] of Object.entries(schema)) {
      const value = body[field];
      const present = !isEmpty(value);

      if (rule.required && !present) {
        errors.push(`${field} is required`);
        continue;
      }
      if (!present) continue;

      switch (rule.type) {
        case "string": {
          if (typeof value !== "string") {
            errors.push(`${field} must be a string`);
            break;
          }
          const trimmed = value.trim();
          if (rule.minLength !== undefined && trimmed.length < rule.minLength) {
            errors.push(`${field} must be at least ${rule.minLength} characters`);
          }
          if (rule.maxLength !== undefined && trimmed.length > rule.maxLength) {
            errors.push(`${field} must be at most ${rule.maxLength} characters`);
          }
          if (rule.enum && !rule.enum.includes(trimmed)) {
            errors.push(`${field} must be one of: ${rule.enum.join(", ")}`);
          }
          break;
        }
        case "number": {
          const num = coerceNumber(value);
          if (num === null) {
            errors.push(`${field} must be a number`);
            break;
          }
          if (rule.min !== undefined && num < rule.min) {
            errors.push(`${field} must be >= ${rule.min}`);
          }
          if (rule.max !== undefined && num > rule.max) {
            errors.push(`${field} must be <= ${rule.max}`);
          }
          break;
        }
        case "boolean":
          if (typeof value !== "boolean") errors.push(`${field} must be a boolean`);
          break;
        case "array":
          if (!Array.isArray(value)) errors.push(`${field} must be an array`);
          break;
        case "object":
          if (typeof value !== "object" || Array.isArray(value)) {
            errors.push(`${field} must be an object`);
          }
          break;
        default:
          break;
      }
    }

    if (errors.length > 0) {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        errors,
      });
    }
    return next();
  };
}

module.exports = { validateBody };
