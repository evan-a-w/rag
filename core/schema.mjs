export const languageNodeLimit = 2048;
export function check(ok, message = "Invalid workbook data") {
  if (!ok) throw new Error(message);
}
export const text = (v, max) => typeof v === "string" && v.length <= max && v.isWellFormed();
export const id = (value) => text(value, 64) && /^[a-zA-Z0-9_-]+$/.test(value);
export const address = (v) => text(v, 10) && /^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(v);
export const isSnapshot = (value) => Array.isArray(value) && ["rag/1", "rag/2"].includes(value[0]);
export const isDiff = (value) => Array.isArray(value) && ["diff/1", "diff/2"].includes(value[0]);
